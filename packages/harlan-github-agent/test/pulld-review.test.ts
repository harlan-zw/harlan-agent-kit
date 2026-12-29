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

function overview(result: string, id = 7, appId = 73) {
  const data = Buffer.from(JSON.stringify({ result, problems: [] })).toString('base64')
  return {
    id,
    updated_at: '2026-01-01T00:00:00Z',
    performed_via_github_app: { id: appId },
    user: { login: 'reviewer[bot]' },
    body: [
      `<!-- pulld:overview:pr-${pull.number} -->`,
      `<!-- pulld:reviewed-sha:${pull.headSha} -->`,
      `<!-- pulld:reviewed-base-sha:${pull.baseSha} -->`,
      `<!-- pulld:reviewed-base:${pull.baseRef} -->`,
      `<!-- pulld:result:v1:${data} -->`,
    ].join('\n'),
  }
}

function read(comments: ReturnType<typeof overview>[], changes: { run?: typeof check, live?: typeof live, truncated?: boolean, branchSha?: string } = {}) {
  const reader = createPulldReviewReader({
    tokens: {
      getToken: async () => ok({ token: 'read-only', expiresAt: '2028-01-01T00:00:00Z' }),
      invalidate: () => undefined,
    },
    appId: 73,
    fetch: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/check-runs')) {
        return Response.json({
          total_count: 1,
          check_runs: [changes.run ?? check],
        })
      }
      if (url.pathname.endsWith('/comments')) {
        return Response.json(comments, changes.truncated
          ? {
              headers: { link: '<https://other.example/page>; rel="next"' },
            }
          : {})
      }
      if (url.pathname.endsWith('/pulls/24'))
        return Response.json(changes.live ?? live)
      if (url.pathname.endsWith('/branches/main')) {
        return Response.json({
          commit: { sha: changes.branchSha ?? pull.baseSha },
        })
      }
      throw new Error('Unexpected read')
    },
  })
  return reader(pull, AbortSignal.timeout(1000))
}

it('returns Ready only for a completed current review with a successful check', async () => {
  expect(await read([
    overview('ready'),
  ])).toMatchObject({ _tag: 'Ready' })
})

it('does not mix a check with another publisher’s review', async () => {
  expect(await read([
    overview('ready', 7, 88),
  ])).toMatchObject({ _tag: 'ActionRequired' })
})

it('uses the dedicated review App even when the Service uses a different App', async () => {
  const app = { id: 6231780, slug: 'pulld-review' }
  expect(await read([
    overview('ready', 7, app.id),
  ], {
    run: { ...check, app },
  })).toEqual({ _tag: 'Ready' })
})

it('withholds Ready when the pull request still reports the old branch tip', async () => {
  expect(await read([
    overview('ready'),
  ], {
    branchSha: 'e'.repeat(40),
  })).toMatchObject({ _tag: 'ActionRequired' })
})

it.each([
  'review',
  'delicate',
  'blocked',
  'dismiss',
])('surfaces %s with the review link', async (verdict) => {
  expect(await read([
    overview(verdict),
  ])).toMatchObject({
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
  expect(await read([
    overview('ready'),
  ], change)).toMatchObject({ _tag: 'ActionRequired' })
})

function deferred(deferredReason?: string) {
  const data = Buffer.from(JSON.stringify({ result: 'deferred', problems: [], deferredReason })).toString('base64')
  return {
    ...overview('deferred', 8),
    body: [
      `<!-- pulld:overview:pr-${pull.number} -->`,
      `<!-- pulld:retry:v1:deferred:${pull.headSha}:${pull.baseSha}:main -->`,
      `<!-- pulld:result:v1:${data} -->`,
    ].join('\n'),
  }
}

it.each([
  ['daily_budget', 'daily review limit'],
  ['paused', 'Reviews were paused'],
  ['plan_limit', 'plan limit'],
  [undefined, 'deferred the review'],
])('explains a deferred review (%s) without granting readiness', async (reason, message) => {
  expect(await read([
    deferred(reason),
  ], {
    run: { ...check, conclusion: 'neutral' },
  })).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining(message),
  })
})

it('reports the delay and links the earlier blocker', async () => {
  const result = await read([
    overview('blocked'),
    deferred('daily_budget'),
  ], {
    run: { ...check, conclusion: 'failure' },
  })
  expect(result).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringMatching(/daily review limit.*#issuecomment-7/),
  })
})

function repairCheck(outcome: string) {
  return {
    ...check,
    conclusion: 'failure',
    completed_at: '2026-01-01T00:00:01Z',
    external_id: `pulld:open-problem:pr-24:repair:v1:7:${pull.baseSha}:main:${outcome}`,
  }
}

it.each([
  ['disabled', 'Automatic repair was off'],
  ['skipped', 'Pulldemon skipped the repair'],
  ['failed', 'Automatic repair failed'],
  ['no_push', 'without a push'],
  ['pushed', 'review of the new commit'],
])('explains a %s repair while keeping the blocker', async (outcome, message) => {
  expect(await read([
    overview('blocked'),
  ], {
    run: repairCheck(outcome),
  })).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining(message),
  })
})

it('does not claim an older check attempted a repair', async () => {
  expect(await read([
    overview('blocked'),
  ], {
    run: { ...check, conclusion: 'failure' },
  })).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining('repair outcome is unknown'),
  })
})

it('waits for the new revision if a repair pushed during the read', async () => {
  expect(await read([
    overview('blocked'),
  ], {
    run: repairCheck('pushed'),
    live: {
      ...live,
      head: {
        sha: 'd'.repeat(40),
      },
    },
  })).toEqual({ _tag: 'Open' })
})

it('links the earlier blocker when a retry is incomplete', async () => {
  expect(await read([
    overview('reviewing', 9),
    overview('blocked'),
  ])).toMatchObject({
    _tag: 'ActionRequired',
    reason: expect.stringContaining('https://github.com/harlan-zw/example/pull/24#issuecomment-7'),
  })
})

it('waits for the Journal when GitHub has a different base', async () => {
  expect(await read([
    overview('ready'),
  ], {
    live: {
      ...live,
      base: {
        ...live.base,
        sha: 'd'.repeat(40),
      },
    },
  })).toEqual({ _tag: 'Open' })
})
