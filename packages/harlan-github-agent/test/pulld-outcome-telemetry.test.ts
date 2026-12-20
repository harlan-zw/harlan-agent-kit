import { describe, expect, it } from 'vitest'
import { collectAgentRetroEvidence } from '../src/agent-retro.ts'
import { collectPulldOutcomeTelemetryFromGitHub } from '../src/pulld-outcome-telemetry.ts'
import { ok } from '../src/result.ts'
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

  it('retains successful repositories and excludes credentials from failure details', async () => {
    const telemetry = await collect(async (url, init) => {
      if (String(init?.body).includes('project'))
        return page([first])
      return new Response('controller-secret', { status: 403 })
    }, ['owner/other', 'owner/project'])
    expect(telemetry.status).toBe('incomplete')
    expect(telemetry.records).toHaveLength(1)
    expect(JSON.stringify(telemetry)).not.toContain('controller-secret')
    const unavailable = await collect(async () => new Response(null, { status: 403 }))
    expect(unavailable.status).toBe('unavailable')
  })
})
