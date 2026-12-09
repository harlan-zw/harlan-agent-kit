import type { ReviewGates } from '../src/types.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { buildStats, parseStatsRange } from '../src/stats.ts'
import { openJournalStore } from '../src/store.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
})

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

function passedReviewGates(): ReviewGates {
  return {
    merge: { _tag: 'Passed', evidence: [] },
    review: { _tag: 'Passed', evidence: [] },
    ci: { _tag: 'Passed', evidence: [] },
  }
}

describe('stats range', () => {
  it('parses exact instants and rejects a reversed range', () => {
    expect(parseStatsRange({
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-08T00:00:00.000Z',
      timeZone: 'Australia/Melbourne',
    })).toEqual({
      _tag: 'Ok',
      value: {
        from: '2026-08-01T00:00:00.000Z',
        to: '2026-08-08T00:00:00.000Z',
        timeZone: 'Australia/Melbourne',
      },
    })
    expect(parseStatsRange({
      from: '2026-08-08T00:00:00.000Z',
      to: '2026-08-01T00:00:00.000Z',
      timeZone: 'Australia/Melbourne',
    })).toEqual({
      _tag: 'Err',
      error: { _tag: 'EmptyRange' },
    })
  })
})

describe('stats aggregation', () => {
  it('groups current work and delivered outcomes by repository without counting publications as runs', () => {
    const repository = 'harlan-zw/example'
    const other = 'skilld-dev/skilld'
    const at = '2026-08-02T00:00:00.000Z'
    const stats = buildStats({
      generatedAt: at,
      range: { from: '2026-08-01T00:00:00.000Z', to: '2026-08-08T00:00:00.000Z', timeZone: 'UTC' },
      triageCoverageStartedAt: '2026-08-01T00:00:00.000Z',
      facts: [
        {
          _tag: 'Publication',
          repository,
          at,
          itemNumber: 1,
          work: 'review_fix',
          changedFiles: 1,
        },
        {
          _tag: 'Publication',
          repository,
          at,
          itemNumber: 1,
          work: 'review_fix',
          changedFiles: 2,
        },
        {
          _tag: 'Publication',
          repository: other,
          at,
          itemNumber: 1,
          work: 'conflict_resolution',
          changedFiles: 1,
        },
        {
          _tag: 'Review',
          repository,
          at,
          startedAt: at,
          outcome: 'Ready',
          findings: 3,
        },
        {
          _tag: 'Task',
          repository,
          at,
          startedAt: at,
          work: 'review_fix',
          outcome: 'Completed',
        },
        {
          _tag: 'PullRequestTriage',
          repository,
          at,
          startedAt: at,
          outcome: 'ReviewRequired',
          decidedBy: 'rule',
        },
        {
          _tag: 'Routine',
          repository: other,
          at,
          startedAt: null,
          outcome: 'Completed',
          candidates: 2,
        },
        {
          _tag: 'Publication',
          repository: other,
          at,
          itemNumber: 2,
          work: 'issue_work',
          changedFiles: 1,
        },
        {
          _tag: 'Review',
          repository: 'harlan-zw/previous',
          at: '2026-07-31T00:00:00.000Z',
          startedAt: at,
          outcome: 'Ready',
          findings: 9,
        },
        {
          _tag: 'Review',
          repository,
          at: '2026-08-08T00:00:00.000Z',
          startedAt: at,
          outcome: 'Ready',
          findings: 9,
        },
      ],
    })

    expect(stats.repositories).toEqual([
      {
        repository,
        runs: 3,
        changedPullRequests: 1,
        fixCommits: 2,
        conflictResolutions: 0,
        openedPullRequests: 0,
        reviewFindings: 3,
      },
      {
        repository: other,
        runs: 1,
        changedPullRequests: 1,
        fixCommits: 0,
        conflictResolutions: 1,
        openedPullRequests: 1,
        reviewFindings: 0,
      },
    ])
  })

  it('counts delivered outcomes without treating commits as unique pull requests', () => {
    const range = {
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-08T00:00:00.000Z',
      timeZone: 'Australia/Melbourne',
    }
    const snapshot = buildStats({
      generatedAt: '2026-08-08T00:00:00.000Z',
      range,
      triageCoverageStartedAt: '2026-08-02T00:00:00.000Z',
      facts: [
        {
          _tag: 'Publication',
          at: '2026-07-31T23:00:00.000Z',
          repository: 'harlan-zw/example',
          itemNumber: 20,
          work: 'review_fix',
          changedFiles: 1,
        },
        {
          _tag: 'Publication',
          at: '2026-08-01T15:00:00.000Z',
          repository: 'harlan-zw/example',
          itemNumber: 24,
          work: 'review_fix',
          changedFiles: 2,
        },
        {
          _tag: 'Publication',
          at: '2026-08-02T15:00:00.000Z',
          repository: 'harlan-zw/example',
          itemNumber: 24,
          work: 'review_fix',
          changedFiles: 1,
        },
        {
          _tag: 'Publication',
          at: '2026-08-03T15:00:00.000Z',
          repository: 'harlan-zw/example',
          itemNumber: 24,
          work: 'conflict_resolution',
          changedFiles: 3,
        },
        {
          _tag: 'Publication',
          at: '2026-08-04T15:00:00.000Z',
          repository: 'harlan-zw/example',
          itemNumber: 24,
          work: 'baseline_repair',
          changedFiles: 1,
        },
        {
          _tag: 'Review',
          repository: 'harlan-zw/example',
          at: '2026-08-02T16:00:00.000Z',
          startedAt: '2026-08-02T15:50:00.000Z',
          outcome: 'Blocked',
          findings: 2,
        },
        {
          _tag: 'Task',
          repository: 'harlan-zw/example',
          at: '2026-08-02T15:10:00.000Z',
          startedAt: '2026-08-02T15:00:00.000Z',
          work: 'review_fix',
          outcome: 'Completed',
        },
        {
          _tag: 'Task',
          repository: 'harlan-zw/example',
          at: '2026-08-03T15:10:00.000Z',
          startedAt: null,
          work: 'conflict_resolution',
          outcome: 'ActionRequired',
        },
        {
          _tag: 'PullRequestTriage',
          repository: 'harlan-zw/example',
          at: '2026-08-02T12:00:00.000Z',
          startedAt: '2026-08-02T11:59:55.000Z',
          outcome: 'ReviewSkipped',
          decidedBy: 'model',
        },
      ],
    })

    expect(snapshot.summary).toEqual({
      changedPullRequests: { value: 1, previous: 1 },
      conflictResolutions: { value: 1, previous: 0 },
      fixCommits: { value: 2, previous: 1 },
      openedPullRequests: { value: 1, previous: 0 },
      reviewFindings: { value: 2, previous: 0 },
    })
    expect(snapshot.days.find(day => day.date === '2026-08-03')).toEqual({
      date: '2026-08-03',
      conflictResolutions: 0,
      fixCommits: 1,
      openedPullRequests: 0,
      reviewFindings: 2,
    })
    expect(snapshot.work.find(work => work._tag === 'PullRequestTriage')).toEqual({
      _tag: 'PullRequestTriage',
      runs: 1,
      reviewRequired: 0,
      reviewSkipped: 1,
      reviewRequiredAfterFailure: 0,
      classified: 1,
      medianDurationMs: 5_000,
    })
    expect(snapshot.coverage.pullRequestTriage).toEqual({
      _tag: 'Partial',
      startedAt: '2026-08-02T00:00:00.000Z',
    })
  })
})

