import type { Octokit } from 'octokit'
import type { ReviewFindingComment, ReviewFindingThread, ReviewFindingThreadMirror, ReviewFindingThreadsOutcome } from '../src/review-finding-threads.ts'
import type { ReviewFinding } from '../src/types.ts'
import { describe, expect, it, vi } from 'vitest'
import { createGitHubAgentSource } from '../src/github-agent-source.ts'
import { createRepositoryTokenProvider } from '../src/github-auth.ts'
import { err, ok } from '../src/result.ts'
import { mirrorReviewFindingThreads, reviewFindingThreadBody, reviewFindingThreadMarker } from '../src/review-finding-threads.ts'
import { repositoryMapping, testPublicText } from './fixtures.ts'

const headSha = '5a885d2507bd5c0f86f027c7054fcda215d444f1'
const lockFingerprint = 'a'.repeat(64)
const clockFingerprint = 'b'.repeat(64)
const authorize = () => ok(undefined)

function openFinding(fingerprint: string, path: string, line: number | null): ReviewFinding {
  return {
    _tag: 'Open',
    summary: 'Lane tests share the isolate lock',
    nextAction: 'Reset the module state between tests',
    resolution: 'Repair',
    details: {
      fingerprint,
      location: { path, line },
      proof: 'Two tests hold the lock at once',
      regressionTest: null,
    },
  }
}

const logged: Extract<ReviewFinding, { _tag: 'Logged' }> = {
  _tag: 'Logged',
  impact: 42,
  summary: 'A split sequence drops bytes',
  nextAction: 'Preserve buffered bytes.',
  details: {
    fingerprint: lockFingerprint,
    identity: 'split-sequence',
    location: { path: 'src/parser.ts', line: 32 },
    proof: 'The last chunk loses a byte.',
    scope: 'change',
  },
}

function fakeSource(threads: ReviewFindingThread[], outcome: 'Posted' | 'OutsideDiff' = 'Posted') {
  const posted: ReviewFindingComment[] = []
  const resolved: string[] = []
  const reports: ReviewFindingThreadsOutcome[] = []
  const mirror: ReviewFindingThreadMirror = {
    source: {
      listReviewFindingThreads: () => Promise.resolve(ok(threads)),
      postReviewFindingComment: (_repository, _number, comment) => {
        posted.push(comment)
        return Promise.resolve(ok({ _tag: outcome }))
      },
      editReviewFindingComment: async (_repository, comment, body) => ok({ ...comment, body }),
      resolveReviewFindingThread: (_repository, threadId) => {
        resolved.push(threadId)
        return Promise.resolve(ok(undefined))
      },
    },
    report: (_repository, value) => reports.push(value),
  }
  return { mirror, posted, reports, resolved }
}

