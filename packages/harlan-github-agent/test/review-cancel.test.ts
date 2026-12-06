import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REVIEW_CANCEL_CONTROL } from '../src/review-cancel.ts'
import { openJournalStore } from '../src/store.ts'
import { createWebhookApp } from '../src/webhook.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

it.each([
  'valid',
  'other-author',
  'wrong-comment-author',
  'changed-head',
  'bad-signature',
])('handles checkbox click: %s', async (mode) => {
  const requests: unknown[] = []
  const secret = 'test-secret'
  const before = `<!-- harlan-agent-kit:pr-triage -->\n<!-- reviewed-sha: ${'a'.repeat(40)} -->\n${REVIEW_CANCEL_CONTROL}`
  const payload = {
    action: 'edited',
    repository: { full_name: 'harlan-zw/example' },
    issue: { number: 24, pull_request: {} },
    sender: { login: 'harlan-zw' },
    comment: {
      id: 42,
      user: { login: 'harlan-github-agent[bot]' },
      body: before.replace('[ ]', '[x]'),
    },
    changes: {
      body: { from: before },
    },
  }
  if (mode === 'other-author')
    payload.sender.login = 'contributor'
  if (mode === 'wrong-comment-author')
    payload.comment.user.login = 'contributor'
  if (mode === 'changed-head')
    payload.comment.body = payload.comment.body.replace('a'.repeat(40), 'b'.repeat(40))
  const app = createWebhookApp({
    secret,
    allowedOwners: ['harlan-zw'],
    logger: {
      info: () => undefined,
    },
    onHint: () => undefined,
    reviewCancellation: {
      actorLogin: () => 'harlan-github-agent[bot]',
      apply: request => requests.push(request),
    },
  })
  const body = JSON.stringify(payload)
  const response = await app.fetch(new Request('http://localhost/webhook', {
    method: 'POST',
    headers: { 'x-github-event': 'issue_comment', 'x-github-delivery': 'click-1', 'x-hub-signature-256': `sha256=${createHmac('sha256', mode === 'bad-signature'
      ? 'wrong-secret'
      : secret).update(body).digest('hex')}` },
    body,
  }))
  expect(response.status).toBe(mode === 'bad-signature'
    ? 401
    : 204)
  expect(requests).toEqual(mode === 'valid'
    ? [
        expect.objectContaining({
          headSha: 'a'.repeat(40),
          requestedBy: 'harlan-zw',
          requestId: 'click-1',
          commentId: 42,
        }),
      ]
    : [])
})

