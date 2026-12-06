import type { IssueScore } from './issue-scoring.ts'
import type { EaseTier } from './merge-risk.ts'
import type { PullRequestAssessment } from './review-score.ts'

export interface RankedPullRequestEntry {
  id: string
  assessment: PullRequestAssessment
  /** Fleet priority from the repository's resolved `ReviewPolicy.fleetPriority` (`balanced 4 > strict 3 > frugal 2 > rapid 1`). */
  fleetPriority: number
}

export interface RankedIssueEntry {
  id: string
  score: IssueScore
  fleetPriority: number
}

export type ServiceQueueEntry
  = | { kind: 'pr_review_repair', id: string, value: number, fleetPriority: number, ease: EaseTier }
    | { kind: 'pr_fast_merge', id: string, value: number, fleetPriority: number, ease: EaseTier }
    | { kind: 'issue_ready', id: string, value: number, fleetPriority: number, ease: EaseTier }
    | { kind: 'routine', id: string, value: number, fleetPriority: number }

const ISSUE_ROUTE_ORDER: Record<IssueScore['route'], number> = {
  READY_TO_IMPLEMENT: 1,
  READY_TO_SPEC: 2,
  NEEDS_INFO: 3,
  DISCUSSION: 4,
  WAIT_TO_IMPLEMENT: 5,
}

const SERVICE_QUEUE_ORDER: Record<ServiceQueueEntry['kind'], number> = {
  pr_review_repair: 1,
  pr_fast_merge: 2,
  issue_ready: 3,
  routine: 4,
}

/**
 * Level 2: Ranks pull requests waiting on Harlan in `Needs you`.
 * Excludes hands-free `Fast` auto-merge and `Pending` pull requests, then sorts strictly by
 * `(Value desc, FleetPriority desc, Ease desc)` so a `balanced` V80 always beats a `rapid` V80.
 */
export function rankNeedsYouPullRequests<T extends RankedPullRequestEntry>(items: readonly T[]): T[] {
  return items
    .filter(item => item.assessment.needsYou)
    .sort((left, right) => {
      if (right.assessment.value !== left.assessment.value)
        return right.assessment.value - left.assessment.value
      if (right.fleetPriority !== left.fleetPriority)
        return right.fleetPriority - left.fleetPriority
      return right.assessment.ease - left.assessment.ease
    })
}

/**
 * Level 3: Ranks issues by canonical route (`READY_TO_IMPLEMENT` -> `READY_TO_SPEC` -> `NEEDS_INFO` -> `DISCUSSION` -> `WAIT_TO_IMPLEMENT`),
 * sorting by `(Value desc, FleetPriority desc, Ease desc)` inside each lane.
 */
export function rankIssues<T extends RankedIssueEntry>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => {
    const laneDelta = ISSUE_ROUTE_ORDER[left.score.route] - ISSUE_ROUTE_ORDER[right.score.route]
    if (laneDelta !== 0)
      return laneDelta
    if (right.score.value !== left.score.value)
      return right.score.value - left.score.value
    if (right.fleetPriority !== left.fleetPriority)
      return right.fleetPriority - left.fleetPriority
    return right.score.ease - left.score.ease
  })
}

/**
 * Level 4: Ranks mixed pull requests, ready issues, and scheduled Routines for `Agent slots`.
 * Open pull request reviews/repairs finish before starting new issues; Routines yield to active work.
 */
export function rankServiceQueue<T extends ServiceQueueEntry>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => {
    const kindDelta = SERVICE_QUEUE_ORDER[left.kind] - SERVICE_QUEUE_ORDER[right.kind]
    if (kindDelta !== 0)
      return kindDelta
    if (right.value !== left.value)
      return right.value - left.value
    if (right.fleetPriority !== left.fleetPriority)
      return right.fleetPriority - left.fleetPriority
    const leftEase = 'ease' in left
      ? left.ease
      : 0
    const rightEase = 'ease' in right
      ? right.ease
      : 0
    return rightEase - leftEase
  })
}
