import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface PulldBridgeProvider {
  kind: string
  id: string
  ready: boolean
  detail?: string
}

export interface PulldBridgeDaemon {
  daemonId: string
  hostname?: string
  maxConcurrency: number
  activeJobs: number
  drivers: PulldBridgeProvider[]
}

export type PulldBridgeJobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface PulldBridgeJob {
  id: string
  repo: string
  trigger: string
  backend: string
  state: PulldBridgeJobState
  daemonId?: string
  createdAt: string
  updatedAt: string
}

export type PulldBridgeStatus
  = | {
    _tag: 'Connected'
    relayUrl: string
    connectedWorkers: number
    activeJobs: number
    providers: PulldBridgeProvider[]
    daemons?: PulldBridgeDaemon[]
    jobs?: PulldBridgeJob[]
    checkedAt: string
  }
  | {
    _tag: 'NoWorkers'
    relayUrl: string
    activeJobs: number
    providers: PulldBridgeProvider[]
    daemons?: PulldBridgeDaemon[]
    jobs?: PulldBridgeJob[]
    checkedAt: string
  }
  | { _tag: 'Unavailable', relayUrl: string, reason: string, checkedAt: string }

export interface PulldBridgeProbeOptions {
  relayUrl: string
  bridgeSecret?: string | null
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
const DEFAULT_MAX_BODY_BYTES = 256 * 1024
const MAX_PROVIDERS = 16
const MAX_DAEMONS = 32
const MAX_TERMINAL_JOBS = 15
const VALID_JOB_STATES = new Set<PulldBridgeJobState>([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
])
const PS_FALLBACK_STATUSES = new Set([401, 403, 404])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isJobState(value: unknown): value is PulldBridgeJobState {
  return typeof value === 'string' && VALID_JOB_STATES.has(value as PulldBridgeJobState)
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const date = new Date(value)
    return Number.isNaN(date.getTime())
      ? null
      : date.toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim())
    return Number.isNaN(parsed)
      ? null
      : new Date(parsed).toISOString()
  }
  return null
}

function sanitizeBridgeSecret(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n]/.test(trimmed))
    return null
  return trimmed
}

