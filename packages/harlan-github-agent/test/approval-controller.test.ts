import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApprovalController } from '../src/approval-controller.ts'
import { err, ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const unusedIssueApproval = {
  approveIssue: () => { throw new Error('Unexpected issue Approval.') },
  isIssueApprovalPending: () => false,
}

const stores: ReturnType<typeof openJournalStore>[] = []
afterEach(() => stores.splice(0).forEach(store => store.close()))

it.each([
  { ownership: 'owned', approval: 'label', author: 'contributor' },
  { ownership: 'maintained', approval: 'label', author: 'contributor' },
  { ownership: 'owned', approval: 'direct', author: 'contributor' },
  { ownership: 'owned', approval: 'label', author: 'harlan-zw' },
] as const)('unblocks a fork conflict through $approval Approval for $author in an $ownership repository without starting Review', async ({ ownership, approval, author }) => {
  const store = openJournalStore(':memory:')
  stores.push(store)
  const at = '2026-12-04T00:00:00.000Z'
  const mapping = repositoryMapping({ ownership, pullRequestReview: false })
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
      clearAgentLabels: async () => ok(undefined),
      consumeApprovalLabel: async () => ok(undefined),
      ensureApprovalLabel: async () => ok(undefined),
      upsertReviewStatus: async () => { throw new Error('Conflict Approval must not invite Review.') },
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
    // The label first appears on A. No controller has approved A yet.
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
  it('always accepts Harlan-authored pull requests without an Approval label', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
        upsertReviewStatus: () => {
          calls.push('comment')
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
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

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'harlan-zw' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual([])
  })

  it('posts one self-identified instruction for an outside contributor', async () => {
    let body = ''
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: (_repository, _number, _commentId, value) => {
          body = value
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(body).toContain('🟠 **Approval needed** · outside contributor')
    expect(body).toContain('<!-- reviewed-sha: abc123 -->')
    expect(body).toContain('<kbd>harlan-agent-review</kbd> label')
    expect(body).toContain('repair of [`abc123`](https://github.com/harlan-zw/example/commit/abc123) wait for Harlan')
    expect(body.split('\n').at(-1)).toBe('<sub>[Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) automated status, not Harlan\'s · [AI policy](https://harlanzw.com/blog/ai-in-open-source)</sub>')
  })

  it.each([false, true])('offers Approval only when this repository has signed webhook coverage: %s', async (enabled) => {
    let body = ''
    const controller = createApprovalController({
      reviewApprovalControls: repository => enabled && repository.github === repositoryMapping().github,
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: (_repository, _number, _commentId, value) => {
          body = value
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-10-02T00:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })
    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(body.includes('- [ ] Review and repair')).toBe(enabled)
  })

  it('clears the verdict label of the head this prompt replaces', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        clearAgentLabels: (_repository, pullRequestNumber) => {
          calls.push(`clear:${pullRequestNumber}`)
          return Promise.resolve(ok(undefined))
        },
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => {
          calls.push('comment')
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor', number: 237 }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['clear:237', 'comment'])
  })

  it('clears the verdict label once per head commit', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => {
          calls.push('clear')
          return Promise.resolve(ok(undefined))
        },
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => {
          calls.push('comment')
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => true,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['comment'])
  })

  it('reports a refused label clear and posts no prompt', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(err('GitHub did not clear the labels.')),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => {
          calls.push('comment')
          return Promise.resolve(ok({ commentId: 1, url: 'url' }))
        },
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(err('GitHub did not clear the labels.'))
    expect(calls).toEqual([])
  })

  it('keeps the label and approves the exact head commit', async () => {
    const calls: string[] = []
    const revisionId = 'a'.repeat(64)
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest(input) {
          calls.push('approve')
          expect(input.revisionId).toBe(revisionId)
          return {
            _tag: 'Approved',
            approval: { _tag: 'ReviewApproved', approvedAt: input.at },
          }
        },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({
      author: 'contributor',
      approvalLabels: ['review'],
    }), revisionId, new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['approve'])
  })

  it('approves a later head commit when the label is still present', async () => {
    const calls: string[] = []
    const firstRevision = 'a'.repeat(64)
    const secondRevision = 'b'.repeat(64)
    const approvals = new Set<string>()
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: (_repository, _number, revisionId) => approvals.has(revisionId),
        approvePullRequest(input) {
          calls.push('approve')
          approvals.add(input.revisionId)
          return {
            _tag: 'Approved',
            approval: { _tag: 'ReviewApproved', approvedAt: input.at },
          }
        },
      },
    })
    const pullRequest = pullRequestItem({
      author: 'contributor',
      approvalLabels: ['review'],
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequest, firstRevision, new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['approve'])
    calls.length = 0
    expect(await controller.reconcile(repositoryMapping(), pullRequest, secondRevision, new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['approve'])
  })

  it('fails closed when the label disappears before approval', async () => {
    let approved = false
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => Promise.resolve(ok({ commentId: 1, url: 'url' })),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => {
          approved = true
          return {
            _tag: 'Rejected',
            reason: { _tag: 'RevisionMismatch' },
          }
        },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(approved).toBe(false)
  })

  it('keeps an existing head commit Approval without posting again', async () => {
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => true,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
  })

  it('leaves an outside issue Approval label until Ready to implement triage finishes', async () => {
    const calls: string[] = []
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => {
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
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
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => {
          calls.push('ensure')
          return Promise.resolve(ok(undefined))
        },
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        isIssueApprovalPending: () => true,
        approveIssue: () => { throw new Error('Unexpected Approval.') },
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    expect(await controller.reconcile(repositoryMapping(), issueItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['ensure'])
  })

  it('fails when the prompt comment cannot be recorded', async () => {
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: () => Promise.reject(new Error('Unexpected label consumption.')),
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => Promise.resolve(ok({ commentId: 1, url: 'url' })),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        ...unusedIssueApproval,
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => false,
        getSelectionMode: () => 'auto' as const,
        hasPullRequestApproval: () => false,
        approvePullRequest: () => { throw new Error('Unexpected Approval.') },
      },
    })

    const result = await controller.reconcile(repositoryMapping(), pullRequestItem({ author: 'contributor' }), 'a'.repeat(64), new AbortController().signal)
    expect(result._tag).toBe('Err')
  })

  it('consumes the shared label before approving the exact outside issue state', async () => {
    const calls: string[] = []
    let consumedItemKind: unknown
    const revisionId = 'a'.repeat(64)
    const controller = createApprovalController({
      github: {
        clearAgentLabels: () => Promise.resolve(ok(undefined)),
        consumeApprovalLabel: (...args: unknown[]) => {
          consumedItemKind = args[1]
          calls.push('consume')
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.reject(new Error('Unexpected label creation.')),
        upsertReviewStatus: () => Promise.reject(new Error('Unexpected comment.')),
      },
      now: () => new Date('2026-08-14T01:00:00.000Z'),
      store: {
        hasApprovalPromptComment: () => false,
        recordApprovalPromptComment: () => true,
        getSelectionMode: () => 'auto' as const,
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
      approvalLabels: ['review'],
    })
    expect(await controller.reconcile(repositoryMapping(), issue, revisionId, new AbortController().signal)).toEqual(ok(undefined))
    expect(calls).toEqual(['consume', 'approve'])
    expect(consumedItemKind).toBe('issue')
  })
})
