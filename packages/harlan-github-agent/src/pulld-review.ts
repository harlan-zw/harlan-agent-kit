import type { RepairOutcome, ReviewDelayReason } from 'pulldemon'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { GitHubPullRequestItem } from './types.ts'
import { resolvePullRequestReview } from 'pulldemon'
import { repositoryTransport } from './pulld-outcome-telemetry.ts'

export type ReviewObservation = { _tag: 'Open' | 'Ready' } | { _tag: 'ActionRequired', reason: string }
export type ReviewReader = (pull: GitHubPullRequestItem, signal: AbortSignal) => Promise<ReviewObservation>

interface Options {
  tokens: GitHubTokenProvider
  appId: number
  fetch?: typeof globalThis.fetch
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

const delayMessages: Record<ReviewDelayReason, string> = {
  daily_budget: 'Pulldemon reached its daily review limit.',
  paused: 'Reviews were paused.',
  plan_limit: 'The agent reached its plan limit.',
  daemon_busy: 'The review machine was busy.',
  daemon_offline: 'The review machine was offline.',
  provider_capacity: 'The agent provider reached a limit.',
  deferred: 'Pulldemon deferred the review.',
}

const repairMessages: Record<RepairOutcome, string> = {
  disabled: 'Automatic repair was off.',
  skipped: 'Pulldemon skipped the repair. Read the review check for details.',
  failed: 'Automatic repair failed. Read the review check for details.',
  no_push: 'The repair ended without a push.',
  pushed: 'Pulldemon pushed a patch. Wait for a review of the new commit.',
}

/** Only an explicit review watch uses GitHub. The package owns all comment interpretation. */
export function createPulldReviewReader(options: Options): ReviewReader {
  return async (pull, signal) => {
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

    const result = resolvePullRequestReview({
      prNumber: number,
      headSha,
      baseSha,
      baseRef,
      trust: { appId },
      checkRun: run,
      comments: comments.value.items,
      complete: !comments.value.truncated,
    })
    const link = 'commentId' in result
      ? `${pull.url}#issuecomment-${result.commentId}`
      : pull.url
    if (result.status !== 'completed') {
      const delay = 'capacityReason' in result && result.capacityReason
        ? delayMessages[result.capacityReason]
        : undefined
      if ('previousBlocker' in result && result.previousBlocker)
        return attention(`${delay ?? 'Pulldemon has no complete review.'} Check the earlier blocker at ${pull.url}#issuecomment-${result.previousBlocker.commentId}`)
      return attention(`${delay ?? 'Pulldemon has no verified result for this revision.'} Check ${link}`)
    }
    switch (result.verdict) {
      case 'ready': {
        if (run.conclusion !== 'success')
          return attention(`The Pulldemon check did not pass. Check ${link}`)
        // GitHub can report the old base on a pull request after the branch advances.
        const branch = await github.request('read', `${path}/branches/${encodeURIComponent(baseRef)}`)
        if (branch._tag === 'Err')
          return unreadable()
        if (record(record(branch.value.data)?.commit)?.sha !== baseSha)
          return attention(`The review does not confirm the current tip of ${baseRef}. Check ${link}`)
        return { _tag: 'Ready' }
      }
      case 'blocked': {
        const message = result.repair ? repairMessages[result.repair] : 'The repair outcome is unknown.'
        return attention(`Pulldemon found a blocker. ${message} See ${link}`)
      }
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
