import type { GitHubTokenProvider } from './github-auth.ts'
import { RequestError } from 'octokit'
import { err } from './result.ts'

/**
 * Makes every Octokit client fail on a rate limit instead of sleeping.
 *
 * The `octokit` default retries once after the reset, which is up to an hour
 * away. That sleep ignores the request's abort signal, so a poll pass sat on it
 * until the pass timeout abandoned it, 86 times between 2026-09-19 and
 * 2026-09-23. The gate below holds the quota instead, visibly.
 */
export const failFastThrottle = {
  onRateLimit: () => false,
  onSecondaryRateLimit: () => false,
}

/** The GitHub quota a credential spends. */
export type GitHubQuota
  = | { _tag: 'Installation', owner: string }
    | { _tag: 'User', login: string }

/** One rate limit GitHub reported, parsed from its response. */
export type GitHubRateLimit
  = | { _tag: 'Primary', resetAt: Date }
    | { _tag: 'Secondary', retryAfterSeconds: number }

/** GitHub's fallback wait when a secondary limit names no delay. */
const SECONDARY_FALLBACK_SECONDS = 60

/** Keeps startup reads in one process while GitHub holds their quota. */
export async function readAfterGitHubRateLimit<T>(options: {
  read: () => Promise<T>
  now: () => Date
  wait: (milliseconds: number) => Promise<unknown>
  onHold: (until: Date) => void
}): Promise<T> {
  for (;;) {
    const result = await options.read().then(value => ({ _tag: 'Read' as const, value })).catch((error: unknown) => {
      const limit = parseRateLimit(error)
      if (limit === null)
        throw error
      return { _tag: 'RateLimited' as const, limit }
    })
    if (result._tag === 'Read')
      return result.value
    const current = options.now().getTime()
    const until = result.limit._tag === 'Primary'
      ? Math.max(current + 1000, result.limit.resetAt.getTime() + 1000)
      : current + result.limit.retryAfterSeconds * 1000
    options.onHold(new Date(until))
    // Referenced, bounded waits keep startup alive without overflowing Node's timer.
    while (options.now().getTime() < until)
      await options.wait(Math.min(60_000, until - options.now().getTime()))
  }
}

/** Reads a rate limit out of a rejected request, or null for any other failure. */
export function parseRateLimit(error: unknown): GitHubRateLimit | null {
  if (!(error instanceof RequestError))
    return null
  return parseRateLimitResponse(error.status, error.response?.headers ?? {}, error.message)
}

/** Use the same quota rules for Octokit and fetch responses. */
export function parseRateLimitResponse(status: number, headers: Record<string, unknown>, message: string): GitHubRateLimit | null {
  if (status !== 403 && status !== 429)
    return null
  const reset = Number(headers['x-ratelimit-reset'])
  if (headers['x-ratelimit-remaining'] === '0' && Number.isFinite(reset) && reset > 0) {
    return {
      _tag: 'Primary',
      resetAt: new Date(reset * 1000),
    }
  }
  const retryAfter = Number(headers['retry-after'])
  if (headers['retry-after'] !== undefined || headers['x-ratelimit-remaining'] === '0'
    || status === 429 || /\b(?:rate limits?|abuse detection)\b/i.test(message)) {
    return {
      _tag: 'Secondary',
      retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter
        : SECONDARY_FALLBACK_SECONDS,
    }
  }
  return null
}

function quotaKey(quota: GitHubQuota): string {
  return quota._tag === 'Installation'
    ? `installation:${quota.owner.toLowerCase()}`
    : `user:${quota.login.toLowerCase()}`
}

function quotaName(quota: GitHubQuota): string {
  return quota._tag === 'Installation'
    ? `The App installation on ${quota.owner}`
    : `The GitHub account ${quota.login}`
}

interface Hold {
  quota: GitHubQuota
  kind: GitHubRateLimit['_tag']
  until: Date
}

/** Current credential holds, without credentials or request contents. */
export interface GitHubRateLimitHold {
  quota: GitHubQuota
  kind: GitHubRateLimit['_tag']
  retryAt: string
}

function holdMessage(hold: Hold): string {
  const limit = hold.kind === 'Primary'
    ? 'the primary GitHub rate limit'
    : 'a secondary GitHub rate limit'
  return `${quotaName(hold.quota)} hit ${limit}. Requests pause until ${hold.until.toISOString()}.`
}

/** Reads the gate's deadline after an error crosses a string-only boundary. */
export function gitHubRateLimitRetryAt(message: string): string | null {
  const deadline = /\bGitHub rate limit\. Requests pause until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\./.exec(message)?.[1]
  if (deadline === undefined)
    return null
  const timestamp = Date.parse(deadline)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === deadline
    ? deadline
    : null
}

export interface GitHubRateLimitGate {
  /**
   * Refuses a credential while its quota is held.
   *
   * Every GitHub request needs a credential first, so a held quota spends no
   * request at all until GitHub resets it.
   */
  guard: (source: GitHubTokenProvider, quotaFor: (repository: string) => GitHubQuota) => GitHubTokenProvider
  /** One message per quota that is held now, for the System pane. */
  active: () => string[]
  read: () => GitHubRateLimitHold[]
}

export function createGitHubRateLimitGate(options: { now: () => Date }): GitHubRateLimitGate {
  const holds = new Map<string, Hold>()
  const current = (): Hold[] => {
    const now = options.now().getTime()
    for (const [key, hold] of holds) {
      if (hold.until.getTime() <= now)
        holds.delete(key)
    }
    return [
      ...holds.values(),
    ]
  }
  return {
    guard: (source, quotaFor) => ({
      getToken(repository, access, signal) {
        const hold = current().find(candidate => quotaKey(candidate.quota) === quotaKey(quotaFor(repository)))
        return hold === undefined
          ? source.getToken(repository, access, signal)
          : Promise.resolve(err({
              repository,
              message: holdMessage(hold),
            }))
      },
      invalidate: (repository, access) => source.invalidate(repository, access),
      rateLimited(repository, limit) {
        const quota = quotaFor(repository)
        const until = limit._tag === 'Primary'
          ? limit.resetAt
          : new Date(options.now().getTime() + limit.retryAfterSeconds * 1000)
        const existing = holds.get(quotaKey(quota))
        if (existing === undefined || existing.until < until)
          holds.set(quotaKey(quota), { quota, kind: limit._tag, until })
      },
    }),
    active: () => current().map(holdMessage),
    read: () => current().map(hold => ({
      quota: { ...hold.quota },
      kind: hold.kind,
      retryAt: hold.until.toISOString(),
    })),
  }
}
