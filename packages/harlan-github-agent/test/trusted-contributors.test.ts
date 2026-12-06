import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApprovalController } from '../src/approval-controller.ts'
import { REVIEW_REPAIR_REFUSALS } from '../src/failure.ts'
import { repairPreflight } from '../src/item-agent.ts'
import { reconcileRepository } from '../src/reconcile.ts'
import { ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { parseTrustedContributorChange, parseTrustedContributorLogin } from '../src/trusted-contributors.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
})

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

describe('trusted contributor parsing', () => {
  it.each([
    ['tberk', 'tberk'],
    [' @tberk ', 'tberk'],
    ['alice-123', 'alice-123'],
    ['', undefined],
    ['@', undefined],
    ['bad--name', undefined],
    ['dependabot[bot]', undefined],
    ['my-bot-user', undefined],
    ['-leading', undefined],
  ])('parses login %j as %j', (input, expected) => {
    expect(parseTrustedContributorLogin(input)).toBe(expected)
  })

  it('parses set and remove changes and rejects malformed payloads', () => {
    expect(parseTrustedContributorChange({ action: 'set', login: '@tberk', enabled: true }))
      .toEqual({ action: 'set', login: 'tberk', enabled: true })
    expect(parseTrustedContributorChange({ action: 'set', login: 'tberk', enabled: false }))
      .toEqual({ action: 'set', login: 'tberk', enabled: false })
    expect(parseTrustedContributorChange({ action: 'remove', login: 'tberk' }))
      .toEqual({ action: 'remove', login: 'tberk' })
    expect(parseTrustedContributorChange({ action: 'set', login: 'tberk', enabled: 'yes' })).toBeUndefined()
    expect(parseTrustedContributorChange({ action: 'set', login: 'helper-bot', enabled: true })).toBeUndefined()
    expect(parseTrustedContributorChange({ action: 'grant', login: 'tberk' })).toBeUndefined()
  })
})

