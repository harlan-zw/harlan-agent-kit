import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import type { AgentProviderName } from './agent-provider.ts'
import type { ProviderCapacity } from './types.ts'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

/**
 * One seven-day subscription window, in minutes.
 *
 * Codex reports several windows at once and names each one by its duration.
 * The weekly window is the one that bounds a week of unattended work, so it is
 * the only one this service reads.
 */
export const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60

export type CodexProcess = ChildProcessByStdio<Writable, Readable, null>

interface RateLimitWindow {
  windowDurationMins?: unknown
  usedPercent?: unknown
  resetsAt?: unknown
}

/**
 * Reads the weekly window out of one `account/rateLimits/read` result.
 *
 * Codex moved these from `rateLimits` to `rateLimitsByLimitId.codex`, and both
 * shapes are still answered depending on the installed version, so both are
 * read here rather than pinned to one.
 */
export function weeklyCodexCapacity(result: unknown): ProviderCapacity {
  if (typeof result !== 'object' || result === null)
    return { _tag: 'Unavailable', reason: 'Codex answered no rate limits.' }
  const record = result as Record<string, unknown>
  const byLimitId = record.rateLimitsByLimitId
  const scoped = typeof byLimitId === 'object' && byLimitId !== null
    ? (byLimitId as Record<string, unknown>).codex
    : undefined
  const limits = (scoped ?? record.rateLimits) as Record<string, unknown> | undefined
  if (typeof limits !== 'object' || limits === null)
    return { _tag: 'Unavailable', reason: 'Codex answered no rate limits.' }

  const windows = [limits.primary, limits.secondary].filter(
    (candidate): candidate is RateLimitWindow => typeof candidate === 'object' && candidate !== null,
  )
  const weekly = windows.find(candidate => candidate.windowDurationMins === WEEKLY_WINDOW_MINUTES)
  if (weekly === undefined)
    return { _tag: 'Unavailable', reason: 'Codex reported no seven-day window.' }
  if (typeof weekly.usedPercent !== 'number' || typeof weekly.resetsAt !== 'number')
    return { _tag: 'Unavailable', reason: 'Codex reported an unreadable seven-day window.' }

  // A shorter window can run out while the week has room, and Codex can refuse
  // usage outright. Either is a full reading until its window resets, so it
  // stops starts and is never mistaken for a failed read or for spare usage.
  const exhausted = windows.filter(candidate => typeof candidate.usedPercent === 'number' && candidate.usedPercent >= 100 && typeof candidate.resetsAt === 'number')
  if (exhausted.length > 0 || record.ordinaryUsageAllowed === false) {
    const resets = (exhausted.length > 0
      ? exhausted
      : windows)
      .map(candidate => candidate.resetsAt)
      .filter((value): value is number => typeof value === 'number')
    return {
      _tag: 'Available',
      usedPercent: 100,
      resetsAt: new Date(Math.min(...resets) * 1_000).toISOString(),
    }
  }

  return {
    _tag: 'Available',
    usedPercent: Math.max(0, Math.min(100, weekly.usedPercent)),
    resetsAt: new Date(weekly.resetsAt * 1_000).toISOString(),
  }
}

export interface CodexCapacityOptions {
  binaryPath?: string
  /** Injected for tests. Returns the JSON-RPC line stream of one app server. */
  spawnCodex?: () => CodexProcess
  timeoutMilliseconds?: number
}

/**
 * Asks the local Codex app server what the weekly window has left.
 *
 * The account owns this window, so every machine signed in to the same account
 * reads the same figure. That is why two machines need no protocol to agree on
 * remaining capacity.
 */
