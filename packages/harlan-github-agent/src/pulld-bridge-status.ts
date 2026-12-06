import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface PulldBridgeProvider {
  kind: string
  id: string
  ready: boolean
  detail?: string
}

export type PulldBridgeStatus
  = | { _tag: 'Connected', relayUrl: string, connectedWorkers: number, activeJobs: number, providers: PulldBridgeProvider[], checkedAt: string }
    | { _tag: 'NoWorkers', relayUrl: string, activeJobs: number, providers: PulldBridgeProvider[], checkedAt: string }
    | { _tag: 'Unavailable', relayUrl: string, reason: string, checkedAt: string }

export interface PulldBridgeProbeOptions {
  relayUrl: string
  fetch?: typeof globalThis.fetch
  now?: () => Date
  intervalMs?: number
  timeoutMs?: number
  maxBodyBytes?: number
}

export interface PulldBridgeProbe {
  start: () => void
  read: () => PulldBridgeStatus | undefined
  refresh: () => Promise<PulldBridgeStatus>
  stop: () => void
}

const DEFAULT_INTERVAL_MS = 15_000
const DEFAULT_TIMEOUT_MS = 3_000
const DEFAULT_MAX_BODY_BYTES = 32 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseProviders(raw: unknown): PulldBridgeProvider[] {
  if (!Array.isArray(raw))
    return []
  const items: PulldBridgeProvider[] = []
  for (const entry of raw.slice(0, 16)) {
    if (!isRecord(entry) || typeof entry.kind !== 'string' || !entry.kind.trim() || typeof entry.id !== 'string' || !entry.id.trim() || typeof entry.ready !== 'boolean')
      continue
    items.push({
      kind: entry.kind.trim(),
      id: entry.id.trim(),
      ready: entry.ready,
      ...(typeof entry.detail === 'string' && entry.detail.trim()
        ? {
            detail: entry.detail.trim().slice(0, 256),
          }
        : {}),
    })
  }
  return items
}

function sameBridgeState(left: PulldBridgeStatus, right: PulldBridgeStatus): boolean {
  if (left._tag !== right._tag || left.relayUrl !== right.relayUrl)
    return false
  if (left._tag === 'Unavailable' && right._tag === 'Unavailable')
    return left.reason === right.reason
  if (left._tag === 'Connected' && right._tag === 'Connected') {
    return left.connectedWorkers === right.connectedWorkers
      && left.activeJobs === right.activeJobs
      && JSON.stringify(left.providers) === JSON.stringify(right.providers)
  }
  if (left._tag === 'NoWorkers' && right._tag === 'NoWorkers') {
    return left.activeJobs === right.activeJobs
      && JSON.stringify(left.providers) === JSON.stringify(right.providers)
  }
  return false
}

export function normalizePulldRelayUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed)
    return null
  try {
    const parsed = new URL(trimmed)
    const isLocalHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    if (parsed.protocol !== 'https:' && !isLocalHttp)
      return null
    if (parsed.username || parsed.password || parsed.search || parsed.hash)
      return null
    const pathname = parsed.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
    parsed.pathname = pathname
    return parsed.toString().replace(/\/+$/, '')
  }
  catch {
    return null
  }
}

/**
 * Resolves the public Pulld relay URL from environment or `~/.config/pulld/bridge.env`.
 *
 * Uses the final assignment in `bridge.env` to match systemd `EnvironmentFile` precedence.
 * Never reads or exposes secret tokens.
 */
export function resolvePulldRelayUrl(
  env: NodeJS.ProcessEnv = process.env,
  envFilePath?: string,
): string | null {
  const direct = env.PULLD_RELAY_URL
  if (typeof direct === 'string' && direct.trim())
    return normalizePulldRelayUrl(direct)

  const configRoot = env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  const candidate = envFilePath ?? join(configRoot, 'pulld', 'bridge.env')
  if (!existsSync(candidate))
    return null
  try {
    const content = readFileSync(candidate, 'utf8')
    let resolved: string | null = null
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#'))
        continue
      const eq = line.indexOf('=')
      if (eq <= 0 || line.slice(0, eq).trim() !== 'PULLD_RELAY_URL')
        continue
      const unquoted = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
      resolved = normalizePulldRelayUrl(unquoted)
    }
    return resolved
  }
  catch {
    // Missing or unreadable bridge env leaves the bridge probe unconfigured.
    return null
  }
}