describe('journal Stats evidence', () => {
  it('keeps skipped Routine runs in their repository and excludes them outside the range', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'pr-triage',
          crons: ['0 7 * * *'],
          timeZone: 'UTC',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-13T00:00:00.000Z',
    })
    store.skipRoutineRun({
      routineId: 'harlan-zw/example:pr-triage',
      scheduledFor: '2026-08-13T07:00:00.000Z',
      specSha: 'abc123',
      reason: 'Outside the catch-up window.',
      at: '2026-08-13T08:00:00.000Z',
    })
    const range = { from: '2026-08-13T00:00:00.000Z', to: '2026-08-14T00:00:00.000Z', timeZone: 'UTC' }

    expect(store.getStats(range, range.to).repositories).toEqual([
      {
        repository: 'harlan-zw/example',
        runs: 1,
        changedPullRequests: 0,
        fixCommits: 0,
        conflictResolutions: 0,
        openedPullRequests: 0,
        reviewFindings: 0,
      },
    ])
    expect(store.getStats({ ...range, from: range.to, to: '2026-08-15T00:00:00.000Z' }, range.to).repositories).toEqual([])
  })

  it('counts a Publication only after it publishes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'stats-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'conflicting' }),
    })
    const task = store.claimNextConflictTask('repair-agent', '2026-08-13T01:01:00.000Z', 10 * 60_000)
    if (task === null)
      throw new Error('Expected conflict resolution work.')
    const staged = store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'resolved-commit',
        baseSha: task.pullRequest.baseSha,
        baseRef: task.pullRequest.baseRef ?? 'main',
        expectedHeadSha: task.pullRequest.headSha,
        headRef: task.pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/stats-conflict',
        patchDigest: 'stats-patch',
        changedFiles: 3,
      },
    })
    if (staged._tag !== 'Staged')
      throw new Error(`Expected a staged Publication: ${JSON.stringify(staged)}`)
    const range = { from: '2026-08-13T00:00:00.000Z', to: '2026-08-14T00:00:00.000Z', timeZone: 'UTC' }

    expect(store.getStats(range, range.to).summary.conflictResolutions.value).toBe(0)

    const claimed = store.claimNextPublication('publisher', '2026-08-13T01:03:00.000Z', 60_000)
    if (claimed === null)
      throw new Error('Expected the Publication command.')
    expect(store.completePublication({
      commandId: claimed.id,
      workerId: claimed.workerId,
      fence: claimed.fence,
      at: '2026-08-13T01:04:00.000Z',
      evidence: 'Updated pull request #24.',
    })).toBe(true)
    expect(store.getStats(range, range.to).repositories).toEqual([
      expect.objectContaining({ repository: task.repository, conflictResolutions: 1 }),
    ])
    expect(store.getStats(range, range.to).summary).toEqual(expect.objectContaining({
      changedPullRequests: { value: 1, previous: 0 },
      conflictResolutions: { value: 1, previous: 0 },
    }))
  })

  it('counts one settled Review once', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'stats-settlement',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a pull request Revision.')
    const task = store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:01:00.000Z', 60_000)
    if (task === null)
      throw new Error('Expected Review work.')
    store.completeWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: 'review-run',
    })
    const pendingGates = passedReviewGates()
    pendingGates.ci = { _tag: 'Pending', reason: 'Required checks are running.', evidence: [] }
    const review = {
      repository: task.repository,
      pullRequestNumber: task.pullRequestNumber,
      revisionId: task.revisionId,
      headSha: task.pullRequest.headSha,
      provider: 'codex' as const,
      sessionId: 'stats-session',
      model: 'gpt-5.6-sol',
      agentVersion: '1.0.0',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      usage: { _tag: 'Unavailable' as const },
      confidence: 90,
      findings: [],
    }
    store.recordReviewRun({
      ...review,
      id: 'stats-pending',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates: pendingGates,
    })
    store.supersedeReviewRun({
      ...review,
      id: 'stats-settlement',
      supersedesReviewRunId: 'stats-pending',
      completedAt: '2026-08-13T01:03:00.000Z',
      gates: passedReviewGates(),
      publication: {
        id: 'stats-publication',
        body: '### 🤖 READY',
        at: '2026-08-13T01:03:00.000Z',
        result: { _tag: 'Published', githubCommentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' },
      },
    })

    const stats = store.getStats({
      from: '2026-08-13T00:00:00.000Z',
      to: '2026-08-14T00:00:00.000Z',
      timeZone: 'UTC',
    }, '2026-08-14T00:00:00.000Z')
    expect(stats.repositories).toEqual([
      expect.objectContaining({ repository: task.repository, runs: 1 }),
    ])
    expect(stats.work.find(work => work._tag === 'Review')).toEqual(expect.objectContaining({ runs: 1 }))
  })
})

