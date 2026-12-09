import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApprovalController } from '../src/approval-controller.ts'
import { err, ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: ReturnType<typeof openJournalStore>[] = []
afterEach(() => stores.splice(0).forEach(store => store.close()))

it.each([
  {
    ownership: 'owned',
    approval: 'label',
    author: 'contributor',
    pullRequestReview: false,
  },
  {
    ownership: 'owned',
    approval: 'label',
    author: 'contributor',
    pullRequestReview: true,
  },
  {
    ownership: 'maintained',
    approval: 'label',
    author: 'contributor',
    pullRequestReview: false,
  },
  {
    ownership: 'owned',
    approval: 'direct',
    author: 'contributor',
    pullRequestReview: false,
  },
  {
    ownership: 'owned',
    approval: 'label',
    author: 'harlan-zw',
    pullRequestReview: false,
  },
] as const)('unblocks a fork conflict through $approval Approval for $author in an $ownership repository (pr_review=$pullRequestReview) without starting Review', async ({ ownership, approval, author, pullRequestReview }) => {
  const store = openJournalStore(':memory:')
  stores.push(store)
  const at = '2026-12-04T00:00:00.000Z'
  const mapping = repositoryMapping({ ownership, pullRequestReview })
  const subject = pullRequestItem({ author, headRepository: 'contributor/example' })
  store.syncRepositories([mapping], at)
  const observed = store.recordObservation({
    externalId: 'fork',
    source: 'poll',
    subject,
    observedAt: at,
  })
  if (observed._tag !== 'Inserted')
    throw new Error('Expected a recorded fork Revision.')
  const controller = createApprovalController({
    store,
    now: () => new Date(at),
    github: {
      consumeApprovalLabel: async () => ok(undefined),
      ensureApprovalLabel: async () => ok(undefined),
    },
  })
  expect(await controller.reconcile(mapping, subject, observed.revisionId, new AbortController().signal)).toEqual(ok(undefined))
  expect(store.claimNextConflictTask('worker', at, 60_000)).toBeNull()
  const approvedSubject = {
    ...subject,
    approvalLabels: ['review' as const],
  }
  store.recordObservation({
    externalId: 'label',
    source: 'poll',
    subject: approvedSubject,
    observedAt: at,
  })
  if (approval === 'label') {
    expect(await controller.reconcile(mapping, approvedSubject, observed.revisionId, new AbortController().signal)).toEqual(ok(undefined))
  }
  else {
    expect(store.approvePullRequest({
      repository: mapping.github,
      pullRequestNumber: subject.number,
      revisionId: observed.revisionId,
      kind: 'review',
      at,
    })).toMatchObject({ _tag: 'Approved' })
  }
  expect(store.hasPullRequestApproval(mapping.github, subject.number, observed.revisionId, 'review')).toBe(true)
  expect(store.claimNextConflictTask('worker', at, 60_000)?.revisionId).toBe(observed.revisionId)
  expect(store.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()

  for (const [index, change] of [
    { headSha: 'new-head' },
    { baseRef: 'other-target' },
  ].entries()) {
    const changedSubject = {
      ...approvedSubject,
      ...change,
    }
    const changed = store.recordObservation({
      externalId: `changed:${index}`,
      source: 'poll',
      subject: changedSubject,
      observedAt: at,
    })
    if (changed._tag !== 'Inserted')
      throw new Error('Expected a changed fork Revision.')
    expect(await controller.reconcile(mapping, changedSubject, changed.revisionId, new AbortController().signal)).toEqual(ok(undefined))
    expect(store.hasPullRequestApproval(mapping.github, subject.number, changed.revisionId, 'review')).toBe(false)
    expect(store.claimNextConflictTask('worker', at, 60_000)).toBeNull()
    expect(store.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()
  }

  const reapplied = { ...approvedSubject, baseRef: 'other-target' }
  store.recordObservation({
    externalId: 'removed',
    source: 'poll',
    subject: { ...reapplied, approvalLabels: [] },
    observedAt: at,
  })
  const fresh = store.recordObservation({
    externalId: 'reapplied',
    source: 'poll',
    subject: reapplied,
    observedAt: at,
  })
  if (fresh._tag !== 'Inserted' && fresh._tag !== 'Duplicate')
    throw new Error('Expected a recorded fork Revision.')
  expect(await controller.reconcile(mapping, reapplied, fresh.revisionId, new AbortController().signal)).toEqual(ok(undefined))
  expect(store.hasPullRequestApproval(mapping.github, subject.number, fresh.revisionId, 'review')).toBe(true)
  expect(store.claimNextConflictTask('worker', at, 60_000)?.revisionId).toBe(fresh.revisionId)
  expect(store.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()
})

it('preserves a conflict label binding across restart before reconciliation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'conflict-label-'))
  const path = join(directory, 'journal.sqlite')
  const at = '2026-12-04T00:00:00.000Z'
  const mapping = repositoryMapping({ pullRequestReview: false })
  const subject = pullRequestItem({
    author: 'contributor',
    headRepository: 'contributor/example',
    approvalLabels: ['review'],
  })
  let store = openJournalStore(path)
  try {
    store.syncRepositories([mapping], at)
    store.recordPollObservation({ subject, observedAt: at })
    store.close()
    store = openJournalStore(path)
    const changed = store.recordPollObservation({
      subject: { ...subject, headSha: 'later-head' },
      observedAt: at,
    })
    if (changed._tag !== 'Inserted')
      throw new Error('Expected a changed fork Revision.')
    const request = {
      repository: mapping.github,
      pullRequestNumber: subject.number,
      revisionId: changed.revisionId,
      kind: 'review' as const,
      at,
    }
    expect(store.approvePullRequest({ ...request, source: 'label' })).toMatchObject({ _tag: 'Rejected' })
    expect(store.hasPullRequestApproval(mapping.github, subject.number, changed.revisionId, 'review')).toBe(false)
    expect(store.claimNextConflictTask('worker', at, 60_000)).toBeNull()
    expect(store.approvePullRequest({ ...request, source: 'direct' })).toMatchObject({ _tag: 'Approved' })
    expect(store.claimNextConflictTask('worker', at, 60_000)?.revisionId).toBe(changed.revisionId)
    expect(store.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()
  }
  finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([
  {
    mapping: { conflictResolution: false },
    subject: {},
  },
  {
    mapping: { enabled: false },
    subject: {},
  },
  {
    mapping: { ownership: 'external' as const },
    subject: {},
  },
  {
    mapping: {},
    subject: { maintainerCanModify: false },
  },
  {
    mapping: {},
    subject: { draft: true },
  },
  {
    mapping: {},
    subject: { mergeState: 'clean' as const },
  },
  {
    mapping: {},
    subject: { headRef: 'main' },
  },
  {
    mapping: {},
    subject: { headRef: 'unwritable/branch' },
  },
  {
    mapping: {},
    subject: { headRepository: 'harlan-zw/example' },
  },
])('rejects conflict-only Approval outside the eligible fork boundary: %j', ({ mapping: policy, subject: changes }) => {
  const store = openJournalStore(':memory:')
  stores.push(store)
  const at = '2026-12-04T00:00:00.000Z'
  const mapping = repositoryMapping({ pullRequestReview: false, ...policy })
  const subject = pullRequestItem({ author: 'contributor', headRepository: 'contributor/example', ...changes })
  store.syncRepositories([
    { ...mapping, enabled: true },
  ], at)
  const observed = store.recordObservation({
    externalId: 'ineligible',
    source: 'poll',
    subject,
    observedAt: at,
  })
  if (observed._tag !== 'Inserted')
    throw new Error('Expected a recorded Revision.')
  store.syncRepositories([mapping], at)
  expect(store.approvePullRequest({
    repository: mapping.github,
    pullRequestNumber: subject.number,
    revisionId: observed.revisionId,
    kind: 'review',
    at,
  })).toEqual({
    _tag: 'Rejected',
    reason: { _tag: 'ApprovalNotRequired' },
  })
  expect(store.claimNextConflictTask('worker', at, 60_000)).toBeNull()
  expect(store.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()
})

describe('approval controller', () => {
  it('ignores non-conflicting pull requests now that local PR review is retired', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        approveIssue: () => { throw new Error('Unexpected issue Approval.') },
        isIssueApprovalPending: () => false,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => {
          calls.push('approve')
          return {
            _tag: 'Rejected',
            reason: { _tag: 'ApprovalNotRequired' },
          }
        },
      },
    })

    const pr = pullRequestItem({
      author: 'contributor',
      mergeState: 'clean',
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping({ pullRequestReview: true }), pr, 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual([])
  })

  it('ignores outside issues that are not awaiting Approval', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => false,
        approveIssue: () => { throw new Error('Unexpected Approval.') },
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    const issue = issueItem({
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), issue, 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual([])
  })

  it('makes the shared Approval label available before outside issue triage', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => true,
        approveIssue: () => { throw new Error('Unexpected Approval.') },
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), issueItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['ensure'])
  })

  it('consumes the shared label before approving the exact outside issue state', async () => {
    const calls: string[] = []
    let consumedItemKind: unknown
    const revisionId = 'a'.repeat(64)
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: (...args: unknown[]) => {
          consumedItemKind = args[1]
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => true,
        approveIssue(input) {
          calls.push('approve')
          expect(input.revisionId).toBe(revisionId)
          return { _tag: 'Approved', work: 'issue_work', taskId: 'task' }
        },
        approvePullRequest: () => { throw new Error('Unexpected pull request Approval.') },
      },
    })

    const issue = issueItem({
      author: 'contributor',
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), issue, revisionId, new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['consume', 'approve'])
    expect(consumedItemKind).toBe('issue')
  })

  it('does not approve an outside issue if consuming the label fails', async () => {
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: () => Promise.resolve(err('GitHub label API unavailable.')),
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => true,
        approveIssue: () => { throw new Error('Unexpected Approval.') },
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    const issue = issueItem({
      author: 'contributor',
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), issue, 'a'.repeat(64), new AbortController().signal)).toEqual(err('GitHub label API unavailable.'))
  })

  it('ensures the Approval label exists for an eligible fork conflict before approval arrives', async () => {
    const ensured: string[] = []
    const controller = createApprovalController({
      github: {
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: (_repository, label) => {
          ensured.push(label)
          return Promise.resolve(ok(undefined))
        },
      },
      now: () => new Date('2026-12-04T00:00:00.000Z'),
      store: {
        approveIssue: () => { throw new Error('Unexpected issue Approval.') },
        approvePullRequest: () => { throw new Error('Unexpected pull request Approval.') },
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => false,
      },
    })

    const pr = pullRequestItem({
      author: 'contributor',
      headRepository: 'contributor/example',
      mergeState: 'conflicting',
      approvalLabels: [],
    })
    expect(await controller.reconcile(repositoryMapping(), pr, 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(ensured).toEqual(['harlan-agent-review'])
  })

  it('consumes and rejects a pending checkbox approval whose head or base branch changed', async () => {
    const events: string[] = []
    const controller = createApprovalController({
      checkboxApprovals: {
        getReviewApprovalLabelIntent: () => ({
          headSha: 'old-head',
          baseRef: 'main',
        }),
        clearReviewApprovalLabelIntent: (_repo, _num, headSha, baseRef) => {
          events.push(`clear:${headSha}:${baseRef}`)
        },
      },
      github: {
        consumeApprovalLabel: (_repo, subjectKind, number, label) => {
          events.push(`consume:${subjectKind}:${number}:${label}`)
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected ensure.')),
      },
      now: () => new Date('2026-12-04T00:00:00.000Z'),
      store: {
        approveIssue: () => { throw new Error('Unexpected issue Approval.') },
        approvePullRequest: () => {
          events.push('approve')
          return {
            _tag: 'Approved',
            approval: { _tag: 'ReviewApproved', approvedAt: '2026-12-04T00:00:00.000Z' },
          }
        },
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => false,
      },
    })

    const pr = pullRequestItem({
      author: 'contributor',
      headRepository: 'contributor/example',
      headSha: 'new-head',
      baseRef: 'main',
      mergeState: 'conflicting',
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), pr, 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(events).toEqual([
      'consume:pull_request:24:harlan-agent-review',
      'clear:old-head:main',
    ])
  })

  it('consumes and grants direct approval when a pending checkbox approval matches head and base', async () => {
    const events: string[] = []
    let sourceUsed: string | undefined
    const controller = createApprovalController({
      checkboxApprovals: {
        getReviewApprovalLabelIntent: () => ({
          headSha: 'abc123',
          baseRef: 'main',
        }),
        clearReviewApprovalLabelIntent: (_repo, _num, headSha, baseRef) => {
          events.push(`clear:${headSha}:${baseRef}`)
        },
      },
      github: {
        consumeApprovalLabel: (_repo, subjectKind, number, label) => {
          events.push(`consume:${subjectKind}:${number}:${label}`)
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected ensure.')),
      },
      now: () => new Date('2026-12-04T00:00:00.000Z'),
      store: {
        approveIssue: () => { throw new Error('Unexpected issue Approval.') },
        approvePullRequest: (input) => {
          sourceUsed = input.source
          events.push('approve')
          return {
            _tag: 'Approved',
            approval: { _tag: 'ReviewApproved', approvedAt: '2026-12-04T00:00:00.000Z' },
          }
        },
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => false,
      },
    })

    const pr = pullRequestItem({
      author: 'contributor',
      headRepository: 'contributor/example',
      headSha: 'abc123',
      baseRef: 'main',
      mergeState: 'conflicting',
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), pr, 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(events).toEqual([
      'consume:pull_request:24:harlan-agent-review',
      'clear:abc123:main',
      'approve',
    ])
    expect(sourceUsed).toBe('direct')
  })
})
