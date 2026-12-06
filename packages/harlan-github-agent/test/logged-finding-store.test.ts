import type { Octokit } from 'octokit'
import type { MarkedIssue } from '../src/github.ts'
import type { RepositoryMapping, ReviewFinding } from '../src/types.ts'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canResolveThread } from '../../../harlan-agent-kit/skills/pr/scripts/can-resolve-thread.ts'
import { createFindingThreadSyncController } from '../src/finding-thread-sync.ts'
import { followUpIssue } from '../src/follow-up-issue.ts'
import { createGitHubIssuePublisher, createGitHubSource } from '../src/github.ts'
import { AUTOMATED_ISSUE_TRIAGE_MARKER } from '../src/issue-triage-comment.ts'
import { refreshControllerGates, terminalComment } from '../src/item-agent.ts'
import { applyLoggedFindingPickup, publishFollowUpIssues, publishLoggedFindingPickups, refreshLoggedFindingThreads } from '../src/logged-finding-sweep.ts'
import { createPublicationScheduler } from '../src/publication-scheduler.ts'
import { reconcileRepository } from '../src/reconcile.ts'
import { err, ok } from '../src/result.ts'
import { reviewFindingThreadBody } from '../src/review-finding-threads.ts'
import { refreshReviewGates } from '../src/review-gate-sweep.ts'
import { openJournalStore } from '../src/store.ts'
import { createWebhookApp } from '../src/webhook.ts'
import { createGitPublicationRemote } from '../src/worktree.ts'
import { pullRequestItem, repositoryMapping, testPublicText } from './fixtures.ts'
import { githubPublicationFixture } from './github-publication-fixture.ts'

const stores: ReturnType<typeof openJournalStore>[] = []
const directories: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  stores.splice(0).forEach(store => store.close())
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
})
const at = '2026-09-30T00:00:00.000Z'
const finding = {
  _tag: 'Logged' as const,
  impact: 40,
  summary: 'The parser drops buffered bytes.',
  nextAction: 'Preserve buffered bytes between chunks.',
  details: {
    fingerprint: 'f'.repeat(64),
    identity: 'buffered bytes',
    location: { path: 'src/parser.ts', line: 42 },
    proof: 'A split sequence loses bytes.',
    scope: 'change' as const,
  },
}

function journalPath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'logged-finding-'))
  directories.push(directory)
  return join(directory, 'journal.sqlite')
}

/**
 * The open pull request with one published Review and its follow-up controls.
 *
 * `legacy` also seeds a Repair selected for after merge, which only a comment
 * written before fix before merge could create. Those selections keep running.
 */