describe('review finding threads', () => {
  it('puts an optional finding and its Repair checkbox beside the code', async () => {
    const { mirror, posted } = fakeSource([])
    const finding = { ...logged, nextAction: 'As an optional follow-up, preserve buffered bytes.\n\nKeep both chunks until decoding finishes.' }
    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [finding], new AbortController().signal, authorize, 'open', {
      controls: { repairOnHead: true },
    })
    expect(posted).toEqual([
      expect.objectContaining({
        path: 'src/parser.ts',
        line: 32,
        body: expect.stringContaining('- [ ] Ask an agent to verify and fix this finding'),
      }),
    ])
    expect(posted[0]!.body).toContain('⚪ **A split sequence drops bytes** · `42/100` · does not block merge\n\nThe last chunk loses a byte.\n\n**Fix:** preserve buffered bytes.\n\nKeep both chunks until decoding finishes.')
  })

  it.each([
    [
      'a context line in existing code',
      { scope: 'existing' as const },
      true,
    ],
    ['a line the diff could not place', {}, true],
    [
      'a line this change added, on a head Repair cannot write',
      { scope: 'change' as const },
      false,
    ],
  ])('offers the issue control beside %s', async (_case, scope, repairOnHead) => {
    const { mirror, posted } = fakeSource([])
    const { scope: _added, ...details } = logged.details
    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      {
        ...logged,
        details: {
          ...details,
          ...scope,
        },
      },
    ], new AbortController().signal, authorize, 'open', {
      controls: { repairOnHead },
    })
    expect(posted[0]?.body).toContain(`- [ ] File this finding as an issue <!-- logged-finding: ${lockFingerprint} -->`)
    expect(posted[0]?.body).not.toContain('Ask an agent to verify and fix this finding')
  })

  it.each([
    { findings: [], fixed: [], resolved: [] },
    {
      findings: [logged],
      fixed: [
        { fingerprint: lockFingerprint, commitSha: headSha },
      ],
      resolved: [],
    },
    {
      findings: [],
      fixed: [
        { fingerprint: lockFingerprint, commitSha: headSha },
      ],
      resolved: ['selected'],
    },
  ])('resolves a Logged thread only after its Repair and a Review that clears it', async ({ findings, fixed, resolved: expected }) => {
    const { mirror, resolved } = fakeSource([
      {
        threadId: 'selected',
        fingerprint: lockFingerprint,
        resolved: false,
        comment: {
          id: 4_640_421_240,
          body: reviewFindingThreadBody(logged, { headSha, repairOnHead: true }),
        },
      },
    ])
    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, findings, new AbortController().signal, authorize, 'open', { fixed })
    expect(resolved).toEqual(expected)
  })

  it('links the confirmed Repair before closing the thread and reuses the link on retry', async () => {
    const commitSha = 'e'.repeat(40)
    const repository = repositoryMapping()
    const thread = {
      threadId: 'selected',
      fingerprint: lockFingerprint,
      resolved: false,
      comment: {
        id: 4_640_421_240,
        body: reviewFindingThreadBody(logged, { headSha, repairOnHead: true }),
      },
    }
    const { mirror } = fakeSource([thread])
    const edit = vi.fn(async (_repository, _comment, body: string) => {
      thread.comment.body = body
      return ok(thread.comment)
    })
    mirror.source.editReviewFindingComment = edit
    mirror.source.resolveReviewFindingThread = vi.fn()
      .mockResolvedValueOnce(err('GitHub timed out.'))
      .mockResolvedValueOnce(ok(undefined))
    const sync = () => mirrorReviewFindingThreads(mirror, repository, 497, headSha, [], new AbortController().signal, authorize, 'open', {
      fixed: [
        { fingerprint: lockFingerprint, commitSha },
      ],
    })
    await expect(sync()).resolves.toEqual({ _tag: 'Failed', message: 'GitHub timed out.' })
    await expect(sync()).resolves.toMatchObject({ _tag: 'Written', resolved: 1 })
    expect(edit).toHaveBeenCalledTimes(1)
    expect(thread.comment.body).toContain(`🟢 **Fixed in [\`eeeeeee\`](https://github.com/${repository.github}/commit/${commitSha})**\n\n~~A split sequence drops bytes~~ · \`42/100\`\n`)
    expect(reviewFindingThreadMarker(thread.comment.body)).toMatchObject({ fingerprint: lockFingerprint, summary: 'A split sequence drops bytes.', logged: true })
    expect(thread.comment.body).not.toContain('Ask an agent to verify and fix this finding')
  })

  it('resolves obsolete threads after merge without posting or closing a current finding', async () => {
    const { mirror, posted, resolved } = fakeSource([
      {
        threadId: 'obsolete',
        fingerprint: 'c'.repeat(64),
        resolved: false,
      },
      { threadId: 'current', fingerprint: clockFingerprint, resolved: false },
    ])
    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      openFinding(lockFingerprint, 'a.ts', 1),
      openFinding(clockFingerprint, 'b.ts', 2),
    ], new AbortController().signal, authorize, 'merged')
    expect(posted).toEqual([])
    expect(resolved).toEqual(['obsolete'])
  })

  it('comments each open finding on its line at the reviewed head', async () => {
    const { mirror, posted, reports } = fakeSource([])

    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      openFinding(lockFingerprint, 'test/jobs/lane.test.ts', 32),
      { _tag: 'Fixed', summary: 'Old issue' },
    ], new AbortController().signal, authorize)

    expect(posted).toEqual([
      expect.objectContaining({ headSha, path: 'test/jobs/lane.test.ts', line: 32 }),
    ])
    expect(posted[0]!.body).toContain('🟠 **Lane tests share the isolate lock** · blocks merge')
    expect(posted[0]!.body).toContain('Two tests hold the lock at once\n\n**Fix:** Reset the module state between tests')
    expect(reports).toEqual([
      {
        _tag: 'Written',
        posted: 1,
        outsideDiff: 0,
        resolved: 0,
      },
    ])
  })

  it('never opens a second thread for a finding that already has one', async () => {
    const { mirror, posted } = fakeSource([
      { threadId: 'T1', fingerprint: lockFingerprint, resolved: true },
    ])

    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      openFinding(lockFingerprint, 'a.ts', 1),
    ], new AbortController().signal, authorize)

    expect(posted).toEqual([])
  })

  it('resolves open threads whose finding the latest Review no longer reports', async () => {
    const body = `<!-- harlan-agent-kit:pr-triage -->
<!-- review-finding: ${clockFingerprint} -->
**Major (84/100): A fixture reports the wrong score**

The user sees the wrong score in this text:

**Logged (42/100):** A split sequence drops bytes.`
    const { mirror, resolved } = fakeSource([
      { threadId: 'T1', fingerprint: lockFingerprint, resolved: false },
      {
        threadId: 'T2',
        fingerprint: clockFingerprint,
        resolved: false,
        comment: { id: 10, body },
      },
      {
        threadId: 'T3',
        fingerprint: 'c'.repeat(64),
        resolved: true,
      },
    ])

    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      openFinding(lockFingerprint, 'a.ts', 1),
    ], new AbortController().signal, authorize)

    expect(resolved).toEqual(['T2'])
  })

  it('reports a failed thread read instead of hiding it', async () => {
    const { mirror, reports } = fakeSource([])
    mirror.source.listReviewFindingThreads = () => Promise.resolve(err('GitHub timed out.'))

    await mirrorReviewFindingThreads(mirror, repositoryMapping(), 497, headSha, [
      openFinding(lockFingerprint, 'a.ts', 1),
    ], new AbortController().signal, authorize)

    expect(reports).toEqual([
      { _tag: 'Failed', message: 'GitHub timed out.' },
    ])
  })
})

