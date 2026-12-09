import type { GitHubChecksSnapshot } from '../src/github-agent-source.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { retireObsoleteBaselineRepairs } from '../src/baseline-repair-sweep.ts'
import { ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []
afterEach(() => stores.splice(0).forEach(store => store.close()))

function checksSnapshot(conclusion: string | null, failure: { _tag: 'StepFailed' } | { _tag: 'RunnerLost', incompleteSteps: number } | { _tag: 'NotAsked' } = { _tag: 'NotAsked' }): GitHubChecksSnapshot {
  return {
    _tag: 'Available',
    checks: [
      {
        id: 1,
        name: 'test',
        source: { _tag: 'CheckRun', appId: 15368 },
        status: conclusion === null
          ? 'in_progress'
          : 'completed',
        conclusion,
        failure,
      },
    ],
  }
}

describe('baseline repair sweep', () => {
  it('queues a Baseline repair from verified default branch CI failure when an open PR targets the failing base', async () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const mapping = repositoryMapping()
    const at = '2026-12-09T00:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.setRepositoryWritesEnabled(mapping.github, true)
    store.recordPollObservation({
      observedAt: at,
      subject: pullRequestItem({
        baseRef: 'main',
        baseSha: 'deadbeef1234',
        mergeState: 'clean',
      }),
    })

    const result = await retireObsoleteBaselineRepairs({
      repository: mapping,
      store,
      now: () => new Date('2026-12-09T00:01:00.000Z'),
      github: {
        getDefaultBranchSnapshot: async () => ok({
          baseSha: 'deadbeef1234',
          baseChecks: checksSnapshot('failure', { _tag: 'StepFailed' }),
        }),
      },
    }, new AbortController().signal)

    expect(result).toEqual(ok(0))
    const claimed = store.claimNextBaselineRepairTask('baseline-worker', '2026-12-09T00:02:00.000Z', 60_000)
    expect(claimed).not.toBeNull()
    expect(claimed?.pullRequest.baseSha).toBe('deadbeef1234')
  })

  it.each([
    [
      'passing CI',
      checksSnapshot('success'),
    ],
    [
      'in-progress CI',
      checksSnapshot(null),
    ],
    [
      'lost runner failure',
      checksSnapshot('failure', { _tag: 'RunnerLost', incompleteSteps: 2 }),
    ],
  ] as const)('does not queue a Baseline repair for %s', async (_label, baseChecks) => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const mapping = repositoryMapping()
    const at = '2026-12-09T00:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.setRepositoryWritesEnabled(mapping.github, true)
    store.recordPollObservation({
      observedAt: at,
      subject: pullRequestItem({
        baseRef: 'main',
        baseSha: 'deadbeef1234',
        mergeState: 'clean',
      }),
    })

    const result = await retireObsoleteBaselineRepairs({
      repository: mapping,
      store,
      now: () => new Date('2026-12-09T00:01:00.000Z'),
      github: {
        getDefaultBranchSnapshot: async () => ok({
          baseSha: 'deadbeef1234',
          baseChecks,
        }),
      },
    }, new AbortController().signal)

    expect(result).toEqual(ok(0))
    expect(store.claimNextBaselineRepairTask('baseline-worker', '2026-12-09T00:02:00.000Z', 60_000)).toBeNull()
  })

  it('retires an obsolete Baseline repair once default branch CI passes', async () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const mapping = repositoryMapping()
    const at = '2026-12-09T00:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.setRepositoryWritesEnabled(mapping.github, true)
    store.recordPollObservation({
      observedAt: at,
      subject: pullRequestItem({
        baseRef: 'main',
        baseSha: 'deadbeef1234',
        mergeState: 'clean',
      }),
    })

    await retireObsoleteBaselineRepairs({
      repository: mapping,
      store,
      now: () => new Date('2026-12-09T00:01:00.000Z'),
      github: {
        getDefaultBranchSnapshot: async () => ok({
          baseSha: 'deadbeef1234',
          baseChecks: checksSnapshot('failure', { _tag: 'StepFailed' }),
        }),
      },
    }, new AbortController().signal)
    const claimed = store.claimNextBaselineRepairTask('baseline-worker', '2026-12-09T00:02:00.000Z', 60_000)!
    expect(claimed).not.toBeNull()
    expect(store.needsAttentionTask({
      taskId: claimed.id,
      workerId: claimed.state.workerId,
      fence: claimed.state.fence,
      at: '2026-12-09T00:02:30.000Z',
      reason: 'Could not fix CI.',
      evidence: 'CI failure requires manual intervention.',
    })).toBe(true)

    const retired = await retireObsoleteBaselineRepairs({
      repository: mapping,
      store,
      now: () => new Date('2026-12-09T00:04:00.000Z'),
      github: {
        getDefaultBranchSnapshot: async () => ok({
          baseSha: 'deadbeef1234',
          baseChecks: checksSnapshot('success'),
        }),
      },
    }, new AbortController().signal)

    expect(retired).toEqual(ok(1))
    expect(store.getDashboardSnapshot('2026-12-09T00:04:01.000Z').tasks.find(task => task.id === claimed.id)?.state._tag).toBe('Superseded')
  })
})
