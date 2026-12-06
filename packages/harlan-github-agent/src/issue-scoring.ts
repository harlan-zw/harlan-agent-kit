import type { IssueTriageState } from './issue-triage.ts'
import type { EaseTier } from './merge-risk.ts'
import type { VisionFit, WorthTier } from './review-score.ts'
import type { ReviewPolicy } from './risk-profile.ts'
import { sanitizeConfidence, worthToValue } from './review-score.ts'
import { BUILTIN_REVIEW_POLICIES } from './risk-profile.ts'

export type IssueScoringRoute = IssueTriageState | 'DISCUSSION'
export type IssueKind = 'bug' | 'feature' | 'chore' | 'question'

export interface IssueIntakeInput {
  kind: IssueKind
  worth: WorthTier
  visionFit?: VisionFit
  /** Required to emit `Reject` at Stage 1 intake (must cite a trusted doc like VISION.md). */
  citedVisionDoc?: string | null
  /** For bugs: minimal repro/logs. For features: concrete use case and desired behavior. */
  hasSufficientContext: boolean
  missingContextReason?: string
}

export type IssueIntakeDecision
  = | { _tag: 'Reject', route: 'WAIT_TO_IMPLEMENT', value: 0, face: 'Reject · V0', reason: string }
    | { _tag: 'NeedsInfo', route: 'NEEDS_INFO', value: number, face: string, reason: string }
    | { _tag: 'Discussion', route: 'DISCUSSION', value: number, face: string, reason: string }
    | { _tag: 'ProceedToTriage', value: number }

export interface IssueScoreInput {
  kind: IssueKind
  worth: WorthTier
  visionFit?: VisionFit
  citedVisionDoc?: string | null
  hasSufficientContext: boolean
  /** Problem clarity / root-cause confidence (0..100). */
  confidence: number
  /** Implementation ease (0..5, higher is easier; replaces inverted difficulty 1..5). */
  ease: EaseTier
  /** True when the issue has unresolved API, UX, or cross-repo ownership trade-offs. */
  needsDesignSpec?: boolean
  policy?: ReviewPolicy
}

export interface IssueScore {
  /** Preserves the 5 frozen canonical Service routes and GitHub labels. */
  route: IssueScoringRoute
  /** Compact visual shorthand for Dashboard/comments (`Ready`, `Spec`, `Needs info`, `Reject`, `Discussion`). */
  shortLabel: 'Ready' | 'Spec' | 'Needs info' | 'Reject' | 'Discussion'
  value: number
  face: string
  worth: WorthTier
  visionFit: VisionFit
  confidence: number
  ease: EaseTier
  /** True when unresolved design/cross-repo choice needs Harlan in `Needs you` instead of `Agent tasks`. */
  needsYouDecision: boolean
  reason: string
}

export interface DriftCheckInput {
  linkedIssueEase: EaseTier
  diffEaseFloor: EaseTier
}

export type ImplementationDriftDecision
  = | { _tag: 'WithinScope' }
    | { _tag: 'DemoteToSpec', reason: string }

/**
 * Level 3 (Stage 1): Zero-repo-read issue intake filter using Worth + VisionFit + context.
 * Feature requests with a clear use case proceed to Stage 2 (never falsely routed to NeedsInfo
 * for lacking a bug reproduction).
 */
export function evaluateIssueIntake(input: IssueIntakeInput): IssueIntakeDecision {
  const visionFit: VisionFit = input.visionFit ?? 'Aligned'
  const value = worthToValue(input.worth, visionFit)

  if (input.kind === 'question') {
    return {
      _tag: 'Discussion',
      route: 'DISCUSSION',
      value,
      face: `Discussion · V${value}`,
      reason: 'Support or usage question belongs in Discussions.',
    }
  }
  if ((visionFit === 'Misaligned' && input.citedVisionDoc) || input.worth === 0) {
    return {
      _tag: 'Reject',
      route: 'WAIT_TO_IMPLEMENT',
      value: 0,
      face: 'Reject · V0',
      reason: input.citedVisionDoc
        ? `Outside repository vision (${input.citedVisionDoc}). Reject at Stage 1 intake.`
        : 'Net-zero worth. Reject at Stage 1 intake.',
    }
  }
  if (!input.hasSufficientContext) {
    return {
      _tag: 'NeedsInfo',
      route: 'NEEDS_INFO',
      value,
      face: `Needs info · V${value}`,
      reason: input.missingContextReason ?? (input.kind === 'bug'
        ? 'Missing reproduction, logs, or version details.'
        : 'Missing concrete use case or expected behavior.'),
    }
  }
  return { _tag: 'ProceedToTriage', value }
}

/**
 * Level 3 (Stage 2): Evaluates an issue into one of the 5 frozen Service routes
 * plus a unified `ShortLabel · V##` face backed by W · C · E.
 */
export function evaluateIssueScore(input: IssueScoreInput): IssueScore {
  const policy = input.policy ?? BUILTIN_REVIEW_POLICIES.balanced
  const confidence = sanitizeConfidence(input.confidence)
  let visionFit: VisionFit = input.visionFit ?? 'Aligned'
  if (visionFit === 'Misaligned' && !input.citedVisionDoc)
    visionFit = 'Reconsider'

  const isReject = visionFit === 'Misaligned' || input.worth === 0
  const value = isReject
    ? 0
    : worthToValue(input.worth, visionFit)

  const make = (
    route: IssueScoringRoute,
    shortLabel: IssueScore['shortLabel'],
    needsYouDecision: boolean,
    reason: string,
  ): IssueScore => ({
    route,
    shortLabel,
    value,
    face: `${shortLabel} · V${value}`,
    worth: input.worth,
    visionFit,
    confidence,
    ease: input.ease,
    needsYouDecision,
    reason,
  })

  if (input.kind === 'question') {
    return make('DISCUSSION', 'Discussion', false, 'Support or usage question belongs in Discussions.')
  }
  if (isReject) {
    return make('WAIT_TO_IMPLEMENT', 'Reject', false, 'Outside repository vision or net-zero worth.')
  }
  if (!input.hasSufficientContext || confidence < 50) {
    return make('NEEDS_INFO', 'Needs info', false, 'Missing reproduction, logs, or clear expected behavior.')
  }
  if (input.needsDesignSpec || confidence < 80 || input.ease <= policy.issueSpecMaxEase || visionFit === 'Reconsider') {
    const needsYou = input.needsDesignSpec === true || visionFit === 'Reconsider'
    return make('READY_TO_SPEC', 'Spec', needsYou, 'Open design choice, cross-repo ownership, or architectural coupling requires a spec first.')
  }
  return make('READY_TO_IMPLEMENT', 'Ready', false, 'Clear context and bounded implementation scope.')
}

/**
 * Pre-pull-request drift guard: if an agent implementing an easy (`E >= 4`) issue
 * produces a diff that touches protected/migration/core paths (`E <= 2`), demote
 * the issue back to `READY_TO_SPEC` instead of opening a looping delicate pull request.
 */
export function detectImplementationDrift(input: DriftCheckInput): ImplementationDriftDecision {
  if (input.linkedIssueEase >= 4 && input.diffEaseFloor <= 2) {
    return {
      _tag: 'DemoteToSpec',
      reason: `Implementation ease dropped from E${input.linkedIssueEase} to E${input.diffEaseFloor}. Demote issue to Spec before opening a pull request.`,
    }
  }
  return { _tag: 'WithinScope' }
}