export async function readCodexCapacity(options: CodexCapacityOptions = {}): Promise<ProviderCapacity> {
  const timeoutMilliseconds = options.timeoutMilliseconds ?? 30_000
  const child = options.spawnCodex?.() ?? spawn(options.binaryPath ?? 'codex', ['app-server'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  }) as CodexProcess

  const send = (message: unknown): void => {
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  const lines = createInterface({ input: child.stdout })
  let timer: NodeJS.Timeout | undefined

  try {
    return await new Promise<ProviderCapacity>((resolve) => {
      timer = setTimeout(resolve, timeoutMilliseconds, { _tag: 'Unavailable', reason: 'The Codex rate limit request timed out.' })
      timer.unref()

      child.on('error', (error: Error) => {
        resolve({ _tag: 'Unavailable', reason: `The Codex app server did not start: ${error.message}` })
      })
      lines.on('close', () => {
        resolve({ _tag: 'Unavailable', reason: 'The Codex app server closed before answering.' })
      })

      lines.on('line', (line) => {
        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        }
        catch {
          // The app server prints other lines. Only JSON-RPC replies matter.
          return
        }
        if (message.id === 0) {
          if (message.error !== undefined) {
            resolve({ _tag: 'Unavailable', reason: 'Codex refused the rate limit session.' })
            return
          }
          send({ method: 'initialized', params: {} })
          send({ method: 'account/rateLimits/read', id: 1 })
          return
        }
        if (message.id === 1) {
          resolve(message.error === undefined
            ? weeklyCodexCapacity(message.result)
            : { _tag: 'Unavailable', reason: 'Codex refused to report its rate limits.' })
        }
      })

      send({
        method: 'initialize',
        id: 0,
        params: {
          clientInfo: {
            name: 'harlan_github_agent',
            title: 'Harlan GitHub Agent',
            version: '0.1.0',
          },
        },
      })
    })
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
    lines.close()
    if (child.exitCode === null)
      child.kill()
  }
}

/** Where opencode declares the GLM Coding Plan credential the service reads. */
export const OPENCODE_CONFIG_PATH = join(homedir(), '.config', 'opencode', 'opencode.json')

export const ZAI_QUOTA_URL = 'https://api.z.ai/api/monitor/usage/quota/limit'

interface ZaiLimit {
  /** The window's allowance. Z.AI names this `usage`, and it is the ceiling. */
  usage?: unknown
  /** How much of the allowance this window has spent. */
  currentValue?: unknown
  nextResetTime?: unknown
}

/**
 * Reads the tightest GLM Coding Plan window out of one quota response.
 *
 * The plan publishes several windows at once: a five-hour credit window and a
 * weekly one. Either can stop a turn, so the fullest window decides. Spending
 * the whole five-hour window stalls the fleet for hours even with most of the
 * week left, which reads as a broken service rather than a busy one.
 *
 * The percentage Z.AI sends is rounded, so this computes its own.
 */
export function zaiPlanCapacity(body: unknown): ProviderCapacity {
  if (typeof body !== 'object' || body === null)
    return { _tag: 'Unavailable', reason: 'The GLM Coding Plan answered no quota.' }
  const data = (body as { data?: unknown }).data
  const limits = typeof data === 'object' && data !== null
    ? (data as { limits?: unknown }).limits
    : undefined
  if (!Array.isArray(limits) || limits.length === 0)
    return { _tag: 'Unavailable', reason: 'The GLM Coding Plan answered no quota windows.' }

  let tightest: { usedPercent: number, resetsAt: string } | null = null
  for (const limit of limits as ZaiLimit[]) {
    if (typeof limit?.usage !== 'number' || typeof limit.currentValue !== 'number' || limit.usage <= 0)
      continue
    const usedPercent = Math.max(0, Math.min(100, (limit.currentValue / limit.usage) * 100))
    if (tightest !== null && usedPercent <= tightest.usedPercent)
      continue
    const resetsAt = typeof limit.nextResetTime === 'number'
      ? new Date(limit.nextResetTime).toISOString()
      : ''
    tightest = { usedPercent, resetsAt }
  }
  return tightest === null
    ? { _tag: 'Unavailable', reason: 'The GLM Coding Plan answered no readable quota window.' }
    : { _tag: 'Available', ...tightest }
}

/**
 * Reads the GLM Coding Plan credential opencode already holds.
 *
 * opencode owns this provider, so its configuration is the one place the key
 * lives. Copying it into service configuration would give the same secret two
 * homes and let them disagree.
 */
export function readZaiApiKey(configPath: string = OPENCODE_CONFIG_PATH): string | null {
  try {
    const raw = readFileSync(configPath, 'utf8')
    const config = JSON.parse(raw) as {
      providers?: Record<string, { settings?: { apiKey?: unknown } }>
    }
    const key = config.providers?.['zai-coding-plan']?.settings?.apiKey
    return typeof key === 'string' && key.trim() !== ''
      ? key.trim()
      : null
  }
  catch {
    // No opencode configuration means the plan is not set up here. Not a fault.
    return null
  }
}

export interface ZaiCapacityOptions {
  apiKey?: string | null
  fetchQuota?: (apiKey: string, signal: AbortSignal) => Promise<unknown>
  timeoutMilliseconds?: number
}

