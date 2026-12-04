import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type OctorunBridgeStatus
  = | { _tag: 'Connected', relayUrl: string, connectedWorkers: number, activeJobs: number, checkedAt: string }
    | { _tag: 'NoWorkers', relayUrl: string, activeJobs: number, checkedAt: string }
    | { _tag: 'Unavailable', relayUrl: string, reason: string, checkedAt: string }

export interface OctorunBridgeProbeOptions {
  relayUrl: string
  fetch?: typeof globalThis.fetch
  now?: () => Date
  intervalMs?: number
  timeoutMs?: number
}

export interface OctorunBridgeProbe {
  start: () => void
  read: () => OctorunBridgeStatus | undefined
  refresh: () => Promise<OctorunBridgeStatus>
  stop: () => void
}

const DEFAULT_INTERVAL_MS = 15_000
const DEFAULT_TIMEOUT_MS = 3_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function normalizeOctorunRelayUrl(raw: string): string | null {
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
 * Resolves the public Octorun relay URL from environment or `~/.config/octorun/bridge.env`.
 *
 * Only reads `OCTORUN_RELAY_URL`; never parses or returns secret tokens.
 */
export function resolveOctorunRelayUrl(
  env: NodeJS.ProcessEnv = process.env,
  envFilePath?: string,
): string | null {
  const direct = env.OCTORUN_RELAY_URL
  if (typeof direct === 'string' && direct.trim())
    return normalizeOctorunRelayUrl(direct)

  const configRoot = env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  const candidate = envFilePath ?? join(configRoot, 'octorun', 'bridge.env')
  if (!existsSync(candidate))
    return null
  try {
    const content = readFileSync(candidate, 'utf8')
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#'))
        continue
      const eq = line.indexOf('=')
      if (eq <= 0 || line.slice(0, eq).trim() !== 'OCTORUN_RELAY_URL')
        continue
      const unquoted = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
      return normalizeOctorunRelayUrl(unquoted)
    }
  }
  catch {
    // Missing or unreadable bridge env leaves the bridge probe unconfigured.
    return null
  }
  return null
}

/** Pure parser for `GET /health` responses from an Octorun Bridge Relay. */
export function parseOctorunRelayHealth(relayUrl: string, body: unknown, checkedAt: string): OctorunBridgeStatus {
  if (!isRecord(body) || body.ok !== true || !isNonNegativeInt(body.connectedWorkers) || !isNonNegativeInt(body.activeJobs)) {
    return {
      _tag: 'Unavailable',
      relayUrl,
      reason: 'Relay returned an unexpected health payload.',
      checkedAt,
    }
  }
  if (body.connectedWorkers === 0) {
    return {
      _tag: 'NoWorkers',
      relayUrl,
      activeJobs: body.activeJobs,
      checkedAt,
    }
  }
  return {
    _tag: 'Connected',
    relayUrl,
    connectedWorkers: body.connectedWorkers,
    activeJobs: body.activeJobs,
    checkedAt,
  }
}

/**
 * Background health poller for the Octorun Bridge Relay.
 *
 * `read()` stays synchronous so dashboard snapshots never block on network I/O.
 */
export function createOctorunBridgeProbe(options: OctorunBridgeProbeOptions): OctorunBridgeProbe {
  const relayUrl = normalizeOctorunRelayUrl(options.relayUrl) ?? options.relayUrl.replace(/\/+$/, '')
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  let latest: OctorunBridgeStatus | undefined
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<OctorunBridgeStatus> | null = null
  let stopped = false

  const refresh = (): Promise<OctorunBridgeStatus> => {
    if (inFlight)
      return inFlight
    inFlight = (async (): Promise<OctorunBridgeStatus> => {
      const checkedAt = now().toISOString()
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(new Error('Relay health request timed out.')), timeoutMs)
      timeout.unref?.()
      try {
        const response = await transport(`${relayUrl}/health`, {
          method: 'GET',
          headers: { accept: 'application/json' },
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
        const parsed: unknown = await response.json().catch(() => null)
        return parseOctorunRelayHealth(relayUrl, parsed, checkedAt)
      }
      catch (error: unknown) {
        const reason = controller.signal.aborted
          ? 'Relay health check timed out.'
          : error instanceof Error && error.message
            ? `Relay unreachable: ${error.message}`
            : 'Relay unreachable.'
        return { _tag: 'Unavailable', relayUrl, reason, checkedAt }
      }
      finally {
        clearTimeout(timeout)
      }
    })().then((status) => {
      if (!stopped)
        latest = status
      return status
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
