import type { GitHubTokenProvider } from './github-auth.ts'
import type { GitHubPullRequestItem } from './types.ts'
import * as pulldemon from 'pulldemon'
import { repositoryTransport } from './pulld-outcome-telemetry.ts'

export type ReviewObservation = { _tag: 'Open' | 'Ready' } | { _tag: 'ActionRequired', reason: string }
export type ReviewReader = (pull: GitHubPullRequestItem, signal: AbortSignal) => Promise<ReviewObservation>

interface Options {
  tokens: GitHubTokenProvider
  appId: number
  fetch?: typeof globalThis.fetch
  resolve?: (input: {
    prNumber: number
    headSha: string
    baseSha: string
    baseRef: string
    comments: readonly unknown[]
    complete: boolean
    trust: { appId: number }
  }) => unknown
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function attention(reason: string): ReviewObservation {
  return { _tag: 'ActionRequired', reason }
}

// Harlan's dedicated review App can differ from the Service App.
const reviewAppId = 6231780

/** Only an explicit review watch uses GitHub. The package owns all comment interpretation. */
export function createPulldReviewReader(options: Options): ReviewReader {
  const resolve = options.resolve ?? Reflect.get(pulldemon, 'resolvePullRequestReview')
  return async (pull, signal) => {
    if (typeof resolve !== 'function')
      return attention('The installed Pulldemon package cannot read reviews. Check the review on GitHub.')
    const { repository, number, headSha, baseSha, baseRef } = pull
    if (!baseRef || pull.draft)
      return attention('Pulldemon needs a base branch and a pull request ready for review.')
    const grant = await options.tokens.getToken(repository, 'read', signal)
    if (grant._tag === 'Err')
      return attention('The Service cannot read this repository.')
    const { github, failure } = repositoryTransport({ ...options, signal }, repository, grant.value.token)
    const path = `/repos/${repository}`
    const unreadable = () => attention(`Cannot verify the Pulldemon review for ${repository}#${number} (${failure()}).`)
    const checks = await github.request('read', `${path}/commits/${headSha}/check-runs?check_name=pulld%20%2F%20review&filter=latest&per_page=100`)
    if (checks._tag === 'Err')
      return unreadable()
    const data = record(checks.value.data)
    const runs = data?.check_runs
    if (!Array.isArray(runs) || runs.length !== data?.total_count)
      return attention('GitHub did not return the full list of review checks.')
    const matches = runs.map(record).filter(run => run?.name === 'pulld / review' && run.head_sha === headSha)
    const run = matches[0]
    const appId = record(run?.app)?.id
    if (!matches.length)
      return { _tag: 'Open' }
    if (!run || matches.length !== 1 || (appId !== options.appId && appId !== reviewAppId))
      return attention('Cannot identify one trusted Pulldemon check on this commit.')
    if (run.status !== 'completed')
      return { _tag: 'Open' }

    const comments = await github.paginate('read', `${path}/issues/${number}/comments?per_page=100`, { maxPages: 10 })
    if (comments._tag === 'Err')
      return unreadable()
    const current = await github.request('read', `${path}/pulls/${number}`)
    if (current._tag === 'Err')
      return unreadable()
    const live = record(current.value.data)
    const base = record(live?.base)
    if (live?.state !== 'open' || live.draft || record(live.head)?.sha !== headSha || base?.sha !== baseSha || base.ref !== baseRef)
      return { _tag: 'Open' }

    const result = record(resolve({
      prNumber: number,
      headSha,
      baseSha,
      baseRef,
      trust: { appId },
      comments: comments.value.items,
      complete: !comments.value.truncated,
    }))
    const link = typeof result?.commentId === 'number'
      ? `${pull.url}#issuecomment-${result.commentId}`
      : pull.url
    if (result?.status !== 'completed') {
      const earlier = record(result?.previousBlocker)?.commentId
      if (typeof earlier === 'number')
        return attention(`Pulldemon has no complete review. Check the earlier blocker at ${pull.url}#issuecomment-${earlier}`)
      return attention(`Pulldemon has no verified result for this revision. Check ${link}`)
    }
    switch (result.verdict) {
      case 'ready':
        return run.conclusion === 'success'
          ? { _tag: 'Ready' }
          : attention(`The Pulldemon check did not pass. Check ${link}`)
      case 'blocked':
        return attention(`Pulldemon found a blocker. Check the repair at ${link}`)
      case 'dismiss':
        return attention(`Decide whether to continue this change. See ${link}`)
      case 'review':
      case 'delicate':
        return attention(`Pulldemon needs a maintainer to review this change. See ${link}`)
      default:
        return attention(`Cannot read the Pulldemon verdict. Check ${link}`)
    }
  }
}