function zaiFailureReason(error: unknown): string {
  if (!(error instanceof Error))
    return 'The GLM Coding Plan quota could not be read.'
  if (error.name === 'AbortError')
    return 'The GLM Coding Plan quota request timed out.'
  if (error.message.startsWith('The GLM Coding Plan answered '))
    return error.message
  const cause = error.cause
  const code = typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
    ? cause.code
    : null
  return code === null
    ? `The GLM Coding Plan quota could not be read: ${error.message}`
    : `The GLM Coding Plan quota could not be read: ${code}.`
}

/** Asks the GLM Coding Plan what its windows have left. */
export async function readZaiCapacity(options: ZaiCapacityOptions = {}): Promise<ProviderCapacity> {
  const apiKey = options.apiKey === undefined
    ? readZaiApiKey()
    : options.apiKey
  if (apiKey === null)
    return { _tag: 'Unpublished' }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMilliseconds ?? 30_000)
  timeout.unref()
  try {
    const body = options.fetchQuota === undefined
      ? await fetch(ZAI_QUOTA_URL, {
          headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
          signal: controller.signal,
        }).then(async (response) => {
          if (!response.ok)
            throw new Error(`The GLM Coding Plan answered ${response.status}.`)
          return response.json() as Promise<unknown>
        })
      : await options.fetchQuota(apiKey, controller.signal)
    return zaiPlanCapacity(body)
  }
  catch (error) {
    // Never let the key reach a log. The status or the socket error code is
    // enough to tell a rate limit from a DNS failure, which one bare "could
    // not be read" hid for a whole afternoon of stalled Tasks.
    return {
      _tag: 'Unavailable',
      reason: zaiFailureReason(error),
    }
  }
  finally {
    clearTimeout(timeout)
  }
}

export { chooseAgentProvider, hasSpendableCapacity } from './capacity.ts'

export interface ProviderCapacitySource {
  /** The last reading. Never blocks an agent turn on a subprocess. */
  read: (provider: AgentProviderName, model?: string) => ProviderCapacity
  refresh: () => Promise<void>
  start: () => void
  stop: () => Promise<void>
}

export interface ProviderCapacitySourceOptions {
  intervalMilliseconds?: number
  /** First retry after a failed read. Each further failure doubles it, up to the interval. */
  retryMilliseconds?: number
  /** How long a good reading still decides after later reads fail. */
  staleMilliseconds?: number
  now?: () => number
  /** A fresh reading allows usage. Kept readings never count, because they prove nothing new. */
  onUsageAllowed?: (provider: 'codex', readAt: number) => void
  onError: (error: unknown) => void
  readCodex?: () => Promise<ProviderCapacity>
  readOpencode?: () => Promise<ProviderCapacity>
  readOpencodeGo?: () => Promise<ProviderCapacity>
  readAgy?: () => Promise<ProviderCapacity>
}

/** Antigravity CLI stores its Google Account OAuth token under `~/.gemini/antigravity-cli`. */
export const AGY_OAUTH_TOKEN_PATH = join(homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token')

/** `agy` exposes no quota endpoint. Check its OAuth token file without leaking credentials. */
export function readAgyCapacity(tokenPath = AGY_OAUTH_TOKEN_PATH): ProviderCapacity {
  try {
    const token = readFileSync(tokenPath, 'utf8')
    return token.trim().length > 0
      ? { _tag: 'Unpublished' }
      : { _tag: 'Unavailable', reason: 'Sign in with agy before starting a scan.' }
  }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
      return { _tag: 'Unavailable', reason: 'Sign in with agy before starting a scan.' }
    throw error
  }
}

/** Go has no supported limit-reading endpoint. Check its existing credential without exposing it. */
export function readOpencodeGoCapacity(configPath = OPENCODE_CONFIG_PATH): ProviderCapacity {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf8')
  }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
      return { _tag: 'Unavailable', reason: 'Connect OpenCode Go before starting a scan.' }
    throw error
  }
  const config = JSON.parse(raw) as { providers?: Record<string, { settings?: { apiKey?: unknown } }> }
  const key = config.providers?.['opencode-go']?.settings?.apiKey
  return typeof key === 'string' && key.trim() !== ''
    ? { _tag: 'Unpublished' }
    : { _tag: 'Unavailable', reason: 'Connect OpenCode Go before starting a scan.' }
}

/**
 * Keeps one current capacity reading per Agent provider.
 *
 * Reading Codex costs a subprocess and a round trip, so a turn never waits for
 * it. The refresh runs on its own interval and every turn reads the last
 * answer. A window moves over hours, so a reading minutes old still decides
 * correctly.
 *
 * A read can time out while the host is busy, as it is right after a restart.
 * One failed read must not stop the fleet, so a good reading keeps deciding
 * for up to an hour, and a failed read retries in seconds, not minutes.
 */
