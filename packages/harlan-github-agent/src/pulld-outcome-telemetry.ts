import type { OutcomeRecord } from 'pulldemon'
import type { GitHubTokenProvider } from './github-auth.ts'
import { collectGitHubOutcomeRecords } from 'pulldemon'
import { createGitHubRestHelper } from 'pulldemon/github'
import { redactSecrets } from './agent-activity.ts'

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

/** The controller selects repositories and supplies read grants. Pulldemon owns outcome attribution. */
export async function collectPulldOutcomeTelemetryFromGitHub(input: {
  repositories: readonly string[]
  tokens: GitHubTokenProvider
  now: () => Date
  signal: AbortSignal
  fetch?: typeof globalThis.fetch
}): Promise<PulldOutcomeTelemetry> {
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
  const now = input.now()
  let succeeded = 0
  let truncated = 0
  for (const repo of [
    ...repositories.values(),
  ].slice(0, repositoryLimit)) {
    input.signal.throwIfAborted()
    const grant = await input.tokens.getToken(repo, 'read', input.signal)
    if (grant._tag === 'Err')
      continue
    const github = createGitHubRestHelper({
      repository: repo,
      token: grant.value.token,
      signal: input.signal,
      ...(input.fetch && { fetch: input.fetch }),
    })
    const result = await collectGitHubOutcomeRecords({
      repo,
      github,
      now,
      windowDays: 30,
      maxPages: 3,
      signal: input.signal,
    })
    input.signal.throwIfAborted()
    if (result._tag === 'Err')
      continue
    succeeded++
    if (!result.value.complete || result.value.truncated)
      truncated++
    records.push(...result.value.records)
  }

  if (!succeeded)
    return unavailablePulldOutcomeTelemetry('No repository returned outcome evidence.')
  if (succeeded < repositories.size || truncated > 0) {
    return {
      status: 'incomplete',
      records,
      reason: `Collected ${succeeded} of ${repositories.size} repositories. Pagination limited ${truncated} results.`,
    }
  }
  return { status: 'complete', records }
}
