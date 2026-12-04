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

  it('resolves relay URL from env or bridge.env without exposing secrets', () => {
    expect(resolveOctorunRelayUrl({ OCTORUN_RELAY_URL: 'https://relay.example.com/v1' })).toBe('https://relay.example.com')

    const dir = mkdtempSync(join(tmpdir(), 'octorun-bridge-env-'))
    try {
      const file = join(dir, 'bridge.env')
      writeFileSync(file, '# comment\nOCTORUN_BRIDGE_SECRET=topsecret\nOCTORUN_RELAY_URL="https://octorun-relay.harlanzw.workers.dev"\n', 'utf8')
      expect(resolveOctorunRelayUrl({}, file)).toBe('https://octorun-relay.harlanzw.workers.dev')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('classifies Connected, NoWorkers, and Unavailable health payloads', () => {
    const at = '2026-12-04T00:00:00.000Z'
    expect(parseOctorunRelayHealth('https://relay.test', { ok: true, connectedWorkers: 2, activeJobs: 1 }, at)).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://relay.test',
      connectedWorkers: 2,
      activeJobs: 1,
      checkedAt: at,
    })
    expect(parseOctorunRelayHealth('https://relay.test', { ok: true, connectedWorkers: 0, activeJobs: 0 }, at)).toEqual({
      _tag: 'NoWorkers',
      relayUrl: 'https://relay.test',
      activeJobs: 0,
      checkedAt: at,
    })
    expect(parseOctorunRelayHealth('https://relay.test', { ok: false }, at)).toMatchObject({
      _tag: 'Unavailable',
      relayUrl: 'https://relay.test',
    })
  })

  it('polls relay /health and surfaces HTTP errors cleanly', async () => {
    const at = new Date('2026-12-04T00:00:00.000Z')
    let status = 200
    const probe = createOctorunBridgeProbe({
      relayUrl: 'https://octorun-relay.harlanzw.workers.dev',
      now: () => at,
      fetch: async (input) => {
        expect(String(input)).toBe('https://octorun-relay.harlanzw.workers.dev/health')
        if (status === 200)
          return new Response(JSON.stringify({ ok: true, connectedWorkers: 1, activeJobs: 0 }), { status: 200 })
        return new Response('down', { status })
      },
    })

    const first = await probe.refresh()
    expect(first).toEqual({
      _tag: 'Connected',
      relayUrl: 'https://octorun-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      checkedAt: at.toISOString(),
    })
    expect(probe.read()).toEqual(first)

    status = 502
    const second = await probe.refresh()
    expect(second).toMatchObject({
      _tag: 'Unavailable',
      reason: 'Relay health returned HTTP 502.',
    })
    probe.stop()
  })
})