describe('gitHub review finding threads', () => {
  it.each([true, false])('checks GitHub confirms resolution: %s', async (isResolved) => {
    const resolved: string[] = []
    const tokens = createRepositoryTokenProvider({
      getInstallation: async () => ({ installationId: 42, repositoryName: 'example' }),
      mintToken: async input => ({
        token: JSON.stringify(input.permissions),
        permissions: input.permissions,
        expiresAt: '2126-01-01T00:00:00.000Z',
      }),
    })
    const source = createGitHubAgentSource({
      publicText: testPublicText,
      actorLogin: () => 'harlan-github-agent[bot]',
      ownAppId: 98114,
      tokens,
      createClient: (token) => {
        const permissions = JSON.parse(token) as Record<string, string>
        return {
          graphql: async (_query: string, variables: { threadId: string }) => {
            if (permissions.contents !== 'write' || permissions.pull_requests !== 'write')
              throw new Error('Resource not accessible by integration')
            resolved.push(variables.threadId)
            return {
              resolveReviewThread: {
                thread: { id: variables.threadId, isResolved },
              },
            }
          },
        } as unknown as Octokit
      },
    })

    expect(await source.resolveReviewFindingThread(repositoryMapping(), 'T1', new AbortController().signal, authorize))
      .toEqual(isResolved
        ? ok(undefined)
        : err('GitHub did not confirm the review thread was resolved.'))
    expect(resolved).toEqual(['T1'])
  })

  function github(responses: Array<number | null>, threads: unknown[] = []) {
    const createReviewComment = vi.fn((_input: Record<string, unknown>) => {
      const status = responses.shift()
      return status === null || status === undefined
        ? Promise.resolve({
            data: { id: 1 },
          })
        : Promise.reject(Object.assign(new Error('Validation Failed'), { status }))
    })
    const graphql = vi.fn((_query: string, _variables: Record<string, unknown>) => Promise.resolve({
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: threads,
          },
        },
      },
    }))
    const client = {
      graphql,
      rest: {
        pulls: { createReviewComment },
      },
    } as unknown as Octokit
    const source = createGitHubAgentSource({
      publicText: testPublicText,
      actorLogin: () => 'harlan-github-agent[bot]',
      createClient: () => client,
      ownAppId: 98114,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'app-token', expiresAt: '2026-09-30T00:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })
    return { createReviewComment, source }
  }
  const comment = {
    headSha,
    path: 'a.ts',
    line: 7,
    body: 'body',
  }

  it('falls back to a file comment when GitHub refuses the line', async () => {
    const { createReviewComment, source } = github([422, null])

    expect(await source.postReviewFindingComment(repositoryMapping(), 497, comment, new AbortController().signal, authorize)).toEqual(ok({ _tag: 'Posted' }))
    expect(createReviewComment.mock.calls.map(([input]) => [input.line, input.subject_type])).toEqual([
      [7, undefined],
      [undefined, 'file'],
    ])
  })

  it('answers OutsideDiff when GitHub refuses the file too', async () => {
    const { source } = github([422, 422])

    expect(await source.postReviewFindingComment(repositoryMapping(), 497, comment, new AbortController().signal, authorize)).toEqual(ok({ _tag: 'OutsideDiff' }))
  })

  it('keeps a Logged finding off the file when GitHub refuses the line', async () => {
    const { createReviewComment, source } = github([422, null])
    expect(await source.postReviewFindingComment(repositoryMapping(), 497, { ...comment, lineOnly: true }, new AbortController().signal, authorize)).toEqual(ok({ _tag: 'OutsideDiff' }))
    expect(createReviewComment).toHaveBeenCalledTimes(1)
  })

  it('writes nothing once the publication lost its authority', async () => {
    const { createReviewComment, source } = github([null])

    expect((await source.postReviewFindingComment(repositoryMapping(), 497, comment, new AbortController().signal, () => err('Lease lost.')))._tag).toBe('Err')
    expect(createReviewComment).not.toHaveBeenCalled()
  })

  it('reads only the finding threads this App opened', async () => {
    const marked = `<!-- harlan-agent-kit:pr-triage -->\n<!-- review-finding: ${lockFingerprint} -->\n**Open:** x`
    const { source } = github([], [
      {
        id: 'T1',
        isResolved: false,
        comments: {
          nodes: [
            {
              fullDatabaseId: '4640421240',
              body: marked,
              author: { login: 'harlan-github-agent' },
            },
          ],
        },
      },
      {
        id: 'T2',
        isResolved: false,
        comments: {
          nodes: [
            {
              body: marked,
              author: { login: 'someone-else' },
            },
          ],
        },
      },
      {
        id: 'T3',
        isResolved: true,
        comments: {
          nodes: [
            {
              body: 'A person asks a question.',
              author: { login: 'harlan-github-agent' },
            },
          ],
        },
      },
    ])

    expect(await source.listReviewFindingThreads(repositoryMapping(), 497, new AbortController().signal))
      .toEqual(ok([
        {
          threadId: 'T1',
          fingerprint: lockFingerprint,
          resolved: false,
          comment: { id: 4_640_421_240, body: marked },
        },
      ]))
  })
})
