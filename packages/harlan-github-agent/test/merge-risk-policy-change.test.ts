import type { AutoMergePolicy } from '../src/auto-merge.ts'
import type { MergeRiskRecord, RepositoryAutoMergeScope, ReviewGates } from '../src/types.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { autoMergeDecision } from '../src/auto-merge.ts'
import { loadTrustedOctorunGateContextFromGit } from '../src/octorun-review-bridge.ts'
import { openJournalStore, reviewPolicyDigest } from '../src/store.ts'
import { headChangedFiles, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []
const directories: string[] = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }))
})

const looseScope: RepositoryAutoMergeScope = {
  _tag: 'Contained',
  labelOverridesRisk: true,
  minimumConfidence: 90,
  policy: { containedPaths: [], maximumChangedFiles: 12, maximumChangedLines: 300, requireTestChange: false, sensitivePaths: [] },
}
const tightScope: RepositoryAutoMergeScope = {
  ...looseScope,
  policy: { ...looseScope.policy, maximumChangedFiles: 3 },
}

const policy: AutoMergePolicy = { _tag: 'Enabled', method: 'squash', minimumConfidence: 100 }

function readyGates(): ReviewGates {
  return {
    merge: { _tag: 'Passed', evidence: [{ label: 'mergeability', sha256: 'b'.repeat(64) }] },
    review: { _tag: 'Passed', evidence: [{ label: 'review', sha256: 'c'.repeat(64) }] },
    ci: { _tag: 'Passed', evidence: [{ label: 'required-ci', sha256: 'e'.repeat(64) }] },
  }
}

const containedRisk: MergeRiskRecord = {
  claim: { _tag: 'Contained' },
  combined: { _tag: 'Contained' },
  floor: { _tag: 'Contained' },
}

