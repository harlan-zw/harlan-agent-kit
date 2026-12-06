import type { ReviewGates } from '../src/types.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createAutoMergeController } from '../src/auto-merge-controller.ts'
import { ok } from '../src/result.ts'
import { publishClaimedReviewStatus } from '../src/review-status-controller.ts'
import { openJournalStore } from '../src/store.ts'
import { changedLinesSource, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => stores.splice(0).forEach(store => store.close()))

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

function passedReviewGates(): ReviewGates {
  return {
    merge: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'mergeability',
          sha256: 'b'.repeat(64),
        },
      ],
    },
    review: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'review',
          sha256: 'c'.repeat(64),
        },
      ],
    },
    ci: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'required-ci',
          sha256: 'e'.repeat(64),
        },
      ],
    },
  }
}

const reviewRun = {
  repository: 'harlan-zw/example',
  pullRequestNumber: 24,
  headSha: 'abc123',
  provider: 'codex' as const,
  sessionId: 'session-1',
  model: 'gpt-5.6',
  agentVersion: '1.2.3',
  skillDigest: 'f'.repeat(64),
  startedAt: '2026-08-13T01:01:00.000Z',
  completedAt: '2026-08-13T01:02:00.000Z',
}

/** The same head commit observed again after the base branch moved. */
function baseMoved(store: ReturnType<typeof openJournalStore>, at: string, overrides: Parameters<typeof pullRequestItem>[0] = {}) {
  const observed = store.recordObservation({
    externalId: `base-moved-${at}`,
    observedAt: at,
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean', baseSha: 'base456', ...overrides }),
  })
  if (observed._tag === 'Stale' || observed._tag === 'Conflict')
    throw new Error(`Expected the moved base to be recorded, not ${observed._tag}.`)
  return observed.revisionId
}

function recordRetryingReview(store: ReturnType<typeof openJournalStore>) {
  const repository = repositoryMapping()
  store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
  store.setRepositoryWritesEnabled(repository.github, true)
  store.recordObservation({
    externalId: 'original',
    observedAt: '2026-08-13T01:00:00.000Z',
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean' }),
  })
  const task = store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:00:30.000Z', 60 * 60_000)!
  expect(store.recordReviewRun({
    ...reviewRun,
    id: 'retained-review',
    revisionId: task.revisionId,
    gates: passedReviewGates(),
    confidence: 96,
    findings: [],
  })._tag).toBe('Inserted')
  store.recordReviewPublication({
    id: 'legacy-publication',
    reviewRunId: 'retained-review',
    body: '### READY',
    at: '2026-08-13T01:03:00.000Z',
    result: { _tag: 'Published', githubCommentId: 42, url: 'url' },
  })
  expect(store.failWorkerTask({
    taskId: task.id,
    workerId: task.state.workerId,
    fence: task.state.fence,
    at: '2026-08-13T01:04:00.000Z',
    reason: 'GitHub request timed out.',
  })).toBe('Retrying')
  return task
}

function retainedGateInput(store: ReturnType<typeof openJournalStore>) {
  baseMoved(store, '2026-08-13T02:00:00.000Z', { mergeState: 'conflicting' })
  const revisionId = baseMoved(store, '2026-08-13T02:01:00.000Z', { baseSha: 'base789' })
  return {
    reviewRunId: 'retained-review',
    repository: 'harlan-zw/example',
    pullRequestNumber: 24,
    revisionId,
    expectedHeadSha: 'abc123',
    gates: passedReviewGates(),
    body: '### READY',
    desiredOutcome: 'READY' as const,
    at: '2026-08-13T02:02:00.000Z',
  }
}

