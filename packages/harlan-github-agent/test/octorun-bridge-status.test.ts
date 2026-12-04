import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createOctorunBridgeProbe,
  normalizeOctorunRelayUrl,
  parseOctorunRelayHealth,
  resolveOctorunRelayUrl,
} from '../src/octorun-bridge-status.ts'

describe('octorun bridge status probe', () => {
  it('normalizes HTTPS and loopback HTTP relay URLs and rejects insecure remotes', () => {
    expect(normalizeOctorunRelayUrl('https://octorun-relay.harlanzw.workers.dev/v1/')).toBe('https://octorun-relay.harlanzw.workers.dev')
    expect(normalizeOctorunRelayUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787')
    expect(normalizeOctorunRelayUrl('http://example.com')).toBeNull()
    expect(normalizeOctorunRelayUrl('https://user:pass@example.com')).toBeNull()
  })

  it('resolves relay URL from env or bridge.env without exposing secrets and honors last assignment', () => {
    expect(resolveOctorunRelayUrl({ OCTORUN_RELAY_URL: 'https://relay.example.com/v1' })).toBe('https://relay.example.com')

    const dir = mkdtempSync(join(tmpdir(), 'octorun-bridge-env-'))
    try {
      const file = join(dir, 'bridge.env')
      writeFileSync(
        file,
        '# comment\nOCTORUN_BRIDGE_SECRET=topsecret\nOCTORUN_RELAY_URL="https://old-relay.example.com"\nOCTORUN_RELAY_URL="https://octorun-relay.harlanzw.workers.dev"\n',
        'utf8',
      )
      expect(resolveOctorunRelayUrl({}, file)).toBe('https://octorun-relay.harlanzw.workers.dev')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('classifies Connected, NoWorkers, and Unavailable health payloads with provider readiness', () => {
    const at = '2026-12-04T00:00:00.000Z'
    expect(parseOctorunRelayHealth('https://relay.test', {
      ok: true,
      connectedWorkers: 2,
      activeJobs: 1,
      providers: [
        { kind: 'claude', id: 'local:claude', ready: true, detail: 'Authenticated.' },
        { kind: 'codex', id: 'local:codex', ready: false, detail: 'Run codex login.' },
      ],
    }, at)).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://relay.test',
      connectedWorkers: 2,
      activeJobs: 1,
      providers: [
        { kind: 'claude', id: 'local:claude', ready: true, detail: 'Authenticated.' },
        { kind: 'codex', id: 'local:codex', ready: false, detail: 'Run codex login.' },
      ],
      checkedAt: at,
    })
    expect(parseOctorunRelayHealth('https://relay.test', { ok: true, connectedWorkers: 0, activeJobs: 0 }, at)).toEqual({
      _tag: 'NoWorkers',
      relayUrl: 'https://relay.test',
      activeJobs: 0,
      providers: [],
      checkedAt: at,
    })
    expect(parseOctorunRelayHealth('https://relay.test', { ok: false }, at)).toMatchObject({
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
    const probe = createOctorunBridgeProbe({
      relayUrl: 'https://octorun-relay.harlanzw.workers.dev',
      now: () => timestamps[Math.min(tick++, timestamps.length - 1)]!,
      maxBodyBytes: 256,
      fetch: async (input, init) => {
        expect(String(input)).toBe('https://octorun-relay.harlanzw.workers.dev/health')
        sawRedirect = init?.redirect
        if (mode === 'ok') {
          return new Response(JSON.stringify({
            ok: true,
            connectedWorkers: 1,
            activeJobs: 0,
            providers: [{ kind: 'claude', id: 'local:claude', ready: true }],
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
      relayUrl: 'https://octorun-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [{ kind: 'claude', id: 'local:claude', ready: true }],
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
})