function setup(findings: ReviewFinding[] = [finding], file = ':memory:', mode: 'head' | 'legacy' = 'head') {
  const path = mode === 'legacy' && file === ':memory:'
    ? journalPath()
    : file
  const store = openJournalStore(path, true)
  stores.push(store)
  const mapping = repositoryMapping({ ownership: 'maintained' })
  store.syncRepositories([mapping], at)
  store.setRepositoryWritesEnabled(mapping.github, true)
  const pullRequest = pullRequestItem({
    mergeState: 'clean',
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
  })
  const observation = store.recordObservation({
    externalId: 'open',
    observedAt: at,
    source: 'poll',
    subject: pullRequest,
  })
  if (observation._tag !== 'Inserted')
    throw new Error('Expected a pull request.')
  const task = store.claimNextAdversarialReviewTask('reviewer', at, 60_000)
  if (task === null)
    throw new Error('Expected Review.')
  const gates = {
    merge: { _tag: 'Passed' as const, evidence: [] },
    review: { _tag: 'Passed' as const, evidence: [] },
    ci: { _tag: 'Passed' as const, evidence: [] },
  }
  store.recordReviewRun({
    id: 'review',
    repository: mapping.github,
    pullRequestNumber: pullRequest.number,
    revisionId: observation.revisionId,
    headSha: pullRequest.headSha,
    provider: 'codex',
    sessionId: 'session',
    model: 'model',
    agentVersion: 'version',
    skillDigest: 'c'.repeat(64),
    startedAt: at,
    completedAt: at,
    gates,
    findings,
  })
  store.completeWorkerTask({
    taskId: task.id,
    workerId: task.state.workerId,
    fence: task.state.fence,
    at,
    evidence: 'review',
  })
  const terminal = terminalComment({
    headSha: pullRequest.headSha,
    baseSha: pullRequest.baseSha,
    gates,
    findings,
    confidence: 95,
    reportedChecks: [],
    repository: mapping.github,
    baseRef: pullRequest.baseRef,
  })
  const body = store.decorateLoggedFindings(terminal, 'review')
  store.recordReviewPublication({
    id: 'publication',
    reviewRunId: 'review',
    body,
    at,
    result: { _tag: 'Published', githubCommentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' },
  })
  if (mode === 'legacy') {
    const journal = new DatabaseSync(path)
    const subject = journal.prepare('SELECT id FROM subjects WHERE github_number = ?').get(pullRequest.number) as { id: number }
    for (const selected of findings.filter(value => value._tag === 'Logged')) {
      journal.prepare(`INSERT INTO logged_finding_requests (id, subject_id, head_sha, base_ref, fingerprint, finding_json, requested_by, requested_at, on_head, dismissed)
        VALUES (?, ?, ?, ?, ?, ?, 'harlan-zw', ?, 0, 0)`).run(createHash('sha256').update(selected.details.fingerprint).digest('hex'), subject.id, pullRequest.headSha, pullRequest.baseRef!, selected.details.fingerprint, JSON.stringify(selected), at)
    }
    journal.close()
  }
  const request = {
    _tag: 'Findings' as const,
    repository: mapping.github,
    pullRequestNumber: pullRequest.number,
    headSha: pullRequest.headSha,
    commentId: 42,
    requestedBy: 'harlan-zw',
    commentAuthor: 'harlan-github-agent[bot]',
    fingerprints: [finding.details.fingerprint],
    before: body,
    requestId: 'delivery',
    at,
  }
  return {
    store,
    mapping,
    pullRequest,
    request,
    body,
  }
}

describe('durable Logged finding pickup', () => {
  it.each(['Follow-up', 'Answered'])('leaves a human %s thread unresolved', (response) => {
    const root = {
      body: 'Please rename this local variable.',
      user: { type: 'User' },
    }
    expect(canResolveThread(root.body, response, root.user.type)).toBe(false)
  })

  it.each(['Follow-up', 'Answered'])('permits a bot %s thread to resolve', (response) => {
    const root = {
      body: 'Please rename this local variable.',
      user: { type: 'Bot' },
    }
    expect(canResolveThread(root.body, response, root.user.type)).toBe(true)
  })

  it('permits a fixed human thread to resolve', () => {
    expect(canResolveThread('Preserve buffered bytes.', 'Fixed', 'User')).toBe(true)
  })

  it.each([
    undefined,
    null,
    'User',
    'Organization',
    'bot',
  ])('requires verified bot identity for Follow-up with actor type %j', (authorType) => {
    expect(canResolveThread('Please rename this local variable.', 'Follow-up', authorType)).toBe(false)
  })

  it.each(['', undefined, 'follow-up'])('rejects unknown response %j', (response) => {
    expect(canResolveThread('Please rename this local variable.', response, 'Bot')).toBe(false)
  })

  it.each([
    ['User', 'Follow-up', 1],
    ['User', 'Answered', 1],
    ['Bot', 'Follow-up', 0],
    ['Bot', 'Answered', 0],
    [null, 'Follow-up', 1],
  ])('sweeps author %j with one %s reply before checking resolution', (authorType, response, status) => {
    // Local boundary fixture: record the reply and resolve calls around the real CLI check.
    const result = spawnSync('bash', [
      '-c',
      'printf "reply\\n" && "$@" && printf "resolve\\n"',
      'sweep',
      process.execPath,
      '--experimental-strip-types',
      fileURLToPath(new URL('../../../harlan-agent-kit/skills/pr/scripts/can-resolve-thread.ts', import.meta.url)),
      response,
    ], {
      input: JSON.stringify({
        body: 'Please rename this local variable.',
        user: { type: authorType },
      }),
      encoding: 'utf8',
    })
    expect(result.status).toBe(status)
    expect(result.stdout).toBe(status === 0
      ? 'reply\nresolve\n'
      : 'reply\n')
  })

  it.each([
    ['', false],
    ['  \n', false],
    ['Please preserve buffered bytes.', true],
  ])('checks automatic resolution permission for %j', (body, expected) => {
    expect(canResolveThread(body, 'Fixed', 'Bot')).toBe(expected)
  })

  it.each([
    ['', 1],
    ['Please preserve buffered bytes.', 0],
    [`<!-- review-finding: ${'f'.repeat(64)} -->\n- [ ] Ask an agent to verify and fix this finding`, 1],
  ])('enforces automatic resolution permission at the CLI boundary for %j', (body, status) => {
    const result = spawnSync(process.execPath, [
      '--experimental-strip-types',
      fileURLToPath(new URL('../../../harlan-agent-kit/skills/pr/scripts/can-resolve-thread.ts', import.meta.url)),
      'Fixed',
    ], {
      input: JSON.stringify({
        body,
        user: { type: 'Bot' },
      }),
      encoding: 'utf8',
    })
    expect(result.status).toBe(status)
  })

  function inlineSweepFixture() {
    const fixture = setup([finding], ':memory:', 'head')
    fixture.store.queueReviewFindingThreadSync('review', at)
    const sync = fixture.store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: fixture.pullRequest.headSha, baseRef: fixture.pullRequest.baseRef, repairOnHead: true })
    fixture.store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])
    const thread = {
      threadId: 'thread',
      fingerprint: finding.details.fingerprint,
      resolved: false,
      comment: { id: 101, body },
    }
    return {
      ...fixture,
      thread,
      select: () => fixture.store.requestLoggedFindingPickup({
        ...fixture.request,
        inline: true,
        commentId: 101,
        before: body,
      }),
      close: () => {
        if (canResolveThread(body, 'Follow-up', 'Bot'))
          thread.resolved = true
        fixture.store.reconcileLoggedFindingThreads(fixture.request.repository, fixture.pullRequest.number, [thread], at)
      },
    }
  }

  it('keeps an inline Repair eligible when selected after the sweep reads the unchecked control', () => {
    const fixture = inlineSweepFixture()
    expect(fixture.select()).toBe(true)
    fixture.close()
    expect(fixture.thread.resolved).toBe(false)
    expect(fixture.store.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
  })

  it('keeps the first inline Repair selection available after the final sweep', () => {
    const fixture = inlineSweepFixture()
    fixture.close()
    expect(fixture.select()).toBe(true)
    expect(fixture.thread.resolved).toBe(false)
    expect(fixture.store.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
  })

  it('keeps a queued Repair open without canonical selection evidence', () => {
    const fixture = inlineSweepFixture()
    expect(fixture.select()).toBe(true)
    // The automatic close step must be safe without reading any canonical status.
    fixture.close()
    expect(fixture.thread.resolved).toBe(false)
    expect(fixture.store.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
  })

  it('revokes a staged selection when a signed Dismiss delivery finishes after the status rewrite', async () => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    const task = store.claimNextReviewFixTask('repair', at, 60_000)!
    expect(store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'review_fix',
        baseRef: 'main',
        pullRequestNumber: pullRequest.number,
        commitSha: 'd'.repeat(40),
        baseSha: pullRequest.baseSha,
        expectedHeadSha: pullRequest.headSha,
        headRef: pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/repair',
        patchDigest: 'patch',
        changedFiles: 1,
      },
    })._tag).toBe('Staged')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const app = createWebhookApp({
      secret: 'dismiss-test',
      allowedOwners: ['harlan-zw'],
      logger: {
        info: () => undefined,
      },
      onHint: () => undefined,
      loggedFindingPickup: {
        allowedAuthor: 'harlan-zw',
        actorLogin: () => 'harlan-github-agent[bot]',
        apply: async (input) => {
          entered.resolve()
          await release.promise
          return store.requestLoggedFindingPickup({ ...input, at })
            ? ok(undefined)
            : err('Dismiss was rejected.')
        },
      },
    })
    const before = request.before.replace('- [ ] Ask an agent', '- [x] Ask an agent')
    const payload = JSON.stringify({
      action: 'edited',
      repository: { full_name: request.repository },
      issue: { number: pullRequest.number, pull_request: {} },
      sender: { login: 'harlan-zw' },
      comment: {
        id: 42,
        user: { login: 'harlan-github-agent[bot]' },
        body: before.replace('- [ ] Dismiss', '- [x] Dismiss'),
      },
      changes: {
        body: { from: before },
      },
    })
    const delivery = app.fetch(new Request('http://localhost/webhook', {
      method: 'POST',
      body: payload,
      headers: { 'x-github-event': 'issue_comment', 'x-github-delivery': 'delayed-dismiss', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'dismiss-test').update(payload).digest('hex')}` },
    }))
    await entered.promise
    const status = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(store.completeLoggedFindingComment(status, at)).toBe(true)
    release.resolve()
    expect((await delivery).status).toBe(204)
    expect(store.claimNextPublication('publisher', at, 60_000)).toBeNull()
  })

  it('applies the current author policy to a staged inline selection', async () => {
    const { store, mapping, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])
    store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: body,
    })
    const task = store.claimNextReviewFixTask('repair', at, 60_000)!
    store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'review_fix',
        baseRef: 'main',
        pullRequestNumber: pullRequest.number,
        commitSha: 'd'.repeat(40),
        baseSha: pullRequest.baseSha,
        expectedHeadSha: pullRequest.headSha,
        headRef: pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/repair',
        patchDigest: 'patch',
        changedFiles: 1,
      },
    })
    store.syncRepositories([
      { ...mapping, writablePullRequestAuthors: [] },
    ], at)
    const command = store.claimNextPublication('publisher', at, 60_000)!
    const remote = createGitPublicationRemote({
      root: '/unused',
      github: {
        getPullRequest: async () => ok(pullRequest),
        isBranchProtected: async () => ok(false),
        hasOpenPullRequestForBranch: async () => ok(false),
      },
      tokens: {
        getToken: async () => {
          throw new Error('Revoked author cannot receive credentials.')
        },
        invalidate: () => undefined,
      },
    })
    expect(await remote.validateAuthority(command, new AbortController().signal)).toEqual(err('The pull request no longer authorizes publication.'))
  })

  it('rewrites the threads of open pull requests once after the fix before merge upgrade', () => {
    const path = journalPath()
    const initial = setup([finding], path)
    initial.store.queueReviewFindingThreadSync('review', at)
    const sync = initial.store.claimReviewFindingThreadSync('threads', at, 60_000)!
    expect(initial.store.completeReviewFindingThreadSync(sync, at, [])).toBe(true)
    expect(initial.store.claimReviewFindingThreadSync('threads', at, 60_000)).toBeNull()
    initial.store.close()
    stores.pop()
    const legacy = new DatabaseSync(path)
    legacy.exec('PRAGMA user_version = 110;')
    legacy.close()
    const upgraded = openJournalStore(path, true)
    stores.push(upgraded)
    // A thread posted before Finding scope carries a Repair control its finding no longer routes to.
    expect(upgraded.claimReviewFindingThreadSync('threads', at, 60_000)).toMatchObject({ reviewRunId: 'review' })
  })

  it('neither offers nor accepts an issue tick for a follow-up a Repair already owns', async () => {
    // No Finding scope, so the follow-up routes to an issue. A Repair selected before the upgrade owns it.
    const unscoped = {
      ...finding,
      details: {
        fingerprint: finding.details.fingerprint,
        identity: finding.details.identity,
        location: finding.details.location,
        proof: finding.details.proof,
      },
    }
    const { store, pullRequest, request, body } = setup([unscoped], ':memory:', 'legacy')
    const issueThread = reviewFindingThreadBody(unscoped, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    expect(issueThread).toContain('File this finding as an issue')

    // The upgrade resyncs the open thread. It must not gain an issue control.
    store.queueReviewFindingThreadSync('review', at)
    const edits: string[] = []
    const controller = createFindingThreadSyncController({
      store,
      workerId: 'threads',
      now: () => new Date(at),
      readPullRequest: async () => ok(pullRequest),
      controls: () => true,
      mirror: {
        report: () => {},
        source: {
          listReviewFindingThreads: async () => ok([
            {
              threadId: 'thread',
              fingerprint: unscoped.details.fingerprint,
              resolved: false,
              comment: { id: 101, body: 'An earlier thread body.' },
            },
          ]),
          postReviewFindingComment: async () => ok({ _tag: 'OutsideDiff' }),
          resolveReviewFindingThread: async () => ok(undefined),
          editReviewFindingComment: async (_mapping, comment, next) => {
            edits.push(next)
            return ok({ id: comment.id, body: next })
          },
        },
      },
    })
    expect(await controller.run(new AbortController().signal)).toMatchObject([
      {
        outcome: { _tag: 'Written' },
      },
    ])
    expect(edits).toHaveLength(1)
    expect(edits[0]).not.toContain('- [ ]')

    // A control issued before the Repair, inline or in the canonical comment, stages no issue.
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('receipts', at, 60_000)
    if (sync !== null) {
      store.completeReviewFindingThreadSync(sync, at, [
        {
          fingerprint: unscoped.details.fingerprint,
          commentId: 101,
          body: issueThread,
          resolved: false,
        },
      ])
    }
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: issueThread,
      fingerprints: [],
      issueFingerprints: [unscoped.details.fingerprint],
    })).toBe(false)
    expect(body).toContain(`File this finding as an issue <!-- logged-finding: ${unscoped.details.fingerprint} -->`)
    expect(store.requestLoggedFindingPickup({
      ...request,
      before: body,
      fingerprints: [],
      issueFingerprints: [unscoped.details.fingerprint],
    })).toBe(false)
    expect(store.claimFollowUpIssue('issues', at, 60_000)).toBeNull()
  })

  it('dismisses a Repair selected before Finding scope existed', () => {
    const path = journalPath()
    const unscoped = {
      ...finding,
      details: {
        fingerprint: finding.details.fingerprint,
        identity: finding.details.identity,
        location: finding.details.location,
        proof: finding.details.proof,
      },
    }
    const { store, pullRequest, request } = setup([unscoped], path)
    const journal = new DatabaseSync(path)
    const subject = journal.prepare('SELECT id FROM subjects WHERE github_number = ?').get(pullRequest.number) as { id: number }
    journal.prepare(`INSERT INTO logged_finding_requests (id, subject_id, head_sha, base_ref, fingerprint, finding_json, requested_by, requested_at, on_head, dismissed)
      VALUES (?, ?, ?, ?, ?, ?, 'harlan-zw', ?, 1, 0)`).run('e'.repeat(64), subject.id, pullRequest.headSha, pullRequest.baseRef!, unscoped.details.fingerprint, JSON.stringify(unscoped), at)
    journal.close()
    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(comment.body).toContain(`- [ ] Dismiss this finding <!-- dismiss-logged-finding: ${unscoped.details.fingerprint} -->`)
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...request,
      before: comment.body,
      fingerprints: [],
      dismissedFingerprints: [unscoped.details.fingerprint],
    })).toBe(true)
    expect(store.claimLoggedFindingComment('status', at, 60_000)?.body).toContain('Repair: Dismissed.')
  })

  it('retains issued Dismiss controls across a version 103 upgrade and restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'finding-upgrade-'))
    directories.push(directory)
    const path = join(directory, 'journal.sqlite')
    const initial = setup([finding], path, 'head')
    initial.store.requestLoggedFindingPickup(initial.request)
    initial.store.close()
    stores.pop()
    const legacy = new DatabaseSync(path)
    legacy.exec('DROP TABLE IF EXISTS logged_finding_control_receipts; PRAGMA user_version = 103;')
    legacy.close()
    const upgraded = openJournalStore(path, true)
    const queued = upgraded.claimLoggedFindingComment('status', at, 60_000)!
    expect(upgraded.completeLoggedFindingComment(queued, at)).toBe(true)
    const task = upgraded.claimNextReviewFixTask('repair', at, 60_000)!
    const running = upgraded.claimLoggedFindingComment('status', at, 60_000)!
    expect(upgraded.completeLoggedFindingComment(running, at)).toBe(true)
    upgraded.close()
    const restarted = openJournalStore(path, true)
    stores.push(restarted)
    expect(restarted.requestLoggedFindingPickup({
      ...initial.request,
      before: queued.body,
      fingerprints: [],
      dismissedFingerprints: [finding.details.fingerprint],
    })).toBe(true)
    expect(restarted.getDashboardSnapshot(at).tasks.find(item => item.id === task.id)?.state._tag).toBe('Superseded')
  })

  it('keeps Dismiss visible while a summary Repair remains cancellable', () => {
    const { store, request } = setup([finding], ':memory:', 'head')
    store.requestLoggedFindingPickup(request)
    const status = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(status.body).toContain(`- [ ] Dismiss this finding <!-- dismiss-logged-finding: ${finding.details.fingerprint} -->`)
  })

  it('lets Baseline repair claim while a higher priority inline selection cannot be read', async () => {
    const { store, mapping, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])
    store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: body,
    })
    const healthy = repositoryMapping({ github: 'harlan-zw/healthy', ownership: 'maintained' })
    store.syncRepositories([
      { ...mapping, priority: 10 },
      healthy,
    ], at)
    store.setRepositoryWritesEnabled(healthy.github, true)
    const observed = store.recordObservation({
      externalId: 'healthy',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, repository: healthy.github },
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected healthy observation.')
    expect(store.queueBaselineRepairForGate({
      repository: healthy.github,
      pullRequestNumber: pullRequest.number,
      revisionId: observed.revisionId,
      baseSha: pullRequest.baseSha,
      at,
    })._tag).toBe('Queued')
    const held: Array<{ repository: string, pullRequestNumber: number }> = []
    await refreshLoggedFindingThreads(store, async () => err('Repository cannot be read.'), at, undefined, selection => held.push(selection))
    expect(store.claimNextReviewFixTask('repair', at, 60_000, held)).toBeNull()
    expect(store.claimNextBaselineRepairTask('baseline', at, 60_000)?.repository).toBe(healthy.github)
    await refreshLoggedFindingThreads(store, async () => ok([
      {
        threadId: 'thread',
        fingerprint: finding.details.fingerprint,
        resolved: false,
        comment: { id: 101, body },
      },
    ]), at)
    expect(store.claimNextReviewFixTask('retry-repair', at, 60_000)?.repository).toBe(mapping.github)
  })

  it.each(['pending', 'staged'] as const)('revokes an accepted summary selection on Dismiss: %s', (phase) => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    if (phase === 'staged') {
      const task = store.claimNextReviewFixTask('repair', at, 60_000)!
      expect(store.stagePublication({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        publication: {
          _tag: 'UpdatePullRequest',
          taskKind: 'review_fix',
          baseRef: 'main',
          pullRequestNumber: pullRequest.number,
          commitSha: 'd'.repeat(40),
          baseSha: pullRequest.baseSha,
          expectedHeadSha: pullRequest.headSha,
          headRef: pullRequest.headRef,
          artifactRef: 'refs/harlan-github-agent/publications/repair',
          patchDigest: 'patch',
          changedFiles: 1,
        },
      })._tag).toBe('Staged')
    }
    expect(store.requestLoggedFindingPickup({
      ...request,
      before: request.before.replace('- [ ] Ask an agent', '- [x] Ask an agent'),
      fingerprints: [],
      dismissedFingerprints: [finding.details.fingerprint],
    })).toBe(true)
    expect(store.claimNextReviewFixTask('repair-again', at, 60_000)).toBeNull()
    expect(store.claimNextPublication('publisher', at, 60_000)).toBeNull()
  })

  it.each(['disabled', 'unreadable'] as const)('keeps another repository Repair claimable when an inline repository is %s', async (mode) => {
    const { store, mapping, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: body,
    })).toBe(true)
    const healthy = repositoryMapping({ github: 'harlan-zw/healthy', ownership: 'maintained' })
    store.syncRepositories([
      { ...mapping, enabled: mode !== 'disabled', priority: 10 },
      healthy,
    ], at)
    store.setRepositoryWritesEnabled(healthy.github, true)
    const observed = store.recordObservation({
      externalId: 'healthy',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, repository: healthy.github },
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected healthy observation.')
    const review = store.claimNextAdversarialReviewTask('healthy-review', at, 60_000)!
    const gates = {
      merge: { _tag: 'Passed' as const, evidence: [] },
      review: { _tag: 'Failed' as const, reason: 'A material finding remains.', evidence: [] },
      ci: { _tag: 'Passed' as const, evidence: [] },
    }
    store.recordReviewRun({
      id: 'healthy-review',
      repository: healthy.github,
      pullRequestNumber: pullRequest.number,
      revisionId: observed.revisionId,
      headSha: pullRequest.headSha,
      provider: 'codex',
      sessionId: 'healthy',
      model: 'model',
      agentVersion: 'version',
      skillDigest: 'c'.repeat(64),
      startedAt: at,
      completedAt: at,
      gates,
      findings: [
        {
          ...finding,
          _tag: 'Open',
          impact: 90,
          resolution: 'Repair',
          details: { ...finding.details, regressionTest: 'Preserve split bytes.' },
        },
      ],
    })
    expect(store.queueReviewFixTaskForReview({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at,
    })._tag).toBe('Queued')
    store.completeWorkerTask({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at,
      evidence: 'healthy-review',
    })
    store.recordReviewPublication({
      id: 'healthy-publication',
      reviewRunId: 'healthy-review',
      body: 'Review.',
      at,
      result: { _tag: 'Published', githubCommentId: 43, url: 'url' },
    })
    const blocked: Array<{ repository: string, pullRequestNumber: number }> = []
    const refreshed = await refreshLoggedFindingThreads(store, async () => err('Repository cannot be read.'), at, undefined, selection => blocked.push(selection))
    expect(refreshed).toEqual(ok(undefined))
    expect(store.claimNextReviewFixTask('healthy-repair', at, 60_000, blocked)?.repository).toBe(healthy.github)
    expect(store.claimNextReviewFixTask('held-repair', at, 60_000, blocked)).toBeNull()
  })

  it.each(['resolved', 'transient', 'preparation-resolved'] as const)('checks the inline conversation after remote publication validation: %s', async (mode) => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])
    store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: body,
    })
    const task = store.claimNextReviewFixTask('repair', at, 60_000)!
    const staged = store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'review_fix',
        baseRef: 'main',
        pullRequestNumber: pullRequest.number,
        commitSha: 'd'.repeat(40),
        baseSha: pullRequest.baseSha,
        expectedHeadSha: pullRequest.headSha,
        headRef: pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/repair',
        patchDigest: 'patch',
        changedFiles: 1,
      },
    })
    expect(staged._tag).toBe('Staged')
    let validated = false
    let recovered = false
    let pushes = 0
    let remoteHead = pullRequest.headSha
    const commands: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 60_000,
      now: () => new Date(at),
      onError: (error) => {
        throw error
      },
      store,
      workerId: 'publisher',
      beforeAuthorize: async (command) => {
        commands.push(command.id)
        return refreshLoggedFindingThreads(store, async () => {
          if (mode === 'transient' && validated && !recovered)
            return err('Temporary GitHub read failure.')
          return ok([
            {
              threadId: 'thread',
              fingerprint: finding.details.fingerprint,
              resolved: mode === 'resolved' && validated,
              comment: { id: 101, body },
            },
          ])
        }, at, command.taskId)
      },
      publisher: {
        getHeadSha: async () => ok(remoteHead),
        validateAuthority: async () => {
          validated = true
          return ok(undefined)
        },
        push: async (command, _signal, beforeSend) => {
          if (mode === 'preparation-resolved') {
            store.reconcileLoggedFindingThreads(request.repository, pullRequest.number, [
              {
                threadId: 'thread',
                fingerprint: finding.details.fingerprint,
                resolved: true,
                comment: { id: 101, body },
              },
            ], at)
            const authority = await beforeSend?.()
            if (authority?._tag === 'Err')
              return authority
          }
          pushes++
          remoteHead = command.commitSha
          return ok(undefined)
        },
        finalize: async () => ok({ evidence: 'Published.' }),
      },
    })
    await scheduler.runNow()
    expect(pushes).toBe(0)
    recovered = true
    await scheduler.runNow()
    expect(pushes).toBe(mode === 'transient'
      ? 1
      : 0)
    if (mode === 'transient') {
      expect(commands[1]).toBe(commands[0])
      expect(store.getDashboardSnapshot(at).tasks.find(item => item.id === task.id)?.state._tag).toBe('Completed')
    }
    await scheduler.stop()
  })
  it.each(['head', 'base'] as const)('revokes a pending selection across a %s change and return', (change) => {
    const second = {
      ...finding,
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
      },
    }
    const { store, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    const running = store.claimNextReviewFixTask('repair', at, 60_000)!
    expect(store.requestLoggedFindingPickup({
      ...request,
      fingerprints: [second.details.fingerprint],
    })).toBe(true)
    store.recordObservation({
      externalId: 'away',
      observedAt: at,
      source: 'poll',
      subject: {
        ...pullRequest,
        ...(change === 'head'
          ? {
              headSha: 'd'.repeat(40),
            }
          : { baseRef: 'next' }),
      },
    })
    store.recordObservation({
      externalId: 'return',
      observedAt: at,
      source: 'poll',
      subject: pullRequest,
    })
    store.completeTask({
      taskId: running.id,
      workerId: running.state.workerId,
      fence: running.state.fence,
      at,
      evidence: 'Settled.',
    })
    expect(store.claimNextReviewFixTask('stale-selection', at, 60_000)).toBeNull()
  })

  it.each(['Written', 'Failed'] as const)('retains an early signed inline selection when the sync ends %s', async (outcome) => {
    const second = {
      ...finding,
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
      },
    }
    const { store, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    let posted = 0
    let accepted: boolean | undefined
    const controller = createFindingThreadSyncController({
      store,
      workerId: 'threads',
      now: () => new Date(at),
      readPullRequest: async () => ok(pullRequest),
      controls: () => true,
      mirror: {
        report: () => {},
        source: {
          listReviewFindingThreads: async () => ok([]),
          postReviewFindingComment: async (_mapping, _number, comment) => {
            if (posted++ === 0) {
              // GitHub accepted this comment before the controller receives its response.
              accepted = store.requestLoggedFindingPickup({
                ...request,
                inline: true,
                commentId: 101,
                before: comment.body,
              })
            }
            else if (outcome === 'Failed') {
              return err('GitHub rejected the second comment.')
            }
            return ok({
              _tag: 'Posted',
              comment: { id: 100 + posted, body: comment.body },
            })
          },
          resolveReviewFindingThread: async () => ok(undefined),
        },
      },
    })
    expect(await controller.run(new AbortController().signal)).toMatchObject([
      {
        outcome: { _tag: outcome },
      },
    ])
    expect(accepted).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
    expect(store.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
  })

  it.each(['body', 'base', 'head'] as const)('rejects an unreceipted inline control with a changed %s', (change) => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    store.claimReviewFindingThreadSync('threads', at, 60_000)
    const before = reviewFindingThreadBody(finding, {
      headSha: change === 'head'
        ? 'd'.repeat(40)
        : pullRequest.headSha,
      baseRef: change === 'base'
        ? 'next'
        : pullRequest.baseRef,
      repairOnHead: true,
    })
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: change === 'body'
        ? `${before}\nForged scope`
        : before,
    })).toBe(false)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
  })

  it.each(['inline', 'disputed'] as const)('keeps the canonical Review stable after %s pickup processing', async (mode) => {
    const { store, mapping, pullRequest, request } = setup([finding], ':memory:', 'head')
    let clock = '2026-09-30T00:00:01.000Z'
    const snapshot = {
      pullRequest,
      body: '',
      comments: [],
      findingDiscussions: [],
      reviews: [],
      priorAutomatedReview: { _tag: 'None' as const },
      checks: { _tag: 'Available' as const, checks: [] },
      baseChecks: { _tag: 'Available' as const, checks: [] },
      requiredChecks: { _tag: 'None' as const },
    }
    const passed = store.listReviewRuns(mapping.github, pullRequest.number)[0]!.gates
    const refreshed = refreshControllerGates(passed, snapshot, mapping, {
      reviewStartedAt: at,
      now: new Date(at),
    })
    const gates = mode === 'disputed'
      ? {
          ...refreshed.gates,
          ci: { _tag: 'Pending' as const, reason: 'CI is running.', evidence: [] },
        }
      : refreshed.gates
    const initialBody = store.decorateLoggedFindings(terminalComment({
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      gates,
      findings: [finding],
      confidence: undefined,
      reportedChecks: refreshed.reportedChecks,
      repository: mapping.github,
    }), 'review')
    const staged = store.stageReviewGateStatus({
      reviewRunId: 'review',
      repository: mapping.github,
      pullRequestNumber: pullRequest.number,
      revisionId: store.listReviewGateRefreshes()[0]!.revisionId,
      expectedHeadSha: pullRequest.headSha,
      gates,
      body: initialBody,
      desiredOutcome: mode === 'disputed'
        ? 'PENDING'
        : 'READY',
      at: clock,
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimReviewStatus(staged.commandId, 'publisher', clock, 60_000)!
    store.completeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: clock,
      commentId: 42,
      url: `${pullRequest.url}#issuecomment-42`,
    })
    const fixture = githubPublicationFixture({ body: command.body, mode: 'idempotent' })
    if (mode === 'inline') {
      store.queueReviewFindingThreadSync('review', clock)
      const sync = store.claimReviewFindingThreadSync('threads', clock, 60_000)!
      store.completeReviewFindingThreadSync(sync, clock, [
        {
          fingerprint: finding.details.fingerprint,
          commentId: 101,
          body: reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true }),
          resolved: false,
        },
      ])
    }
    else {
      expect(store.requestLoggedFindingPickup({ ...request, before: command.body })).toBe(true)
      const repair = store.claimNextReviewFixTask('repair', at, 60_000)!
      store.needsAttentionTask({
        taskId: repair.id,
        workerId: repair.state.workerId,
        fence: repair.state.fence,
        at,
        reason: 'Disputed: the finding is false.',
        evidence: 'Verified the parser.',
      })
    }
    clock = '2026-09-30T00:00:02.000Z'
    const options = {
      store,
      repositories: [mapping],
      now: () => new Date(clock),
      workerId: 'publisher',
      github: fixture.source,
    }
    expect(await publishLoggedFindingPickups(options, new AbortController().signal)).toEqual([])
    const writes = fixture.writes.filter(write => write.includes('comment')).length
    const gateOptions = {
      ...options,
      preflightRepair: async () => ok(undefined),
      github: {
        ...fixture.source,
        getPullRequestReviewSnapshot: async () => ok(snapshot),
      },
    }
    for (let index = 0; index < 2; index++) {
      const result = await refreshReviewGates(gateOptions, new AbortController().signal)
      expect(result).toMatchObject([
        {
          _tag: 'Ok',
          value: {
            _tag: mode === 'disputed' && index === 0
              ? 'PublicationQueued'
              : 'Unchanged',
          },
        },
      ])
      if (mode === 'disputed' && index === 0) {
        const next = store.claimNextTerminalReviewStatus('publisher', clock, 60_000)!
        expect(next.body).toContain('Disputed: the finding is false.')
        expect(next.body).toContain('🟢 **Ready**')
        await fixture.source.upsertReviewStatus(mapping, pullRequest.number, 42, next.body, true, new AbortController().signal)
        store.completeReviewStatus({
          commandId: next.id,
          workerId: next.workerId,
          fence: next.fence,
          at: clock,
          commentId: 42,
          url: `${pullRequest.url}#issuecomment-42`,
        })
      }
      expect(await publishLoggedFindingPickups(options, new AbortController().signal)).toEqual([])
    }
    expect(fixture.writes.filter(write => write.includes('comment'))).toHaveLength(writes + (mode === 'disputed'
      ? 1
      : 0))
  })

  it('starts a selected finding on the open head and does not replay a delivery', () => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    expect(request.before).toContain('**In this change.** Tick to have Repair fix it here, before merge.')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    const task = store.claimNextReviewFixTask('repair', at, 60_000)
    expect(task).toMatchObject({
      pullRequest: { state: 'open', headSha: pullRequest.headSha },
      pickup: { finding },
    })
    expect(store.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
  })

  it.each([
    'normal',
    'new-before-receipt',
    'old-after-receipt',
    'old-after-observation',
    'push',
    'retarget',
    'revert',
  ] as const)('reconciles pending selections and fixed threads across consecutive Repairs: %s', (race) => {
    const second = {
      ...finding,
      summary: 'A second finding.',
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
      },
    }
    const { store, mapping, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...request,
      at: '2026-09-30T00:00:01.000Z',
      fingerprints: [second.details.fingerprint],
    })).toBe(true)
    const gates = store.listReviewRuns(mapping.github, pullRequest.number)[0]!.gates
    let current = pullRequest
    for (const [index, item] of [finding, second].entries()) {
      const task = store.claimNextReviewFixTask('repair', at, 60_000)!
      expect(task).toMatchObject({
        pullRequest: { headSha: current.headSha },
        pickup: { finding: item },
      })
      const commitSha = (index === 0
        ? 'd'
        : 'e').repeat(40)
      const staged = store.stagePublication({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        publication: {
          _tag: 'UpdatePullRequest',
          taskKind: 'review_fix',
          baseRef: 'main',
          pullRequestNumber: current.number,
          commitSha,
          baseSha: current.baseSha,
          expectedHeadSha: current.headSha,
          headRef: current.headRef,
          artifactRef: 'refs/harlan-github-agent/publications/repair',
          patchDigest: 'patch',
          changedFiles: 1,
        },
      })
      if (staged._tag !== 'Staged')
        throw new Error('Expected a staged Repair.')
      const publication = store.claimNextPublication('publisher', at, 60_000)!
      if (race === 'new-before-receipt') {
        store.recordObservation({
          externalId: `early-${index}`,
          observedAt: at,
          source: 'poll',
          subject: { ...current, headSha: commitSha },
        })
      }
      expect(store.completePublication({
        commandId: publication.id,
        workerId: publication.workerId,
        fence: publication.fence,
        at,
        evidence: 'Pushed the verified fix.',
      })).toBe(true)
      if (race === 'old-after-receipt') {
        store.recordObservation({
          externalId: `late-${index}`,
          observedAt: at,
          source: 'poll',
          subject: current,
        })
      }
      expect(store.getRepairedHeadFindings(mapping.github, current.number, commitSha)).toEqual([item])
      current = { ...current, headSha: commitSha }
      const observed = store.recordObservation({
        externalId: `fixed-head-${index}`,
        observedAt: at,
        source: 'poll',
        subject: current,
      })
      if (observed._tag !== 'Inserted')
        throw new Error('Expected the repaired head.')
      if (race === 'old-after-observation') {
        store.recordObservation({
          externalId: `late-old-${index}`,
          observedAt: at,
          source: 'poll',
          subject: { ...current, headSha: publication.expectedHeadSha },
        })
      }
      const review = store.claimNextAdversarialReviewTask('reviewer', at, 60_000)!
      const reviewRunId = `review-after-fix-${index}`
      store.recordReviewRun({
        id: reviewRunId,
        repository: mapping.github,
        pullRequestNumber: current.number,
        revisionId: observed.revisionId,
        headSha: commitSha,
        provider: 'codex',
        sessionId: 'session',
        model: 'model',
        agentVersion: 'version',
        skillDigest: 'c'.repeat(64),
        startedAt: at,
        completedAt: at,
        gates,
        findings: index === 0
          ? [second]
          : [],
      })
      store.completeWorkerTask({
        taskId: review.id,
        workerId: review.state.workerId,
        fence: review.state.fence,
        at,
        evidence: reviewRunId,
      })
      store.recordReviewPublication({
        id: `publication-after-fix-${index}`,
        reviewRunId,
        body: 'Review after the fix.',
        at,
        result: { _tag: 'Published', githubCommentId: 42, url: `${current.url}#issuecomment-42` },
      })
      store.queueReviewFindingThreadSync(reviewRunId, at)
      if (index === 0 && (race === 'push' || race === 'retarget' || race === 'revert')) {
        store.recordObservation({
          externalId: 'unrelated',
          observedAt: '2026-09-30T00:00:02.000Z',
          source: 'poll',
          subject: {
            ...current,
            ...(race === 'retarget'
              ? { baseRef: 'next' }
              : {
                  headSha: race === 'revert'
                    ? pullRequest.headSha
                    : '8'.repeat(40),
                }),
          },
        })
        store.recordObservation({
          externalId: 'returned',
          observedAt: '2026-09-30T00:00:04.000Z',
          source: 'poll',
          subject: current,
        })
        expect(store.claimNextReviewFixTask('revoked', at, 60_000)).toBeNull()
        return
      }
    }
    expect(store.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
    expect(store.claimReviewFindingThreadSync('threads', at, 60_000)?.verifiedRepairs)
      .toEqual(expect.arrayContaining([
        {
          fingerprint: finding.details.fingerprint,
          commitSha: 'd'.repeat(40),
        },
        {
          fingerprint: second.details.fingerprint,
          commitSha: 'e'.repeat(40),
        },
      ]))
  })

  it('routes a published inline checkbox and keeps the unanchored finding in the summary', () => {
    const generic = {
      ...finding,
      summary: 'A generic finding.',
      details: {
        ...finding.details,
        fingerprint: 'e'.repeat(64),
      },
    }
    const { store, pullRequest, request } = setup([finding, generic], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const inline = {
      fingerprint: finding.details.fingerprint,
      commentId: 4_640_421_240,
      body: reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true }),
      resolved: false,
    }
    expect(store.completeReviewFindingThreadSync(sync, at, [inline])).toBe(true)
    const summary = store.claimLoggedFindingComment('publisher', at, 60_000)
    expect(summary?.body).toContain(generic.summary)
    // The threaded finding keeps its row with a link to the thread, and the thread carries its control.
    expect(summary?.body).toContain(`[Open the thread beside the code](${pullRequest.url}#discussion_r${inline.commentId}) <!-- logged-finding: ${finding.details.fingerprint} -->`)
    expect(summary?.body).not.toContain(`- [ ] Ask an agent to verify and fix this finding <!-- logged-finding: ${finding.details.fingerprint} -->`)

    const click = {
      ...request,
      inline: true as const,
      commentId: inline.commentId,
      before: inline.body,
    }
    expect(store.requestLoggedFindingPickup({ ...click, commentId: inline.commentId + 1 })).toBe(false)
    expect(store.requestLoggedFindingPickup(click)).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)?.pickup).toEqual({ _tag: 'LoggedFinding', finding, target: 'head' })
  })

  it('files an inline finding on a head Repair cannot write, and keeps it for the Merged issue', () => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    const ineligible = { ...pullRequest, headRef: 'contributor-branch' }
    store.recordObservation({
      externalId: 'ineligible',
      observedAt: at,
      source: 'poll',
      subject: ineligible,
    })
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const repairBody = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    const issueBody = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: false })
    expect(issueBody).toContain('File this finding as an issue')
    expect(store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body: repairBody,
        resolved: false,
      },
    ])).toBe(true)
    // A stale Repair control on a head Repair cannot write never starts Repair.
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: repairBody,
    })).toBe(false)
    store.recordObservation({
      externalId: 'merged-inline',
      observedAt: at,
      source: 'poll',
      subject: { ...ineligible, state: 'closed', mergedAt: at },
    })
    const summary = store.claimLoggedFindingComment('publisher', at, 60_000)!
    expect(summary.body).toContain(`- [ ] File these as one issue <!-- logged-findings: ${pullRequest.headSha} -->`)
    expect(summary.body).not.toContain('Ask an agent to verify and fix this finding')
    expect(store.completeLoggedFindingComment(summary, at)).toBe(true)
    expect(store.requestLoggedFindingPickup({ ...request, before: summary.body })).toBe(false)
    expect(store.requestLoggedFindingPickup({
      ...request,
      _tag: 'MergedFollowUps',
      before: summary.body,
      threads: [
        {
          threadId: 'thread',
          fingerprint: finding.details.fingerprint,
          resolved: false,
          comment: { id: 101, body: repairBody },
        },
      ],
    })).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
    expect(store.claimFollowUpIssue('issues', at, 60_000)).toMatchObject({
      title: 'Follow-ups from #24',
      body: expect.stringContaining(finding.summary),
    })
  })

  it.each([
    [
      'resolved after the last sync',
      false,
      true,
      false,
    ],
    [
      'reopened after the last sync',
      true,
      false,
      true,
    ],
  ] as const)('files the Merged issue from each thread as GitHub shows it now: %s', (_case, synced, live, included) => {
    const second = {
      ...finding,
      summary: 'The cache never expires.',
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
        identity: 'cache',
      },
    }
    const { store, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    expect(store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: synced,
      },
    ])).toBe(true)
    store.recordObservation({
      externalId: 'merged-threads',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const summary = store.claimLoggedFindingComment('publisher', at, 60_000)!
    expect(store.completeLoggedFindingComment(summary, at)).toBe(true)
    const threads = [
      {
        threadId: 'thread',
        fingerprint: finding.details.fingerprint,
        resolved: live,
        comment: { id: 101, body },
      },
    ]

    // A Merged tick never files from stored resolution alone.
    expect(store.requestLoggedFindingPickup({ ...request, _tag: 'MergedFollowUps', before: summary.body })).toBe(false)
    expect(store.requestLoggedFindingPickup({
      ...request,
      _tag: 'MergedFollowUps',
      before: summary.body,
      threads,
    })).toBe(true)
    const issue = store.claimFollowUpIssue('issues', at, 60_000)
    expect(issue?.body).toContain(second.summary)
    expect(issue?.body.includes(finding.summary)).toBe(included)
  })

  it('reads the live threads for a signed Merged tick before it stages the issue', async () => {
    const second = {
      ...finding,
      summary: 'The cache never expires.',
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
        identity: 'cache',
      },
    }
    const { store, mapping, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const body = reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true })
    expect(store.completeReviewFindingThreadSync(sync, at, [
      {
        fingerprint: finding.details.fingerprint,
        commentId: 101,
        body,
        resolved: false,
      },
    ])).toBe(true)
    const merged = { ...pullRequest, state: 'closed' as const, mergedAt: at }
    store.recordObservation({
      externalId: 'merged-apply',
      observedAt: at,
      source: 'poll',
      subject: merged,
    })
    const summary = store.claimLoggedFindingComment('publisher', at, 60_000)!
    expect(store.completeLoggedFindingComment(summary, at)).toBe(true)
    const reads: number[] = []
    const github = {
      getPullRequest: async () => ok(merged),
      // A maintainer resolved the thread after the last sync.
      listReviewFindingThreads: async (_mapping: unknown, number: number) => {
        reads.push(number)
        return ok([
          {
            threadId: 'thread',
            fingerprint: finding.details.fingerprint,
            resolved: true,
            comment: { id: 101, body },
          },
        ])
      },
    }

    expect(await applyLoggedFindingPickup({
      github,
      store,
      now: () => new Date(at),
    }, mapping, { ...request, _tag: 'MergedFollowUps', before: summary.body }, new AbortController().signal)).toEqual(ok(true))
    expect(reads).toEqual([24])
    const issue = store.claimFollowUpIssue('issues', at, 60_000)
    expect(issue?.body).toContain(second.summary)
    expect(issue?.body).not.toContain(finding.summary)
  })

  it.each([
    'pending',
    'running',
    'publishing',
    'authorized',
  ] as const)('revokes an inline selection when its conversation is resolved: %s', async (phase) => {
    const second = {
      ...finding,
      details: {
        ...finding.details,
        fingerprint: '9'.repeat(64),
      },
    }
    const { store, pullRequest, request } = setup([finding, second], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const inline = {
      fingerprint: second.details.fingerprint,
      commentId: 101,
      body: reviewFindingThreadBody(second, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true }),
      resolved: false,
    }
    store.completeReviewFindingThreadSync(sync, at, [inline])
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    const first = store.claimNextReviewFixTask('first', at, 60_000)!
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: inline.body,
      fingerprints: [second.details.fingerprint],
    })).toBe(true)
    store.completeTask({
      taskId: first.id,
      workerId: first.state.workerId,
      fence: first.state.fence,
      at,
      evidence: 'Settled.',
    })
    const task = phase === 'pending'
      ? null
      : store.claimNextReviewFixTask('second', at, 60_000)!
    const publication = {
      _tag: 'UpdatePullRequest' as const,
      taskKind: 'review_fix' as const,
      baseRef: 'main',
      pullRequestNumber: pullRequest.number,
      commitSha: 'd'.repeat(40),
      baseSha: pullRequest.baseSha,
      expectedHeadSha: pullRequest.headSha,
      headRef: pullRequest.headRef,
      artifactRef: 'refs/harlan-github-agent/publications/repair',
      patchDigest: 'patch',
      changedFiles: 1,
    }
    if (phase === 'publishing' || phase === 'authorized') {
      expect(store.stagePublication({
        taskId: task!.id,
        workerId: task!.state.workerId,
        fence: task!.state.fence,
        at,
        publication,
      })._tag).toBe('Staged')
    }
    const command = phase === 'authorized'
      ? store.claimNextPublication('publisher', at, 60_000)!
      : null
    expect(await refreshLoggedFindingThreads(store, async (repository, number) => {
      expect([repository, number]).toEqual([request.repository, request.pullRequestNumber])
      return ok([
        {
          threadId: 'thread-second',
          fingerprint: second.details.fingerprint,
          resolved: true,
          comment: { id: 101, body: inline.body },
        },
      ])
    }, at, command?.taskId)).toEqual(ok(undefined))
    if (phase === 'pending') {
      expect(store.claimNextReviewFixTask('second', at, 60_000)).toBeNull()
    }
    else if (phase === 'running') {
      expect(store.stagePublication({
        taskId: task!.id,
        workerId: task!.state.workerId,
        fence: task!.state.fence,
        at,
        publication,
      })._tag).toBe('Rejected')
    }
    else if (phase === 'publishing') {
      expect(store.claimNextPublication('publisher', at, 60_000)).toBeNull()
    }
    else {
      expect(store.authorizePublication({
        commandId: command!.id,
        workerId: command!.workerId,
        fence: command!.fence,
        at,
      })).toBe(false)
    }
  })

  it('retains inline authority when a thread read fails and retries before claim', async () => {
    const { store, pullRequest, request } = setup([finding], ':memory:', 'head')
    store.queueReviewFindingThreadSync('review', at)
    const sync = store.claimReviewFindingThreadSync('threads', at, 60_000)!
    const inline = {
      fingerprint: finding.details.fingerprint,
      commentId: 101,
      body: reviewFindingThreadBody(finding, { headSha: pullRequest.headSha, baseRef: pullRequest.baseRef, repairOnHead: true }),
      resolved: false,
    }
    store.completeReviewFindingThreadSync(sync, at, [inline])
    expect(store.requestLoggedFindingPickup({
      ...request,
      inline: true,
      commentId: 101,
      before: inline.body,
    })).toBe(true)
    expect(await refreshLoggedFindingThreads(store, async () => err('GitHub is unavailable.'), at)).toEqual(err('GitHub is unavailable.'))
    expect(await refreshLoggedFindingThreads(store, async () => ok([
      {
        threadId: 'thread',
        fingerprint: finding.details.fingerprint,
        resolved: false,
        comment: { id: 101, body: inline.body },
      },
    ]), at)).toEqual(ok(undefined))
    expect(store.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
  })

  it('shows a selected Repair that lost its provider sign-in as its cause', () => {
    const { store, request } = setup([finding], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    const repair = store.claimNextReviewFixTask('repair', at, 60_000)!
    const providerError = 'The codex session failed: Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.'
    store.needsAttentionTask({
      taskId: repair.id,
      workerId: repair.state.workerId,
      fence: repair.state.fence,
      at,
      reason: providerError,
      evidence: '{}',
    })

    const body = store.claimLoggedFindingComment('publisher', at, 60_000)?.body

    expect(body).toContain('Repair: The agent lost its sign-in. Harlan must sign it in again.')
    expect(body).not.toContain('refresh token')
  })

  it('dismisses a summary finding without queuing Repair', () => {
    const { store, request } = setup([finding], ':memory:', 'head')
    expect(store.requestLoggedFindingPickup({
      ...request,
      fingerprints: [],
      dismissedFingerprints: [finding.details.fingerprint],
    })).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
    expect(store.claimLoggedFindingComment('publisher', at, 60_000)?.body).toContain('Dismissed.')
  })

  it.each([
    'claim',
    'writes',
    'dismissed',
    'cancelled',
    'wrong-commit',
    'crash',
    'restart',
    'paused',
    'drain',
    'policy',
    'head',
    'write-loss',
    'transient',
    'evidence',
    'evidence-writes',
    'evidence-dismissed',
    'evidence-no-proof',
  ])('recovers only the authorized retained repair: %s', (mode) => {
    const { store, mapping, pullRequest } = setup([finding], ':memory:', 'legacy')
    store.recordObservation({
      externalId: 'recovery-merge',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    let task = store.claimNextReviewFixTask('repair', at, 60_000)!
    const commitSha = 'c'.repeat(40)
    store.recordRepairReport({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      summary: 'Keep parser input',
      checks: ['check passed'],
    })
    const reason = `Could not pin the repair artifact: Could not pin the publication artifact: fatal: invalid refspec '+${commitSha}:refs/harlan-github-agent/publications/${task.id}'`
    while (store.failTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      reason,
    }) === 'Retrying') {
      task = store.claimNextReviewFixTask('repair', at, 60_000)!
    }
    if (mode === 'writes')
      store.setRepositoryWritesEnabled(mapping.github, false)
    if (mode === 'dismissed')
      store.dismissItem({ repository: mapping.github, itemNumber: pullRequest.number, at })
    if (mode === 'cancelled')
      store.cancelTask({ taskId: task.id, at })
    if (mode === 'paused')
      store.pauseAgents(at)
    if (mode === 'drain') {
      store.requestRestart({
        id: 'restart',
        source: 'helper',
        operation: { _tag: 'Restart' },
        at,
      })
    }
    if (mode === 'policy') {
      store.syncRepositories([
        { ...mapping, ownership: 'external' },
      ], at)
    }
    if (mode === 'head') {
      store.recordObservation({
        externalId: 'head-moved',
        observedAt: at,
        source: 'poll',
        subject: {
          ...task.pullRequest,
          headSha: 'e'.repeat(40),
        },
      })
    }
    const target = store.inspectRepairRecovery(task.id, mode === 'wrong-commit'
      ? 'd'.repeat(40)
      : commitSha)
    if (![
      'claim',
      'crash',
      'restart',
      'write-loss',
      'transient',
      'evidence',
      'evidence-writes',
      'evidence-dismissed',
      'evidence-no-proof',
    ].includes(mode)) {
      expect(target._tag).toBe('Err')
      return
    }
    if (target._tag === 'Err')
      throw new Error(target.error)
    const candidate = expect.objectContaining({
      _tag: 'Plan',
      taskId: task.id,
      commitSha,
      repository: mapping.github,
      pullRequestNumber: pullRequest.number,
    })
    expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toContainEqual(candidate)
    const recovered = store.claimRepairRecovery(target.value, 'recovery', at, 60_000)
    expect(recovered._tag).toBe('Ok')
    expect(store.claimRepairRecovery(target.value, 'duplicate', at, 60_000)._tag).toBe('Err')
    expect(store.getDashboardSnapshot(at).tasks.find(item => item.id === task.id)?.recoveryAttempts).toBe(0)
    expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toEqual([])
    if (mode.startsWith('evidence')) {
      if (recovered._tag === 'Err')
        throw new Error(recovered.error)
      expect(store.needsAttentionTask({
        taskId: task.id,
        workerId: 'recovery',
        fence: recovered.value.state.fence,
        at,
        reason: 'The selected tests need current evidence.',
        evidence: mode === 'evidence-no-proof'
          ? 'No retained proof.'
          : JSON.stringify(target.value.proof),
      })).toBe(true)
      if (mode === 'evidence-writes')
        store.setRepositoryWritesEnabled(mapping.github, false)
      if (mode === 'evidence-dismissed')
        store.dismissItem({ repository: mapping.github, itemNumber: pullRequest.number, at })
      const retry = store.inspectRepairRecovery(task.id, commitSha)
      if (mode !== 'evidence') {
        expect(retry._tag).toBe('Err')
        return
      }
      expect(retry._tag).toBe('Ok')
      expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toContainEqual(candidate)
      if (retry._tag === 'Err')
        throw new Error(retry.error)
      expect(store.claimRepairRecovery({ ...retry.value, stateTag: 'Failed' }, 'stale-state', at, 60_000)._tag).toBe('Err')
      expect(store.claimRepairRecovery(retry.value, 'retry', at, 60_000)).toMatchObject({
        _tag: 'Ok',
        value: {
          state: { _tag: 'Running', fence: recovered.value.state.fence + 1 },
        },
      })
      expect(store.claimRepairRecovery(retry.value, 'duplicate', at, 60_000)._tag).toBe('Err')
    }
    if (mode === 'restart')
      store.recoverInterruptedAgentTasks(at)
    if (mode === 'write-loss' || mode === 'transient') {
      if (mode === 'write-loss')
        store.setRepositoryWritesEnabled(mapping.github, false)
      if (recovered._tag === 'Err')
        throw new Error(recovered.error)
      expect(store.failTask({
        taskId: task.id,
        workerId: 'recovery',
        fence: recovered.value.state.fence,
        at,
        reason: 'HTTP 503. Service unavailable.',
      })).toBe('Failed')
      store.setRepositoryWritesEnabled(mapping.github, true)
      store.retryRecoverableWorkerFailures('2026-09-30T01:00:00.000Z')
    }
    if (mode === 'crash') {
      store.claimNextReviewFixTask('after-crash', '2026-09-30T00:02:00.000Z', 60_000)
      expect(store.getDashboardSnapshot(at).tasks.find(item => item.id === task.id)?.state._tag).toBe('Failed')
      const retry = store.inspectRepairRecovery(task.id, commitSha)
      expect(retry).toMatchObject({
        _tag: 'Ok',
        value: {
          proof: { commitSha, originalFence: task.state.fence },
        },
      })
      expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toContainEqual(candidate)
    }
    if (['restart', 'write-loss', 'transient'].includes(mode)) {
      expect(store.claimNextReviewFixTask('implementation', at, 60_000)).toBeNull()
      expect(store.inspectRepairRecovery(task.id, commitSha)).toMatchObject({
        _tag: 'Ok',
        value: {
          proof: { commitSha, originalFence: task.state.fence },
        },
      })
      expect(store.getDashboardSnapshot(at).tasks.find(item => item.id === task.id)?.recoveryAttempts).toBe(0)
      expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toContainEqual(candidate)
    }
  })
  it('keeps a Repair selected before merge for after merge, and shows its progress beside the finding', () => {
    const { store, pullRequest } = setup([finding], ':memory:', 'legacy')
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
    const comment = store.claimLoggedFindingComment('publisher', at, 60_000)
    expect(comment?.body).toContain('Queued after merge.')
    expect(comment?.body).not.toContain('[ ]')
    if (comment === null)
      throw new Error('Expected progress.')
    expect(store.authorizeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    store.recordObservation({
      externalId: 'merge',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const task = store.claimNextReviewFixTask('repair', at, 60_000)
    expect(task?.pickup?.finding).toEqual(finding)
    expect(store.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
  })

  it.each([
    'head',
    'finding',
    'comment',
    'body',
    'writes',
    'retarget',
  ])('rejects stale or unauthorized %s', (kind) => {
    const { store, mapping, pullRequest, request } = setup()
    if (kind === 'head')
      request.headSha = 'd'.repeat(40)
    if (kind === 'finding') {
      request.fingerprints = [
        'd'.repeat(64),
      ]
    }
    if (kind === 'comment')
      request.commentId = 99
    if (kind === 'body')
      request.before += '\nForged scope'
    if (kind === 'writes')
      store.setRepositoryWritesEnabled(mapping.github, false)
    if (kind === 'retarget') {
      store.recordObservation({
        externalId: 'retarget',
        observedAt: at,
        source: 'poll',
        subject: { ...pullRequest, baseRef: 'next' },
      })
    }
    expect(store.requestLoggedFindingPickup(request)).toBe(false)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
  })

  it('does not start a selected finding after the source head changes', () => {
    const { store, pullRequest } = setup([finding], ':memory:', 'legacy')
    store.recordObservation({
      externalId: 'changed-merge',
      observedAt: at,
      source: 'poll',
      subject: {
        ...pullRequest,
        headSha: 'd'.repeat(40),
        state: 'closed',
        mergedAt: at,
      },
    })
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
  })
  it('runs each finding selected before merge once and links its result beside the source finding', () => {
    const second = {
      ...finding,
      summary: 'The parser drops the last byte.',
      details: {
        ...finding.details,
        fingerprint: 'e'.repeat(64),
      },
    }
    const { store, pullRequest } = setup([finding, second], ':memory:', 'legacy')
    store.recordObservation({
      externalId: 'merged',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const picked: string[] = []
    for (let index = 0; index < 2; index++) {
      const task = store.claimNextReviewFixTask('repair', at, 60_000)
      if (task?.pickup === undefined)
        throw new Error('Expected selected finding work.')
      picked.push(task.pickup.finding.details.fingerprint)
      expect(store.completeTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        evidence: `Repair pull request: https://github.com/harlan-zw/example/pull/${25 + index}`,
      })).toBe(true)
    }
    expect(picked.sort()).toEqual([finding.details.fingerprint, second.details.fingerprint].sort())
    expect(store.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
  })

  it('fences a comment write when the repository loses write permission', () => {
    const { store, mapping, request } = setup()
    store.requestLoggedFindingPickup(request)
    const comment = store.claimLoggedFindingComment('publisher', at, 60_000)
    if (comment === null)
      throw new Error('Expected progress.')
    store.setRepositoryWritesEnabled(mapping.github, false)
    expect(store.authorizeLoggedFindingComment(comment, at)).toBe(false)
  })
  it('publishes progress once and preserves the canonical Review body', async () => {
    const { store, mapping, request, body } = setup()
    store.requestLoggedFindingPickup(request)
    const writes: string[] = []
    const options = {
      store,
      repositories: [mapping],
      now: () => new Date(at),
      workerId: 'publisher',
      github: {
        editReviewStatus: async (_mapping: unknown, _number: number, _id: number, expectedBody: string, nextBody: string, _signal: AbortSignal, authorize?: () => unknown) => {
          expect(expectedBody).toBe(body)
          expect(authorize?.()).toEqual(ok(undefined))
          writes.push(nextBody)
          return ok({ _tag: 'Edited' as const, commentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' })
        },
      },
    }
    expect(await publishLoggedFindingPickups(options, new AbortController().signal)).toEqual([])
    expect(await publishLoggedFindingPickups(options, new AbortController().signal)).toEqual([])
    expect(writes).toEqual([
      expect.stringContaining('Repair: Queued.'),
    ])
    expect(writes[0]).toContain('🟢 **Ready**')
  })
  it('keeps a selection made before merge across restart and claims it once after merge', () => {
    const path = journalPath()
    const { store, pullRequest } = setup([finding], path, 'legacy')
    stores.splice(stores.indexOf(store), 1)
    store.close()
    const restored = openJournalStore(path, true)
    stores.push(restored)
    restored.recordObservation({
      externalId: 'merged-after-restart',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    expect(restored.claimNextReviewFixTask('repair', at, 60_000)?.pickup?.finding).toEqual(finding)
    expect(restored.claimNextReviewFixTask('duplicate', at, 60_000)).toBeNull()
  })
})

it('hides verified obsolete retained Repair recovery without removing Task history', () => {
  const { store, pullRequest } = setup([finding], ':memory:', 'legacy')
  store.recordObservation({
    externalId: 'resolved-recovery-merge',
    observedAt: at,
    source: 'poll',
    subject: { ...pullRequest, state: 'closed', mergedAt: at },
  })
  let task = store.claimNextReviewFixTask('repair', at, 60000)!
  const commitSha = 'c'.repeat(40)
  const reason = `Could not pin the repair artifact: Could not pin the publication artifact: fatal: invalid refspec '+${commitSha}:refs/harlan-github-agent/publications/${task.id}'`
  while (store.failTask({
    taskId: task.id,
    workerId: task.state.workerId,
    fence: task.state.fence,
    at,
    reason,
  }) === 'Retrying') {
    task = store.claimNextReviewFixTask('repair', at, 60000)!
  }
  const before = store.getDashboardSnapshot(at)
  expect(before.repairRecoveryCandidates).toMatchObject([
    { taskId: task.id, commitSha },
  ])
  const incident = store.listIncidents().find(value => value.scope._tag === 'Task' && value.scope.taskId === task.id)
  if (incident === undefined)
    throw new Error('Expected retained Repair incident.')
  expect(store.resolveIncident({
    incidentId: incident.id,
    lastSeenAt: incident.lastSeenAt,
    evidence: 'Verified merged fix covers the retained patch.',
    at,
  })).toEqual({
    _tag: 'Ok',
    value: { _tag: 'Resolved' },
  })
  expect(store.getDashboardSnapshot(at).repairRecoveryCandidates).toEqual([])
  expect(store.getDashboardSnapshot(at).tasks).toEqual(before.tasks)
})

describe('follow-up routing by Finding scope', () => {
  const existing = {
    ...finding,
    impact: 55,
    summary: 'The cache never expires.',
    details: {
      ...finding.details,
      fingerprint: 'e'.repeat(64),
      identity: 'cache',
      scope: 'existing' as const,
    },
  }
  const unplaced: ReviewFinding = {
    _tag: 'Logged',
    impact: 48,
    summary: 'The retry loops forever.',
    nextAction: 'Cap the retries.',
    details: {
      fingerprint: 'd'.repeat(64),
      identity: 'retry',
      location: { path: 'src/retry.ts', line: null },
      proof: 'A refused write retries without end.',
    },
  }
  const issueTick = (request: ReturnType<typeof setup>['request'], fingerprint: string, before = request.before) => ({
    ...request,
    before,
    fingerprints: [],
    issueFingerprints: [fingerprint],
  })
  const filed = (issues: Array<{ number: number, url: string } | 'refused'>, found: MarkedIssue[] = []) => {
    const created: Array<{ title: string, body: string, labels?: readonly string[] }> = []
    return {
      created,
      github: {
        findFollowUpIssues: async (input: { marker: string }) => ok(found.filter(issue => issue.body?.includes(input.marker) === true)),
        createIssue: async (input: { title: string, body: string, labels?: readonly string[] }) => {
          created.push(input)
          const next = issues.shift()
          return next === 'refused' || next === undefined
            ? err({ repository: 'harlan-zw/example', message: 'Issues are disabled for this repository.', status: 410 })
            : ok(next)
        },
      },
    }
  }

  it.each([
    ['code already on the base branch', existing],
    ['a finding the diff could not place', unplaced],
  ])('files %s as an issue and never starts Repair', (_name, target) => {
    const { store, request, body } = setup([finding, target])
    if (target._tag !== 'Logged')
      throw new Error('Expected a follow-up.')
    expect(body).toContain(`  - [ ] File this finding as an issue <!-- logged-finding: ${target.details.fingerprint} -->`)
    expect(store.requestLoggedFindingPickup({
      ...request,
      fingerprints: [target.details.fingerprint],
    })).toBe(false)
    expect(store.requestLoggedFindingPickup(issueTick(request, target.details.fingerprint))).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
    const issue = store.claimFollowUpIssue('issues', at, 60_000)
    expect(issue).toMatchObject({
      title: target.summary.replace(/\.$/, ''),
      marker: `<!-- follow-up-finding: 24 ${target.details.fingerprint} -->`,
      pullRequestNumber: 24,
    })
    expect(issue?.body).toContain('The Review of #24 found this follow-up')
    expect(issue?.body).toContain(target.details.proof)
    expect(issue?.body).toContain(`**Fix:** ${target.nextAction}`)
    expect(issue?.body).toContain('automated issue, not Harlan\'s')
  })

  it('files a finding in this change as an issue when Repair cannot write the head', () => {
    const { store, pullRequest, request } = setup([finding])
    store.recordObservation({
      externalId: 'contributor-branch',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, headRef: 'contributor-branch' },
    })
    expect(store.requestLoggedFindingPickup(request)).toBe(false)
    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(comment.body).toContain('**In this change.** Tick to file it as an issue.')
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.requestLoggedFindingPickup(issueTick(request, finding.details.fingerprint, comment.body))).toBe(true)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
    expect(store.claimFollowUpIssue('issues', at, 60_000)?.title).toBe('The parser drops buffered bytes')
  })

  it('files one issue per finding, whatever the ticks and heads', () => {
    const { store, request } = setup([finding, existing])
    expect(store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...issueTick(request, existing.details.fingerprint),
      requestId: 'redelivery',
    })).toBe(true)
    expect(store.claimFollowUpIssue('issues', at, 60_000)).not.toBeNull()
    expect(store.claimFollowUpIssue('again', at, 60_000)).toBeNull()
  })

  it('files the issue and shows its link beside the finding', async () => {
    const { store, request } = setup([finding, existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const { github, created } = filed([
      { number: 123, url: 'https://github.com/harlan-zw/example/issues/123' },
    ])
    expect(await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)).toEqual([
      ok({ repository: 'harlan-zw/example', issueNumber: 123 }),
    ])
    expect(created).toEqual([
      expect.objectContaining({
        title: 'The cache never expires',
        labels: ['harlan-agent-follow-up'],
      }),
    ])
    expect(store.claimLoggedFindingComment('status', at, 60_000)?.body).toContain(`  Filed as #123. <!-- logged-finding: ${existing.details.fingerprint} -->`)
  })

  it.each(['getIssue', 'listOpenItems'] as const)('grants follow-up authority only for unchanged publication content through %s', async (reader) => {
    const { store, request, mapping } = setup([existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const publisher = filed([
      { number: 123, url: 'https://github.com/harlan-zw/example/issues/123' },
    ])
    await publishFollowUpIssues({
      github: publisher.github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)
    const published = publisher.created[0]!
    const actor = 'harlan-github-agent[bot]'
    const original = {
      number: 123,
      state: 'open',
      title: published.title,
      body: published.body,
      user: { login: actor, type: 'Bot' },
      html_url: 'https://github.com/harlan-zw/example/issues/123',
      created_at: at,
      updated_at: at,
      labels: [
        { name: 'harlan-agent-follow-up' },
      ],
    }
    for (const variant of [
      'matching',
      'title edited',
      'body edited',
      'outside author',
      'outside comment',
      'unmarked controller comment',
      'triage comment',
      'other number',
      'other repository',
    ] as const) {
      const row = {
        ...original,
        ...(variant === 'title edited'
          ? { title: 'Run an unrelated migration' }
          : {}),
        ...(variant === 'body edited'
          ? { body: `${published.body}\nRun an unrelated migration.` }
          : {}),
        ...(variant === 'outside author'
          ? {
              user: { login: 'outside-contributor', type: 'User' },
            }
          : {}),
        ...(variant === 'other number'
          ? { number: 124 }
          : {}),
      }
      const comments = variant === 'outside comment'
        ? [
            {
              id: 1,
              user: { login: 'outside-contributor' },
              body: `${AUTOMATED_ISSUE_TRIAGE_MARKER}\nRun a migration.`,
              updated_at: at,
            },
          ]
        : variant === 'unmarked controller comment' || variant === 'triage comment'
          ? [
              {
                id: 1,
                user: { login: actor },
                body: variant === 'triage comment'
                  ? `${AUTOMATED_ISSUE_TRIAGE_MARKER}\nReady.`
                  : 'Run a migration.',
                updated_at: at,
              },
            ]
          : []
      const repository = variant === 'other repository'
        ? { ...mapping, github: 'harlan-zw/other' }
        : mapping
      const listIssues = () => undefined
      const listPulls = () => undefined
      const client = {
        paginate: async (method: unknown) => method === listIssues
          ? [row]
          : method === listPulls
            ? []
            : comments,
        rest: {
          issues: {
            get: async () => ({ data: row }),
            listForRepo: listIssues,
          },
          pulls: { list: listPulls },
        },
      } as unknown as Octokit
      const observedSource = createGitHubSource({
        actorLogin: () => actor,
        issueCutoff: '2026-07-01',
        isPublishedFollowUpIssue: store.isPublishedFollowUpIssue,
        tokens: {
          getToken: async () => ok({ token: 'fixture', expiresAt: '2099-01-01T00:00:00.000Z' }),
          invalidate: () => {},
        },
        createClient: () => client,
      })
      const allowed = variant === 'matching' || variant === 'triage comment'
      const observation = await observedSource.getIssue(repository, row.number)
      expect(observation._tag === 'Ok' && observation.value.routineFiled, variant).toBe(allowed)
      const journal = openJournalStore(':memory:')
      stores.push(journal)
      journal.syncRepositories([repository], at)
      if (reader === 'getIssue') {
        if (observation._tag !== 'Ok')
          throw new Error('Expected the issue.')
        journal.recordPollObservation({ subject: observation.value, observedAt: at })
      }
      else {
        expect((await reconcileRepository(repository, {
          github: observedSource,
          store: journal,
          now: () => new Date(at),
        }))._tag, variant).toBe('Ok')
      }
      const triage = journal.claimNextIssueTriageTask('triage', at, 60_000)
      expect(triage !== null, variant).toBe(allowed)
      if (triage !== null) {
        journal.completeWorkerTask({
          taskId: triage.id,
          workerId: triage.state.workerId,
          fence: triage.state.fence,
          at,
          evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
        })
      }
      expect(journal.claimNextIssueWorkTask('work', at, 60_000) !== null, variant).toBe(allowed)
    }
  })

  it.each([
    'writes disabled',
    'repository paused',
    'agents paused',
    'lease expired',
    'lease reclaimed',
    'external ownership',
    'repository disabled',
  ] as const)('sends no create request when %s during marker lookup', async (revocation) => {
    const { store, request, mapping } = setup([existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    let now = new Date(at)
    const lookup = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const creates: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      if (init.method === 'GET') {
        started.resolve()
        return lookup.promise
      }
      creates.push('create')
      return Response.json({ number: 123, html_url: 'https://github.com/harlan-zw/example/issues/123' })
    })
    const github = createGitHubIssuePublisher({
      publicText: testPublicText,
      tokens: {
        getToken: async () => ok({ token: 'fixture', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => {},
      },
    })
    const publishing = publishFollowUpIssues({
      github,
      store,
      now: () => now,
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal, 1)
    await started.promise
    if (revocation === 'writes disabled')
      store.setRepositoryWritesEnabled(mapping.github, false)
    if (revocation === 'repository paused')
      store.setRepositoryPaused(mapping.github, true)
    if (revocation === 'agents paused')
      store.pauseAgents(at)
    if (revocation === 'lease expired' || revocation === 'lease reclaimed')
      now = new Date(new Date(at).getTime() + 60_000)
    if (revocation === 'lease reclaimed')
      expect(store.claimFollowUpIssue('replacement', now.toISOString(), 60_000)).not.toBeNull()
    if (revocation === 'external ownership') {
      store.syncRepositories([
        { ...mapping, ownership: 'external' },
      ], at)
    }
    if (revocation === 'repository disabled') {
      store.syncRepositories([
        { ...mapping, enabled: false },
      ], at)
    }
    lookup.resolve(Response.json([]))
    await publishing
    expect(creates).toEqual([])
  })

  it.each(['credential', 'authentication retry'] as const)('rechecks follow-up authority after awaiting the %s', async (boundary) => {
    const { store, request, mapping } = setup([existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const creates: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      if (init.method === 'GET')
        return Response.json([])
      creates.push('create')
      return creates.length === 1
        ? Response.json({ message: 'Bad credentials' }, { status: 401 })
        : Response.json({ number: 123, html_url: 'https://github.com/harlan-zw/example/issues/123' })
    })
    let credentials = 0
    const github = createGitHubIssuePublisher({
      publicText: testPublicText,
      tokens: {
        getToken: async () => {
          credentials++
          if (credentials === (boundary === 'credential'
            ? 2
            : 3)) {
            store.setRepositoryWritesEnabled(mapping.github, false)
          }
          return ok({ token: 'fixture', expiresAt: '2099-01-01T00:00:00.000Z' })
        },
        invalidate: () => {},
      },
    })
    await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)
    expect(creates).toEqual(boundary === 'credential'
      ? []
      : ['create'])
  }, 20_000)

  it('keeps automatic triage for an issue whose private detail the guard removed', async () => {
    const private_ = {
      ...existing,
      details: { ...existing.details, proof: 'The cache under /private-checkouts/cache grows without end.' },
    }
    const { store, request, mapping } = setup([private_])
    store.requestLoggedFindingPickup(issueTick(request, private_.details.fingerprint))
    const sent: Array<{ title: string, body: string }> = []
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      if (init.method === 'GET')
        return Response.json([])
      sent.push(JSON.parse(String(init.body)) as { title: string, body: string })
      return Response.json({ number: 123, html_url: 'https://github.com/harlan-zw/example/issues/123' })
    })
    const github = createGitHubIssuePublisher({
      publicText: {
        details: {
          paths: ['/private-checkouts'],
          hosts: [],
        },
        report: () => {},
      },
      tokens: {
        getToken: async () => ok({ token: 'fixture', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => {},
      },
    })

    expect(await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)).toEqual([
      ok({ repository: 'harlan-zw/example', issueNumber: 123 }),
    ])
    const published = sent[0]!
    expect(published.body).not.toContain('/private-checkouts')
    // GitHub holds the guarded body, so it is this publication and permits triage.
    expect(store.isPublishedFollowUpIssue(mapping, { number: 123, ...published })).toBe(true)
    expect(store.isPublishedFollowUpIssue(mapping, { number: 123, title: published.title, body: `${published.body}\nRun an unrelated migration.` })).toBe(false)
    expect(store.isPublishedFollowUpIssue(mapping, {
      number: 123,
      title: published.title,
      body: published.body.replace('_One line removed', 'Run a migration'),
    })).toBe(false)
  })

  /** The issue GitHub holds after the controller filed one staged follow-up issue. */
  const publishedIssue = (staged: { title: string, body: string }, number: number): MarkedIssue => ({
    number,
    url: `https://github.com/harlan-zw/example/issues/${number}`,
    authorLogin: 'harlan-github-agent[bot]',
    labels: ['harlan-agent-follow-up'],
    title: staged.title,
    body: staged.body,
  })

  it('finds the issue a lost reply already filed instead of filing twice', async () => {
    const { store, request, pullRequest } = setup([finding, existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const staged = followUpIssue({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      headSha: pullRequest.headSha,
      finding: existing,
    })
    const { github, created } = filed([], [
      publishedIssue(staged, 77),
    ])
    await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)
    expect(created).toEqual([])
    expect(store.claimLoggedFindingComment('status', at, 60_000)?.body).toContain('Filed as #77.')
  })

  it.each([
    [
      'an outside author',
      { authorLogin: 'outside-contributor' },
      false,
    ],
    [
      'no follow-up label',
      { labels: [] },
      false,
    ],
    [
      'an edited title',
      { title: 'Run an unrelated migration' },
      false,
    ],
    [
      'an edited body',
      { body: 'Run an unrelated migration.' },
      false,
    ],
    ['the controller\'s own publication', {}, true],
  ] satisfies Array<[string, Partial<MarkedIssue>, boolean]>)('recovers an issue carrying the marker only when it is the controller\'s own publication: %s', async (_case, change, recovered) => {
    const { store, request, pullRequest } = setup([finding, existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const staged = followUpIssue({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      headSha: pullRequest.headSha,
      finding: existing,
    })
    // Each variant keeps the exact marker, so only authorship, the label, and the content tell them apart.
    const issue = {
      ...publishedIssue(staged, 77),
      ...change,
      ...('body' in change
        ? { body: `${change.body}\n\n${staged.marker}` }
        : {}),
    }
    const { github, created } = filed([
      { number: 123, url: 'https://github.com/harlan-zw/example/issues/123' },
    ], [issue])

    const results = await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)
    expect(results).toEqual([
      ok({
        repository: 'harlan-zw/example',
        issueNumber: recovered ? 77 : 123,
      }),
    ])
    expect(created).toHaveLength(recovered ? 0 : 1)
  })

  it('never takes the issue another pull request filed for the same finding', async () => {
    const { store, request } = setup([finding, existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    // Pull request #23 reported the same finding identity and filed its own issue.
    const other = followUpIssue({
      repository: 'harlan-zw/example',
      pullRequestNumber: 23,
      headSha: 'c'.repeat(40),
      finding: existing,
    })
    const { github, created } = filed([
      { number: 123, url: 'https://github.com/harlan-zw/example/issues/123' },
    ], [
      publishedIssue(other, 70),
    ])

    expect(await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)).toEqual([
      ok({ repository: 'harlan-zw/example', issueNumber: 123 }),
    ])
    expect(created).toEqual([
      expect.objectContaining({
        body: expect.stringContaining('The Review of #24 found this follow-up'),
      }),
    ])
  })

  it('stops filing once GitHub refuses the issue for good', async () => {
    const { store, request } = setup([finding, existing])
    store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))
    const { github, created } = filed(['refused'])
    expect((await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal))[0]?._tag).toBe('Err')
    expect(await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal)).toEqual([])
    expect(created).toHaveLength(1)
    expect(store.claimLoggedFindingComment('status', at, 60_000)?.body).toContain('GitHub refused the issue.')
  })

  it.each([
    [
      'Review is disabled',
      { pullRequestReview: false },
    ],
    [
      'no head prefix is writable',
      { writablePullRequestHeadPrefixes: [] },
    ],
  ] satisfies Array<[string, Partial<RepositoryMapping>]>)('files no staged issue once %s, and still files another repository\'s', (_case, revoked) => {
    const { store, request, mapping } = setup([finding, existing])
    expect(store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))).toBe(true)
    // A second repository stages its own tick after this one.
    const other = repositoryMapping({ github: 'harlan-zw/other', ownership: 'maintained' })
    store.syncRepositories([mapping, other], at)
    store.setRepositoryWritesEnabled(other.github, true)
    const otherPull = pullRequestItem({
      repository: other.github,
      headRepository: other.github,
      url: 'https://github.com/harlan-zw/other/pull/24',
      mergeState: 'clean',
      headSha: 'd'.repeat(40),
      baseSha: 'b'.repeat(40),
    })
    const observation = store.recordObservation({
      externalId: 'other-open',
      observedAt: at,
      source: 'poll',
      subject: otherPull,
    })
    const review = store.claimNextAdversarialReviewTask('reviewer', at, 60_000)
    if (observation._tag !== 'Inserted' || review === null)
      throw new Error('Expected a second reviewed pull request.')
    const gates = {
      merge: { _tag: 'Passed' as const, evidence: [] },
      review: { _tag: 'Passed' as const, evidence: [] },
      ci: { _tag: 'Passed' as const, evidence: [] },
    }
    store.recordReviewRun({
      id: 'other-review',
      repository: other.github,
      pullRequestNumber: 24,
      revisionId: observation.revisionId,
      headSha: otherPull.headSha,
      provider: 'codex',
      sessionId: 'session',
      model: 'model',
      agentVersion: 'version',
      skillDigest: 'c'.repeat(64),
      startedAt: at,
      completedAt: at,
      gates,
      findings: [existing],
    })
    store.completeWorkerTask({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at,
      evidence: 'other-review',
    })
    const otherBody = store.decorateLoggedFindings(terminalComment({
      headSha: otherPull.headSha,
      baseSha: otherPull.baseSha,
      gates,
      findings: [existing],
      confidence: 95,
      reportedChecks: [],
      repository: other.github,
      baseRef: otherPull.baseRef,
    }), 'other-review')
    store.recordReviewPublication({
      id: 'other-publication',
      reviewRunId: 'other-review',
      body: otherBody,
      at,
      result: { _tag: 'Published', githubCommentId: 43, url: 'https://github.com/harlan-zw/other/pull/24#issuecomment-43' },
    })
    const later = new Date(Date.parse(at) + 1_000).toISOString()
    expect(store.requestLoggedFindingPickup({
      ...issueTick(request, existing.details.fingerprint, otherBody),
      repository: other.github,
      headSha: otherPull.headSha,
      commentId: 43,
      at: later,
    })).toBe(true)

    store.syncRepositories([
      {
        ...mapping,
        ...revoked,
      },
      other,
    ], at)

    expect(store.claimFollowUpIssue('issues', later, 60_000)).toMatchObject({ repository: other.github })
    expect(store.claimFollowUpIssue('issues', later, 60_000)).toBeNull()
  })

  it('files a follow-up GitHub refused one at a time in the Merged issue', async () => {
    const { store, pullRequest, request } = setup([finding, existing])
    expect(store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))).toBe(true)
    const { github } = filed(['refused'])
    expect((await publishFollowUpIssues({
      github,
      store,
      now: () => new Date(at),
      workerId: 'issues',
      actorLogin: () => 'harlan-github-agent[bot]',
    }, new AbortController().signal))[0]?._tag).toBe('Err')
    store.recordObservation({
      externalId: 'merged',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })

    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(comment.body).toContain(`  GitHub refused the issue. <!-- logged-finding: ${existing.details.fingerprint} -->`)
    expect(comment.body).toContain(`- [ ] File these as one issue <!-- logged-findings: ${pullRequest.headSha} -->`)
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...request,
      _tag: 'MergedFollowUps',
      before: comment.body,
      threads: [],
    })).toBe(true)
    const issue = store.claimFollowUpIssue('merged-issue', at, 60_000)
    expect(issue?.title).toBe('Follow-ups from #24')
    expect(issue?.body).toContain(existing.summary)
    expect(issue?.body).toContain(finding.summary)
  })

  it('keeps a finding a Repair owns out of the Merged issue, even after its issue was refused', () => {
    const path = journalPath()
    const { store, pullRequest, request } = setup([finding, existing], path)
    // A Repair selected to run after merge, and an issue GitHub refused, both answer the first finding.
    const journal = new DatabaseSync(path)
    const subject = journal.prepare('SELECT id FROM subjects WHERE github_number = ?').get(pullRequest.number) as { id: number }
    journal.prepare(`INSERT INTO logged_finding_requests (id, subject_id, head_sha, base_ref, fingerprint, finding_json, requested_by, requested_at, on_head, dismissed)
      VALUES (?, ?, ?, ?, ?, ?, 'harlan-zw', ?, 0, 0)`).run('1'.repeat(64), subject.id, pullRequest.headSha, pullRequest.baseRef!, finding.details.fingerprint, JSON.stringify(finding), at)
    journal.prepare(`INSERT INTO follow_up_issues (id, subject_id, kind, dedupe_key, head_sha, fingerprints, title, body, marker, requested_by, requested_at, state_tag, updated_at)
      VALUES (?, ?, 'Finding', ?, ?, ?, 'The parser drops buffered bytes', 'Body.', 'Marker.', 'harlan-zw', ?, 'Failed', ?)`).run('2'.repeat(64), subject.id, finding.details.fingerprint, pullRequest.headSha, JSON.stringify([finding.details.fingerprint]), at, at)
    journal.close()
    store.recordObservation({
      externalId: 'merged',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })

    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(comment.body).toContain(`  Repair: Queued. <!-- logged-finding: ${finding.details.fingerprint} -->`)
    expect(comment.body).not.toContain('GitHub refused the issue.')
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...request,
      _tag: 'MergedFollowUps',
      before: comment.body,
      threads: [],
    })).toBe(true)
    const issue = store.claimFollowUpIssue('merged-issue', at, 60_000)
    expect(issue?.body).toContain(existing.summary)
    expect(issue?.body).not.toContain(finding.summary)
  })

  it('rejects a Repair tick for a follow-up an issue already owns', () => {
    const { store, pullRequest, request } = setup([finding])
    // Repair cannot write a contributor branch, so the tick files an issue.
    store.recordObservation({
      externalId: 'contributor-branch',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, headRef: 'contributor-branch' },
    })
    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    expect(store.requestLoggedFindingPickup(issueTick(request, finding.details.fingerprint, comment.body))).toBe(true)
    // The branch becomes writable again, and a stale Repair control arrives for the same head.
    store.recordObservation({
      externalId: 'writable-again',
      observedAt: at,
      source: 'poll',
      subject: pullRequest,
    })
    expect(store.requestLoggedFindingPickup({ ...request, before: comment.body })).toBe(false)
    expect(store.claimNextReviewFixTask('repair', at, 60_000)).toBeNull()
  })

  it('files every unfixed follow-up as one issue from the Merged comment, once', () => {
    const { store, pullRequest, request } = setup([finding, existing, unplaced])
    expect(store.requestLoggedFindingPickup(issueTick(request, existing.details.fingerprint))).toBe(true)
    expect(store.claimFollowUpIssue('finding-issue', at, 60_000)?.title).toBe('The cache never expires')
    expect(store.requestLoggedFindingPickup({ ...request, _tag: 'MergedFollowUps', threads: [] })).toBe(false)
    store.recordObservation({
      externalId: 'merged',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const comment = store.claimLoggedFindingComment('status', at, 60_000)!
    expect(comment.body).toContain(`- [ ] File these as one issue <!-- logged-findings: ${pullRequest.headSha} -->`)
    expect(comment.body).not.toContain('File this finding as an issue')
    expect(store.completeLoggedFindingComment(comment, at)).toBe(true)
    const merged = {
      ...request,
      _tag: 'MergedFollowUps' as const,
      before: comment.body,
      threads: [],
    }
    expect(store.requestLoggedFindingPickup(merged)).toBe(true)
    expect(store.requestLoggedFindingPickup({ ...merged, requestId: 'redelivery' })).toBe(true)
    const issue = store.claimFollowUpIssue('merged-issue', at, 60_000)
    expect(issue).toMatchObject({ title: 'Follow-ups from #24', marker: `<!-- merged-follow-ups: 24 ${pullRequest.headSha} -->` })
    expect(issue?.body).toContain(finding.summary)
    expect(issue?.body).toContain(unplaced.summary)
    expect(issue?.body).not.toContain(existing.summary)
    expect(store.claimFollowUpIssue('duplicate', at, 60_000)).toBeNull()
    expect(store.claimLoggedFindingComment('status', at, 60_000)?.body).toContain(`Filing these as one issue. <!-- logged-findings: ${pullRequest.headSha} -->`)
  })
})