describe('review work follows the head commit', () => {
  it('finishes an active Review after merge and queues one separate Repair', () => {
    const store = createStore()
    const task = recordRetryingReview(store)
    const running = store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:05:00.000Z', 3600000)!
    const merged = pullRequestItem({
      mergeState: 'clean',
      state: 'closed',
      mergedAt: '2026-08-13T01:06:00.000Z',
      baseSha: 'merged-base',
    })
    store.recordExactPullRequestObservation({ externalId: 'merged', observedAt: '2026-08-13T01:06:00.000Z', subject: merged })
    expect(store.heartbeatWorkerTask({
      taskId: running.id,
      workerId: 'reviewer',
      fence: running.state.fence,
      at: '2026-08-13T01:07:00.000Z',
      leaseMilliseconds: 3600000,
    })).toBe(true)
    expect(store.recordReviewRun({
      ...reviewRun,
      id: 'after-merge',
      revisionId: task.revisionId,
      completedAt: '2026-08-13T01:07:00.000Z',
      gates: {
        ...passedReviewGates(),
        review: { _tag: 'Failed', reason: 'Drops bytes.', evidence: [] },
      },
      confidence: 96,
      findings: [
        {
          _tag: 'Open',
          resolution: 'Repair',
          summary: 'Drops bytes.',
          nextAction: 'Preserve bytes.',
        },
      ],
    })._tag).toBe('Inserted')
    const input = {
      taskId: running.id,
      workerId: 'reviewer',
      fence: running.state.fence,
      at: '2026-08-13T01:08:00.000Z',
    }
    const queued = store.queueReviewFixTaskForReview(input)
    expect(queued._tag).toBe('Queued')
    expect(store.queueReviewFixTaskForReview(input)).toEqual(queued)
    store.recordExactPullRequestObservation({ externalId: 'merged-again', observedAt: '2026-08-13T01:09:00.000Z', subject: merged })
    const repair = store.claimNextReviewFixTask('repair', '2026-08-13T01:10:00.000Z', 60000)!
    expect(repair.pullRequest.state).toBe('closed')
    const staged = store.stagePublication({
      taskId: repair.id,
      workerId: 'repair',
      fence: repair.state.fence,
      at: '2026-08-13T01:10:01.000Z',
      publication: {
        _tag: 'OpenPullRequest',
        taskKind: 'review_fix',
        pullRequestNumber: 24,
        pullRequestTitle: 'fix: preserve bytes',
        pullRequestBody: 'Repair findings from #24.',
        commitSha: 'fixed',
        baseSha: 'latest-main',
        baseRef: 'main',
        expectedHeadSha: 'latest-main',
        headRef: 'fix/review-24-abc123',
        artifactRef: 'artifact',
        patchDigest: 'digest',
        changedFiles: 1,
      },
    })
    expect(staged._tag).toBe('Staged')
    store.recordExactPullRequestObservation({ externalId: 'merged-publishing', observedAt: '2026-08-13T01:10:02.000Z', subject: merged })
    const publication = store.claimNextPublication('publisher', '2026-08-13T01:10:03.000Z', 60000)
    expect(publication).toMatchObject({
      _tag: 'OpenPullRequest',
      taskKind: 'review_fix',
      headRef: 'fix/review-24-abc123',
      baseSha: 'latest-main',
    })
    expect(store.completeReviewTask({
      ...input,
      resolution: { _tag: 'Reviewed', reviewRunId: 'after-merge' },
      evidence: 'after-merge',
    })).toBe(true)
  })

  it.each([
    'closed',
    'queued',
    'cancelled',
    'dismissed',
  ] as const)('stops Review when %s', (mode) => {
    const store = createStore()
    recordRetryingReview(store)
    const task = mode === 'queued'
      ? null
      : store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:05:00.000Z', 3600000)!
    const merged = pullRequestItem({
      mergeState: 'clean',
      state: 'closed',
      mergedAt: mode === 'closed'
        ? null
        : '2026-08-13T01:06:00.000Z',
    })
    store.recordExactPullRequestObservation({ externalId: 'closed', observedAt: '2026-08-13T01:06:00.000Z', subject: merged })
    if (mode === 'cancelled')
      store.cancelTask({ taskId: task!.id, at: '2026-08-13T01:07:00.000Z' })
    if (mode === 'dismissed')
      store.dismissItem({ repository: merged.repository, itemNumber: merged.number, at: '2026-08-13T01:07:00.000Z' })
    if (task !== null) {
      expect(store.heartbeatWorkerTask({
        taskId: task.id,
        workerId: 'reviewer',
        fence: task.state.fence,
        at: '2026-08-13T01:08:00.000Z',
        leaseMilliseconds: 60000,
      })).toBe(false)
    }
    expect(store.claimNextAdversarialReviewTask('other', '2026-08-13T01:09:00.000Z', 60000)).toBeNull()
  })

  it.each(['main', 'another-base'])('checks the live base branch before publishing retained gates to %s', async (baseRef) => {
    const store = createStore()
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    expect(store.stageReviewGateStatus(input)._tag).toBe('Staged')
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    expect(publication).not.toBeNull()
    const writes: string[] = []

    const result = await publishClaimedReviewStatus({
      store,
      now: () => new Date('2026-08-13T02:02:01.000Z'),
      github: {
        readExistingReviewLabel: () => { throw new Error('Unexpected existing review.') },
        getPullRequestStatusIdentity: () => { throw new Error('Unexpected progress identity read.') },
        getPullRequestReviewSnapshot: () => Promise.resolve(ok({
          baseChecks: { _tag: 'Available', checks: [] },
          body: '',
          checks: { _tag: 'Available', checks: [] },
          comments: [],
          priorAutomatedReview: { _tag: 'None' },
          pullRequest: pullRequestItem({ baseRef, baseSha: 'base-after-claim', mergeState: 'clean' }),
          findingDiscussions: [],
          requiredChecks: { _tag: 'None' },
          reviews: [],
        })),
        upsertReviewStatus: () => {
          writes.push('comment')
          return Promise.resolve(ok({ commentId: 42, url: 'url' }))
        },
        stampAgentLabel: () => {
          writes.push('label')
          return Promise.resolve(ok(undefined))
        },
      },
    }, publication, false, new AbortController().signal)

    expect(writes).toEqual(baseRef === 'main'
      ? ['comment', 'label']
      : [])
    expect(result._tag).toBe(baseRef === 'main'
      ? 'Ok'
      : 'Err')
    expect(store.listReviewRuns(input.repository, 24)[0]?.gatePublication._tag).toBe(baseRef === 'main'
      ? 'Published'
      : 'Unpublished')
  })

  it.each([
    'Dismissal',
    'Pause',
    'writes',
    'review disabled',
  ] as const)('stops a claimed Review before its GitHub write when %s revokes authority', async (change) => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    expect(store.stageReviewGateStatus(input)._tag).toBe('Staged')
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    const writes: string[] = []
    const result = await publishClaimedReviewStatus({
      store,
      now: () => new Date('2026-08-13T02:02:01.000Z'),
      github: {
        readExistingReviewLabel: () => { throw new Error('Unexpected existing review.') },
        getPullRequestStatusIdentity: () => { throw new Error('Unexpected progress identity read.') },
        getPullRequestReviewSnapshot: () => {
          if (change === 'Dismissal')
            store.dismissItem({ repository: input.repository, itemNumber: 24, at: '2026-08-13T02:02:01.000Z' })
          if (change === 'Pause')
            store.setRepositoryPaused(input.repository, true)
          if (change === 'writes')
            store.setRepositoryWritesEnabled(input.repository, false)
          if (change === 'review disabled') {
            store.syncRepositories([
              repositoryMapping({ pullRequestReview: false }),
            ], '2026-08-13T02:02:01.000Z')
          }
          return Promise.resolve(ok({
            baseChecks: { _tag: 'Available', checks: [] },
            body: '',
            checks: { _tag: 'Available', checks: [] },
            comments: [],
            priorAutomatedReview: { _tag: 'None' },
            pullRequest: pullRequestItem({ baseSha: 'base789', mergeState: 'clean' }),
            findingDiscussions: [],
            requiredChecks: { _tag: 'None' },
            reviews: [],
          }))
        },
        upsertReviewStatus: () => {
          writes.push('comment')
          return Promise.resolve(ok({ commentId: 43, url: 'url' }))
        },
        stampAgentLabel: () => {
          writes.push('label')
          return Promise.resolve(ok(undefined))
        },
      },
    }, publication, false, new AbortController().signal)
    expect(result._tag).toBe('Err')
    expect(writes).toEqual([])
  })

  it('stops a claimed retained Publication when the repository policy changes', async () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    expect(store.stageReviewGateStatus(input)._tag).toBe('Staged')
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    const writes: string[] = []

    const result = await publishClaimedReviewStatus({
      store,
      now: () => new Date('2026-08-13T02:02:01.000Z'),
      github: {
        readExistingReviewLabel: () => { throw new Error('Unexpected existing review.') },
        getPullRequestStatusIdentity: () => { throw new Error('Unexpected progress identity read.') },
        getPullRequestReviewSnapshot: () => {
          store.syncRepositories([
            repositoryMapping({
              writablePullRequestHeadPrefixes: ['different/'],
            }),
          ], '2026-08-13T02:02:01.000Z')
          return Promise.resolve(ok({
            baseChecks: { _tag: 'Available', checks: [] },
            body: '',
            checks: { _tag: 'Available', checks: [] },
            comments: [],
            priorAutomatedReview: { _tag: 'None' },
            pullRequest: pullRequestItem({ baseSha: 'base789', mergeState: 'clean' }),
            findingDiscussions: [],
            requiredChecks: { _tag: 'None' },
            reviews: [],
          }))
        },
        upsertReviewStatus: () => {
          writes.push('comment')
          return Promise.resolve(ok({ commentId: 43, url: 'url' }))
        },
        stampAgentLabel: () => {
          writes.push('label')
          return Promise.resolve(ok(undefined))
        },
      },
    }, publication, false, new AbortController().signal)

    expect(result._tag).toBe('Err')
    expect(writes).toEqual([])
  })

  it('keeps an accepted comment receipt when authority ends before the label', async () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    expect(store.stageReviewGateStatus(input)._tag).toBe('Staged')
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    const writes: string[] = []
    const result = await publishClaimedReviewStatus({
      store: {
        ...store,
        recordReviewStatusReceipt: (receipt) => {
          const recorded = store.recordReviewStatusReceipt(receipt)
          if (receipt.sink === 'comment')
            store.dismissItem({ repository: input.repository, itemNumber: 24, at: receipt.at })
          return recorded
        },
      },
      now: () => new Date('2026-08-13T02:02:01.000Z'),
      github: {
        readExistingReviewLabel: () => { throw new Error('Unexpected existing review.') },
        getPullRequestStatusIdentity: () => { throw new Error('Unexpected progress identity read.') },
        getPullRequestReviewSnapshot: () => Promise.resolve(ok({
          baseChecks: { _tag: 'Available', checks: [] },
          body: '',
          checks: { _tag: 'Available', checks: [] },
          comments: [],
          priorAutomatedReview: { _tag: 'None' },
          pullRequest: pullRequestItem({ baseSha: 'base789', mergeState: 'clean' }),
          findingDiscussions: [],
          requiredChecks: { _tag: 'None' },
          reviews: [],
        })),
        upsertReviewStatus: () => {
          writes.push('comment')
          return Promise.resolve(ok({ commentId: 43, url: 'url' }))
        },
        stampAgentLabel: () => {
          writes.push('label')
          return Promise.resolve(ok(undefined))
        },
      },
    }, publication, false, new AbortController().signal)
    expect(result._tag).toBe('Err')
    expect(writes).toEqual(['comment'])
    expect(store.listWorkflowEvents({ stream: 'review_status', limit: 10 })).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityId: publication.id, event: 'CommentConfirmed' }),
    ]))
  })

  it.each(['expired lease', 'stale fence'] as const)('stops a claimed Review write with a %s', async (loss) => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    expect(store.stageReviewGateStatus(input)._tag).toBe('Staged')
    const first = store.claimNextTerminalReviewStatus('publisher', input.at, 1_000)!
    const at = '2026-08-13T02:02:02.000Z'
    if (loss === 'stale fence')
      expect(store.claimNextTerminalReviewStatus('replacement', at, 60_000)).not.toBeNull()
    const writes: string[] = []
    const result = await publishClaimedReviewStatus({
      store,
      now: () => new Date(at),
      github: {
        readExistingReviewLabel: () => { throw new Error('Unexpected existing review.') },
        getPullRequestStatusIdentity: () => { throw new Error('Unexpected progress identity read.') },
        getPullRequestReviewSnapshot: () => Promise.resolve(ok({
          baseChecks: { _tag: 'Available', checks: [] },
          body: '',
          checks: { _tag: 'Available', checks: [] },
          comments: [],
          priorAutomatedReview: { _tag: 'None' },
          pullRequest: pullRequestItem({ baseSha: 'base789', mergeState: 'clean' }),
          findingDiscussions: [],
          requiredChecks: { _tag: 'None' },
          reviews: [],
        })),
        upsertReviewStatus: () => {
          writes.push('comment')
          return Promise.resolve(ok({ commentId: 43, url: 'url' }))
        },
        stampAgentLabel: () => {
          writes.push('label')
          return Promise.resolve(ok(undefined))
        },
      },
    }, first, false, new AbortController().signal)
    expect(result._tag).toBe('Err')
    expect(writes).toEqual([])
  })

  it.each([
    'Dismissal',
    'Pause',
    'review disabled',
    'policy',
  ] as const)('does not Auto merge published READY evidence after %s revokes authority', async (change) => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    const staged = store.stageReviewGateStatus(input)
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    expect(store.completeReviewStatus({
      commandId: publication.id,
      workerId: publication.workerId,
      fence: publication.fence,
      at: '2026-08-13T02:02:01.000Z',
      commentId: 43,
      url: 'url',
    })).toBe(true)
    if (change === 'Dismissal')
      store.dismissItem({ repository: input.repository, itemNumber: 24, at: '2026-08-13T02:02:02.000Z' })
    if (change === 'Pause')
      store.setRepositoryPaused(input.repository, true)
    if (change === 'review disabled') {
      store.syncRepositories([
        repositoryMapping({ pullRequestReview: false }),
      ], '2026-08-13T02:02:02.000Z')
    }
    if (change === 'policy') {
      store.syncRepositories([
        repositoryMapping({
          writablePullRequestHeadPrefixes: ['different/'],
        }),
      ], '2026-08-13T02:02:02.000Z')
    }
    const merges: string[] = []
    const controller = createAutoMergeController({
      changedLines: changedLinesSource(),
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      policy: { _tag: 'Enabled', minimumConfidence: 90, method: 'squash' },
      store,
      report: () => undefined,
      merger: {
        merge: async () => {
          merges.push('merge')
          return ok({ _tag: 'Merged', sha: 'merged' })
        },
        retargetMergedParent: async () => {
          merges.push('retarget')
          return ok(false)
        },
      },
    })
    await controller.reconcile(repositoryMapping(), pullRequestItem({ autoMerge: true, baseSha: 'base789', mergeState: 'clean' }), new AbortController().signal)
    expect(merges).toEqual([])
  })

  it('publishes retained Review gates after a retrying worker is superseded by base changes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'retained-review-publication-'))
    const path = join(directory, 'journal.sqlite')
    const store = openJournalStore(path, true)
    const repository = repositoryMapping()
    try {
      const task = recordRetryingReview(store)

      const input = retainedGateInput(store)
      expect(store.getDashboardSnapshot('2026-08-13T02:01:01.000Z').tasks.find(candidate => candidate.id === task.id)?.state._tag).toBe('Superseded')
      expect(store.listReviewGateRefreshes()).toEqual([
        expect.objectContaining({
          reviewRunId: 'retained-review',
          revisionId: input.revisionId,
          gatePublication: { _tag: 'Unpublished' },
        }),
      ])
      const staged = store.stageReviewGateStatus(input)
      expect(staged._tag).toBe('Staged')
      const publication = store.claimNextTerminalReviewStatus('publisher', '2026-08-13T02:02:00.000Z', 60_000)!
      expect(publication).not.toBeNull()
      expect(store.claimNextTerminalReviewStatus('another-publisher', '2026-08-13T02:02:30.000Z', 60_000)).toBeNull()
      expect(store.stageReviewGateStatus({ ...input, at: '2026-08-13T02:03:00.000Z' })).toEqual({ _tag: 'Duplicate', commandId: publication.id })
      const recovered = store.claimNextTerminalReviewStatus('another-publisher', '2026-08-13T02:03:00.000Z', 60_000)!
      expect(recovered).not.toBeNull()
      expect(recovered).toMatchObject({ id: publication.id, outcomeUnknown: true, fence: publication.fence + 1 })
      expect(store.completeReviewStatus({
        commandId: publication.id,
        workerId: publication.workerId,
        fence: publication.fence,
        at: '2026-08-13T02:03:01.000Z',
        commentId: 42,
        url: 'url',
      })).toBe(false)
      expect(store.completeReviewStatus({
        commandId: recovered.id,
        workerId: recovered.workerId,
        fence: recovered.fence,
        at: '2026-08-13T02:03:02.000Z',
        commentId: 42,
        url: 'url',
      })).toBe(true)

      const reopened = openJournalStore(path, true)
      try {
        expect(reopened.storedReviewForHead(repository.github, 24, 'abc123')).toMatchObject({
          _tag: 'Current',
          run: {
            id: 'retained-review',
            gatePublication: { _tag: 'Published', publicationId: publication.id },
          },
        })
        expect(reopened.listReviewRuns(repository.github, 24)).toEqual([
          expect.objectContaining({ id: 'retained-review', startedAt: reviewRun.startedAt, completedAt: reviewRun.completedAt }),
        ])
        expect(reopened.claimNextAdversarialReviewTask('another-reviewer', '2026-08-13T02:03:00.000Z', 60_000)).toBeNull()
      }
      finally {
        reopened.close()
      }
    }
    finally {
      store.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('republishes an identical gate comment only when drift reconciliation asks for it', () => {
    const store = createStore()
    recordRetryingReview(store)
    const input = retainedGateInput(store)
    const staged = store.stageReviewGateStatus(input)
    if (staged._tag !== 'Staged')
      throw new Error('Expected staged retained gates.')
    const publication = store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
    expect(store.completeReviewStatus({
      commandId: publication.id,
      workerId: publication.workerId,
      fence: publication.fence,
      at: '2026-08-13T02:02:01.000Z',
      commentId: 42,
      url: 'url',
    })).toBe(true)

    // Fresh CI evidence changes the gates, never the comment body.
    const gates = {
      ...passedReviewGates(),
      ci: {
        _tag: 'Passed' as const,
        evidence: [
          {
            label: 'required-ci',
            sha256: 'd'.repeat(64),
          },
        ],
      },
    }
    expect(store.stageReviewGateStatus({ ...input, gates, at: '2026-08-13T02:03:00.000Z' })).toEqual({ _tag: 'Duplicate', commandId: publication.id })
    expect(store.claimNextTerminalReviewStatus('publisher', '2026-08-13T02:03:00.000Z', 60_000)).toBeNull()
    expect(store.listReviewGateRefreshes()).toEqual([
      expect.objectContaining({
        gates,
        gatePublication: { _tag: 'Published', publicationId: publication.id },
      }),
    ])

    expect(store.stageReviewGateStatus({
      ...input,
      gates,
      reconciliationId: 'Missing:42:2026-08-13T02:04:00.000Z',
      at: '2026-08-13T02:04:00.000Z',
    })).toEqual({ _tag: 'Staged', commandId: publication.id })
    expect(store.claimNextTerminalReviewStatus('publisher', '2026-08-13T02:04:00.000Z', 60_000)).toMatchObject({ id: publication.id })
  })

  it('rejects retained gate staging after explicit Cancel', () => {
    const store = createStore()
    const task = recordRetryingReview(store)
    expect(store.cancelTask({ taskId: task.id, at: '2026-08-13T01:05:00.000Z' })._tag).toBe('Cancelled')
    const input = retainedGateInput(store)
    expect(store.listReviewGateRefreshes()).toEqual([])
    expect(store.stageReviewGateStatus(input)._tag).toBe('Rejected')
    expect(store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)).toBeNull()
  })

  describe.each(['Pending', 'Running'] as const)('retained gate Publication while %s', (state) => {
    it.each([
      'head',
      'target',
      'policy',
      'Dismissal',
      'writes',
      'Pause',
      'closed',
      'active Review',
      'newer Review',
    ] as const)('rejects authority lost through %s', (change) => {
      const store = openJournalStore(':memory:', true)
      stores.push(store)
      recordRetryingReview(store)
      const input = retainedGateInput(store)
      const staged = store.stageReviewGateStatus(input)
      if (staged._tag !== 'Staged')
        throw new Error('Expected staged retained gates.')
      const publication = state === 'Running'
        ? store.claimNextTerminalReviewStatus('publisher', input.at, 60_000)!
        : null
      if (state === 'Running')
        expect(publication).not.toBeNull()
      const at = '2026-08-13T02:02:01.000Z'
      switch (change) {
        case 'head':
          baseMoved(store, at, { headSha: 'new-head', baseSha: 'base789' })
          break
        case 'target':
          baseMoved(store, at, { baseRef: 'another-target', baseSha: 'base789' })
          break
        case 'closed':
          baseMoved(store, at, { state: 'closed', baseSha: 'base789' })
          break
        case 'policy':
          store.syncRepositories([
            repositoryMapping({
              writablePullRequestHeadPrefixes: ['different/'],
            }),
          ], at)
          break
        case 'Dismissal':
          store.dismissItem({ repository: input.repository, itemNumber: 24, at })
          break
        case 'writes':
          store.setRepositoryWritesEnabled(input.repository, false)
          break
        case 'Pause':
          store.setRepositoryPaused(input.repository, true)
          break
        case 'active Review':
          store.requestReviewRerun({
            repository: input.repository,
            pullRequestNumber: 24,
            revisionId: input.revisionId,
            requestId: 'rerun',
            source: 'dashboard',
            requestedBy: 'harlan-zw',
            at,
          })
          expect(store.claimNextAdversarialReviewTask('new-reviewer', at, 60_000)).not.toBeNull()
          break
        case 'newer Review':
          expect(store.recordReviewRun({
            ...reviewRun,
            id: 'newer-review',
            revisionId: input.revisionId,
            completedAt: at,
            gates: passedReviewGates(),
            confidence: 97,
            findings: [],
          })._tag).toBe('Inserted')
          break
      }
      if (publication === null) {
        expect(store.claimReviewStatus(staged.commandId, 'publisher', at, 60_000)).toBeNull()
        expect(store.claimNextTerminalReviewStatus('publisher', at, 60_000)).toBeNull()
      }
      else {
        expect(store.completeReviewStatus({
          commandId: publication.id,
          workerId: publication.workerId,
          fence: publication.fence,
          at,
          commentId: 42,
          url: 'url',
        })).toBe(false)
        expect(store.claimNextTerminalReviewStatus('replacement-publisher', '2026-08-13T02:03:00.000Z', 60_000)).toBeNull()
        expect(store.completeReviewStatus({
          commandId: publication.id,
          workerId: publication.workerId,
          fence: publication.fence,
          at: '2026-08-13T02:03:01.000Z',
          commentId: 42,
          url: 'url',
        })).toBe(false)
      }
      expect(store.listReviewRuns(input.repository, 24).find(run => run.id === input.reviewRunId)?.gatePublication).toEqual({ _tag: 'Unpublished' })
    })
  })

  it('refreshes retained Review evidence on the current base without changing its provenance', () => {
    const directory = mkdtempSync(join(tmpdir(), 'review-gate-delivery-'))
    const path = join(directory, 'journal.sqlite')
    const before = openJournalStore(path)
    const repository = repositoryMapping()
    before.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    before.recordObservation({
      externalId: 'original',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    const task = before.claimNextAdversarialReviewTask('worker', '2026-08-13T01:00:00.000Z', 60 * 60_000)!
    before.recordReviewRun({
      ...reviewRun,
      id: 'retained-review',
      revisionId: task.revisionId,
      gates: passedReviewGates(),
      confidence: 96,
      findings: [],
    })
    before.completeReviewTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:03:00.000Z',
      evidence: 'retained-review',
      resolution: { _tag: 'Reviewed', reviewRunId: 'retained-review' },
    })
    before.recordReviewPublication({
      id: 'original-publication',
      reviewRunId: 'retained-review',
      body: '### READY',
      at: '2026-08-13T01:04:00.000Z',
      result: { _tag: 'Published', githubCommentId: 42, url: 'url' },
    })
    const currentRevision = baseMoved(before, '2026-08-13T02:00:00.000Z')
    before.close()

    // Historical journals can retain the Review's original Revision after a later base observation.
    const legacy = new DatabaseSync(path)
    legacy.prepare('UPDATE review_runs SET revision_id = ? WHERE id = ?').run(task.revisionId, 'retained-review')
    legacy.exec('ALTER TABLE review_gate_projections DROP COLUMN command_id; PRAGMA user_version = 69;')
    legacy.close()
    const store = openJournalStore(path)
    try {
      expect(store.listReviewRuns(repository.github, 24)[0]?.gatePublication).toEqual({ _tag: 'Unpublished' })
      expect(store.listReviewGateRefreshes()).toEqual([
        expect.objectContaining({ reviewRunId: 'retained-review', revisionId: currentRevision, baseRef: 'main' }),
      ])
      const staged = store.stageReviewGateStatus({
        reviewRunId: 'retained-review',
        repository: repository.github,
        pullRequestNumber: 24,
        revisionId: currentRevision,
        expectedHeadSha: 'abc123',
        gates: passedReviewGates(),
        body: '### READY',
        desiredOutcome: 'READY',
        at: '2026-08-13T02:01:00.000Z',
      })
      expect(staged._tag).toBe('Staged')
      const publication = store.claimNextTerminalReviewStatus('publisher', '2026-08-13T02:01:00.000Z', 60_000)!
      expect(publication).not.toBeNull()
      expect(store.completeReviewStatus({
        commandId: publication.id,
        workerId: publication.workerId,
        fence: publication.fence,
        at: '2026-08-13T02:01:01.000Z',
        commentId: 42,
        url: 'url',
      })).toBe(true)
      expect(store.listReviewRuns(repository.github, 24)[0]).toMatchObject({
        revisionId: task.revisionId,
        startedAt: reviewRun.startedAt,
        completedAt: reviewRun.completedAt,
        gatePublication: { _tag: 'Published', publicationId: publication.id },
      })
      const reopened = openJournalStore(path)
      try {
        expect(reopened.listReviewRuns(repository.github, 24)[0]?.gatePublication).toEqual({ _tag: 'Published', publicationId: publication.id })
      }
      finally {
        reopened.close()
      }
    }
    finally {
      store.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps a running Review when only the base branch moves', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'running-review',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    const task = store.claimNextAdversarialReviewTask('reviewer-1', '2026-08-13T01:00:30.000Z', 60 * 60_000)
    if (task === null)
      throw new Error('Expected the queued Review Task.')

    baseMoved(store, '2026-08-13T01:00:45.000Z')

    expect(store.heartbeatWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:00:50.000Z',
      leaseMilliseconds: 60 * 60_000,
    })).toBe(true)
    expect(store.recordReviewRun({
      ...reviewRun,
      id: 'run-after-base-move',
      revisionId: task.revisionId,
      gates: passedReviewGates(),
      confidence: 91,
      findings: [],
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'run-after-base-move' })
    expect(store.stageReviewStatus({
      taskKind: 'adversarial_review',
      phase: 'terminal',
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:30.000Z',
      revisionId: task.revisionId,
      expectedHeadSha: 'abc123',
      body: '### 🤖 READY',
      desiredOutcome: 'READY',
      reviewRunId: 'run-after-base-move',
    })._tag).toBe('Staged')
    expect(store.completeReviewTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:03:00.000Z',
      evidence: 'run-after-base-move',
      resolution: { _tag: 'Reviewed', reviewRunId: 'run-after-base-move' },
    })).toBe(true)

    const snapshot = store.getDashboardSnapshot('2026-08-13T01:03:30.000Z')
    expect(snapshot.tasks.filter(item => item.kind === 'adversarial_review').map(item => item.state._tag)).toEqual(['Completed'])
    expect(snapshot.queue).toEqual([])
  })

  it('keeps a READY verdict refreshing after the base branch moves', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'ready-review',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    const task = store.claimNextAdversarialReviewTask('reviewer-1', '2026-08-13T01:00:30.000Z', 60 * 60_000)
    if (task === null)
      throw new Error('Expected the queued Review Task.')
    store.recordReviewRun({
      ...reviewRun,
      id: 'ready-run',
      revisionId: observed.revisionId,
      gates: passedReviewGates(),
      confidence: 91,
      findings: [],
    })
    store.completeReviewTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:30.000Z',
      evidence: 'ready-run',
      resolution: { _tag: 'Reviewed', reviewRunId: 'ready-run' },
    })
    store.recordReviewPublication({
      id: 'ready-publication',
      reviewRunId: 'ready-run',
      body: '### 🤖 READY',
      at: '2026-08-13T01:03:00.000Z',
      result: { _tag: 'Published', githubCommentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' },
    })
    expect(store.listReviewGateRefreshes()).toHaveLength(1)

    const movedRevisionId = baseMoved(store, '2026-08-13T02:00:00.000Z')

    expect(store.listReviewGateRefreshes()).toEqual([
      expect.objectContaining({
        reviewRunId: 'ready-run',
        revisionId: movedRevisionId,
        headSha: 'abc123',
        commentId: 42,
      }),
    ])
    const snapshot = store.getDashboardSnapshot('2026-08-13T02:00:30.000Z')
    expect(snapshot.tasks.filter(item => item.kind === 'adversarial_review').map(item => item.state._tag)).toEqual(['Completed'])
    expect(snapshot.queue).toEqual([])
  })

  it('keeps a Repair and its findings after the base branch moves', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'blocked-review',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    const review = store.claimNextAdversarialReviewTask('reviewer-1', '2026-08-13T01:00:30.000Z', 60 * 60_000)
    if (review === null)
      throw new Error('Expected the queued Review Task.')
    const gates = passedReviewGates()
    gates.review = { _tag: 'Failed', reason: 'Unsafe input reached a command boundary.', evidence: [] }
    store.recordReviewRun({
      ...reviewRun,
      id: 'blocked-run',
      revisionId: observed.revisionId,
      gates,
      findings: [
        { _tag: 'Open', summary: 'Unsafe command input.', nextAction: 'Apply the guarded fix.' },
      ],
    })
    const queued = store.queueReviewFixTaskForReview({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-13T01:03:00.000Z',
    })
    if (queued._tag !== 'Queued')
      throw new Error(`Expected the Repair Task, not ${queued._tag}.`)
    const repair = store.claimNextReviewFixTask('repair-1', '2026-08-13T01:03:30.000Z', 60 * 60_000)
    if (repair === null)
      throw new Error('Expected the queued Repair Task.')

    baseMoved(store, '2026-08-13T01:04:00.000Z')

    expect(store.getReviewFixFindings('harlan-zw/example', 24, repair.revisionId)).toEqual([
      { _tag: 'Open', summary: 'Unsafe command input.', nextAction: 'Apply the guarded fix.' },
    ])
    const snapshot = store.getDashboardSnapshot('2026-08-13T01:04:30.000Z')
    expect(snapshot.tasks.find(item => item.id === repair.id)?.state._tag).toBe('Running')
  })

  it('leaves one Review Task when mergeability flaps after the base branch moves', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'flapping-review',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    const task = store.claimNextAdversarialReviewTask('reviewer-1', '2026-08-13T01:00:30.000Z', 60 * 60_000)
    if (task === null)
      throw new Error('Expected the queued Review Task.')
    store.recordReviewRun({
      ...reviewRun,
      id: 'flapping-run',
      revisionId: observed.revisionId,
      gates: passedReviewGates(),
      confidence: 91,
      findings: [],
    })
    store.completeReviewTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:30.000Z',
      evidence: 'flapping-run',
      resolution: { _tag: 'Reviewed', reviewRunId: 'flapping-run' },
    })

    baseMoved(store, '2026-08-13T02:00:00.000Z')
    baseMoved(store, '2026-08-13T02:01:00.000Z', { mergeState: 'unknown' })
    baseMoved(store, '2026-08-13T02:02:00.000Z')

    const snapshot = store.getDashboardSnapshot('2026-08-13T02:03:00.000Z')
    expect(snapshot.tasks.filter(item => item.kind === 'adversarial_review').map(item => item.state._tag)).toEqual(['Completed'])
    expect(snapshot.queue).toEqual([])
  })
})
