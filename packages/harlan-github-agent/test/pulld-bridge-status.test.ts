import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createPulldBridgeProbe,
  isValidPulldRepo,
  normalizeGitHubRunUrl,
  normalizePulldRelayUrl,
  parsePulldRelayHealth,
  parsePulldRelayPs,
  pulldJobUrl,
  resolvePulldBridgeConfig,
  resolvePulldBridgeSecret,
  resolvePulldRelayUrl,
} from '../src/pulld-bridge-status.ts'

describe('pulld bridge status probe', () => {
  it('normalizes HTTPS and loopback HTTP relay URLs and rejects insecure remotes', () => {
    expect(normalizePulldRelayUrl('https://pulld-relay.harlanzw.workers.dev/v1/')).toBe('https://pulld-relay.harlanzw.workers.dev')
    expect(normalizePulldRelayUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
    expect(normalizePulldRelayUrl('http://example.com')).toBeNull()
    expect(normalizePulldRelayUrl('https://user:pass@example.com')).toBeNull()
  })

  it('resolves relay URL from env or bridge.env without exposing secrets and honors last assignment', () => {
    expect(resolvePulldRelayUrl({ PULLD_RELAY_URL: 'https://relay.example.com/v1' })).toBe('https://relay.example.com')

    const dir = mkdtempSync(join(tmpdir(), 'pulld-bridge-env-'))
    try {
      const file = join(dir, 'bridge.env')
      writeFileSync(
        file,
        '# comment\nPULLD_BRIDGE_SECRET=topsecret\nPULLD_RELAY_URL="https://old-relay.example.com"\nPULLD_RELAY_URL="https://pulld-relay.harlanzw.workers.dev"\n',
        'utf8',
      )
      expect(resolvePulldRelayUrl({}, file)).toBe('https://pulld-relay.harlanzw.workers.dev')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('classifies Connected, NoWorkers, and Unavailable health payloads with provider readiness', () => {
    const at = '2026-12-04T00:00:00.000Z'
    expect(parsePulldRelayHealth('https://relay.test', {
      ok: true,
      connectedWorkers: 2,
      activeJobs: 1,
      providers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: true,
          detail: 'Authenticated.',
        },
        {
          kind: 'codex',
          id: 'local:codex',
          ready: false,
          detail: 'Run codex login.',
        },
      ],
    }, at)).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://relay.test',
      connectedWorkers: 2,
      activeJobs: 1,
      providers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: true,
          detail: 'Authenticated.',
        },
        {
          kind: 'codex',
          id: 'local:codex',
          ready: false,
          detail: 'Run codex login.',
        },
      ],
      checkedAt: at,
    })
    expect(parsePulldRelayHealth('https://relay.test', { ok: true, connectedWorkers: 0, activeJobs: 0 }, at)).toEqual({
      _tag: 'NoWorkers',
      relayUrl: 'https://relay.test',
      activeJobs: 0,
      providers: [],
      checkedAt: at,
    })
    expect(parsePulldRelayHealth('https://relay.test', { ok: false }, at)).toMatchObject({
      _tag: 'Unavailable',
      relayUrl: 'https://relay.test',
    })
  })

  it('polls relay /health with redirect error, body cap, and stable checkedAt on unchanged polls', async () => {
    let tick = 0
    const timestamps = [
      new Date('2026-12-04T00:00:00.000Z'),
      new Date('2026-12-04T00:00:15.000Z'),
      new Date('2026-12-04T00:00:30.000Z'),
      new Date('2026-12-04T00:00:45.000Z'),
    ]
    let mode: 'ok' | 'http-502' | 'oversize' = 'ok'
    let sawRedirect: string | undefined
    const probe = createPulldBridgeProbe({
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      now: () => timestamps[Math.min(tick++, timestamps.length - 1)]!,
      maxBodyBytes: 256,
      fetch: async (input, init) => {
        expect(String(input)).toBe('https://pulld-relay.harlanzw.workers.dev/health')
        sawRedirect = init?.redirect
        if (mode === 'ok') {
          return new Response(JSON.stringify({
            ok: true,
            connectedWorkers: 1,
            activeJobs: 0,
            providers: [
              { kind: 'claude', id: 'local:claude', ready: true },
            ],
          }), { status: 200 })
        }
        if (mode === 'oversize')
          return new Response('x'.repeat(512), { status: 200 })
        return new Response('down', { status: 502 })
      },
    })

    const first = await probe.refresh()
    expect(sawRedirect).toBe('error')
    expect(first).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [
        { kind: 'claude', id: 'local:claude', ready: true },
      ],
      checkedAt: timestamps[0]!.toISOString(),
    })

    // Unchanged telemetry preserves checkedAt so dashboard SSE avoids redundant diffs.
    const unchanged = await probe.refresh()
    expect(unchanged.checkedAt).toBe(timestamps[0]!.toISOString())

    mode = 'oversize'
    const oversized = await probe.refresh()
    expect(oversized).toMatchObject({
      _tag: 'Unavailable',
      reason: 'Relay health response exceeded size limit.',
    })

    mode = 'http-502'
    const failed = await probe.refresh()
    expect(failed).toMatchObject({
      _tag: 'Unavailable',
      reason: 'Relay health returned HTTP 502.',
    })
    probe.stop()
  })

  it('resolves bridge secret from env or bridge.env, honors last assignment, and rejects header newlines', () => {
    expect(resolvePulldBridgeSecret({ PULLD_BRIDGE_SECRET: '  env-secret  ' })).toBe('env-secret')
    expect(resolvePulldBridgeSecret({ PULLD_BRIDGE_SECRET: 'bad\nsecret' })).toBeNull()

    const dir = mkdtempSync(join(tmpdir(), 'pulld-bridge-secret-'))
    try {
      const file = join(dir, 'bridge.env')
      writeFileSync(
        file,
        '# comment\nPULLD_BRIDGE_SECRET="first-secret"\nPULLD_RELAY_URL=https://relay.example.com\nPULLD_BRIDGE_SECRET=\'final-secret\'\n',
        'utf8',
      )
      expect(resolvePulldBridgeSecret({}, file)).toBe('final-secret')
      expect(resolvePulldBridgeConfig({}, file)).toEqual({
        relayUrl: 'https://relay.example.com',
        bridgeSecret: 'final-secret',
      })
      // Matching env relay URL may reuse the stored bridge.env secret.
      expect(resolvePulldBridgeSecret({ PULLD_RELAY_URL: 'https://relay.example.com/v1/' }, file)).toBe('final-secret')
      expect(resolvePulldBridgeConfig({ PULLD_RELAY_URL: 'https://relay.example.com/v1/' }, file)).toEqual({
        relayUrl: 'https://relay.example.com',
        bridgeSecret: 'final-secret',
      })
      // A URL-only override to a different relay must never reuse the stored bridge.env secret.
      expect(resolvePulldBridgeSecret({ PULLD_RELAY_URL: 'https://other-relay.example.com' }, file)).toBeNull()
      expect(resolvePulldBridgeConfig({ PULLD_RELAY_URL: 'https://other-relay.example.com' }, file)).toEqual({
        relayUrl: 'https://other-relay.example.com',
        bridgeSecret: null,
      })
      // An explicit matching env secret still works with a URL override.
      expect(resolvePulldBridgeSecret({
        PULLD_RELAY_URL: 'https://other-relay.example.com',
        PULLD_BRIDGE_SECRET: 'override-secret',
      }, file)).toBe('override-secret')
      expect(resolvePulldBridgeConfig({
        PULLD_RELAY_URL: 'https://other-relay.example.com',
        PULLD_BRIDGE_SECRET: 'override-secret',
      }, file)).toEqual({
        relayUrl: 'https://other-relay.example.com',
        bridgeSecret: 'override-secret',
      })

      const secretOnlyFile = join(dir, 'secret-only.env')
      writeFileSync(secretOnlyFile, 'PULLD_BRIDGE_SECRET="orphan-secret"\n', 'utf8')
      expect(resolvePulldBridgeSecret({}, secretOnlyFile)).toBeNull()
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses /v1/ps daemons, providers, active jobs, and latest 15 terminal jobs without extra fields', () => {
    const at = '2026-12-13T03:00:00.000Z'
    const terminalJobs = Array.from({ length: 18 }, (_, index) => ({
      id: `job-done-${index}`,
      repo: 'harlan-zw/harlan-agent-kit',
      trigger: 'pr_review',
      trustTier: 'trusted',
      backend: 'claude',
      state: index % 2 === 0
        ? 'succeeded'
        : 'failed',
      daemonId: 'daemon-hogwild',
      createdAt: 1_765_000_000_000 + index * 1_000,
      updatedAt: 1_765_000_100_000 + index * 1_000,
      lastSeq: 42,
    }))

    const status = parsePulldRelayPs('https://relay.test', {
      ok: true,
      daemons: [
        {
          daemonId: 'daemon-hogwild',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 1,
          drivers: [
            {
              kind: 'claude',
              id: 'local:claude',
              ready: false,
              detail: 'Expired.',
            },
            { kind: 'codex', id: 'local:codex', ready: true },
          ],
          pausedLanes: ['review', 'patch', 'review', 'unknown'],
          pauseReason: '  All ready providers reached their usage limit.  ',
          connectedAt: 1_765_000_000_000,
        },
        {
          daemonId: 'daemon-desktop',
          hostname: 'desktop',
          maxConcurrency: 2,
          activeJobs: 0,
          drivers: [
            {
              kind: 'claude',
              id: 'local:claude',
              ready: true,
              detail: 'Authenticated.',
            },
          ],
          connectedAt: 1_765_000_010_000,
        },
      ],
      jobs: [
        ...terminalJobs,
        {
          id: 'job-queued',
          repo: 'harlan-zw/harlan-agent-kit',
          trigger: 'repair',
          trustTier: 'trusted',
          backend: 'codex',
          state: 'queued',
          createdAt: 1_765_000_200_000,
          updatedAt: 1_765_000_200_000,
          lastSeq: 0,
        },
        {
          id: 'job-running',
          repo: 'harlan-zw/pulld',
          trigger: 'pr_review',
          trustTier: 'trusted',
          backend: 'claude',
          state: 'running',
          daemonId: 'daemon-hogwild',
          createdAt: 1_765_000_210_000,
          updatedAt: 1_765_000_250_000,
          lastSeq: 19,
        },
      ],
    }, at)

    expect(status._tag).toBe('Connected')
    if (status._tag !== 'Connected')
      throw new Error('expected Connected')

    expect(status.connectedWorkers).toBe(2)
    expect(status.activeJobs).toBe(1)
    expect(status.providers).toEqual([
      {
        kind: 'claude',
        id: 'local:claude',
        ready: true,
        detail: 'Authenticated.',
      },
      { kind: 'codex', id: 'local:codex', ready: true },
    ])
    expect(status.daemons).toHaveLength(2)
    expect(status.daemons?.[0]).toEqual({
      daemonId: 'daemon-hogwild',
      hostname: 'hogwild',
      maxConcurrency: 4,
      activeJobs: 1,
      drivers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: false,
          detail: 'Expired.',
        },
        { kind: 'codex', id: 'local:codex', ready: true },
      ],
      pausedLanes: ['review', 'patch'],
      pauseReason: 'All ready providers reached their usage limit.',
    })
    // 2 active jobs (running before queued) + 15 newest terminal jobs = 17 total
    expect(status.jobs).toHaveLength(17)
    expect(status.jobs?.[0]).toEqual({
      id: 'job-running',
      repo: 'harlan-zw/pulld',
      trigger: 'pr_review',
      backend: 'claude',
      state: 'running',
      daemonId: 'daemon-hogwild',
      createdAt: new Date(1_765_000_210_000).toISOString(),
      updatedAt: new Date(1_765_000_250_000).toISOString(),
    })
    expect(status.jobs?.[1]?.id).toBe('job-queued')
    expect(status.jobs?.[2]?.id).toBe('job-done-17')
    expect(status.jobs?.[16]?.id).toBe('job-done-3')
    expect(JSON.stringify(status)).not.toContain('trustTier')
    expect(JSON.stringify(status)).not.toContain('lastSeq')

    const noWorkers = parsePulldRelayPs('https://relay.test', { ok: true, daemons: [], jobs: [] }, at)
    expect(noWorkers).toEqual({
      _tag: 'NoWorkers',
      relayUrl: 'https://relay.test',
      activeJobs: 0,
      providers: [],
      daemons: [],
      jobs: [],
      checkedAt: at,
    })
  })

  it('polls /v1/ps with bearer auth, ignores running updatedAt churn, never leaks secret, and falls back to /health on 401/403/404', async () => {
    let tick = 0
    const timestamps = [
      new Date('2026-12-13T03:00:00.000Z'),
      new Date('2026-12-13T03:00:15.000Z'),
      new Date('2026-12-13T03:00:30.000Z'),
      new Date('2026-12-13T03:00:45.000Z'),
    ]
    let mode: 'running-1' | 'running-2' | 'done' | 'unauth' = 'running-1'
    const requests: Array<{ url: string, auth: string | null }> = []
    const secret = 'super-secret-bridge-token'

    const probe = createPulldBridgeProbe({
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      bridgeSecret: secret,
      now: () => timestamps[Math.min(tick++, timestamps.length - 1)]!,
      fetch: async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        requests.push({
          url,
          auth: headers.get('authorization'),
        })

        if (url.endsWith('/v1/ps')) {
          if (mode === 'unauth')
            return new Response('unauthorized', { status: 401 })
          const runningState = mode === 'done'
            ? 'succeeded'
            : 'running'
          const updatedAt = mode === 'running-1'
            ? 1_765_000_010_000
            : mode === 'running-2'
              ? 1_765_000_025_000
              : 1_765_000_040_000
          return new Response(JSON.stringify({
            ok: true,
            daemons: [
              {
                daemonId: 'daemon-1',
                hostname: 'hogwild',
                maxConcurrency: 4,
                activeJobs: mode === 'done'
                  ? 0
                  : 1,
                drivers: [
                  { kind: 'claude', id: 'local:claude', ready: true },
                ],
                connectedAt: 1_765_000_000_000,
              },
            ],
            jobs: [
              {
                id: 'job-1',
                repo: 'harlan-zw/harlan-agent-kit',
                trigger: 'pr_review',
                trustTier: 'trusted',
                backend: 'claude',
                state: runningState,
                daemonId: 'daemon-1',
                createdAt: 1_765_000_005_000,
                updatedAt,
                lastSeq: mode === 'running-2'
                  ? 99
                  : 12,
              },
            ],
          }), { status: 200 })
        }

        return new Response(JSON.stringify({
          ok: true,
          connectedWorkers: 1,
          activeJobs: 0,
          providers: [
            { kind: 'claude', id: 'local:claude', ready: true },
          ],
        }), { status: 200 })
      },
    })

    const first = await probe.refresh()
    expect(first._tag).toBe('Connected')
    expect(first.checkedAt).toBe(timestamps[0]!.toISOString())
    expect(JSON.stringify(first)).not.toContain(secret)
    expect(requests[0]).toEqual({
      url: 'https://pulld-relay.harlanzw.workers.dev/v1/ps',
      auth: `Bearer ${secret}`,
    })

    // Running job updatedAt / lastSeq tick does not trigger state churn.
    mode = 'running-2'
    const second = await probe.refresh()
    expect(second.checkedAt).toBe(timestamps[0]!.toISOString())

    // State transition to succeeded updates checkedAt and job state.
    mode = 'done'
    const third = await probe.refresh()
    expect(third.checkedAt).toBe(timestamps[2]!.toISOString())
    if (third._tag === 'Connected') {
      expect(third.activeJobs).toBe(0)
      expect(third.jobs?.[0]?.state).toBe('succeeded')
    }

    // 401 on /v1/ps gracefully falls back to unauthenticated /health.
    mode = 'unauth'
    const fallback = await probe.refresh()
    expect(fallback).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [
        { kind: 'claude', id: 'local:claude', ready: true },
      ],
      checkedAt: timestamps[3]!.toISOString(),
    })
    expect(requests.at(-1)).toEqual({
      url: 'https://pulld-relay.harlanzw.workers.dev/health',
      auth: null,
    })
    expect(JSON.stringify(fallback)).not.toContain(secret)
    probe.stop()
  })

  it.each([401, 403, 404])('falls back to /health when /v1/ps returns HTTP %i', async (statusCode) => {
    const urls: string[] = []
    const probe = createPulldBridgeProbe({
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      bridgeSecret: 'secret-token',
      now: () => new Date('2026-12-13T03:00:00.000Z'),
      fetch: async (input) => {
        const url = String(input)
        urls.push(url)
        if (url.endsWith('/v1/ps'))
          return new Response('rejected', { status: statusCode })
        return new Response(JSON.stringify({
          ok: true,
          connectedWorkers: 1,
          activeJobs: 2,
          providers: [],
        }), { status: 200 })
      },
    })

    const result = await probe.refresh()
    expect(urls).toEqual([
      'https://pulld-relay.harlanzw.workers.dev/v1/ps',
      'https://pulld-relay.harlanzw.workers.dev/health',
    ])
    expect(result).toMatchObject({ _tag: 'Connected', connectedWorkers: 1, activeJobs: 2 })
    probe.stop()
  })

  it('parses optional prNumber, issueNumber, and GitHub runUrl from /v1/ps jobs while rejecting invalid values', () => {
    const at = '2026-12-13T04:00:00.000Z'
    const status = parsePulldRelayPs('https://relay.test', {
      ok: true,
      daemons: [
        {
          daemonId: 'd1',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 1,
          drivers: [],
        },
      ],
      jobs: [
        {
          id: 'job-pr',
          repo: 'harlan-zw/pulld',
          trigger: 'pr_review',
          backend: 'claude',
          state: 'running',
          prNumber: 125,
          runUrl: 'https://github.com/harlan-zw/pulld/actions/runs/987654',
          createdAt: 1_765_000_010_000,
          updatedAt: 1_765_000_020_000,
        },
        {
          id: 'job-issue',
          repo: 'harlan-zw/harlan-agent-kit',
          trigger: 'issue_triage',
          backend: 'codex',
          state: 'queued',
          issueNumber: 42,
          prNumber: 0,
          runUrl: 'https://evil.example/harlan-zw/harlan-agent-kit/actions/runs/1',
          createdAt: 1_765_000_005_000,
          updatedAt: 1_765_000_005_000,
        },
        {
          id: 'job-invalid',
          repo: 'harlan-zw/mdream',
          trigger: 'daily-checkin',
          backend: 'claude',
          state: 'succeeded',
          prNumber: -3,
          issueNumber: 1.5,
          runUrl: 'javascript:alert(1)',
          createdAt: 1_765_000_001_000,
          updatedAt: 1_765_000_002_000,
        },
      ],
    }, at)

    expect(status._tag).toBe('Connected')
    if (status._tag !== 'Connected')
      throw new Error('expected Connected')

    expect(status.jobs?.[0]).toMatchObject({
      id: 'job-pr',
      prNumber: 125,
      runUrl: 'https://github.com/harlan-zw/pulld/actions/runs/987654',
    })
    expect(status.jobs?.[0]?.issueNumber).toBeUndefined()

    expect(status.jobs?.[1]).toMatchObject({
      id: 'job-issue',
      issueNumber: 42,
    })
    expect(status.jobs?.[1]?.prNumber).toBeUndefined()
    expect(status.jobs?.[1]?.runUrl).toBeUndefined()

    expect(status.jobs?.[2]?.prNumber).toBeUndefined()
    expect(status.jobs?.[2]?.issueNumber).toBeUndefined()
    expect(status.jobs?.[2]?.runUrl).toBeUndefined()
  })

  it('computes safe GitHub deep links with runUrl -> PR -> Issue -> Actions priority and strict validation', () => {
    expect(isValidPulldRepo('harlan-zw/pulld')).toBe(true)
    expect(isValidPulldRepo('../bad')).toBe(false)
    expect(isValidPulldRepo('owner/repo/extra')).toBe(false)

    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/actions/runs/123')).toBe('https://github.com/harlan-zw/pulld/actions/runs/123')
    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/actions/runs/123/job/456')).toBe('https://github.com/harlan-zw/pulld/actions/runs/123/job/456')
    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/pull/125')).toBe('https://github.com/harlan-zw/pulld/pull/125')
    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/issues/42')).toBe('https://github.com/harlan-zw/pulld/issues/42')
    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/settings')).toBeUndefined()
    expect(normalizeGitHubRunUrl('http://github.com/harlan-zw/pulld/actions/runs/123')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://github.com/')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://github.com/login')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://github.com/harlan-zw/pulld/../evil')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://user@github.com/harlan-zw/pulld/pull/1')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://github.com:8443/harlan-zw/pulld/pull/1')).toBeUndefined()
    expect(normalizeGitHubRunUrl('https://evil.com/harlan-zw/pulld/pull/1')).toBeUndefined()

    expect(pulldJobUrl({
      repo: 'harlan-zw/pulld',
      prNumber: 125,
      issueNumber: 9,
      runUrl: 'https://github.com/harlan-zw/pulld/actions/runs/555',
    })).toBe('https://github.com/harlan-zw/pulld/actions/runs/555')

    expect(pulldJobUrl({
      repo: 'harlan-zw/pulld',
      prNumber: 125,
      issueNumber: 9,
    })).toBe('https://github.com/harlan-zw/pulld/pull/125')

    expect(pulldJobUrl({
      repo: 'harlan-zw/pulld',
      issueNumber: 9,
    })).toBe('https://github.com/harlan-zw/pulld/issues/9')

    expect(pulldJobUrl({
      repo: 'harlan-zw/pulld',
    })).toBe('https://github.com/harlan-zw/pulld/actions')

    expect(pulldJobUrl({
      repo: '../escape',
      prNumber: 125,
    })).toBeNull()

    expect(pulldJobUrl({
      repo: 'harlan-zw/pulld',
      prNumber: 125,
      runUrl: 'https://evil.com/phish',
    })).toBe('https://github.com/harlan-zw/pulld/pull/125')
  })
})