/** Pure parser for `GET /health` responses from a Pulld Bridge Relay. */
export function parsePulldRelayHealth(relayUrl: string, body: unknown, checkedAt: string): PulldBridgeStatus {
  if (!isRecord(body) || body.ok !== true || !isNonNegativeInt(body.connectedWorkers) || !isNonNegativeInt(body.activeJobs)) {
    return {
      _tag: 'Unavailable',
      relayUrl,
      reason: 'Relay returned an unexpected health payload.',
      checkedAt,
    }
  }
  const providers = parseProviders(body.providers)
  if (body.connectedWorkers === 0) {
    return {
      _tag: 'NoWorkers',
      relayUrl,
      activeJobs: body.activeJobs,
      providers,
      checkedAt,
    }
  }
  return {
    _tag: 'Connected',
    relayUrl,
    connectedWorkers: body.connectedWorkers,
    activeJobs: body.activeJobs,
    providers,
    checkedAt,
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const contentLength = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {
      // Drain oversized body best-effort.
    })
    return null
  }
  if (!response.body) {
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') <= maxBytes
      ? text
      : null
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
          // Cancel oversized stream best-effort.
        })
        return null
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Background health poller for the Pulld Bridge Relay.
 *
 * `read()` stays synchronous so dashboard snapshots never block on network I/O.
 */
export function createPulldBridgeProbe(options: PulldBridgeProbeOptions): PulldBridgeProbe {
  const relayUrl = normalizePulldRelayUrl(options.relayUrl) ?? options.relayUrl.replace(/\/+$/, '')
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  let latest: PulldBridgeStatus | undefined
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<PulldBridgeStatus> | null = null
  let stopped = false

  const refresh = (): Promise<PulldBridgeStatus> => {
    if (inFlight)
      return inFlight
    inFlight = (async (): Promise<PulldBridgeStatus> => {
      const checkedAt = now().toISOString()
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(new Error('Relay health request timed out.')), timeoutMs)
      timeout.unref?.()
      try {
        const response = await transport(`${relayUrl}/health`, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: controller.signal,
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => {
            // Drain best-effort after reading non-OK status.
          })
          return {
            _tag: 'Unavailable',
            relayUrl,
            reason: `Relay health returned HTTP ${response.status}.`,
            checkedAt,
          }
        }
        const text = await readBoundedText(response, maxBodyBytes)
        if (text === null) {
          return {
            _tag: 'Unavailable',
            relayUrl,
            reason: 'Relay health response exceeded size limit.',
            checkedAt,
          }
        }
        let parsed: unknown = null
        try {
          parsed = JSON.parse(text)
        }
        catch {
          parsed = null
        }
        return parsePulldRelayHealth(relayUrl, parsed, checkedAt)
      }
      catch (error: unknown) {
        const reason = controller.signal.aborted
          ? 'Relay health check timed out.'
          : error instanceof Error && error.message
            ? `Relay unreachable: ${error.message}`
            : 'Relay unreachable.'
        return {
          _tag: 'Unavailable',
          relayUrl,
          reason,
          checkedAt,
        }
      }
      finally {
        clearTimeout(timeout)
      }
    })().then((status) => {
      if (!stopped) {
        // Preserve previous checkedAt when telemetry is unchanged so dashboard SSE avoids redundant full-state broadcasts.
        latest = latest !== undefined && sameBridgeState(latest, status)
          ? latest
          : status
      }
      return latest ?? status
    }).finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    start() {
      if (stopped || timer !== null)
        return
      void refresh()
      timer = setInterval(() => {
        void refresh()
      }, intervalMs)
      timer.unref?.()
    },
    read: () => latest,
    refresh,
    stop() {
      stopped = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
