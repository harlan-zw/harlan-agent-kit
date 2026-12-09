import type { EaseTier, MergeRiskFloorResult } from './merge-risk.ts'
import type { DirectionStatus } from './review-policy-types.ts'
import type { ReviewPolicy } from './risk-profile.ts'
import { BUILTIN_REVIEW_POLICIES } from './risk-profile.ts'

/** Anchored 0..5 Worth bucket (RICE-derived Reach + User Utility + Vision Fit). */
export type WorthTier = 0 | 1 | 2 | 3 | 4 | 5

/** Project vision alignment for a pull request or issue. */
export type VisionFit = DirectionStatus

/** Scope alignment between a pull request diff and its linked issue or goal. */
export type ScopeFit = 'Focused' | 'BatchedFollowUp' | 'ScopeCreep' | 'WrongPremise'

/** Finding severity inside a single pull request review. */
export type ReviewFindingSeverity = 'critical' | 'high' | 'medium' | 'low'

/**
 * Canonical pull request verdict bucket shown beside Value (`Verdict · V##`).
 * Avoids colliding with `Review gate` (`gate`) and uses `Pending` (not `In flight`).
 */
export type PullRequestVerdict = 'Fast' | 'Review' | 'Delicate' | 'Pending' | 'Unproven' | 'Blocked' | 'Reject'

export type CiEvidenceStatus = 'passing' | 'failing' | 'missing' | 'pending'

export interface ScoringFindingInput {
  severity: ReviewFindingSeverity
  confidence: number
  path: string
  line: number
}

export interface PullRequestAssessmentInput {
  worth: WorthTier
  visionFit?: VisionFit
  /** Required to emit `Misaligned` -> `Reject`; missing doc downgrades to `Reconsider`. */
  citedVisionDoc?: string | null
  scopeFit?: ScopeFit
  /** Verified linked issue/PR refs count (required to accept `BatchedFollowUp`). */
  verifiedLinkedRefs?: number
  /** Deterministic floor result from `evaluateMergeRiskFloor`. */
  floor: MergeRiskFloorResult
  /** Optional agent-claimed Ease (0..5); combined monotonically via Math.min(floor.easeFloor, agentEase). */
  agentEase?: EaseTier
  ciStatus: CiEvidenceStatus
  /** True only when required, non-self checks are running (not stale/hung). */
  requiredChecksPending?: boolean
  /** True when a required pending check exceeded the stale/hung timeout (e.g. 6h). */
  requiredCheckHung?: boolean
  /** True when the repository has no CI workflow configured. */
  repoHasNoCi?: boolean
  /** Deterministic diff check: non-empty test additions exist beside prod changes. */
  hasTargetedTest?: boolean
  /** Deterministic diff check: all touched files are prose-only within 40 lines. */
  isProseOnly?: boolean
  /** Whether the review gate produced full merge proof (or sanity proof allowed by policy). */
  mergeProofEligible?: boolean
  /** True when the review only ran a lightweight sanity pass. */
  ranSanityOnly?: boolean
  coverage?: 'complete' | 'incomplete'
  findings?: readonly Pick<ScoringFindingInput, 'severity' | 'confidence'>[]
  isUntrustedAuthor?: boolean
  isFork?: boolean
  repairRound?: number
  repeatedBlockingFindings?: number
  policy?: ReviewPolicy
}

export interface PullRequestAssessment {
  verdict: PullRequestVerdict
  /** Single 0..100 Value on the strict 20-step grid (V0, V20, V40, V60, V80, V100). */
  value: number
  /** Compact scannable face, e.g. `Delicate · V100` or `Fast · V20`. */
  face: string
  /** Service copy label (maps `Reject` to `Dismissal recommended`). */
  serviceLabel: string
  worth: WorthTier
  visionFit: VisionFit
  scopeFit: ScopeFit
  /** Deterministic evidence-capped Confidence (0..100). */
  confidence: number
  /** Monotonic effective Ease (0..5). */
  ease: EaseTier
  easeFloor: EaseTier
  blockingFindings: number
  advisoryRisk: boolean
  fastEligible: boolean
  skipRepair: boolean
  needsYou: boolean
  reason: string
}

const SEVERITY_ORDER: Record<ReviewFindingSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
}

/** Sanitizes potentially NaN or out-of-range numeric confidence values (fail-closed to 0). */
export function sanitizeConfidence(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : 0
}

/**
 * Level 1: Determines whether a single review finding blocks merge and triggers Repair.
 * Only `critical` or `high` findings with `confidence >= 80` block.
 */
export function isBlockingFinding(finding: Pick<ScoringFindingInput, 'severity' | 'confidence'>): boolean {
  const confidence = sanitizeConfidence(finding.confidence)
  return (finding.severity === 'critical' || finding.severity === 'high') && confidence >= 80
}

/**
 * Detects elevated advisory risk that prevents `Fast` auto-merge without triggering full `Blocked`:
 * any `critical`/`high` finding at `confidence 60..79`, or `>= 2` `medium` findings at `confidence >= 80`.
 */
