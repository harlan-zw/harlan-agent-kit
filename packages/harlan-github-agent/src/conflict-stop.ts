import type { ConflictWriteBoundary } from './repository-policy.ts'
import type { GitHubPullRequestItem, RepositoryMapping } from './types.ts'
import { APPROVAL_LABELS } from './approval-labels.ts'
import { cleanLine } from './text.ts'

/**
 * Why the Service stopped before it published a merge for a merge conflict.
 *
 * Every stop names one exact step. The dashboard shows the reason verbatim, so
 * the wording lives here, beside the cause, and never in the dashboard.
 */
export type ConflictStop
  = | { _tag: 'Boundary', boundary: ConflictWriteBoundary }
    | { _tag: 'ApprovalRequired' }
    | { _tag: 'ProtectedHead' }
    /** The agent resolved the merge, but a required local check could not start. */
    | { _tag: 'ChecksUnavailable', command: string, error: string }
    /**
     * The agent resolved the merge, but a failing check needs a file the merge changed.
     *
     * The agent may edit that file, so the failure belongs to the resolution.
     */
    | { _tag: 'FailureInsideMerge', command: string, path: string }
    | { _tag: 'FailureOutsideMerge', command: string }
    /** The agent found ambiguous intent, or could not resolve the merge. */
    | { _tag: 'AgentBlocked', summary: string }

const prefixList = new Intl.ListFormat('en', { type: 'disjunction' })

function sentence(value: string): string {
  return `${cleanLine(value).replace(/[.\s]+$/, '')}.`
}

function branches(mapping: RepositoryMapping, pullRequest: GitHubPullRequestItem): { base: string, head: string } {
  const fork = pullRequest.headRepository.toLowerCase() !== mapping.github.toLowerCase()
  return {
    base: pullRequest.baseRef ?? mapping.defaultBranch,
    head: fork
      ? `${pullRequest.headRepository}:${pullRequest.headRef}`
      : pullRequest.headRef,
  }
}

/** The step every conflict stop can fall back on. */
export function conflictByHandStep(mapping: RepositoryMapping, pullRequest: GitHubPullRequestItem): string {
  const { base, head } = branches(mapping, pullRequest)
  return `Merge ${base} into ${head} by hand.`
}

export function conflictStopReason(stop: ConflictStop, mapping: RepositoryMapping, pullRequest: GitHubPullRequestItem): string {
  const repository = mapping.github
  const { base, head } = branches(mapping, pullRequest)
  const byHand = conflictByHandStep(mapping, pullRequest)
  switch (stop._tag) {
    case 'ApprovalRequired':
      return `This contributor commit needs Approval before conflict resolution. Add the ${APPROVAL_LABELS.review} label to approve it.`
    case 'ProtectedHead':
      return `Branch ${head} is protected. Merge ${base} into it by hand.`
    case 'ChecksUnavailable':
      return `The agent resolved the merge conflict, but ${cleanLine(stop.command)} could not start: ${sentence(stop.error)} `
        + `The Service does not push a merge whose required check did not run. ${byHand}`
    case 'FailureInsideMerge':
      return `The agent resolved the merge conflict, but ${cleanLine(stop.command)} fails, and its fix needs ${cleanLine(stop.path)}, which the merge changed. ${byHand}`
    case 'FailureOutsideMerge':
      return `${cleanLine(stop.command)} failed. Fix the failure outside the merge before publishing. ${byHand}`
    case 'AgentBlocked':
      return `${sentence(stop.summary)} ${byHand}`
    case 'Boundary':
      switch (stop.boundary._tag) {
        case 'ConflictResolutionOff':
          return `Conflict resolution is off for ${repository}. Set conflict_resolution: true for ${repository} in the Service configuration, or merge ${base} into ${head} by hand.`
        case 'RepositoryNotWritable':
          return `The Service does not write to ${repository}. ${byHand}`
        case 'DefaultBranchHead':
          return `The pull request head is the default branch ${pullRequest.headRef}. ${byHand}`
        case 'MaintainerEditsOff':
          return `The contributor fork does not allow edits by maintainers. Ask ${pullRequest.author} to allow edits by maintainers on ${head}, or merge ${base} into it by hand.`
        case 'HeadPrefixNotWritable':
          return stop.boundary.prefixes.length === 0
            ? `${repository} has no writable branch prefix. ${byHand}`
            : `Branch ${head} does not start with ${prefixList.format(stop.boundary.prefixes)}. Merge ${base} into it by hand. Use a writable prefix for the next branch.`
        case 'AuthorNotWritable':
          return `${pullRequest.author} is not a writable pull request author for ${repository}. ${byHand}`
      }
  }
}
