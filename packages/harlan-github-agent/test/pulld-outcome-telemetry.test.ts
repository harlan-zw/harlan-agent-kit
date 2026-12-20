import { describe, expect, it } from 'vitest'
import { collectAgentRetroEvidence } from '../src/agent-retro.ts'
import { createGitHubRateLimitGate } from '../src/github-rate-limit.ts'
import { collectPulldOutcomeTelemetryFromGitHub } from '../src/pulld-outcome-telemetry.ts'
import { err, ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'

const now = new Date('2026-12-20T00:00:00Z')
const mergedAt = '2026-12-18T00:00:00Z'
const first = {
  number: 11,
  headRefOid: 'a'.repeat(40),
  title: 'fix: handle empty results',
  createdAt: '2026-12-17T00:00:00Z',
  updatedAt: mergedAt,
  mergedAt,
  autoMergeRequest: { enabledAt: mergedAt },
}

function page(nodes: unknown[], hasNextPage = false) {
  return Response.json({
    data: {
      repository: {
        pullRequests: {
          nodes,
          pageInfo: { hasNextPage, endCursor: 'next' },
        },
      },
    },
  })
}

function collect(fetch: typeof globalThis.fetch, repositories = ['owner/project']) {
  return collectPulldOutcomeTelemetryFromGitHub({
    now: () => now,
    repositories,
    signal: new AbortController().signal,
    tokens: {
      getToken: async () => ok({ token: 'controller-secret', expiresAt: '2027-01-01T00:00:00Z' }),
      invalidate: () => undefined,
    },
    fetch,
  })
}

describe('pulldemon outcome evidence', () => {
  it('reports PR creation to merge from the GitHub collector without inferring a push or review', async () => {
    const result = await collect(async () => page([first]))
    const store = openJournalStore(':memory:')
    try {
      const report = collectAgentRetroEvidence(store, now, {
        ...result,
        records: result.records.map(record => ({ ...record, reviewRounds: 0 })),
      })
      expect(report.dxFunnel.last7Days).toMatchObject({
        reviewedPullRequests: 0,
        medianHoursOpenToMerge: 24,
      })
      expect(report.dxFunnel.last7Days).not.toHaveProperty('medianHoursFirstPushToMerge')
    }
    finally {
      store.close()
    }
  })

  it('replaces a rejected grant once and reuses it for later pages', async () => {
    const seen: string[] = []
    let invalidations = 0
    const result = await collectPulldOutcomeTelemetryFromGitHub({
      now: () => now,
      repositories: ['owner/project'],
      signal: new AbortController().signal,
      tokens: {
        getToken: async () => ok({
          token: invalidations ? 'fresh' : 'stale',
          expiresAt: now.toISOString(),
        }),
        invalidate: () => { invalidations++ },
      },
      fetch: async (_, init) => {
        seen.push(new Headers(init?.headers).get('authorization') ?? '')
        return seen.length === 1
          ? new Response(null, { status: 401 })
          : page([first], seen.length === 2)
      },
    })
    expect(seen).toEqual(['Bearer stale', 'Bearer fresh', 'Bearer fresh'])
    expect(invalidations).toBe(1)
    expect(result.status).toBe('complete')
  })

  it.each([403, 429])('reports a %i quota hold before REST fallback and keeps failure reasons safe', async (status) => {
    let requests = 0
    const holds: unknown[] = []
    let invalidations = 0
    const result = await collectPulldOutcomeTelemetryFromGitHub({
      now: () => now,
      repositories: ['owner/private', 'owner/limited'],
      signal: new AbortController().signal,
      tokens: {
        getToken: async repository => repository === 'owner/private'
          ? err({ repository, message: 'private-error' })
          : ok({
              token: 'controller-secret',
              expiresAt: now.toISOString(),
            }),
        invalidate: () => { invalidations++ },
        rateLimited: (repo, limit) => holds.push([repo, limit]),
      },
      fetch: async () => {
        requests++
        return new Response('private-body', {
          status,
          headers: { 'retry-after': '75' },
        })
      },
    })
    expect(holds).toEqual([
      [
        'owner/limited',
        { _tag: 'Secondary', retryAfterSeconds: 75 },
      ],
    ])
    expect(requests).toBe(1)
    expect(invalidations).toBe(0)
    expect(result.status).toBe('unavailable')
    expect(result.reason).toMatch(/owner\/private.*grant.*owner\/limited.*rate limit/i)
    expect(JSON.stringify(result)).not.toMatch(/private-error|controller-secret|private-body/)
  })

  it.each(['http', 'graphql'])('holds later repositories on a shared %s quota without another request', async (kind) => {
    const gate = createGitHubRateLimitGate({
      now: () => now,
    })
    const tokens = gate.guard({
      getToken: async () => ok({
        token: 'controller-secret',
        expiresAt: now.toISOString(),
      }),
      invalidate: () => undefined,
    }, () => ({ _tag: 'Installation', owner: 'owner' }))
    let requests = 0
    const result = await collectPulldOutcomeTelemetryFromGitHub({
      now: () => now,
      repositories: ['owner/first', 'owner/second'],
      signal: new AbortController().signal,
      tokens,
      fetch: async () => {
        requests++
        const headers = {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(now.getTime() / 1000 + 90),
        }
        return kind === 'http'
          ? new Response(null, { status: 403, headers })
          : Response.json({
              errors: [
                { type: 'RATE_LIMITED' },
              ],
            }, { headers })
      },
    })
    expect(requests).toBe(1)
    expect(gate.read()[0]?.kind).toBe('Primary')
    expect(result.reason).toMatch(/owner\/first rate limited.*owner\/second rate limited/)
  })

  it('keeps the configured repository spelling and the read grant when deduplicating', async () => {
    const grants: string[] = []
    const result = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['Owner/Project', 'owner/project'],
      signal: new AbortController().signal,
      now: () => now,
      tokens: {
        getToken: async (repo, access) => {
          grants.push(`${repo} ${access}`)
          return ok({ token: 'controller-secret', expiresAt: '2027-01-01T00:00:00Z' })
        },
        invalidate: () => undefined,
      },
      fetch: async () => page([]),
    })
    expect(grants).toEqual(['Owner/Project read'])
    expect(result.status).toBe('complete')
  })

  it('never substitutes a clean local history for an empty live sample', async () => {
    const result = await collect(async () => page([]))
    const store = openJournalStore(':memory:')
    try {
      const report = collectAgentRetroEvidence(store, now, result)
      expect(report.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
      expect(report.coverage.outcomeHealth).toBe('incomplete')
    }
    finally {
      store.close()
    }
  })

  it('counts the affected merge once and keeps a raw review out of the report', async () => {
    const telemetry = await collect(async () => page([
      {
        ...first,
        number: 12,
        title: 'Revert "handle empty results"',
        body: 'Reverts #11',
        headRefOid: 'b'.repeat(40),
        mergedAt: '2026-12-19T00:00:00Z',
        autoMergeRequest: null,
      },
      {
        ...first,
        body: 'private-payload',
        reviews: {
          nodes: [
            {
              state: 'APPROVED',
              submittedAt: mergedAt,
              author: { login: 'maintainer' },
            },
          ],
        },
      },
    ]), ['owner/project', 'Owner/Project'])
    const store = openJournalStore(':memory:')
    try {
      const report = collectAgentRetroEvidence(store, now, telemetry)
      expect(report.outcomeHealth.last7Days).toMatchObject({
        mergedCount: 2,
        revertCount: 1,
        revertedAutoMergedCount: 1,
      })
      expect(report.outcomeHealth.circuitBreaker._tag).toBe('Tripped')
      expect(report.dxFunnel.last7Days.medianHoursFirstReviewToMerge).toBeNull()
      expect(JSON.stringify(report)).not.toMatch(/controller-secret|private-payload/)
    }
    finally {
      store.close()
    }
  })

  it('limits pagination and keeps partial evidence from declaring fleet health', async () => {
    let requests = 0
    const telemetry = await collect(async () => {
      requests++
      return page([first], true)
    })
    expect(requests).toBe(3)
    expect(telemetry.status).toBe('incomplete')
    const store = openJournalStore(':memory:')
    try {
      const report = collectAgentRetroEvidence(store, now, telemetry)
      expect(report.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
      expect(report.coverage.dxFunnel).toBe('incomplete')
    }
    finally {
      store.close()
    }
  })

  it('rejects malformed REST pages before declaring a clean fleet', async () => {
    const result = await collect(async (url, init) => {
      if (String(init?.body).includes('healthy'))
        return page([first])
      if (String(url).endsWith('/graphql'))
        return new Response(null, { status: 404 })
      return Response.json({ unexpected: true })
    }, ['owner/healthy', 'owner/broken'])
    const store = openJournalStore(':memory:')
    try {
      expect(result.status).toBe('incomplete')
      expect(result.reason).toContain('owner/broken')
      expect(collectAgentRetroEvidence(store, now, result).outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
    }
    finally {
      store.close()
    }
  })

  it('retains successful repositories and excludes credentials from failure details', async () => {
    const telemetry = await collect(async (url, init) => {
      if (String(init?.body).includes('project'))
        return page([first])
      return new Response('controller-secret', { status: 403 })
    }, ['owner/other', 'owner/project'])
    expect(telemetry.status).toBe('incomplete')
    expect(telemetry.records).toHaveLength(1)
    expect(telemetry.reason).toMatch(/owner\/other.*auth/i)
    expect(JSON.stringify(telemetry)).not.toContain('controller-secret')
    const unavailable = await collect(async () => new Response(null, { status: 403 }))
    expect(unavailable.status).toBe('unavailable')
  })
})
