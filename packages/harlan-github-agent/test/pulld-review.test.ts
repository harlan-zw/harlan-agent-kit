import { expect, it } from 'vitest'
import { createPulldReviewReader } from '../src/pulld-review.ts'
import { ok } from '../src/result.ts'
import { pullRequestItem } from './fixtures.ts'

const pull = pullRequestItem({
  headSha: 'a'.repeat(40),
  baseSha: 'b'.repeat(40),
})
const check = {
  name: 'pulld / review',
  head_sha: pull.headSha,
  status: 'completed',
  conclusion: 'success',
  app: { id: 73, slug: 'reviewer' },
}
const live = {
  state: 'open',
  head: { sha: pull.headSha },
  base: { ref: pull.baseRef, sha: pull.baseSha },
}

function read(decision: unknown, changes: { run?: typeof check, live?: typeof live, truncated?: boolean } = {}) {
  const reader = createPulldReviewReader({
    tokens: {
      getToken: async () => ok({ token: 'read-only', expiresAt: '2028-01-01T00:00:00Z' }),
      invalidate: () => undefined,
    },
    appId: 73,
    resolve: input => input.trust.appId === 73 && input.complete
      ? decision
      : { status: 'unverified' },
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/check-runs')) {
        return Response.json({
          total_count: 1,
          check_runs: [changes.run ?? check],
        })
      }
      if (url.pathname.endsWith('/comments')) {
        return Response.json([
          { id: 7 },
        ], changes.truncated
          ? {
              headers: { link: '<https://other.example/page>; rel="next"' },
            }
          : {})
      }
      if (url.pathname.endsWith('/pulls/24'))
        return Response.json(changes.live ?? live)
      throw new Error('Unexpected read')
    },
  })
  return reader(pull, AbortSignal.timeout(1000))
}

it('returns Ready only for a completed current review with a successful check', async () => {
  expect(await read({ status: 'completed', verdict: 'ready', commentId: 7 })).toMatchObject({ _tag: 'Ready' })
})

it.each([
  'review',
  'delicate',
  'blocked',
  'dismiss',
])('surfaces %s with the review link', async (verdict) => {
  expect(await read({ status: 'completed', verdict, commentId: 7 })).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining('https://github.com/harlan-zw/example/pull/24#issuecomment-7'),
  })
})

it.each([
  {
    run: { ...check, conclusion: 'failure' },
  },
  {
    run: {
      ...check,
      app: { id: 77, slug: 'unrelated' },
    },
  },
  { truncated: true },
])('withholds readiness without trusted evidence %j', async (change) => {
  expect(await read({ status: 'completed', verdict: 'ready' }, change)).toMatchObject({ _tag: 'ActionRequired' })
})

it('links the earlier blocker when a retry is incomplete', async () => {
  expect(await read({
    status: 'incomplete',
    commentId: 9,
    previousBlocker: { commentId: 7 },
  })).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining('https://github.com/harlan-zw/example/pull/24#issuecomment-7'),
  })
})

it('waits for the Journal when GitHub has a different base', async () => {
  expect(await read({ status: 'completed', verdict: 'ready' }, {
    live: {
      ...live,
      base: {
        ...live.base,
        sha: 'd'.repeat(40),
      },
    },
  })).toEqual({ _tag: 'Open' })
})