export function createProviderCapacitySource(options: ProviderCapacitySourceOptions): ProviderCapacitySource {
  const intervalMilliseconds = options.intervalMilliseconds ?? 5 * 60_000
  const retryMilliseconds = options.retryMilliseconds ?? 30_000
  const staleMilliseconds = options.staleMilliseconds ?? 60 * 60_000
  const now = options.now ?? Date.now
  const readCodex = options.readCodex ?? (() => readCodexCapacity())
  const readOpencode = options.readOpencode ?? (() => readZaiCapacity())
  const readGo = options.readOpencodeGo ?? (async () => readOpencodeGoCapacity())
  const readAgy = options.readAgy ?? (async () => readAgyCapacity())
  let codex: ProviderCapacity = { _tag: 'Unavailable', reason: 'The Codex weekly window has not been read yet.' }
  let opencode: ProviderCapacity = { _tag: 'Unavailable', reason: 'The GLM Coding Plan quota has not been read yet.' }
  let go: ProviderCapacity = { _tag: 'Unavailable', reason: 'OpenCode Go credentials have not been read yet.' }
  let agy: ProviderCapacity = { _tag: 'Unavailable', reason: 'Google Antigravity credentials have not been read yet.' }
  let timer: NodeJS.Timeout | undefined
  let stopped = true
  let active: Promise<void> = Promise.resolve()
  let failures = 0
  const lastGood = new Map<'codex' | 'opencode', { capacity: ProviderCapacity, at: number }>()

  /** The reading that decides now, and whether this read failed. */
  const settle = (provider: 'codex' | 'opencode', next: ProviderCapacity): { capacity: ProviderCapacity, failed: boolean } => {
    if (next._tag !== 'Unavailable') {
      lastGood.set(provider, {
        capacity: next,
        at: now(),
      })
      return { capacity: next, failed: false }
    }
    const previous = lastGood.get(provider)
    const fresh = previous !== undefined && now() - previous.at <= staleMilliseconds
    return {
      capacity: fresh ? previous.capacity : next,
      failed: true,
    }
  }

  const refresh = (): Promise<void> => {
    active = active
      .then(async () => {
        // A reading speaks for the moment it started. A limit hit during a slow
        // read is newer than the reading, so the reading must not end it.
        const readAt = now()
        // One failing provider must not stop the other being read, or a Codex
        // outage would make opencode look exhausted and stop the fleet.
        const [nextCodex, nextOpencode, nextGo, nextAgy] = await Promise.all([
          readCodex().catch(() => ({ _tag: 'Unavailable', reason: 'The Codex weekly window could not be read.' }) as ProviderCapacity),
          readOpencode().catch(() => ({ _tag: 'Unavailable', reason: 'The GLM Coding Plan quota could not be read.' }) as ProviderCapacity),
          readGo().catch(() => ({ _tag: 'Unavailable', reason: 'OpenCode Go credentials could not be read.' }) as ProviderCapacity),
          readAgy().catch(() => ({ _tag: 'Unavailable', reason: 'Google Antigravity credentials could not be read.' }) as ProviderCapacity),
        ])
        const settledCodex = settle('codex', nextCodex)
        const settledOpencode = settle('opencode', nextOpencode)
        codex = settledCodex.capacity
        opencode = settledOpencode.capacity
        go = nextGo
        agy = nextAgy
        failures = settledCodex.failed || settledOpencode.failed
          ? failures + 1
          : 0
        if (nextCodex._tag === 'Available' && nextCodex.usedPercent < 100)
          options.onUsageAllowed?.('codex', readAt)
      })
      .catch(options.onError)
    return active
  }

  /** The interval after a clean read. After a failed read, 30s doubling up to the interval. */
  const delay = (): number => failures === 0
    ? intervalMilliseconds
    : Math.min(intervalMilliseconds, retryMilliseconds * 2 ** (failures - 1))

  const schedule = (): void => {
    if (stopped)
      return
    timer = setTimeout(() => void refresh().finally(schedule), delay())
    timer.unref()
  }

  return {
    read: (provider, model) => provider === 'codex'
      ? codex
      : provider === 'agy'
        ? agy
        : model?.startsWith('opencode-go/')
          ? go
          : model === undefined || model.startsWith('zai-coding-plan/')
            ? opencode
            : { _tag: 'Unpublished' },
    refresh,
    start: () => {
      if (!stopped)
        return
      stopped = false
      void refresh().finally(schedule)
    },
    stop: async () => {
      stopped = true
      if (timer !== undefined)
        clearTimeout(timer)
      await active
    },
  }
}
