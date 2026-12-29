import type { OutcomeRecord } from 'pulldemon'
import type { GitHubTokenProvider } from './github-auth.ts'
import { collectGitHubOutcomeRecords } from 'pulldemon'
import { createGitHubRestHelper } from 'pulldemon/github'
import { redactSecrets } from './agent-activity.ts'
import { isAuthenticationRejection } from './github-auth.ts'
import { gitHubRateLimitRetryAt, parseRateLimitResponse } from './github-rate-limit.ts'

const repositoryLimit = 50

/** Coverage of merged pull requests. Review rounds can have a smaller sample. */
export type PulldTelemetryStatus = 'complete' | 'incomplete' | 'unavailable'

export interface PulldOutcomeTelemetry {
  status: PulldTelemetryStatus
  records: OutcomeRecord[]
  reason?: string
}

export function unavailablePulldOutcomeTelemetry(reason: string): PulldOutcomeTelemetry {
  return {
    status: 'unavailable',
    records: [],
    reason: redactSecrets(reason).slice(0, 400),
  }
}

interface CollectionInput {
  repositories: readonly string[]
  tokens: GitHubTokenProvider
  now: () => Date
  signal: AbortSignal
  fetch?: typeof globalThis.fetch
}

function graphQLRateLimited(data: unknown): boolean {
  if (!data || typeof data !== 'object' || !('errors' in data) || !Array.isArray(data.errors))
    return false
  return data.errors.some(error => error?.type === 'RATE_LIMITED' || error?.extensions?.code === 'RATE_LIMITED')
}

/** Observe each HTTP response before Pulldemon can fall back from GraphQL to REST. */
export function repositoryTransport(input: Pick<CollectionInput, 'tokens' | 'signal' | 'fetch'>, repo: string, initialToken: string) {
  const send = input.fetch ?? globalThis.fetch
  let token = initialToken
  let retried = false
  let stopped = false
  let failure = 'collection failed'
  // The collector requests one page at a time. Keep the headers for its parsed GraphQL result.
  let responseHeaders: Record<string, string> = {}
  function holdQuota(status: number, message: string) {
    const limit = parseRateLimitResponse(status, responseHeaders, message)
    if (!limit)
      return false
    input.tokens.rateLimited?.(repo, limit)
    failure = 'rate limited'
    stopped = true
    return true
  }
  const request: typeof globalThis.fetch = async (url, init) => {
    if (stopped)
      throw new Error(failure)
    while (true) {
      input.signal.throwIfAborted()
      const headers = new Headers(init?.headers)
      headers.set('authorization', `Bearer ${token}`)
      const response = await send(url, { ...init, headers })
      responseHeaders = Object.fromEntries(response.headers)
      if (response.ok)
        return response
      const message = response.status === 403
        ? await response.clone().text()
        : ''
      if (holdQuota(response.status, message))
        return response
      if (!isAuthenticationRejection(response.status)) {
        failure = `HTTP ${response.status}`
        return response
      }
      failure = `authentication rejected (HTTP ${response.status})`
      if (retried)
        return response
      retried = true
      input.tokens.invalidate(repo, 'read')
      const fresh = await input.tokens.getToken(repo, 'read', input.signal)
      if (fresh._tag === 'Err') {
        failure = 'read grant refresh failed'
        stopped = true
        return response
      }
      await response.body?.cancel()
      token = fresh.value.token
    }
  }
  const helper = createGitHubRestHelper({
    repository: repo,
    token: initialToken,
    signal: input.signal,
    fetch: request,
  })
  const github: typeof helper = {
    ...helper,
    paginate: (access, path, options) => helper.paginate(access, path, { ...options, requireArray: true }),
    async request(access, path, init) {
      const result = await helper.request(access, path, init)
      if (path === '/graphql' && result._tag === 'Ok' && graphQLRateLimited(result.value.data))
        holdQuota(429, 'GraphQL rate limit')
      return result
    },
  }
  return {
    github,
    failure: () => failure,
    stopped: () => stopped,
  }
}

/** The controller selects repositories and supplies read grants. Pulldemon owns outcome attribution. */
export async function collectPulldOutcomeTelemetryFromGitHub(input: CollectionInput): Promise<PulldOutcomeTelemetry> {
  const repositories = new Map<string, string>()
  for (const value of input.repositories) {
    const repo = value.trim()
    const key = repo.toLowerCase()
    if (repo && !repositories.has(key))
      repositories.set(key, repo)
  }
  if (!repositories.size)
    return unavailablePulldOutcomeTelemetry('No tracked repositories.')

  const records: OutcomeRecord[] = []
  const failures: string[] = []
  const now = input.now()
  let succeeded = 0
  let truncated = 0
  for (const repo of [
    ...repositories.values(),
  ].slice(0, repositoryLimit)) {
    input.signal.throwIfAborted()
    const grant = await input.tokens.getToken(repo, 'read', input.signal)
    input.signal.throwIfAborted()
    if (grant._tag === 'Err') {
      const reason = gitHubRateLimitRetryAt(grant.error.message)
        ? 'rate limited'
        : 'read grant unavailable'
      failures.push(`${repo} ${reason}`)
      continue
    }
    const transport = repositoryTransport(input, repo, grant.value.token)
    const result = await collectGitHubOutcomeRecords({
      repo,
      github: transport.github,
      now,
      windowDays: 30,
      maxPages: 3,
      signal: input.signal,
    })
    input.signal.throwIfAborted()
    if (result._tag === 'Err') {
      failures.push(`${repo} ${transport.failure()}`)
      continue
    }
    if (transport.stopped())
      failures.push(`${repo} ${transport.failure()}`)
    succeeded++
    if (!result.value.complete || result.value.truncated)
      truncated++
    records.push(...result.value.records)
  }

  if (succeeded < repositories.size || truncated > 0 || failures.length > 0) {
    const summary = `Collected ${succeeded} of ${repositories.size} repositories. Pagination limited ${truncated} results.`
    const reason = redactSecrets([
      summary,
      ...failures.slice(0, 5),
    ].join(' ')).slice(0, 400)
    if (!succeeded)
      return unavailablePulldOutcomeTelemetry(reason)
    return { status: 'incomplete', records, reason }
  }
  return { status: 'complete', records }
}
