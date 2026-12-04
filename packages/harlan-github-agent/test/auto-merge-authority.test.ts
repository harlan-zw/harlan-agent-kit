import type { Octokit } from 'octokit'
import type { AutoMergeControllerOptions, AutoMergeEvent } from '../src/auto-merge-controller.ts'
import type { ChangedLines } from '../src/finding-scope.ts'
import type { Result } from '../src/result.ts'
import type { GitHubPullRequestItem, RepositoryMapping, ReviewGates } from '../src/types.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { createGitHubPullRequestMerger } from '../src/github.ts'
import { createAutoMergeController, openJournalStore } from '../src/index.ts'
import { adaptOctorunReportToReviewResponse } from '../src/octorun-review-bridge.ts'
import { err, ok } from '../src/result.ts'
import { comparedFile, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: ReturnType<typeof openJournalStore>[] = []
afterEach(() => stores.splice(0).forEach(store => store.close()))
const started = '2026-08-13T01:00:00.000Z'
const changed = '2026-08-13T01:01:00.000Z'
const gates: ReviewGates = {
  merge: { _tag: 'Passed', evidence: [] },
  review: { _tag: 'Passed', evidence: [] },
  ci: { _tag: 'Passed', evidence: [] },
}

/** What GitHub's comparison of two exact commits returns. */
type Comparison = (baseSha: string, headSha: string) => Result<ChangedLines, string>

const ordinaryComparison: Comparison = () => ok({ files: [comparedFile('src/index.ts')], complete: true })

function harness(boundary: 'enable' | 'fallback' | 'retarget', every = false, compare: Comparison = ordinaryComparison, confidence: { confidence?: number } = { confidence: 95 }) {
  const store = openJournalStore(':memory:', true)
  stores.push(store)
  const repository = repositoryMapping(every ? { autoMerge: { _tag: 'Every', minimumConfidence: 90 } } : {})
  const pullRequest = pullRequestItem({ autoMerge: !every, mergeState: 'clean', trustedPolicySha: 'base123', baseRef: boundary === 'retarget' ? 'fix/parent' : 'main' })
  store.syncRepositories([repository], started)
  store.setRepositoryWritesEnabled(repository.github, true)
  const observation = store.recordObservation({ externalId: 'initial', observedAt: started, source: 'poll', subject: pullRequest })
  if (observation._tag !== 'Inserted')
    throw new Error('Expected the pull request Revision.')
  const task = store.claimNextAdversarialReviewTask('reviewer', started, 60_000)!

  const recordReview = (id: string, at: string) => store.recordReviewRun({
    id,
    repository: repository.github,
    pullRequestNumber: pullRequest.number,
    revisionId: observation.revisionId,
    headSha: pullRequest.headSha,
    provider: 'codex',
    sessionId: 'session',
    model: 'gpt-5.6-sol',
    agentVersion: '0.0.0',
    skillDigest: 'd'.repeat(64),
    startedAt: started,
    completedAt: at,
    gates,
    ...confidence,
    findings: [],
  })
  expect(recordReview('review', started)._tag).toBe('Inserted')
  expect(store.completeReviewTask({ taskId: task.id, workerId: task.state.workerId, fence: task.state.fence, at: started, evidence: 'review', resolution: { _tag: 'Reviewed', reviewRunId: 'review' } })).toBe(true)

  const publish = (reviewRunId: string, at: string) => {
    const staged = store.stageReviewGateStatus({
      reviewRunId,
      repository: repository.github,
      pullRequestNumber: pullRequest.number,
      revisionId: observation.revisionId,
      expectedHeadSha: pullRequest.headSha,
      gates,
      body: `READY ${at}`,
      desiredOutcome: 'READY',
      at,
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimNextTerminalReviewStatus('publisher', at, 60_000)!
    expect(store.completeReviewStatus({ commandId: command.id, workerId: command.workerId, fence: command.fence, at, commentId: 42, url: pullRequest.url })).toBe(true)
  }
  publish('review', started)

  const mutations: string[] = []
  const events: AutoMergeEvent[] = []
  let duringRead = () => {}
  let finalRead = false
  let reads = 0
  let now = new Date(changed)
  let enableError: Error | undefined
  const comparisons: Array<[string, string]> = []
  const liveBase = { sha: pullRequest.baseSha, duringRead: () => {} }
  const current = {
    node_id: 'PR_node_1',
    state: 'open',
    draft: false,
    merged_at: null as string | null,
    user: { login: pullRequest.author },
    head: { sha: pullRequest.headSha, repo: { full_name: repository.github } },
    base: { ref: pullRequest.baseRef, sha: pullRequest.baseSha, repo: { full_name: repository.github } },
    labels: every ? [] : [{ name: 'harlan-agent-auto-merge' }],
  }
  const options: AutoMergeControllerOptions = {
    changedLines: async (_repository, baseSha, headSha) => {
      comparisons.push([baseSha, headSha])
      return compare(baseSha, headSha)
    },
    now: () => now,
    policy: { _tag: 'Enabled', minimumConfidence: 90, method: 'squash' },
    store,
    report: event => events.push(event),
    merger: createGitHubPullRequestMerger({
      tokens: { getToken: async () => ok({ token: 'token', expiresAt: '2126-01-01T00:00:00.000Z' }), invalidate: () => undefined },
      createClient: () => ({
        graphql: async () => {
          mutations.push('enable')
          if (enableError !== undefined)
            throw enableError
          if (boundary === 'fallback') {
            await Promise.resolve()
            if (!finalRead)
              duringRead()
            throw new Error('Pull request is in clean status')
          }
          return {}
        },
        rest: { repos: { getBranch: async () => {
          await Promise.resolve()
          liveBase.duringRead()
          return { data: { commit: { sha: liveBase.sha } } }
        } }, pulls: {
          get: async () => {
            reads++
            await Promise.resolve()
            if (boundary === 'enable' || (finalRead && reads === (boundary === 'fallback' ? 3 : 2)))
              duringRead()
            return { data: structuredClone(current) }
          },
          list: async () => {
            await Promise.resolve()
            if (!finalRead)
              duringRead()
            return { data: [{ merged_at: started, head: { sha: pullRequest.baseSha, repo: { full_name: repository.github } }, base: { ref: repository.defaultBranch } }] }
          },
          update: async () => {
            mutations.push('retarget')
            return { data: { base: { ref: repository.defaultBranch } } }
          },
          merge: async () => {
            mutations.push('merge')
            return { data: { merged: true, sha: 'merged' } }
          },
        } },
      }) as unknown as Octokit,
    }),
  }
  const observe = (overrides: Partial<GitHubPullRequestItem>) => store.recordObservation({ externalId: 'changed', observedAt: changed, source: 'poll', subject: { ...pullRequest, ...overrides } })
  const policy = (overrides: Partial<RepositoryMapping>) => store.syncRepositories([{ ...repository, ...overrides }], changed)
  const controller = createAutoMergeController(options)
  return {
    store,
    repository,
    pullRequest,
    options,
    current,
    liveBase,
    mutations,
    events,
    observe,
    policy,
    recordReview,
    publish,
    comparisons,
    setMergeError(error?: Error) {
      enableError = error
    },
    advanceTime(milliseconds: number) {
      now = new Date(now.getTime() + milliseconds)
    },
    run(change = () => {}, duringFinalRead = false) {
      duringRead = change
      finalRead = duringFinalRead
      return controller.reconcile(repository, pullRequest, new AbortController().signal)
    },
  }
}

type Harness = ReturnType<typeof harness>

it.each(['enable', 'fallback'] as const)('refuses %s when its label is removed during the branch lookup', async (boundary) => {
  const test = harness(boundary)
  let lookups = 0
  test.liveBase.duringRead = () => {
    lookups++
    if (lookups === (boundary === 'enable' ? 1 : 2))
      test.current.labels = []
  }
  await test.run()
  expect(test.mutations).toEqual(boundary === 'enable' ? [] : ['enable'])
})

it.each(['enable', 'fallback'] as const)('refuses %s when the live base moves before the next poll', async (boundary) => {
  const test = harness(boundary)
  test.liveBase.sha = 'base-with-new-octorun-check'
  await test.run()
  expect(test.mutations).toEqual([])
})

it('refuses direct merge when the live base moves after auto-merge enablement', async () => {
  const test = harness('fallback')
  await test.run(() => {
    test.liveBase.sha = 'base-with-new-octorun-check'
  }, true)
  expect(test.mutations).toEqual(['enable'])
})

it('holds a clean Octorun report without confidence below the 90/100 merge threshold', async () => {
  const adapted = adaptOctorunReportToReviewResponse({
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    scope: { _tag: 'Full', reason: 'initial' },
    coverage: 'complete',
    outcome: 'clean',
    findings: [],
    fingerprints: [],
    repeated: 0,
    rejected: 0,
    omittedFiles: 0,
    omittedFindings: 0,
    previousFingerprints: [],
    plan: { checksRun: [], skippedByGate: false, skipReason: null, shortCircuitedByDirection: false, mergeProofEligible: true },
  })
  const test = harness('enable', true, ordinaryComparison, adapted.confidence === undefined ? {} : { confidence: adapted.confidence })
  await test.run()
  expect(test.mutations).toEqual([])
  expect(test.store.listTrialAutoMergeHolds({ from: started, to: '2026-08-14T00:00:00.000Z' }).holds).toContainEqual(
    expect.objectContaining({ cause: 'NoConfidence' }),
  )
})

const revocations: Array<[string, (test: Harness) => void]> = [
  ['Pause', test => test.store.setRepositoryPaused(test.repository.github, true)],
  ['global Pause', test => test.store.pauseAgents(changed)],
  ['Dismissal', test => test.store.dismissItem({ repository: test.repository.github, itemNumber: test.pullRequest.number, at: changed })],
  ['writes disabled', test => test.store.setRepositoryWritesEnabled(test.repository.github, false)],
  ['Review disabled', test => test.policy({ pullRequestReview: false })],
  ['repository disabled', test => test.policy({ enabled: false })],
  ['ownership removed', test => test.policy({ ownership: 'maintained' })],
  ['author trust removed', test => test.policy({ writablePullRequestAuthors: ['someone-else'] })],
  ['default branch replaced', test => test.policy({ defaultBranch: 'next' })],
  ['Auto merge disabled', (test) => { test.options.policy = { _tag: 'Disabled' } }],
  ['head replaced', test => test.observe({ headSha: 'new-head' })],
  ['base replaced', test => test.observe({ baseRef: 'other-base' })],
  ['author replaced', test => test.observe({ author: 'outside' })],
  ['draft', test => test.observe({ draft: true })],
  ['closed', test => test.observe({ state: 'closed' })],
]
const reviewRevocations: Array<[string, (test: Harness) => void]> = [
  ['minimum confidence raised', (test) => { test.options.policy = { _tag: 'Enabled', minimumConfidence: 100, method: 'squash' } }],
  ['merge method replaced', (test) => { test.options.policy = { _tag: 'Enabled', minimumConfidence: 90, method: 'merge' } }],
  ['Review replaced', (test) => {
    expect(test.recordReview('replacement', changed)._tag).toBe('Inserted')
    test.publish('replacement', changed)
  }],
  ['Publication replaced', test => test.publish('review', changed)],
  ['Publication revoked', test => test.store.recordReviewPublication({ id: 'replacement', reviewRunId: 'review', at: changed, body: 'PENDING', result: { _tag: 'Published', githubCommentId: 42, url: test.pullRequest.url } })],
  ['mergeable state replaced', test => test.observe({ mergeState: 'conflicting' })],
  ['base commit moved', test => test.observe({ baseSha: 'base-moved' })],
]
const liveRevocations: Array<[string, (test: Harness) => void]> = [
  ['label removed', (test) => { test.current.labels = [] }],
  ['head replaced', (test) => { test.current.head.sha = 'new-head' }],
  ['base replaced', (test) => { test.current.base.ref = 'other-base' }],
  ['draft', (test) => { test.current.draft = true }],
  ['closed', (test) => { test.current.state = 'closed' }],
  ['merged', (test) => { test.current.merged_at = changed }],
  ['author replaced', (test) => { test.current.user.login = 'outside' }],
  ['head repository replaced', (test) => { test.current.head.repo.full_name = 'outside/fork' }],
  ['base repository replaced', (test) => { test.current.base.repo.full_name = 'outside/fork' }],
]

describe.each(['enable', 'fallback', 'retarget'] as const)('current Auto merge authority before %s', (boundary) => {
  it.each(liveRevocations)('refuses after GitHub reports %s during the final read', async (_name, revoke) => {
    const test = harness(boundary)
    await test.run(() => revoke(test))
    expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable'] : [])
  })

  it.each(boundary === 'retarget' ? revocations : [...revocations, ...reviewRevocations])('refuses after %s during the final read', async (_name, revoke) => {
    const test = harness(boundary)
    await test.run(() => revoke(test))
    expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable'] : [])
    expect(test.events).not.toContainEqual(expect.objectContaining({ _tag: boundary === 'retarget' ? 'Retargeted' : boundary === 'fallback' ? 'Merged' : 'AutoMergeEnabled' }))
  })

  if (boundary !== 'enable') {
    it.each(boundary === 'retarget' ? revocations : [...revocations, ...reviewRevocations])('refuses after %s during the final pull request GET', async (_name, revoke) => {
      const test = harness(boundary)
      await test.run(() => revoke(test), true)
      expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable'] : [])
    })
  }

  it('refuses when the current repository policy requires a missing label', async () => {
    const test = harness(boundary, true)
    await test.run(() => test.policy({ autoMerge: { _tag: 'Labelled', minimumConfidence: null } }))
    expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable'] : [])
  })

  if (boundary !== 'retarget') {
    it('uses the current repository minimum confidence', async () => {
      const test = harness(boundary, true)
      await test.run(() => test.policy({ autoMerge: { _tag: 'Every', minimumConfidence: 100 } }))
      expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable'] : [])
    })
  }

  it.each([false, true])('writes with current authority, every pull request: %s', async (every) => {
    const test = harness(boundary, every)
    await test.run()
    expect(test.mutations).toEqual(boundary === 'fallback' ? ['enable', 'merge'] : [boundary])
    expect(test.events).toEqual([expect.objectContaining({ _tag: boundary === 'retarget' ? 'Retargeted' : boundary === 'fallback' ? 'Merged' : 'AutoMergeEnabled' })])
  })
})

it('refuses to retarget when the parent branch advances during its merge lookup', async () => {
  const test = harness('retarget')
  await test.run(() => {
    test.current.base.sha = 'unmerged-parent'
  })
  expect(test.mutations).toEqual([])
})

it('backs off after GitHub disables Auto merge and recovers when the setting changes', async () => {
  const test = harness('enable')
  test.setMergeError(new Error('Request failed due to following response errors:\n - Auto merge is not allowed for this repository'))
  await test.run()
  await test.run()

  expect(test.mutations).toEqual(['enable'])
  expect(test.events).toEqual([expect.objectContaining({ _tag: 'Refused' })])
  expect(test.store.listTrialAutoMergeHolds({ from: started, to: '2026-08-14T00:00:00.000Z' }).holds).toEqual([
    expect.objectContaining({ headSha: test.pullRequest.headSha, cause: 'GitHubAutoMergeDisabled' }),
  ])

  test.setMergeError()
  test.advanceTime(60 * 60_000)
  await test.run()
  expect(test.mutations).toEqual(['enable', 'enable'])
  expect(test.events.at(-1)).toEqual(expect.objectContaining({ _tag: 'AutoMergeEnabled' }))
})

it('retries a temporary GitHub error at the next observation', async () => {
  const test = harness('enable')
  test.setMergeError(new Error('GitHub returned 502.'))
  await test.run()
  test.setMergeError()
  await test.run()

  expect(test.mutations).toEqual(['enable', 'enable'])
  expect(test.events.at(-1)).toEqual(expect.objectContaining({ _tag: 'AutoMergeEnabled' }))
})

it('reports a repository refusal once when merge requests are already in flight', async () => {
  const test = harness('enable')
  test.setMergeError(new Error('Auto merge is not allowed for this repository'))
  await Promise.all([test.run(), test.run()])

  expect(test.events).toEqual([expect.objectContaining({ _tag: 'Refused' })])
})

describe('comparing the changed files of the reviewed head', () => {
  const protectedComparison = (path: string): Comparison => () => ok({ files: [comparedFile('src/index.ts'), comparedFile(path)], complete: true })

  it('compares exactly the reviewed head with the observed base commit', async () => {
    const test = harness('enable')
    await test.run()
    expect(test.comparisons).toEqual([[test.pullRequest.baseSha, test.pullRequest.headSha]])
    expect(test.mutations).toEqual(['enable'])
  })

  it.each(['enable', 'fallback'] as const)('refuses a Protected path in the comparison before %s', async (boundary) => {
    const test = harness(boundary, false, protectedComparison('.github/workflows/ci.yml'))
    await test.run()
    expect(test.mutations).toEqual([])
    expect(test.events).toEqual([])
  })

  it('refuses a Protected path in a repository scoped to every pull request', async () => {
    const test = harness('fallback', true, protectedComparison('CODEOWNERS'))
    await test.run()
    expect(test.mutations).toEqual([])
  })

  it('refuses when GitHub cannot compare the commits', async () => {
    const test = harness('enable', false, () => err('GitHub returned 502.'))
    await test.run()
    expect(test.mutations).toEqual([])
  })

  it('refuses a comparison that GitHub may have cut', async () => {
    const test = harness('enable', false, () => ok({ files: [comparedFile('src/index.ts')], complete: false }))
    await test.run()
    expect(test.mutations).toEqual([])
  })

  it('compares one base and head once while it keeps reconciling', async () => {
    const test = harness('enable')
    const controller = createAutoMergeController(test.options)
    await controller.reconcile(test.repository, test.pullRequest, new AbortController().signal)
    await controller.reconcile(test.repository, test.pullRequest, new AbortController().signal)
    expect(test.mutations).toEqual(['enable', 'enable'])
    expect(test.comparisons).toHaveLength(1)
  })

  it.each(['enable', 'fallback'] as const)('requires a fresh Review after the base moves before %s', async (boundary) => {
    // A base that gains one of the head's own commits moves the merge base.
    // The same head can then revert a Protected path against the new base.
    const test = harness(boundary, false, baseSha => baseSha === 'base-moved'
      ? ok({ files: [comparedFile('.github/workflows/ci.yml')], complete: true })
      : ok({ files: [comparedFile('src/index.ts')], complete: true }))
    const controller = createAutoMergeController(test.options)
    await controller.reconcile(test.repository, test.pullRequest, new AbortController().signal)
    const handedOver = [...test.mutations]
    expect(handedOver).toEqual(boundary === 'fallback' ? ['enable', 'merge'] : ['enable'])
    test.observe({ baseSha: 'base-moved' })
    await controller.reconcile(test.repository, test.pullRequest, new AbortController().signal)
    expect(test.store.storedReviewForHead(test.repository.github, test.pullRequest.number, test.pullRequest.headSha)._tag).toBe('Stale')
    expect(test.comparisons).toEqual([[test.pullRequest.baseSha, test.pullRequest.headSha]])
    expect(test.mutations).toEqual(handedOver)
  })

  it('spends no comparison on a head without a published READY Review', async () => {
    const test = harness('enable')
    test.store.recordReviewPublication({ id: 'pending', reviewRunId: 'review', at: changed, body: 'PENDING', result: { _tag: 'Published', githubCommentId: 42, url: test.pullRequest.url } })
    await test.run()
    expect(test.mutations).toEqual([])
    expect(test.comparisons).toEqual([])
  })
})