describe('a Contained verdict recorded under one policy', () => {
  it.each(['Service policy', 'trusted base policy', 'stacked trusted policy'])('stops merging once the repository changes its %s', async (change) => {
    const checkout = mkdtempSync(join(tmpdir(), 'review-policy-'))
    directories.push(checkout)
    const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim()
    git('init', '-b', 'main')
    git('config', 'user.email', 'agent@example.com')
    git('config', 'user.name', 'Agent Test')
    git('commit', '--allow-empty', '-m', 'base without Octorun')
    let baseSha = git('rev-parse', 'HEAD')
    const parentSha = baseSha
    const identity = () => change === 'stacked trusted policy'
      ? { baseSha: parentSha, baseRef: 'fix/parent', trustedPolicySha: baseSha }
      : { baseSha }
    const store = openJournalStore(':memory:')
    stores.push(store)
    store.syncRepositories([repositoryMapping({ autoMerge: looseScope })], '2026-09-16T00:00:00.000Z')
    store.setRepositoryWritesEnabled('harlan-zw/example', true)
    const observed = store.recordObservation({
      externalId: 'policy-change-merge-risk',
      observedAt: '2026-09-16T00:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean', ...identity() }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the pull request revision.')
    const task = store.claimNextAdversarialReviewTask('reviewer-1', '2026-09-16T00:01:30.000Z', 3_600_000)
    if (task === null)
      throw new Error('Expected the Review Task.')
    expect(store.recordReviewRun({
      id: 'attempt-contained',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-09-16T00:02:00.000Z',
      completedAt: '2026-09-16T00:03:00.000Z',
      gates: readyGates(),
      confidence: 100,
      findings: [],
      mergeRisk: containedRisk,
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'attempt-contained' })
    store.completeReviewTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-09-16T00:03:30.000Z',
      evidence: 'attempt-contained',
      resolution: { _tag: 'Reviewed', reviewRunId: 'attempt-contained' },
    })
    const staged = store.stageReviewGateStatus({
      reviewRunId: 'attempt-contained',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      expectedHeadSha: 'abc123',
      gates: readyGates(),
      body: '### 🤖 READY',
      desiredOutcome: 'READY',
      at: '2026-09-16T00:04:00.000Z',
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimNextTerminalReviewStatus('publisher', '2026-09-16T00:04:00.000Z', 60_000)
    if (command === null)
      throw new Error('Expected the review status command.')
    expect(store.completeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-09-16T00:04:30.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
    })).toBe(true)

    const decide = () => autoMergeDecision({
      attempts: store.listReviewRuns('harlan-zw/example', 24),
      changedFiles: headChangedFiles(undefined, { baseSha, headSha: 'abc123' }),
      mergedWithFailingChecks: null,
      policy,
      pullRequest: pullRequestItem({ mergeState: 'clean', ...identity() }),
      repository: repositoryMapping({ autoMerge: looseScope }),
    })
    expect(store.storedReviewForHead('harlan-zw/example', 24, 'abc123')._tag).toBe('Current')
    if (change !== 'stacked trusted policy')
      expect(decide()._tag).toBe('Merge')

    if (change === 'Service policy') {
      store.syncRepositories([repositoryMapping({ autoMerge: tightScope })], '2026-09-16T00:10:00.000Z')
    }
    else {
      // A new base can enable a check without changing the reviewed head.
      writeFileSync(join(checkout, '.octorun.yaml'), 'version: 1\nchecks:\n  - id: bundle-cpu\n    paths: ["packages/**"]\n')
      git('add', '.')
      git('commit', '-m', 'enable Octorun check')
      baseSha = git('rev-parse', 'HEAD')
      expect(await loadTrustedOctorunGateContextFromGit(checkout, baseSha)).toMatchObject({
        _tag: 'Ok',
        value: { repoContext: { config: { checks: [{ id: 'bundle-cpu' }] } } },
      })
      store.recordObservation({
        externalId: 'enable-octorun-check',
        observedAt: '2026-09-16T00:10:00.000Z',
        source: 'poll',
        subject: pullRequestItem({ mergeState: 'clean', ...identity() }),
      })
      if (change !== 'stacked trusted policy')
        expect(decide()._tag).toBe('Hold')
      expect(store.listReviewGateRefreshes()).toEqual([])
    }

    expect(store.storedReviewForHead('harlan-zw/example', 24, 'abc123')._tag).toBe('Stale')
    if (change !== 'Service policy')
      expect(store.claimNextAdversarialReviewTask('reviewer-2', '2026-09-16T00:11:00.000Z', 60_000)).not.toBeNull()
    const decision = decide()
    expect(decision._tag).toBe('Hold')
    if (decision._tag === 'Hold' && change !== 'stacked trusted policy')
      expect(decision.reason).toContain('no published READY review')
  })
})

/** The digest the release before Merge risk policy expiry computed. */
function preUpgradeDigest(mapping: ReturnType<typeof repositoryMapping>): string {
  return createHash('sha256').update(JSON.stringify({
    github: mapping.github,
    authentication: mapping.authentication,
    ownership: mapping.ownership,
    defaultBranch: mapping.defaultBranch,
    writablePullRequestAuthors: mapping.writablePullRequestAuthors,
    writablePullRequestHeadPrefixes: mapping.writablePullRequestHeadPrefixes,
  })).digest('hex')
}

describe('reviewPolicyDigest', () => {
  it('keeps the pre-upgrade digest for a repository that never opted in', () => {
    expect(reviewPolicyDigest(repositoryMapping({ autoMerge: { _tag: 'Labelled', minimumConfidence: null } }))).toBe(preUpgradeDigest(repositoryMapping({ autoMerge: { _tag: 'Labelled', minimumConfidence: null } })))
    expect(reviewPolicyDigest(repositoryMapping({ autoMerge: { _tag: 'Every', minimumConfidence: 80 } }))).toBe(preUpgradeDigest(repositoryMapping({ autoMerge: { _tag: 'Every', minimumConfidence: 80 } })))
  })

  it('moves the digest once a repository carries a Contained policy', () => {
    expect(reviewPolicyDigest(repositoryMapping({ autoMerge: looseScope }))).not.toBe(preUpgradeDigest(repositoryMapping({ autoMerge: looseScope })))
    expect(reviewPolicyDigest(repositoryMapping({ autoMerge: tightScope }))).not.toBe(reviewPolicyDigest(repositoryMapping({ autoMerge: looseScope })))
  })
})
