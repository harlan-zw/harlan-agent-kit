import type { PullRequestReviewSnapshot } from '../src/github-agent-source.ts'
import type { ReviewWorkerOptions } from '../src/item-agent.ts'
import type { RepairRoundPlan } from '../src/repair-rounds.ts'
import type { ClaimedAdversarialReviewTask, GitHubPullRequestItem, RecordReviewRunInput, ReviewFixQueueResult, ReviewRun } from '../src/types.ts'
import type { ProviderCapture } from './fixtures.ts'
import { describe, expect, it } from 'vitest'
import { CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { createAutoMergeController } from '../src/auto-merge-controller.ts'
import { createReviewWorker, REVIEW_CONVERSATION_CHARACTER_BUDGET, reviewConversationContext, reviewFindingFingerprint } from '../src/item-agent.ts'
import { err, ok } from '../src/result.ts'
import { refreshReviewGates } from '../src/review-gate-sweep.ts'
import { createReviewStatusController } from '../src/review-status-controller.ts'
import { openJournalStore } from '../src/store.ts'
import { agentRuntime, agentTurnLedger, changedLinesSource, pullRequestItem, repositoryMapping, stubProvider, turnEvents } from './fixtures.ts'

const soundPremise = { verdict: 'sound' as const, reason: 'The change can be repaired without replacing its intent.' }

function materialFinding() {
  return {
    identity: 'unsafe-parser-boundary',
    impact: 90,
    path: 'src/parser.ts',
    line: 42,
    proof: 'Malformed input reaches the unsafe parser branch.',
    regressionTest: 'Pass malformed input and assert a tagged rejection.',
    summary: 'Malformed input crosses the parser boundary.',
    nextAction: 'Parse input before use.',
  }
}

function reviewSnapshot(pullRequest: GitHubPullRequestItem, comments: string[] = []): PullRequestReviewSnapshot {
  const check = {
    id: 1,
    failure: { _tag: 'NotAsked' as const },
    source: { _tag: 'CheckRun' as const, appId: 15368 },
    name: 'test',
    status: 'completed',
    conclusion: 'success',
  }
  return {
    baseChecks: {
      _tag: 'Available' as const,
      checks: [check],
    },
    body: 'Fixes the bug.',
    checks: {
      _tag: 'Available' as const,
      checks: [check],
    },
    comments,
    priorAutomatedReview: { _tag: 'None' as const },
    pullRequest,
    findingDiscussions: [],
    requiredChecks: { _tag: 'None' as const },
    reviews: [],
  }
}

function reviewTask(pullRequest: GitHubPullRequestItem): ClaimedAdversarialReviewTask {
  return {
    id: 'review-task',
    kind: 'adversarial_review',
    repository: 'harlan-zw/example',
    pullRequestNumber: 24,
    revisionId: 'revision-1',
    state: {
      _tag: 'Running',
      workerId: 'worker-1',
      fence: 1,
      leaseExpiresAt: '2026-08-13T02:00:00.000Z',
    },
    updatedAt: '2026-08-13T01:00:00.000Z',
    repositoryMapping: repositoryMapping(),
    pullRequest,
    rerun: { _tag: 'NotRequested' },
  }
}

interface Harness {
  attempts: RecordReviewRunInput[]
  comments: string[]
  progressFailures: string[]
  progressSuccesses: number
  provider: ProviderCapture
  queued: number
  options: ReviewWorkerOptions
}

/** One review worker whose only moving parts are the ones a test names. */
function harness(input: {
  pullRequest: GitHubPullRequestItem
  response: unknown
  snapshots?: Array<ReturnType<typeof reviewSnapshot>>
  publish?: () => ReturnType<ReviewWorkerOptions['status']['publish']>
  preflightRepair?: ReviewWorkerOptions['preflightRepair']
  queueRepair?: () => ReviewFixQueueResult
  repairRounds?: RepairRoundPlan
  reviewRuns?: ReviewRun[]
  verifyReview?: () => ReturnType<ReviewWorkerOptions['workspaces']['verifyReview']>
}): Harness {
  const attempts: RecordReviewRunInput[] = []
  const comments: string[] = []
  const progressFailures: string[] = []
  let progressSuccesses = 0
  const provider: ProviderCapture = { requests: [] }
  const repairs = { queued: 0 }
  const snapshots = input.snapshots ?? [
    reviewSnapshot(input.pullRequest),
  ]
  let read = 0

  const options: ReviewWorkerOptions = {
    runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents(
      typeof input.response === 'object' && input.response !== null
        ? {
            premise: soundPremise,
            checked: 'the changed files',
            notChecked: null,
            ...input.response,
          }
        : input.response,
    ), provider)),
    github: {
      consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label mutation.')),
      editReviewStatus: () => Promise.reject(new Error('Unexpected comment edit.')),
      upsertReviewCheckRun: () => Promise.reject(new Error('Unexpected Review check run write.')),
      ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label mutation.')),
      clearAgentLabels: () => Promise.reject(new Error('Unexpected label clear.')),
      clearRunningLabel: () => Promise.reject(new Error('Unexpected Running label clear.')),
      listRunningLabelledItems: () => Promise.reject(new Error('Unexpected Running label read.')),
      stampAgentLabel: () => Promise.resolve(ok(undefined)),
      findOpenPullRequestForBranch: () => Promise.reject(new Error('Unexpected pull request lookup.')),
      getFailedJobContext: () => Promise.reject(new Error('Unexpected job log read.')),
      getIssueTriageSnapshot: () => Promise.reject(new Error('Unexpected issue request.')),
      getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Missing' })),
      listPullRequestFiles: () => Promise.resolve(ok([])),
      getPullRequestReviewSnapshot: () => {
        const snapshot = snapshots[Math.min(read, snapshots.length - 1)]!
        read += 1
        return Promise.resolve(ok(snapshot))
      },
      upsertIssueTriageComment: () => Promise.reject(new Error('Review must not post issue triage.')),
      upsertReviewStatus: () => Promise.reject(new Error('The Worker must use the status controller.')),
    },
    now: () => new Date('2026-08-13T01:00:00.000Z'),
    onProgressPublishFailure: (_task, reason) => progressFailures.push(reason),
    onProgressPublishSuccess: () => {
      progressSuccesses += 1
    },
    preflightRepair: input.preflightRepair ?? (() => Promise.resolve(ok(undefined))),
    store: {
      recordExactPullRequestObservation: () => { throw new Error('Unexpected merge observation.') },
      queueReviewFixTaskForReview: input.queueRepair ?? (() => {
        repairs.queued += 1
        return {
          _tag: 'Queued',
          taskId: 'repair-task',
          rounds: { number: 1, limit: 3 },
        }
      }),
      getRepairedHeadFindings: () => [],
      repairRoundPlan: () => input.repairRounds ?? { _tag: 'Allowed', number: 1 },
      storedReviewForHead: (_repository, _pullRequestNumber, headSha) => {
        const run = (input.reviewRuns ?? []).find(candidate => candidate.headSha === headSha)
        return run === undefined
          ? { _tag: 'None' }
          : { _tag: 'Current', run }
      },
      getRevisionFiles: () => null,
      getWorkerSession: () => null,
      recordIncident: () => { throw new Error('Unexpected Incident.') },
      queueBaselineRepairForReview: () => { throw new Error('Unexpected Baseline repair.') },
      retireBaselineRepairForReview: () => 0,
      saveWorkerSession: () => undefined,
      ...agentTurnLedger,
      updateAgentProgress: () => true,
      priorReviewHistory: () => ({ _tag: 'FirstReview' as const }),
      repairSource: () => null,
      mergedWithFailingChecks: () => null,
      recordReviewRun: (attempt) => {
        attempts.push(attempt)
        return { _tag: 'Inserted', reviewRunId: attempt.id }
      },
      supersedeReviewRun: input => ({ _tag: 'Inserted', reviewRunId: input.id }),
      recordReviewPublication: publication => ({ _tag: 'Inserted', publicationId: publication.id }),
    },
    status: {
      publish: input.publish ?? ((_task, _phase, body) => {
        comments.push(body)
        return Promise.resolve(ok({ commentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' }))
      }),
    },
    triageStatus: {
      publish: () => Promise.reject(new Error('Review must not publish issue triage.')),
    },
    workspaces: {
      prepareIssue: () => Promise.reject(new Error('Unexpected issue workspace.')),
      prepareReview: () => Promise.resolve(ok({
        path: '/tmp/review-worktree',
        baseSha: input.pullRequest.baseSha,
        headSha: input.pullRequest.headSha,
      })),
      verifyReview: input.verifyReview ?? (() => Promise.resolve(ok(undefined))),
    },
  }
  return {
    attempts,
    comments,
    progressFailures,
    get progressSuccesses() {
      return progressSuccesses
    },
    provider,
    get queued() {
      return repairs.queued
    },
    options,
  }
}

describe('review resilience', () => {
  it('persists final gates and requires each READY projection to reach GitHub before merging', async () => {
    const store = openJournalStore(':memory:')
    const mapping = repositoryMapping()
    const pullRequest = pullRequestItem({ autoMerge: true, mergeState: 'clean' })
    const pending = reviewSnapshot(pullRequest)
    pending.checks = {
      _tag: 'Available',
      checks: [
        {
          id: 1,
          failure: { _tag: 'NotAsked' },
          source: { _tag: 'CheckRun', appId: 15368 },
          name: 'test',
          status: 'in_progress',
          conclusion: null,
        },
      ],
    }
    const ready = reviewSnapshot(pullRequest)
    const test = harness({
      pullRequest,
      response: { findings: [], confidence: 96 },
      snapshots: [pending, ready],
    })
    let at = '2026-08-13T01:00:00.000Z'
    const now = () => new Date(at)
    store.syncRepositories([mapping], at)
    store.recordObservation({
      externalId: 'review',
      observedAt: at,
      source: 'poll',
      subject: pullRequest,
    })
    const task = store.claimNextAdversarialReviewTask('worker', at, 60_000)!
    test.options.now = now
    test.options.store = store
    const controller = createReviewStatusController({
      github: {
        ...test.options.github,
        getPullRequestStatusIdentity: () => Promise.resolve(ok({
          state: pullRequest.state,
          headSha: pullRequest.headSha,
          ...(pullRequest.baseRef === undefined
            ? {}
            : { baseRef: pullRequest.baseRef }),
        })),
        readExistingReviewLabel: () => Promise.reject(new Error('Unexpected existing review.')),
      },
      store,
      now,
      workerId: 'publisher',
      leaseMilliseconds: 60_000,
    })
    test.options.status.stageTerminal = controller.stageTerminal!
    const signal = new AbortController().signal
    const merges: string[] = []
    const autoMerge = createAutoMergeController({
      changedLines: changedLinesSource(),
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      policy: { _tag: 'Enabled', minimumConfidence: 90, method: 'squash' },
      store,
      report: () => {},
      merger: {
        retargetMergedParent: () => Promise.resolve(ok(false)),
        merge: (input) => {
          merges.push(input.expectedHeadSha)
          return Promise.resolve(ok({ _tag: 'AutoMergeEnabled' }))
        },
      },
    })
    const publish = () => {
      const command = store.claimNextTerminalReviewStatus('publisher', at, 60_000)!
      expect(command).not.toBeNull()
      expect(store.completeReviewStatus({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at,
        commentId: 42,
        url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
      })).toBe(true)
    }
    try {
      const result = await createReviewWorker(test.options).run(task, signal)
      expect(result._tag).toBe('Ok')
      if (result._tag !== 'Ok')
        throw new Error(result.error)
      const run = store.listReviewRuns(mapping.github, pullRequest.number)[0]!
      expect(run.gates.ci._tag).toBe('Passed')
      expect(run.outcome).toEqual({ _tag: 'Ready', confidence: 96 })
      expect(store.completeReviewTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        evidence: result.value.evidence,
        resolution: result.value.resolution,
      })).toBe(true)
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual([])
      publish()
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123'])

      const refresh = async (live: typeof ready) => refreshReviewGates({
        store,
        now,
        repositories: [mapping],
        preflightRepair: () => Promise.resolve(ok(undefined)),
        github: {
          ...test.options.github,
          getPullRequestReviewSnapshot: () => Promise.resolve(ok(live)),
          editReviewStatus: () => Promise.resolve(ok({ _tag: 'Edited', commentId: 42, url: 'url' })),
        },
      }, signal)
      at = '2026-08-13T01:01:00.000Z'
      await refresh(pending)
      expect(store.listReviewRuns(mapping.github, pullRequest.number)[0]?.outcome._tag).toBe('Pending')
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123'])
      publish()
      at = '2026-08-13T01:02:00.000Z'
      await Promise.all([
        refresh(ready),
        refresh(ready),
      ])
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123'])
      publish()
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123', 'abc123'])
      at = '2026-08-13T01:03:00.000Z'
      store.recordReviewPublication({
        id: 'foreign-comment',
        reviewRunId: run.id,
        body: '### READY',
        at,
        result: { _tag: 'Failed', reason: 'The comment no longer belongs to this Review.' },
      })
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123', 'abc123'])
      store.syncRepositories([
        repositoryMapping({
          writablePullRequestAuthors: ['harlan-zw', 'other-maintainer'],
        }),
      ], at)
      await autoMerge.reconcile(mapping, pullRequest, signal)
      expect(merges).toEqual(['abc123', 'abc123'])
      expect(test.provider.requests).toHaveLength(1)
      expect(store.listReviewRuns(mapping.github, pullRequest.number)[0]).toMatchObject({
        id: run.id,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        usage: run.usage,
      })
    }
    finally {
      store.close()
    }
  })

  it('retries a failed terminal publication without another Agent turn', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const passed = { _tag: 'Passed' as const, evidence: [] }
    const test = harness({
      pullRequest,
      response: {},
      reviewRuns: [
        {
          id: 'stored-review',
          gatePublication: { _tag: 'Unpublished' },
          baseRef: 'main',
          repository: 'harlan-zw/example',
          pullRequestNumber: 24,
          revisionId: 'revision-1',
          headSha: 'abc123',
          provider: 'codex',
          sessionId: 'stored-session',
          model: 'gpt-5.6-sol',
          agentVersion: '0.0.0',
          skillDigest: 'a'.repeat(64),
          startedAt: '2026-08-13T00:40:00.000Z',
          completedAt: '2026-08-13T00:55:00.000Z',
          gates: { merge: passed, review: passed, ci: passed },
          outcome: { _tag: 'Ready', confidence: 91 },
          findings: [],
          usage: { _tag: 'Unavailable' },
          feedback: null,
          publications: [
            {
              id: 'failed-publication',
              reviewRunId: 'stored-review',
              body: '### 🤖 READY · 91/100',
              bodySha256: 'b'.repeat(64),
              at: '2026-08-13T00:56:00.000Z',
              result: { _tag: 'Failed', reason: 'GitHub timed out.' },
            },
          ],
        },
      ],
    })
    const task = reviewTask(pullRequest)
    task.state = { ...task.state, fence: 2 }

    const result = await createReviewWorker(test.options).run(task, new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.provider.requests).toEqual([])
    expect(test.attempts).toEqual([])
    expect(test.comments.at(-1)).toContain('🟢 **Ready** · `91/100`')
  })

  it('retries a failed post-Agent GitHub read without another Agent turn', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const reviewRuns: ReviewRun[] = []
    const test = harness({
      pullRequest,
      response: { findings: [], confidence: 91 },
      reviewRuns,
    })
    let reads = 0
    test.options.github.getPullRequestReviewSnapshot = () => {
      reads += 1
      return reads === 2
        ? Promise.resolve(err('GitHub temporarily refused the final snapshot.'))
        : Promise.resolve(ok(reviewSnapshot(pullRequest)))
    }

    const first = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(first).toEqual(err('GitHub temporarily refused the final snapshot.'))
    expect(test.provider.requests).toHaveLength(1)
    const attempt = test.attempts[0]
    if (attempt === undefined)
      throw new Error('Expected the durable Agent report.')
    const { confidence, ...stored } = attempt
    reviewRuns.push({
      ...stored,
      gatePublication: { _tag: 'Unpublished' },
      baseRef: pullRequest.baseRef ?? null,
      usage: attempt.usage ?? { _tag: 'Unavailable' },
      outcome: { _tag: 'Ready', confidence },
      feedback: null,
      publications: [],
    })
    const retry = reviewTask(pullRequest)
    retry.state = { ...retry.state, fence: 2 }

    const second = await createReviewWorker(test.options).run(retry, new AbortController().signal)

    expect(second._tag).toBe('Ok')
    expect(test.provider.requests).toHaveLength(1)
    expect(test.comments.at(-1)).toContain('🟢 **Ready** · `91/100`')
  })

  it('accepts the minimal Agent report and derives every Review gate', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 91,
      },
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.attempts[0]?.gates).toEqual({
      merge: expect.objectContaining({ _tag: 'Passed' }),
      review: expect.objectContaining({ _tag: 'Passed' }),
      ci: expect.objectContaining({ _tag: 'Passed' }),
    })
    expect(test.comments.at(-1)).toContain('🟢 **Ready** · `91/100`')
  })

  it('keeps the newest discussion inside one bounded Review context', () => {
    const oldComment = `old-comment-${'a'.repeat(8_000)}`
    const newComment = `new-comment-${'b'.repeat(8_000)}`
    const oldReview = `old-review-${'c'.repeat(8_000)}`
    const newReview = `new-review-${'d'.repeat(8_000)}`

    const context = reviewConversationContext({
      body: `body-${'b'.repeat(12_000)}`,
      comments: [
        oldComment,
        ...Array.from({ length: 10 }, (_, index) => `middle-comment-${index}-${'m'.repeat(4_000)}`),
        newComment,
      ],
      reviews: [
        oldReview,
        ...Array.from({ length: 10 }, (_, index) => `middle-review-${index}-${'n'.repeat(4_000)}`),
        newReview,
      ],
    })

    expect(context.comments.join('\n')).toContain('new-comment')
    expect(context.reviews.join('\n')).toContain('new-review')
    expect(context.comments.join('\n')).not.toContain('old-comment')
    expect(context.reviews.join('\n')).not.toContain('old-review')
    expect(context.body).toContain('[... content omitted ...]')
    expect([
      ...context.comments,
      ...context.reviews,
    ].join('\n')).toContain('[... content omitted ...]')
    expect([
      context.body,
      ...context.comments,
      ...context.reviews,
    ].reduce((total, value) => total + value.length, 0))
      .toBeLessThanOrEqual(REVIEW_CONVERSATION_CHARACTER_BUDGET)
    expect(context).toEqual(expect.objectContaining({ totalComments: 12, totalReviews: 12, truncated: true }))
  })

  it('dispatches only the compact disproof contract', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: { findings: [], confidence: 91 },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.provider.requests[0]?.prompt).toContain('The controller already applied the review workflow')
    expect(test.provider.requests[0]?.prompt).not.toContain('Apply the adversarial-review skill completely')
  })

  it('keeps distinct long finding identities distinct', () => {
    const shared = 'same-boundary-'.repeat(20)

    expect(reviewFindingFingerprint(`${shared}first`)).not.toBe(reviewFindingFingerprint(`${shared}second`))
  })

  it('does not truncate finding identity before repeat detection', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const shared = 'same-boundary-'.repeat(20)
    const first = materialFinding()
    const second = materialFinding()
    const test = harness({
      pullRequest,
      response: {
        findings: [
          { ...first, identity: `${shared}first` },
          { ...second, identity: `${shared}second` },
        ],
        confidence: 91,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    const fingerprints = test.attempts[0]?.findings.flatMap(finding => finding._tag === 'Open'
      ? [finding.details?.fingerprint]
      : [])
    expect(new Set(fingerprints).size).toBe(2)
  })

  it('keeps a finished review when a human comments while it runs', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 91,
      },
      snapshots: [
        reviewSnapshot(pullRequest, []),
        reviewSnapshot(pullRequest, ['A human commented while the agent worked.']),
      ],
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.attempts).toHaveLength(1)
    expect(test.attempts[0]?.usage).toEqual({ _tag: 'Unavailable' })
    expect(test.comments.at(-1)).toContain('🟢 **Ready** · `91/100`')
  })

  it('abandons a review when the head commit moves, because it describes another diff', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 91,
      },
      snapshots: [
        reviewSnapshot(pullRequest),
        reviewSnapshot({ ...pullRequest, headSha: 'def456' }),
      ],
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result).toEqual({ _tag: 'Err', error: 'The pull request changed before the review completed.' })
    expect(test.attempts).toHaveLength(1)
  })

  it('finishes a review whose progress comments GitHub refused', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 88,
      },
      publish: () => Promise.resolve(err('Resource not accessible by integration')),
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.attempts).toHaveLength(1)
    expect(test.progressFailures).toContain('Resource not accessible by integration')
    // The terminal comment still failed, which the Task reports, but the review
    // itself was completed and stored rather than thrown away at 10 percent.
    expect(result).toEqual({ _tag: 'Err', error: 'Resource not accessible by integration' })
  })

  it('reports a successful status retry after an earlier progress failure', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    let publications = 0
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 91,
      },
      publish: () => {
        publications += 1
        return Promise.resolve(publications === 1
          ? err('This operation was aborted')
          : ok({ commentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' }))
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.progressFailures).toEqual(['This operation was aborted'])
    expect(test.progressSuccesses).toBeGreaterThan(0)
  })

  it('does not report a progress failure caused by an intentional stop', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const controller = new AbortController()
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 91,
      },
      publish: () => {
        controller.abort()
        return Promise.resolve(err('This operation was aborted'))
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), controller.signal)

    expect(test.progressFailures).toEqual([])
  })

  it('rejects a Review Agent that changed the worktree', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: 84,
      },
      verifyReview: () => Promise.resolve(err('The Review Agent changed files. Review must stay read only.')),
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result).toEqual(err('The Review Agent changed files. Review must stay read only.'))
    expect(test.attempts).toHaveLength(0)
  })

  it('rejects a passing review that named no confidence', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [],
        confidence: null,
      },
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result).toEqual(err('The agent repeated a rejected result after one named correction. The agent returned an invalid adversarial review result: confidence must be an integer from 0 to 100.'))
    expect(test.attempts).toEqual([])
  })
  it('queues exact findings for a fresh Repair Agent', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.queued).toBe(1)
    expect(test.comments.at(-1)).toContain('🟠 **Blocked**')
    expect(test.comments.at(-1)).toContain('Malformed input crosses the parser boundary.')
  })

  it('keeps a stable finding identity when its code moves', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const first = harness({
      pullRequest,
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })
    const moved = harness({
      pullRequest,
      response: {
        findings: [
          {
            ...materialFinding(),
            path: 'src/new/parser.ts',
            line: 9,
          },
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(first.options).run(reviewTask(pullRequest), new AbortController().signal)
    await createReviewWorker(moved.options).run(reviewTask(pullRequest), new AbortController().signal)

    const firstFinding = first.attempts[0]?.findings[0]
    const movedFinding = moved.attempts[0]?.findings[0]
    expect(firstFinding?._tag === 'Open'
      ? firstFinding.details?.fingerprint
      : undefined)
      .toBe(movedFinding?._tag === 'Open'
        ? movedFinding.details?.fingerprint
        : undefined)
  })

  it.each([
    { initial: 'in_progress', final: 'completed', repairs: 1 },
    { initial: 'completed', final: 'in_progress', repairs: 0 },
  ])('uses final base CI for Repair when it changes from $initial to $final', async ({ initial, final, repairs }) => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const snapshots = [initial, final].map((status) => {
      const snapshot = reviewSnapshot(pullRequest)
      if (snapshot.baseChecks._tag === 'Available') {
        snapshot.baseChecks.checks = snapshot.baseChecks.checks.map(check => ({
          ...check,
          status,
          conclusion: status === 'completed'
            ? 'success'
            : null,
        }))
      }
      return snapshot
    })
    const test = harness({
      pullRequest,
      snapshots,
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.queued).toBe(repairs)
    expect(test.comments.at(-1)).toContain(repairs === 1
      ? 'Repair round 1 of 3 starts.'
      : 'The base branch must pass CI before Repair starts.')
  })

  it('queues Repair when the base branch has no CI', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const snapshot = reviewSnapshot(pullRequest)
    snapshot.baseChecks = { _tag: 'Available', checks: [] }
    const test = harness({
      pullRequest,
      snapshots: [snapshot],
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.queued).toBe(1)
  })

  it('does not queue Repair when base CI could not be read', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const snapshot = reviewSnapshot(pullRequest)
    snapshot.baseChecks = { _tag: 'Unavailable', reason: 'GitHub checks timed out.' }
    const test = harness({
      pullRequest,
      snapshots: [snapshot],
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.queued).toBe(0)
    expect(test.comments.at(-1)).toContain('The base branch must pass CI before Repair starts.')
  })

  it('names every spent Repair round instead of the unreadable base CI', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const snapshot = reviewSnapshot(pullRequest)
    snapshot.baseChecks = { _tag: 'Unavailable', reason: 'GitHub checks timed out.' }
    const reason = 'Repair used 3 of 3 rounds and the finding remains. Round 1 (`1111111`): a. Round 2 (`2222222`): b. Round 3 (`3333333`): c. A person decides the next step.'
    const test = harness({
      pullRequest,
      snapshots: [snapshot],
      repairRounds: { _tag: 'Exhausted', reason },
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.queued).toBe(0)
    expect(test.comments.at(-1)).toContain(reason)
    expect(test.comments.at(-1)).not.toContain('The base branch must pass CI before Repair starts.')
  })

  it('does not queue Repair when GitHub refuses write access', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const reason = 'The GitHub App needs Contents write permission.'
    const test = harness({
      pullRequest,
      preflightRepair: () => Promise.resolve(err(reason)),
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
    })

    await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(test.queued).toBe(0)
    expect(test.comments.at(-1)).toContain(reason)
  })

  it('hands every material finding to Repair without a count cap', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const findings = Array.from({ length: 6 }, (_, index) => ({
      ...materialFinding(),
      identity: `material-finding-${index + 1}`,
      line: index + 1,
      summary: `Material finding ${index + 1}.`,
    }))
    const test = harness({
      pullRequest,
      response: {
        findings,
        confidence: 90,
      },
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.attempts[0]?.findings).toHaveLength(6)
    expect(test.queued).toBe(1)
  })

  it('publishes Action required when the controller refuses Repair', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const refusal = 'The controller cannot write this pull request branch.'
    const test = harness({
      pullRequest,
      response: {
        findings: [
          materialFinding(),
        ],
        confidence: 90,
      },
      queueRepair: () => ({ _tag: 'ActionRequired', reason: refusal }),
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.queued).toBe(0)
    expect(test.comments.at(-1)).toContain(refusal)
  })

  it('recommends Dismissal instead of repairing a wrong premise', async () => {
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    const test = harness({
      pullRequest,
      response: {
        checked: 'the changed files',
        notChecked: null,
        premise: { verdict: 'wrong', reason: 'Safe repair would restore the architecture this pull request removes.' },
        findings: [
          {
            ...materialFinding(),
            regressionTest: null,
          },
        ],
        confidence: 90,
      },
    })

    const result = await createReviewWorker(test.options).run(reviewTask(pullRequest), new AbortController().signal)

    expect(result._tag).toBe('Ok')
    expect(test.queued).toBe(0)
    expect(test.comments.at(-1)).toContain('Dismissal recommended')
  })
})