export function hasAdvisoryFindingRisk(findings: readonly Pick<ScoringFindingInput, 'severity' | 'confidence'>[]): boolean {
  const nearBlockingHigh = findings.some((finding) => {
    const confidence = sanitizeConfidence(finding.confidence)
    return (finding.severity === 'critical' || finding.severity === 'high') && confidence >= 60 && confidence < 80
  })
  if (nearBlockingHigh)
    return true
  const strongMediums = findings.filter(finding => finding.severity === 'medium' && sanitizeConfidence(finding.confidence) >= 80).length
  return strongMediums >= 2
}

/** Level 1: Ranks findings inside one review by severity desc, confidence desc, path, line. */
export function sortReviewFindings<T extends ScoringFindingInput>(findings: readonly T[]): T[] {
  return [...findings].sort((left, right) => {
    const severityDelta = SEVERITY_ORDER[right.severity] - SEVERITY_ORDER[left.severity]
    if (severityDelta !== 0)
      return severityDelta
    const confDelta = sanitizeConfidence(right.confidence) - sanitizeConfidence(left.confidence)
    if (confDelta !== 0)
      return confDelta
    if (left.path !== right.path)
      return left.path.localeCompare(right.path)
    return left.line - right.line
  })
}

/**
 * Converts an anchored 0..5 Worth tier + VisionFit onto the strict 20-step Value grid
 * (`V0 / V20 / V40 / V60 / V80 / V100`). `Reconsider` caps cleanly at `V60` (never off-grid `V65`).
 */
export function worthToValue(worth: WorthTier, visionFit: VisionFit = 'Aligned'): number {
  if (visionFit === 'Misaligned' || worth === 0)
    return 0
  const base = worth * 20
  return visionFit === 'Reconsider'
    ? Math.min(base, 60)
    : base
}

/**
 * Level 2: Evaluates a pull request into a cohesive `Verdict · V##` face backed by
 * three independent W · C · E axes and hardened against all red-team bypasses.
 */