function parseProviders(raw: unknown): PulldBridgeProvider[] {
  if (!Array.isArray(raw))
    return []
  const items: PulldBridgeProvider[] = []
  for (const entry of raw.slice(0, MAX_PROVIDERS)) {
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

function parseDaemons(raw: unknown[]): PulldBridgeDaemon[] {
  const items: PulldBridgeDaemon[] = []
  for (const entry of raw.slice(0, MAX_DAEMONS)) {
    if (
      !isRecord(entry)
      || typeof entry.daemonId !== 'string'
      || !entry.daemonId.trim()
      || !isNonNegativeInt(entry.maxConcurrency)
      || !isNonNegativeInt(entry.activeJobs)
    ) {
      continue
    }
    const hostname = typeof entry.hostname === 'string' && entry.hostname.trim()
      ? entry.hostname.trim().slice(0, 128)
      : undefined
    items.push({
      daemonId: entry.daemonId.trim().slice(0, 128),
      ...(hostname !== undefined
        ? { hostname }
        : {}),
      maxConcurrency: entry.maxConcurrency,
      activeJobs: entry.activeJobs,
      drivers: parseProviders(entry.drivers),
    })
  }
  return items
}

function aggregateDaemonProviders(daemons: PulldBridgeDaemon[]): PulldBridgeProvider[] {
  const byKey = new Map<string, PulldBridgeProvider>()
  for (const daemon of daemons) {
    for (const driver of daemon.drivers) {
      const key = `${driver.kind}:${driver.id}`
      const existing = byKey.get(key)
      if (!existing) {
        if (byKey.size >= MAX_PROVIDERS)
          continue
        byKey.set(key, { ...driver })
      }
      else if (!existing.ready && driver.ready) {
        byKey.set(key, { ...driver })
      }
    }
  }
  return [
    ...byKey.values(),
  ]
}

function parseJobs(raw: unknown[]): PulldBridgeJob[] {
  const active: PulldBridgeJob[] = []
  const terminal: PulldBridgeJob[] = []
  for (const entry of raw) {
    if (
      !isRecord(entry)
      || typeof entry.id !== 'string'
      || !entry.id.trim()
      || typeof entry.repo !== 'string'
      || !entry.repo.trim()
      || typeof entry.trigger !== 'string'
      || !entry.trigger.trim()
      || typeof entry.backend !== 'string'
      || !entry.backend.trim()
      || !isJobState(entry.state)
    ) {
      continue
    }
    const createdAt = normalizeTimestamp(entry.createdAt)
    const updatedAt = normalizeTimestamp(entry.updatedAt)
    if (createdAt === null || updatedAt === null)
      continue
    const daemonId = typeof entry.daemonId === 'string' && entry.daemonId.trim()
      ? entry.daemonId.trim().slice(0, 128)
      : undefined
    const job: PulldBridgeJob = {
      id: entry.id.trim().slice(0, 128),
      repo: entry.repo.trim().slice(0, 256),
      trigger: entry.trigger.trim().slice(0, 64),
      backend: entry.backend.trim().slice(0, 64),
      state: entry.state,
      ...(daemonId !== undefined
        ? { daemonId }
        : {}),
      createdAt,
      updatedAt,
    }
    if (job.state === 'running' || job.state === 'queued')
      active.push(job)
    else
      terminal.push(job)
  }

  active.sort((left, right) => {
    if (left.state !== right.state) {
      return left.state === 'running'
        ? -1
        : 1
    }
    if (left.createdAt !== right.createdAt)
      return right.createdAt.localeCompare(left.createdAt)
    return left.id.localeCompare(right.id)
  })
  terminal.sort((left, right) => {
    if (left.updatedAt !== right.updatedAt)
      return right.updatedAt.localeCompare(left.updatedAt)
    if (left.createdAt !== right.createdAt)
      return right.createdAt.localeCompare(left.createdAt)
    return left.id.localeCompare(right.id)
  })
  return [
    ...active,
    ...terminal.slice(0, MAX_TERMINAL_JOBS),
  ]
}

function stableJobView(job: PulldBridgeJob): PulldBridgeJob {
  return {
    ...job,
    // Ignore streaming updatedAt ticks on running/queued jobs so steady runs do not churn SSE snapshots.
    updatedAt: job.state === 'running' || job.state === 'queued'
      ? ''
      : job.updatedAt,
  }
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
      && JSON.stringify(left.daemons) === JSON.stringify(right.daemons)
      && JSON.stringify(left.jobs?.map(stableJobView)) === JSON.stringify(right.jobs?.map(stableJobView))
  }
  if (left._tag === 'NoWorkers' && right._tag === 'NoWorkers') {
    return left.activeJobs === right.activeJobs
      && JSON.stringify(left.providers) === JSON.stringify(right.providers)
      && JSON.stringify(left.daemons) === JSON.stringify(right.daemons)
      && JSON.stringify(left.jobs?.map(stableJobView)) === JSON.stringify(right.jobs?.map(stableJobView))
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

function readBridgeEnvValue(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
  envFilePath?: string,
): string | null {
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
      if (eq <= 0 || line.slice(0, eq).trim() !== key)
        continue
      const rawValue = line.slice(eq + 1).trim()
      const unquoted = rawValue.length >= 2 && ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith('\'') && rawValue.endsWith('\'')))
        ? rawValue.slice(1, -1)
        : rawValue
      resolved = unquoted
    }
    return resolved
  }
  catch {
    // Missing or unreadable bridge env leaves the setting unconfigured.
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

  const fromFile = readBridgeEnvValue('PULLD_RELAY_URL', env, envFilePath)
  return fromFile === null
    ? null
    : normalizePulldRelayUrl(fromFile)
}

/**
 * Resolves the optional Pulld bridge secret from environment or `~/.config/pulld/bridge.env`.
 *
 * Uses the final assignment in `bridge.env` to match systemd `EnvironmentFile` precedence.
 * Callers must keep this token in request headers only and never log or serialize it.
 */