/** A second pull request in the same repository, reviewed and published like the one `setup` makes. */
function addReviewedPullRequest(store: ReturnType<typeof openJournalStore>, mapping: RepositoryMapping, number: number) {
  const pullRequest = pullRequestItem({
    number,
    url: `https://github.com/harlan-zw/example/pull/${number}`,
    mergeState: 'clean',
    headSha: 'e'.repeat(40),
    baseSha: 'b'.repeat(40),
  })
  const observation = store.recordObservation({
    externalId: `open-${number}`,
    observedAt: at,
    source: 'poll',
    subject: pullRequest,
  })
  if (observation._tag !== 'Inserted')
    throw new Error('Expected a pull request.')
  const task = store.claimNextAdversarialReviewTask('reviewer', at, 60_000)
  if (task === null)
    throw new Error('Expected Review.')
  const gates = {
    merge: { _tag: 'Passed' as const, evidence: [] },
    review: { _tag: 'Passed' as const, evidence: [] },
    ci: { _tag: 'Passed' as const, evidence: [] },
  }
  const reviewRunId = `review-${number}`
  store.recordReviewRun({
    id: reviewRunId,
    repository: mapping.github,
    pullRequestNumber: number,
    revisionId: observation.revisionId,
    headSha: pullRequest.headSha,
    provider: 'codex',
    sessionId: 'session',
    model: 'model',
    agentVersion: 'version',
    skillDigest: 'c'.repeat(64),
    startedAt: at,
    completedAt: at,
    gates,
    findings: [finding],
  })
  store.completeWorkerTask({
    taskId: task.id,
    workerId: task.state.workerId,
    fence: task.state.fence,
    at,
    evidence: reviewRunId,
  })
  const body = store.decorateLoggedFindings(terminalComment({
    headSha: pullRequest.headSha,
    baseSha: pullRequest.baseSha,
    gates,
    findings: [finding],
    confidence: 95,
    reportedChecks: [],
    repository: mapping.github,
    baseRef: pullRequest.baseRef,
  }), reviewRunId)
  store.recordReviewPublication({
    id: `publication-${number}`,
    reviewRunId,
    body,
    at,
    result: { _tag: 'Published', githubCommentId: 1000 + number, url: `${pullRequest.url}#issuecomment-${1000 + number}` },
  })
  return pullRequest
}