describe('durable Review cancellation', () => {
  it('rejects stale controls and never applies one click twice', () => {
    const directory = mkdtempSync(join(tmpdir(), 'review-cancel-'))
    const path = join(directory, 'journal.sqlite')
    let store = openJournalStore(path)
    const mapping = repositoryMapping()
    const subject = pullRequestItem({
      headSha: 'a'.repeat(40),
      mergeState: 'clean',
    })
    store.syncRepositories([mapping], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'open',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    const task = store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:00:01.000Z', 60000)!
    const request = {
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: subject.headSha,
      requestId: 'click-1',
      requestedBy: 'harlan-zw',
      at: '2026-08-13T01:00:02.000Z',
    }
    expect(store.cancelReviewForHead({
      ...request,
      headSha: 'b'.repeat(40),
    })).toBe(false)
    expect(store.cancelReviewForHead(request)).toBe(true)
    store.recordExactPullRequestObservation({
      externalId: 'merge-after-cancel',
      observedAt: '2026-08-13T01:00:03.000Z',
      subject: { ...subject, state: 'closed', mergedAt: '2026-08-13T01:00:03.000Z' },
    })
    expect(store.heartbeatWorkerTask({
      taskId: task.id,
      workerId: 'reviewer',
      fence: task.state.fence,
      at: request.at,
      leaseMilliseconds: 60000,
    })).toBe(false)
    store.close()
    store = openJournalStore(path)
    expect(store.cancelReviewForHead(request)).toBe(false)
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
})

describe('stop Service Review for a subagent', () => {
  it('stops a queued Service Review for one head and does not requeue it', () => {
    const directory = mkdtempSync(join(tmpdir(), 'review-handoff-'))
    const path = join(directory, 'journal.sqlite')
    const store = openJournalStore(path)
    const mapping = repositoryMapping()
    const subject = pullRequestItem({
      headSha: 'a'.repeat(40),
      mergeState: 'clean',
    })
    const at = '2026-08-13T01:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.recordObservation({
      externalId: 'open',
      observedAt: at,
      source: 'poll',
      subject,
    })
    expect(store.stopReviewForHead({
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: 'b'.repeat(40),
      at,
    })).toEqual({ _tag: 'Rejected', reason: 'HeadChanged' })
    expect(store.stopReviewForHead({
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: subject.headSha,
      at,
    })).toEqual({ _tag: 'Stopped' })
    expect(store.stopReviewForHead({
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: subject.headSha,
      at,
    })).toEqual({ _tag: 'AlreadyStopped' })
    const revisionId = store.getDashboardSnapshot(at).items.find(item => item.repository === mapping.github && item.number === 24)?.revisionId
    expect(revisionId).toBeDefined()
    expect(store.requestReviewRerun({
      repository: mapping.github,
      pullRequestNumber: 24,
      revisionId: revisionId!,
      requestId: 'rerun-stopped',
      source: 'dashboard',
      requestedBy: 'dashboard',
      at,
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'ReviewStopped' },
    })
    store.recordObservation({
      externalId: 'again',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject,
    })
    expect(store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:01:01.000Z', 60000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:01:02.000Z').queue.some(item => item.repository === mapping.github && item.number === 24)).toBe(false)
    const next = {
      ...subject,
      headSha: 'c'.repeat(40),
      updatedAt: '2026-08-13T01:02:00.000Z',
    }
    store.recordObservation({
      externalId: 'next-head',
      observedAt: next.updatedAt,
      source: 'poll',
      subject: next,
    })
    expect(store.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:02:01.000Z', 60000)?.kind).toBe('adversarial_review')
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('leaves a Running Service Review in charge', () => {
    const store = openJournalStore(':memory:')
    const mapping = repositoryMapping()
    const subject = pullRequestItem({
      headSha: 'a'.repeat(40),
      mergeState: 'clean',
    })
    const at = '2026-08-13T01:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.recordObservation({
      externalId: 'open',
      observedAt: at,
      source: 'poll',
      subject,
    })
    expect(store.claimNextAdversarialReviewTask('reviewer', at, 60000)?.kind).toBe('adversarial_review')
    expect(store.stopReviewForHead({
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: subject.headSha,
      at,
    })).toEqual({ _tag: 'Rejected', reason: 'ReviewStarted' })
    store.close()
  })

  it('lets authenticated control resume a stopped Review for the selected head', () => {
    const store = openJournalStore(':memory:', true)
    try {
      const mapping = repositoryMapping()
      const subject = pullRequestItem({
        headSha: 'a'.repeat(40),
        mergeState: 'clean',
      })
      const at = '2026-08-13T01:00:00.000Z'
      store.syncRepositories([mapping], at)
      store.setRepositoryWritesEnabled(mapping.github, true)
      const observation = store.recordObservation({
        externalId: 'open',
        observedAt: at,
        source: 'poll',
        subject,
      })
      if (observation._tag !== 'Inserted')
        throw new Error('Expected a recorded pull request.')
      const target = { repository: mapping.github, pullRequestNumber: subject.number, at }
      expect(store.stopReviewForHead({ ...target, headSha: subject.headSha })).toEqual({ _tag: 'Stopped' })
      const rerun = { ...target, revisionId: observation.revisionId, requestedBy: 'harlan-zw' }
      expect(store.requestReviewRerun({
        ...rerun,
        source: 'github_check_run',
        requestId: 'github',
        resumeStoppedHead: subject.headSha,
      })).toEqual({
        _tag: 'Rejected',
        reason: { _tag: 'ReviewStopped' },
      })
      expect(store.requestReviewRerun({
        ...rerun,
        source: 'dashboard',
        requestId: 'wrong-head',
        resumeStoppedHead: 'b'.repeat(40),
      })).toEqual({
        _tag: 'Rejected',
        reason: { _tag: 'RevisionMismatch' },
      })
      expect(store.claimNextAdversarialReviewTask('reviewer', at, 60000)).toBeNull()
      const resumed = store.requestReviewRerun({
        ...rerun,
        source: 'dashboard',
        requestId: 'resume',
        resumeStoppedHead: subject.headSha,
      })
      expect(resumed).toEqual({
        _tag: 'Queued',
        taskId: expect.any(String),
      })
      store.recordObservation({
        externalId: 'poll-after-resume',
        observedAt: at,
        source: 'poll',
        subject,
      })
      expect(store.claimNextAdversarialReviewTask('reviewer', at, 60000)).toEqual(expect.objectContaining({ kind: 'adversarial_review', revisionId: observation.revisionId }))
    }
    finally {
      store.close()
    }
  })

  it('leaves a completed Review in charge while its outcome is pending', () => {
    const store = openJournalStore(':memory:')
    const mapping = repositoryMapping()
    const subject = pullRequestItem({
      headSha: 'a'.repeat(40),
      mergeState: 'clean',
    })
    const at = '2026-08-13T01:00:00.000Z'
    store.syncRepositories([mapping], at)
    store.recordObservation({
      externalId: 'open',
      observedAt: at,
      source: 'poll',
      subject,
    })
    const task = store.claimNextAdversarialReviewTask('reviewer', at, 60000)
    if (task === null)
      throw new Error('Expected a Review Task.')
    store.completeWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      evidence: 'review-finished',
    })
    expect(store.stopReviewForHead({
      repository: mapping.github,
      pullRequestNumber: 24,
      headSha: subject.headSha,
      at,
    })).toEqual({ _tag: 'Rejected', reason: 'ReviewStarted' })
    store.close()
  })
})