export function resolvePulldBridgeSecret(
  env: NodeJS.ProcessEnv = process.env,
  envFilePath?: string,
): string | null {
  const direct = env.PULLD_BRIDGE_SECRET
  if (typeof direct === 'string' && direct.trim())
    return sanitizeBridgeSecret(direct)

  const fromFile = readBridgeEnvValue('PULLD_BRIDGE_SECRET', env, envFilePath)
  return sanitizeBridgeSecret(fromFile)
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

/** Pure parser for authenticated `GET /v1/ps` responses from a Pulld Bridge Relay. */
export function parsePulldRelayPs(relayUrl: string, body: unknown, checkedAt: string): PulldBridgeStatus {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.daemons) || !Array.isArray(body.jobs)) {
    return {
      _tag: 'Unavailable',
      relayUrl,
      reason: 'Relay returned an unexpected status payload.',
      checkedAt,
    }
  }
  const daemons = parseDaemons(body.daemons)
  const jobs = parseJobs(body.jobs)
  const providers = aggregateDaemonProviders(daemons)
  const runningJobs = jobs.filter(job => job.state === 'running').length
  const daemonActiveJobs = daemons.reduce((sum, daemon) => sum + daemon.activeJobs, 0)
  const activeJobs = Math.max(runningJobs, daemonActiveJobs)

  if (daemons.length === 0) {
    return {
      _tag: 'NoWorkers',
      relayUrl,
      activeJobs,
      providers,
      daemons,
      jobs,
      checkedAt,
    }
  }
  return {
    _tag: 'Connected',
    relayUrl,
    connectedWorkers: daemons.length,
    activeJobs,
    providers,
    daemons,
    jobs,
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
 * Background status poller for the Pulld Bridge Relay.
 *
 * Uses authenticated `GET /v1/ps` when a bridge secret is available and falls back
 * to unauthenticated `GET /health` when the secret is absent or `/v1/ps` returns 401/403/404.
 * `read()` stays synchronous so dashboard snapshots never block on network I/O.
 */
export function createPulldBridgeProbe(options: PulldBridgeProbeOptions): PulldBridgeProbe {
  const relayUrl = normalizePulldRelayUrl(options.relayUrl) ?? options.relayUrl.replace(/\/+$/, '')
  const bridgeSecret = sanitizeBridgeSecret(options.bridgeSecret)
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  let latest: PulldBridgeStatus | undefined
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<PulldBridgeStatus> | null = null
  let stopped = false

  async function pollHealth(checkedAt: string): Promise<PulldBridgeStatus> {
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
  }

  async function pollPs(checkedAt: string, secret: string): Promise<PulldBridgeStatus | 'fallback'> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(new Error('Relay status request timed out.')), timeoutMs)
    timeout.unref?.()
    try {
      const response = await transport(`${relayUrl}/v1/ps`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${secret}`,
        },
        redirect: 'error',
        signal: controller.signal,
      })
      if (PS_FALLBACK_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {
          // Drain best-effort before falling back to /health.
        })
        return 'fallback'
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {
          // Drain best-effort after reading non-OK status.
        })
        return {
          _tag: 'Unavailable',
          relayUrl,
          reason: `Relay status returned HTTP ${response.status}.`,
          checkedAt,
        }
      }
      const text = await readBoundedText(response, maxBodyBytes)
      if (text === null) {
        return {
          _tag: 'Unavailable',
          relayUrl,
          reason: 'Relay status response exceeded size limit.',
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
      return parsePulldRelayPs(relayUrl, parsed, checkedAt)
    }
    catch (error: unknown) {
      const reason = controller.signal.aborted
        ? 'Relay status check timed out.'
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
  }

  const refresh = (): Promise<PulldBridgeStatus> => {
    if (inFlight)
      return inFlight
    inFlight = (async (): Promise<PulldBridgeStatus> => {
      const checkedAt = now().toISOString()
      if (bridgeSecret !== null) {
        const psResult = await pollPs(checkedAt, bridgeSecret)
        if (psResult !== 'fallback')
          return psResult
        if (stopped) {
          return latest ?? {
            _tag: 'Unavailable',
            relayUrl,
            reason: 'Relay status probe stopped.',
            checkedAt,
          }
        }
      }
      return pollHealth(checkedAt)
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