export function assessPullRequest(input: PullRequestAssessmentInput): PullRequestAssessment {
  const policy = input.policy ?? BUILTIN_REVIEW_POLICIES.balanced
  const untrusted = input.isUntrustedAuthor === true || input.isFork === true

  // Guardrail: pure prose-only pull requests cannot inflate Worth above W2.
  const worth: WorthTier = input.isProseOnly && input.worth > 2
    ? 2
    : input.worth

  // Guardrail: without a cited trusted doc, never emit Misaligned (prevents hallucinated Rejects).
  let visionFit: VisionFit = input.visionFit ?? 'Aligned'
  if (visionFit === 'Misaligned' && !input.citedVisionDoc)
    visionFit = 'Reconsider'

  // Guardrail: BatchedFollowUp requires trusted author + >=2 verified linked refs + targeted tests.
  const rawScope: ScopeFit = input.scopeFit ?? 'Focused'
  const validBatch = !untrusted && (input.verifiedLinkedRefs ?? 0) >= 2 && input.hasTargetedTest === true
  const scopeFit: ScopeFit = rawScope === 'BatchedFollowUp' && !validBatch
    ? 'ScopeCreep'
    : rawScope

  const findings = input.findings ?? []
  const blockingFindings = findings.filter(isBlockingFinding).length
  const advisoryRisk = hasAdvisoryFindingRisk(findings)

  // Monotonic Ease floor; protected paths always cap Ease <= 2.
  let ease: EaseTier = Math.min(input.floor.easeFloor, input.agentEase ?? input.floor.easeFloor) as EaseTier
  if (input.floor.hasProtectedPaths && ease > 2)
    ease = 2
  if (scopeFit === 'BatchedFollowUp' && ease > 3)
    ease = 3

  // Deterministic evidence-based Confidence (never trusts LLM booleans).
  let confidence = 75
  if (input.ciStatus === 'passing') {
    if (input.hasTargetedTest || input.isProseOnly)
      confidence = 95
    else
      confidence = 75
  }
  else if (input.ciStatus === 'pending') {
    confidence = input.hasTargetedTest ? 75 : 65
  }
  else if (input.ciStatus === 'missing' && input.repoHasNoCi === true) {
    confidence = input.hasTargetedTest || input.isProseOnly
      ? 75
      : 65
  }
  else {
    confidence = 40
  }

  if (advisoryRisk)
    confidence = Math.min(confidence, 80)
  if (input.coverage === 'incomplete' || scopeFit === 'ScopeCreep')
    confidence = Math.min(confidence, 60)
  if (blockingFindings > 0)
    confidence = Math.min(confidence, 40)

  const isHardReject = visionFit === 'Misaligned' || worth === 0 || scopeFit === 'WrongPremise'
  const value = isHardReject
    ? 0
    : worthToValue(worth, visionFit)

  const make = (verdict: PullRequestVerdict, fastEligible: boolean, skipRepair: boolean, needsYou: boolean, reason: string): PullRequestAssessment => {
    // Untrusted/fork pull requests never auto-merge, never auto-repair, and never vanish from Needs you.
    const finalFast = untrusted ? false : fastEligible
    const finalSkipRepair = untrusted ? true : skipRepair
    let finalVerdict = verdict
    let finalNeedsYou = needsYou
    if (untrusted && finalVerdict === 'Fast') {
      finalVerdict = 'Review'
      finalNeedsYou = true
    }
    return {
      verdict: finalVerdict,
      value,
      face: `${finalVerdict} · V${value}`,
      serviceLabel: finalVerdict === 'Reject'
        ? 'Dismissal recommended'
        : finalVerdict,
      worth,
      visionFit,
      scopeFit,
      confidence,
      ease,
      easeFloor: input.floor.easeFloor,
      blockingFindings,
      advisoryRisk,
      fastEligible: finalFast,
      skipRepair: finalSkipRepair,
      needsYou: finalNeedsYou,
      reason,
    }
  }

  // 1. Hard Reject (WrongPremise always forces V0).
  if (isHardReject) {
    return make('Reject', false, true, true, 'Pull request violates repository vision or premise. Skip Repair.')
  }

  // 2. Open blocking findings take precedence BEFORE Pending so Repair starts immediately.
  if (blockingFindings > 0) {
    const repairExhausted = (input.repairRound ?? 0) >= policy.repairMaxRounds || (input.repeatedBlockingFindings ?? 0) > 0
    if (repairExhausted) {
      return make('Delicate', false, true, true, 'Repair budget exhausted with open blocking findings; escalated to Needs you.')
    }
    return make('Blocked', false, visionFit === 'Reconsider', false, `${blockingFindings} blocking ${blockingFindings === 1
      ? 'finding requires'
      : 'findings require'} repair before merge.`)
  }

  // 3. Failing CI takes precedence BEFORE Pending.
  if (input.ciStatus === 'failing') {
    const repairExhausted = (input.repairRound ?? 0) >= policy.repairMaxRounds
    return make('Unproven', false, repairExhausted, repairExhausted, 'Required CI checks are failing.')
  }

  // 4. Stale/hung required check escalates to Needs you instead of sitting in Pending forever.
  if (input.requiredCheckHung) {
    return make('Unproven', false, true, true, 'A required check exceeded the stale timeout and requires human attention.')
  }

  // 5. Active required checks -> Pending.
  if (input.requiredChecksPending || input.ciStatus === 'pending') {
    return make('Pending', false, false, false, 'Required checks are still running.')
  }

  // 6. Missing proof / incomplete coverage / scope creep.
  if (input.ciStatus === 'missing' || confidence < 65) {
    if (input.repoHasNoCi && confidence >= 65) {
      return make('Review', false, true, true, 'Repository has no CI configured; requires human verification.')
    }
    const reason = scopeFit === 'ScopeCreep'
      ? 'Scope creep beyond the linked issue. Trim unrelated edits before merge.'
      : input.coverage === 'incomplete'
        ? 'Diff coverage is incomplete. Review remaining files before merge.'
        : 'Missing passing CI or targeted test proof.'
    const escalated = input.repoHasNoCi === true || (input.repairRound ?? 0) >= policy.repairMaxRounds
    return make('Unproven', false, escalated, escalated, reason)
  }

  // 7. Low-worth bloat -> Reject (never fires for worth >= 2).
  if (worth === 1 && ease <= 2) {
    return make('Reject', false, true, true, 'Low worth combined with high maintenance friction. Dismissal recommended.')
  }

  // 8. Reconsider always goes to human Review and skips Repair.
  if (visionFit === 'Reconsider') {
    return make('Review', false, true, true, 'Direction flagged Reconsider. Confirm trade-off before merging.')
  }

  // 9. Fast (auto-merge eligible): never on W5 critical changes, never on protected paths,
  //    never on advisory risk, and must clear preset proof + Ease + Confidence bars.
  const proofClears = input.mergeProofEligible === true
    || (input.ranSanityOnly === true && policy.fastMerge.allowSanityProof && !input.floor.hasProtectedPaths)
  const strictDocsCheck = !policy.fastMerge.docsAndDepsOnly || input.isProseOnly === true || input.floor.prodFiles === 0
  if (
    worth < 5
    && input.floor.risk._tag === 'Contained'
    && !input.floor.hasProtectedPaths
    && !advisoryRisk
    && proofClears
    && strictDocsCheck
    && ease >= policy.fastMerge.minEase
    && confidence >= policy.fastMerge.minConfidence
    && input.ciStatus === 'passing'
  ) {
    return make('Fast', true, false, false, 'Proven and isolated pull request eligible for Auto merge.')
  }

  // 10. Delicate (deep human review).
  if (ease <= policy.delicateMaxEase || worth === 5) {
    return make('Delicate', false, false, true, worth === 5
      ? 'Critical pull request requires human eyes before merge.'
      : 'High coupling or sensitive paths require deep human review.')
  }

  return make('Review', false, false, true, 'Proven pull request ready for human review.')
}
