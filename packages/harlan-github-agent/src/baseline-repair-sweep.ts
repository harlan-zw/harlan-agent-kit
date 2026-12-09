import type { DefaultBranchSource } from './github-agent-source.ts'
import type { Result } from './result.ts'
import type { JournalStore } from './store.ts'
import type { RepositoryMapping } from './types.ts'
import { baselineChecksFailed, baselineChecksPassed } from './baseline-repair-state.ts'
import { canRepairBaseline } from './repository-policy.ts'
import { err, ok } from './result.ts'

export interface BaselineRepairSweepOptions {
  github: DefaultBranchSource
  now: () => Date
  repository: RepositoryMapping
  store: Pick<
    JournalStore,
    | 'listBaselineRepairRetirementCandidates'
    | 'listBaselineRepairTriggers'
    | 'mayWriteRepository'
    | 'queueBaselineRepairForGate'
    | 'retireBaselineRepairCandidate'
    | 'settleEndedBaselineRepairs'
  >
}

/** Retires obsolete Baseline repairs and queues new ones from verified default branch CI failures. */
export async function retireObsoleteBaselineRepairs(options: BaselineRepairSweepOptions, signal: AbortSignal): Promise<Result<number, string>> {
  options.store.settleEndedBaselineRepairs(options.repository.github, options.now().toISOString())
  const candidates = options.store.listBaselineRepairRetirementCandidates(options.repository.github)
  const triggers = canRepairBaseline(options.repository) && options.store.mayWriteRepository(options.repository.github)
    ? options.store.listBaselineRepairTriggers(options.repository.github, options.repository.defaultBranch)
    : []
  if (candidates.length === 0 && triggers.length === 0)
    return ok(0)
  if (candidates.some(candidate => candidate.defaultBranch !== options.repository.defaultBranch))
    return err('Repository policy changed before Baseline repair refresh.')
  const snapshot = await options.github.getDefaultBranchSnapshot(options.repository, signal)
  if (snapshot._tag === 'Err')
    return snapshot
  if (signal.aborted)
    return err('Baseline repair refresh was aborted.')
  const at = options.now().toISOString()
  const passed = baselineChecksPassed(snapshot.value.baseChecks)
  let retired = 0
  for (const candidate of candidates) {
    if (candidate.baseSha === snapshot.value.baseSha && !passed)
      continue
    if (options.store.retireBaselineRepairCandidate({
      candidate,
      evidence: {
        _tag: candidate.baseSha === snapshot.value.baseSha
          ? 'ChecksPassed'
          : 'BaseChanged',
        baseSha: snapshot.value.baseSha,
      },
      at,
    })) {
      retired += 1
    }
  }
  if (triggers.length > 0 && baselineChecksFailed(snapshot.value.baseChecks)) {
    const trigger = triggers.find(candidate => candidate.baseSha === snapshot.value.baseSha)
    if (trigger !== undefined) {
      options.store.queueBaselineRepairForGate({
        repository: options.repository.github,
        pullRequestNumber: trigger.pullRequestNumber,
        revisionId: trigger.revisionId,
        baseSha: snapshot.value.baseSha,
        at,
      })
    }
  }
  if (snapshot.value.baseChecks._tag === 'Unavailable' && candidates.some(candidate => candidate.baseSha === snapshot.value.baseSha))
    return err(snapshot.value.baseChecks.reason)
  return ok(retired)
}