describe('pull request triage work stats', () => {
  it('counts the decisions the classification answered apart from the rule ones', () => {
    const at = '2026-08-02T12:00:00.000Z'
    const snapshot = buildStats({
      generatedAt: at,
      range: { from: '2026-08-01T00:00:00.000Z', to: '2026-08-03T00:00:00.000Z', timeZone: 'UTC' },
      triageCoverageStartedAt: '2026-07-01T00:00:00.000Z',
      facts: [
        {
          _tag: 'PullRequestTriage',
          repository: 'harlan-zw/example',
          at,
          startedAt: at,
          outcome: 'ReviewRequired',
          decidedBy: 'rule',
        },
        {
          _tag: 'PullRequestTriage',
          repository: 'harlan-zw/example',
          at,
          startedAt: at,
          outcome: 'ReviewRequired',
          decidedBy: 'rule',
        },
        {
          _tag: 'PullRequestTriage',
          repository: 'harlan-zw/example',
          at,
          startedAt: at,
          outcome: 'ReviewSkipped',
          decidedBy: 'model',
        },
      ],
    })
    const triage = snapshot.work.find(entry => entry._tag === 'PullRequestTriage')
    expect(triage).toMatchObject({
      runs: 3,
      reviewRequired: 2,
      reviewSkipped: 1,
      classified: 1,
    })
  })
})