describe('trusted contributors across repositories', () => {
  it('reviews trusted contributor pull requests across owned and maintained repos in Auto, without authorizing Repair', () => {
    const store = createStore()
    const owned = repositoryMapping({ github: 'harlan-zw/nuxt-seo-utils', ownership: 'owned', checkout: '/tmp/nuxt-seo-utils' })
    const maintained = repositoryMapping({ github: 'nuxt/scripts', ownership: 'maintained', checkout: '/tmp/nuxt-scripts' })
    store.syncRepositories([owned, maintained], '2026-12-03T00:00:00.000Z')

    const ownedPr = pullRequestItem({
      repository: owned.github,
      number: 213,
      author: 'tberk',
      mergeState: 'clean',
      headRepository: 'tberk/nuxt-seo-utils',
      maintainerCanModify: true,
    })
    const maintainedPr = pullRequestItem({
      repository: maintained.github,
      number: 1005,
      author: 'tberk',
      mergeState: 'clean',
      headRepository: 'tberk/scripts',
      maintainerCanModify: true,
    })

    // Before trusting: both require manual approval.
    store.recordPollObservation({ observedAt: '2026-12-03T01:00:00.000Z', subject: ownedPr })
    store.recordPollObservation({ observedAt: '2026-12-03T01:00:00.000Z', subject: maintainedPr })
    expect(store.claimNextAdversarialReviewTask('reviewer-1', '2026-12-03T01:01:00.000Z', 10_000)).toBeNull()

    // Toggle trust ON across repositories.
    const updated = store.setTrustedContributor('tberk', true, '2026-12-03T01:02:00.000Z')
    expect(updated.contributors).toEqual([
      { login: 'tberk', enabled: true, updatedAt: '2026-12-03T01:02:00.000Z' },
    ])
    expect(updated.affectedRepositories).toEqual(['harlan-zw/nuxt-seo-utils', 'nuxt/scripts'])
    expect(store.isTrustedContributor('TBERK')).toBe(true)

    // Next observation queues adversarial Review on both repos without manual Approval.
    store.recordPollObservation({ observedAt: '2026-12-03T01:03:00.000Z', subject: ownedPr })
    store.recordPollObservation({ observedAt: '2026-12-03T01:03:00.000Z', subject: maintainedPr })

    const first = store.claimNextAdversarialReviewTask('reviewer-1', '2026-12-03T01:04:00.000Z', 10_000)
    const second = store.claimNextAdversarialReviewTask('reviewer-2', '2026-12-03T01:04:00.000Z', 10_000)
    expect([first?.repository, second?.repository].sort()).toEqual(['harlan-zw/nuxt-seo-utils', 'nuxt/scripts'])

    // Recording a BLOCKED review with open Repair findings must NOT authorize Repair without explicit Approval.
    const recorded = store.recordReviewRun({
      id: 'review-tberk-1',
      repository: first!.repository,
      pullRequestNumber: first!.pullRequestNumber,
      revisionId: first!.revisionId,
      headSha: first!.pullRequest.headSha,
      ...(first!.pullRequest.baseRef === undefined
        ? {}
        : { baseRef: first!.pullRequest.baseRef }),
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-6.2-sol',
      agentVersion: '0.0.0',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-12-03T01:04:00.000Z',
      completedAt: '2026-12-03T01:04:05.000Z',
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Failed', reason: 'One finding.', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      findings: [
        {
          _tag: 'Open',
          impact: 92,
          summary: 'Crashes on empty input.',
          nextAction: 'Handle empty input.',
        },
      ],
    })
    expect(recorded._tag).toBe('Inserted')

    const repair = store.queueReviewFixTaskForReview({
      taskId: first!.id,
      workerId: first!.state.workerId,
      fence: first!.state.fence,
      at: '2026-12-03T01:04:06.000Z',
    })
    expect(repair).toEqual({ _tag: 'ActionRequired', reason: REVIEW_REPAIR_REFUSALS.approval })
  })

  it('respects Manual Selection mode and supersedes queued unapproved reviews when toggled off', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-12-03T00:00:00.000Z')
    store.setTrustedContributor('tberk', true, '2026-12-03T00:01:00.000Z')
    const pr = pullRequestItem({ author: 'tberk', mergeState: 'clean' })

    // Manual mode still holds trusted contributors for explicit selection.
    store.setSelectionMode('manual')
    store.recordPollObservation({ observedAt: '2026-12-03T01:00:00.000Z', subject: pr })
    expect(store.claimNextAdversarialReviewTask('reviewer-1', '2026-12-03T01:01:00.000Z', 10_000)).toBeNull()

    // Switching back to Auto queues the review, then toggling trust OFF supersedes it.
    store.setSelectionMode('auto')
    store.recordPollObservation({ observedAt: '2026-12-03T01:02:00.000Z', subject: pr })
    const disabled = store.setTrustedContributor('tberk', false, '2026-12-03T01:03:00.000Z')
    expect(disabled.contributors).toEqual([
      { login: 'tberk', enabled: false, updatedAt: '2026-12-03T01:03:00.000Z' },
    ])
    expect(store.claimNextAdversarialReviewTask('reviewer-1', '2026-12-03T01:04:00.000Z', 10_000)).toBeNull()
    const snapshot = store.getDashboardSnapshot('2026-12-03T01:04:00.000Z')
    expect(snapshot.trustedContributors).toEqual([
      { login: 'tberk', enabled: false, updatedAt: '2026-12-03T01:03:00.000Z' },
    ])
    expect(snapshot.queue.map(entry => entry.state)).toEqual([
      { _tag: 'AwaitingApproval', kind: 'review' },
    ])
  })

  it('auto-triages trusted contributor issues while keeping Issue work gated on Approval', () => {
    const store = createStore()
    const repo = repositoryMapping({ issueWork: true })
    store.syncRepositories([repo], '2026-12-03T00:00:00.000Z')
    store.setTrustedContributor('tberk', true, '2026-12-03T00:01:00.000Z')

    const issue = issueItem({ number: 55, author: 'tberk' })
    const observed = store.recordPollObservation({ observedAt: '2026-12-03T01:00:00.000Z', subject: issue })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected issue observation.')

    // Issue triage starts without Approval.
    expect(store.isIssueApprovalPending(repo.github, 55, observed.revisionId)).toBe(false)
    expect(store.getDashboardSnapshot('2026-12-03T01:00:01.000Z').queue.map(entry => entry.state))
      .toEqual([
        { _tag: 'Queued', work: 'issue_triage' },
      ])

    const triage = store.claimNextIssueTriageTask('triage-1', '2026-12-03T01:01:00.000Z', 10_000)
    expect(triage).not.toBeNull()
    expect(store.completeWorkerTask({
      taskId: triage!.id,
      workerId: triage!.state.workerId,
      fence: triage!.state.fence,
      at: '2026-12-03T01:01:05.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT', summary: 'Clear bug.', nextAction: 'Fix it.' }),
    })).toBe(true)

    // READY_TO_IMPLEMENT still waits for explicit Approval before Issue work runs.
    expect(store.claimNextIssueWorkTask('work-1', '2026-12-03T01:03:00.000Z', 10_000)).toBeNull()
    expect(store.isIssueApprovalPending(repo.github, 55, observed.revisionId)).toBe(true)
    expect(store.getDashboardSnapshot('2026-12-03T01:03:00.000Z').queue.map(entry => entry.state))
      .toEqual([
        { _tag: 'AwaitingApproval', kind: 'issue_work' },
      ])

    const approved = store.approveIssue({
      repository: repo.github,
      issueNumber: 55,
      revisionId: observed.revisionId,
      at: '2026-12-03T01:04:00.000Z',
    })
    expect(approved._tag).toBe('Approved')
    expect(store.claimNextIssueWorkTask('work-1', '2026-12-03T01:05:00.000Z', 10_000)).not.toBeNull()
  })

  it('skips the outside-contributor approval comment and runs PR triage for trusted contributors', async () => {
    const store = createStore()
    const repo = repositoryMapping()
    store.syncRepositories([repo], '2026-12-03T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repo.github, true)
    store.setTrustedContributor('tberk', true, '2026-12-03T00:01:00.000Z')
    const pr = pullRequestItem({ author: 'tberk', mergeState: 'clean' })

    const upsertReviewStatus = vi.fn(async () => ok({ commentId: 1, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-1' }))
    const approvals = createApprovalController({
      github: {
        clearAgentLabels: vi.fn(async () => ok(undefined)),
        consumeApprovalLabel: vi.fn(async () => ok(undefined)),
        ensureApprovalLabel: vi.fn(async () => ok(undefined)),
        upsertReviewStatus,
      },
      now: () => new Date('2026-12-03T01:00:00.000Z'),
      store,
    })
    const verdict = vi.fn(async () => ({
      decision: { _tag: 'Required' as const, reason: 'rule: code path changed.', source: 'rule' as const },
      files: [
        {
          path: 'src/index.ts',
          status: 'modified' as const,
          additions: 4,
          deletions: 1,
          previousFilename: null,
        },
      ],
    }))

    const result = await reconcileRepository(repo, {
      approvals,
      pullRequestTriage: {
        verdict,
        settle: vi.fn(async () => ok(undefined)),
      },
      github: {
        listOpenItems: async () => ok([pr]),
        getIssue: async () => { throw new Error('Unused') },
        getPullRequest: async () => { throw new Error('Unused') },
      },
      store,
      now: () => new Date('2026-12-03T01:00:00.000Z'),
    })
    expect(result._tag).toBe('Ok')
    expect(verdict).toHaveBeenCalledTimes(1)
    expect(upsertReviewStatus).not.toHaveBeenCalled()
  })

  it('refuses Repair preflight when an outside contributor PR has no Repair approval', () => {
    const repo = repositoryMapping()
    const pr = pullRequestItem({
      author: 'tberk',
      mergeState: 'clean',
      headRepository: 'tberk/example',
      maintainerCanModify: true,
    })
    const preflight = repairPreflight(
      repo,
      {
        pullRequest: pr,
        body: '',
        baseChecks: { _tag: 'Available', checks: [] },
        checks: { _tag: 'Available', checks: [] },
        reviews: [],
        comments: [],
        priorAutomatedReview: { _tag: 'None' },
        findingDiscussions: [],
        requiredChecks: { _tag: 'None' },
      },
      ok(undefined),
      { _tag: 'Allowed', number: 1 },
      false,
    )
    expect(preflight).toEqual({ _tag: 'ActionRequired', reason: REVIEW_REPAIR_REFUSALS.approval })
  })
})