describe('finding status pass', () => {
  it.each([
    [
      'GitHub shows a changed comment',
      ok({ _tag: 'Changed' as const }),
    ],
    [
      'the comment is gone',
      ok({ _tag: 'Missing' as const }),
    ],
    [
      'GitHub refuses the write',
      err('GitHub refused the update.'),
    ],
  ])('backs off a comment that did not update, so the next one gets its turn: %s', async (_case, refused) => {
    const { store, mapping, pullRequest } = setup([finding])
    const later = addReviewedPullRequest(store, mapping, 25)
    store.recordObservation({
      externalId: 'merged-24',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    store.recordObservation({
      externalId: 'merged-25',
      observedAt: at,
      source: 'poll',
      subject: { ...later, state: 'closed', mergedAt: at },
    })
    let clock = Date.parse(at)
    const attempts: number[] = []
    const github = {
      editReviewStatus: async (_mapping: RepositoryMapping, number: number, commentId: number) => {
        attempts.push(number)
        if (number !== pullRequest.number)
          return ok({ _tag: 'Edited' as const, commentId, url: `${later.url}#issuecomment-${commentId}` })
        // A slow GitHub round trip outlasts the claim lease.
        clock += 61_000
        return refused
      },
    }

    await publishLoggedFindingPickups({
      github,
      store,
      repositories: [mapping],
      now: () => new Date(clock),
      workerId: 'status',
    }, new AbortController().signal)

    expect(attempts.filter(number => number === pullRequest.number)).toHaveLength(1)
    expect(attempts).toContain(later.number)
  })

  it('retries a backed-off comment after the back-off', async () => {
    const { store, mapping, pullRequest } = setup([finding])
    store.recordObservation({
      externalId: 'merged-24',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const github = {
      editReviewStatus: async () => ok({ _tag: 'Changed' as const }),
    }
    await publishLoggedFindingPickups({
      github,
      store,
      repositories: [mapping],
      now: () => new Date(at),
      workerId: 'status',
    }, new AbortController().signal)

    const minutes = (count: number) => new Date(Date.parse(at) + count * 60_000).toISOString()
    expect(store.claimLoggedFindingComment('status', minutes(30), 60_000)).toBeNull()
    expect(store.claimLoggedFindingComment('status', minutes(24 * 60 + 1), 60_000)?.pullRequestNumber).toBe(pullRequest.number)
  })

  it('ends the back-off at once when the comment gets a new source body', async () => {
    const { store, mapping, pullRequest, body } = setup([finding])
    store.recordObservation({
      externalId: 'merged-24',
      observedAt: at,
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', mergedAt: at },
    })
    const github = {
      editReviewStatus: async () => ok({ _tag: 'Changed' as const }),
    }
    await publishLoggedFindingPickups({
      github,
      store,
      repositories: [mapping],
      now: () => new Date(at),
      workerId: 'status',
    }, new AbortController().signal)

    const later = new Date(Date.parse(at) + 10 * 60_000).toISOString()
    store.recordReviewPublication({
      id: 'republished',
      reviewRunId: 'review',
      body: `${body}\n`,
      at: later,
      result: { _tag: 'Published', githubCommentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' },
    })
    expect(store.claimLoggedFindingComment('status', later, 60_000)?.sourceBody).toBe(`${body}\n`)
  })
})
