import type { IssueScore } from '../../../src/issue-scoring.ts'
import type { EaseTier } from '../../../src/merge-risk.ts'
import type { PullRequestAssessment, PullRequestVerdict, ScopeFit, VisionFit, WorthTier } from '../../../src/review-score.ts'
import type { PresetBucket, ReviewPolicy, RiskTriangle } from '../../../src/risk-profile.ts'
import type { DashboardSnapshot, ItemSummary, QueueEntry, RepositoryStatus, ReviewAgent } from '../../../src/types.ts'
import type { BoardCard } from './dashboard.ts'
import { parseStoredIssueTriage } from '../../../src/issue-triage.ts'
import { sanitizeConfidence, worthToValue } from '../../../src/review-score.ts'
import { BUILTIN_REVIEW_POLICIES, isPresetBucket } from '../../../src/risk-profile.ts'

/** Strict 20-step Value grid rendered as `V0`, `V20`, `V40`, `V60`, `V80`, `V100`. */
export type ValueGridStep = 0 | 20 | 40 | 60 | 80 | 100

/** 3-state semantic colour plus neutral for normal review states. */
export type ScoringTone = 'success' | 'warning' | 'error' | 'neutral'

/** Canonical display label for a repository risk profile. */
export type RepoProfileLabel = 'Strict' | 'Balanced' | 'Frugal' | 'Rapid'

/** Unified verdict shown beside Value on pull request and issue cards. */
export type ScoringVerdict = PullRequestVerdict | IssueScore['shortLabel']

/** Structural view of an optional `reviewPolicy` attached by backend runtime wiring. */
export interface RepositoryPolicyHint {
  preset: PresetBucket
  name?: string | undefined
  fleetPriority?: number | undefined
  triangle?: RiskTriangle | undefined
  multiAgentPool?: boolean | undefined
  delicateMaxEase?: ReviewPolicy['delicateMaxEase'] | undefined
  fastMerge?: Partial<ReviewPolicy['fastMerge']> | undefined
}

/** `RepositoryStatus` extended with optional preset metadata populated by backend wiring. */
export type RepositoryWithPolicy = RepositoryStatus & {
  reviewPolicy?: RepositoryPolicyHint | ReviewPolicy | null | undefined
  preset?: PresetBucket | null | undefined
}

/** Resolved repository risk profile for `/watching` rows, slideovers, and fleet sorting. */
export interface RepoProfilePresentation {
  preset: PresetBucket
  label: RepoProfileLabel
  customName?: string | undefined
  fleetPriority: number
  triangle: RiskTriangle
  multiAgentPool: boolean
  /** True when read from repository policy metadata; false when defaulted before backend wiring. */
  configured: boolean
}

export interface ScoringBreakdown {
  worth: WorthTier
  confidence: number
  ease: EaseTier
  visionFit?: VisionFit | undefined
  scopeFit?: ScopeFit | undefined
  reason?: string | undefined
  /** Whether values came directly from a structured assessment or were derived from snapshot records. */
  source: 'assessment' | 'derived'
}

/** Cross-repo sort tuple: `(Value desc, FleetPriority desc, Ease desc)`. */
export interface ScoringSortKey {
  value: ValueGridStep
  fleetPriority: number
  ease: EaseTier
}

export interface ScoringFace {
  verdict: ScoringVerdict
  /** Service copy label: maps `Reject` to `Dismissal recommended`. */
  label: string
  value: ValueGridStep
  valueLabel: `V${ValueGridStep}`
  /** Combined scannable text, e.g. `Delicate · V100` or `Dismissal recommended · V0`. */
  face: string
  tone: ScoringTone
  breakdown: ScoringBreakdown
  profile: RepoProfilePresentation
  sortKey: ScoringSortKey
}

interface PullRequestAssessmentCarrier {
  assessment?: PullRequestAssessment | null | undefined
}
interface IssueScoreCarrier {
  issueScore?: IssueScore | null | undefined
  score?: IssueScore | null | undefined
}

const REPO_PROFILE_LABELS: Record<PresetBucket, RepoProfileLabel> = {
  strict: 'Strict',
  balanced: 'Balanced',
  frugal: 'Frugal',
  rapid: 'Rapid',
}

const VALUE_GRID_STEPS: readonly ValueGridStep[] = [0, 20, 40, 60, 80, 100]

/** Snaps any numeric value onto the strict 20-step Value grid (`V0..V100`), failing closed to `0`. */
export function snapToValueGrid(value: number): ValueGridStep {
  if (!Number.isFinite(value) || value <= 0)
    return 0
  if (value >= 100)
    return 100
  const index = Math.round(value / 20)
  return VALUE_GRID_STEPS[Math.max(0, Math.min(VALUE_GRID_STEPS.length - 1, index))] ?? 0
}

/** Maps a canonical preset bucket to its Title Case display label. */
export function repoProfileLabel(preset: PresetBucket): RepoProfileLabel {
  return REPO_PROFILE_LABELS[preset]
}

/**
 * Resolves a repository's risk profile from optional backend `reviewPolicy` metadata.
 * Gracefully defaults to `Balanced` (`fleetPriority: 4`) before backend wiring populates it.
 */
export function resolveRepositoryProfile(repository?: RepositoryWithPolicy | null): RepoProfilePresentation {
  const hint = repository?.reviewPolicy ?? undefined
  const rawPreset = hint?.preset ?? repository?.preset ?? undefined
  const preset: PresetBucket = rawPreset !== undefined && isPresetBucket(rawPreset)
    ? rawPreset
    : 'balanced'
  const base = BUILTIN_REVIEW_POLICIES[preset]
  const configured = rawPreset !== undefined && isPresetBucket(rawPreset)
  const customName = hint?.name !== undefined && hint.name !== preset
    ? hint.name
    : undefined
  const fleetPriority = hint?.fleetPriority !== undefined && Number.isFinite(hint.fleetPriority)
    ? hint.fleetPriority
    : base.fleetPriority
  const triangle = hint?.triangle ?? base.triangle
  const multiAgentPool = hint?.multiAgentPool ?? base.multiAgentPool

  return {
    preset,
    label: repoProfileLabel(preset),
    ...(customName === undefined
      ? {}
      : { customName }),
    fleetPriority,
    triangle,
    multiAgentPool,
    configured,
  }
}

/** Resolves a repository profile by `owner/name` lookup against the snapshot repository list. */
export function resolveRepositoryProfileForName(
  repositoryName: string | undefined,
  repositories: readonly RepositoryWithPolicy[],
): RepoProfilePresentation | undefined {
  if (repositoryName === undefined)
    return undefined
  const match = repositories.find(repo => repo.github === repositoryName)
  return resolveRepositoryProfile(match)
}

/** Formats repository risk triangle weights as a compact mono summary (`S40 · M45 · B15`). */
export function formatTriangleWeights(triangle: RiskTriangle): string {
  return `S${Math.round(triangle.speed)} · M${Math.round(triangle.mustWork)} · B${Math.round(triangle.budget)}`
}

/** Maps a verdict to canonical Service copy (`Reject` -> `Dismissal recommended`). */
export function verdictServiceLabel(verdict: ScoringVerdict): string {
  return verdict === 'Reject'
    ? 'Dismissal recommended'
    : verdict
}

/** Maps a verdict onto the 3-state semantic palette plus neutral. */
export function verdictTone(verdict: ScoringVerdict): ScoringTone {
  switch (verdict) {
    case 'Fast':
    case 'Ready':
      return 'success'
    case 'Delicate':
    case 'Pending':
    case 'Unproven':
    case 'Spec':
    case 'Needs info':
      return 'warning'
    case 'Blocked':
    case 'Reject':
      return 'error'
    case 'Review':
    case 'Discussion':
      return 'neutral'
  }
}

/** Subtle semantic tone for W / C / E values inside detail slideovers (only weak axes carry colour). */
export function scoringAxisTone(axis: 'worth' | 'confidence' | 'ease', value: number): ScoringTone {
  if (axis === 'worth') {
    return value >= 3
      ? 'neutral'
      : value >= 2
        ? 'warning'
        : 'error'
  }
  if (axis === 'confidence') {
    return value >= 80
      ? 'neutral'
      : value >= 65
        ? 'warning'
        : 'error'
  }
  return value >= 4
    ? 'neutral'
    : value >= 3
      ? 'warning'
      : 'error'
}

function clampWorth(value: number): WorthTier {
  if (!Number.isFinite(value))
    return 0
  return Math.max(0, Math.min(5, Math.round(value))) as WorthTier
}

function clampEase(value: number): EaseTier {
  if (!Number.isFinite(value))
    return 0
  return Math.max(0, Math.min(5, Math.round(value))) as EaseTier
}

function buildScoringFace(params: {
  verdict: ScoringVerdict
  value: ValueGridStep
  breakdown: ScoringBreakdown
  profile: RepoProfilePresentation
}): ScoringFace {
  const label = verdictServiceLabel(params.verdict)
  const valueLabel: `V${ValueGridStep}` = `V${params.value}`
  return {
    verdict: params.verdict,
    label,
    value: params.value,
    valueLabel,
    face: `${label} · ${valueLabel}`,
    tone: verdictTone(params.verdict),
    breakdown: params.breakdown,
    profile: params.profile,
    sortKey: {
      value: params.value,
      fleetPriority: params.profile.fleetPriority,
      ease: params.breakdown.ease,
    },
  }
}

/** Builds a `ScoringFace` directly from a structured `PullRequestAssessment`. */
export function scoringFaceFromPullRequestAssessment(
  assessment: PullRequestAssessment,
  profile: RepoProfilePresentation = resolveRepositoryProfile(),
): ScoringFace {
  const rawValue = assessment.verdict === 'Reject'
    ? 0
    : assessment.visionFit === 'Reconsider'
      ? Math.min(60, assessment.value)
      : assessment.value
  const value = snapToValueGrid(rawValue)
  return buildScoringFace({
    verdict: assessment.verdict,
    value,
    profile,
    breakdown: {
      worth: assessment.worth,
      confidence: sanitizeConfidence(assessment.confidence),
      ease: assessment.ease,
      visionFit: assessment.visionFit,
      scopeFit: assessment.scopeFit,
      reason: assessment.reason,
      source: 'assessment',
    },
  })
}

/** Builds a `ScoringFace` directly from a structured `IssueScore`. */
export function scoringFaceFromIssueScore(
  score: IssueScore,
  profile: RepoProfilePresentation = resolveRepositoryProfile(),
): ScoringFace {
  const rawValue = score.shortLabel === 'Reject'
    ? 0
    : score.visionFit === 'Reconsider'
      ? Math.min(60, score.value)
      : score.value
  const value = snapToValueGrid(rawValue)
  return buildScoringFace({
    verdict: score.shortLabel,
    value,
    profile,
    breakdown: {
      worth: score.worth,
      confidence: sanitizeConfidence(score.confidence),
      ease: score.ease,
      visionFit: score.visionFit,
      reason: score.reason,
      source: 'assessment',
    },
  })
}

function latestReviewForPullRequest(
  snapshot: DashboardSnapshot,
  target: { repository: string, number: number, revisionId?: string | undefined, headSha?: string | undefined },
): ReviewAgent | undefined {
  const matching = snapshot.agents
    .filter((agent): agent is ReviewAgent => agent._tag === 'ReviewAgent'
      && agent.repository === target.repository
      && agent.pullRequestNumber === target.number)
    .toSorted((left, right) => right.completedAt.localeCompare(left.completedAt))

  if (target.headSha !== undefined) {
    const exactHead = matching.find(agent => agent.headSha === target.headSha)
    if (exactHead !== undefined)
      return exactHead
  }
  if (target.revisionId !== undefined) {
    const exactRevision = matching.find(agent => agent.revisionId === target.revisionId)
    if (exactRevision !== undefined)
      return exactRevision
  }
  return matching[0]
}

function readPullRequestAssessment(carrier: unknown): PullRequestAssessment | undefined {
  if (typeof carrier !== 'object' || carrier === null)
    return undefined
  const assessment = (carrier as PullRequestAssessmentCarrier).assessment
  if (assessment === null || assessment === undefined || typeof assessment !== 'object')
    return undefined
  return assessment
}

function readIssueScore(carrier: unknown): IssueScore | undefined {
  if (typeof carrier !== 'object' || carrier === null)
    return undefined
  const record = carrier as IssueScoreCarrier
  const candidate = record.issueScore ?? record.score
  if (candidate === null || candidate === undefined || typeof candidate !== 'object')
    return undefined
  return candidate
}

/**
 * Derives a pull request `ScoringFace` from current snapshot data.
 * Uses a structured `assessment` when present; otherwise derives conservatively
 * from the latest `ReviewAgent` and repository policy without fabricating scores
 * for unreviewed pull requests.
 */
export function derivePullRequestScoringFace(
  target: {
    repository: string
    number: number
    revisionId?: string | undefined
    headSha?: string | undefined
    assessment?: PullRequestAssessment | null | undefined
  },
  snapshot: DashboardSnapshot,
): ScoringFace | undefined {
  const repoRecord = snapshot.repositories.find(repo => repo.github === target.repository) as RepositoryWithPolicy | undefined
  const profile = resolveRepositoryProfile(repoRecord)
  const policy = BUILTIN_REVIEW_POLICIES[profile.preset]

  const directAssessment = target.assessment ?? undefined
  if (directAssessment !== undefined)
    return scoringFaceFromPullRequestAssessment(directAssessment, profile)

  const item = snapshot.items.find(candidate => candidate.kind === 'pull_request'
    && candidate.repository === target.repository
    && candidate.number === target.number)
  const itemAssessment = readPullRequestAssessment(item)
  if (itemAssessment !== undefined)
    return scoringFaceFromPullRequestAssessment(itemAssessment, profile)

  const review = latestReviewForPullRequest(snapshot, target)
  if (review === undefined)
    return undefined

  const reviewAssessment = readPullRequestAssessment(review)
  if (reviewAssessment !== undefined)
    return scoringFaceFromPullRequestAssessment(reviewAssessment, profile)

  const openFindings = review.findings.filter(finding => finding._tag === 'Open')
  const hasDismissal = openFindings.some(finding => finding.resolution === 'Dismissal')
  const visionFit: VisionFit = review.direction?._tag ?? 'Aligned'

  let worth: WorthTier
  if (hasDismissal || visionFit === 'Misaligned') {
    worth = 0
  }
  else if (review.direction?.score !== undefined && Number.isFinite(review.direction.score)) {
    worth = clampWorth(Math.max(1, Math.round(review.direction.score / 20)))
  }
  else if (review.mergeRisk?.combined._tag === 'Sensitive') {
    worth = 4
  }
  else {
    worth = 3
  }

  let ease: EaseTier
  if (item?.kind === 'pull_request' && item.mergeState === 'conflicting') {
    ease = 1
  }
  else if (review.gates.merge._tag === 'Failed') {
    ease = 1
  }
  else if (review.mergeRisk?.combined._tag === 'Contained') {
    ease = review.mergeRisk.floor._tag === 'Contained'
      ? 5
      : 4
  }
  else if (review.mergeRisk?.combined._tag === 'Sensitive') {
    ease = 2
  }
  else {
    ease = 3
  }

  let confidence: number
  if (review.outcome._tag === 'Ready' && review.outcome.confidence !== undefined) {
    confidence = sanitizeConfidence(review.outcome.confidence)
  }
  else if (review.outcome._tag === 'Blocked') {
    confidence = openFindings.length > 0
      ? 40
      : 50
  }
  else if (review.outcome._tag === 'Pending') {
    confidence = 65
  }
  else {
    confidence = 75
  }

  const delicateMaxEase = repoRecord?.reviewPolicy?.delicateMaxEase ?? policy.delicateMaxEase
  const fastMinEase = repoRecord?.reviewPolicy?.fastMerge?.minEase ?? policy.fastMerge.minEase
  const fastMinConfidence = repoRecord?.reviewPolicy?.fastMerge?.minConfidence ?? policy.fastMerge.minConfidence
  const needsApproval = item?.kind === 'pull_request' && item.approval._tag === 'ReviewRequired'

  let verdict: PullRequestVerdict
  let reason: string
  if (hasDismissal || visionFit === 'Misaligned') {
    verdict = 'Reject'
    reason = review.direction?.reason ?? 'Pull request premise or vision does not align. Dismissal recommended.'
  }
  else if (review.outcome._tag === 'Blocked' || openFindings.length > 0) {
    verdict = 'Blocked'
    reason = openFindings.length > 0
      ? `${openFindings.length} open review ${openFindings.length === 1
        ? 'finding requires'
        : 'findings require'} repair.`
      : 'Review gates blocked merge.'
  }
  else if (review.gates.ci._tag === 'Failed') {
    verdict = 'Unproven'
    reason = review.gates.ci.reason
  }
  else if (review.outcome._tag === 'Pending' || review.gates.ci._tag === 'Pending') {
    verdict = 'Pending'
    reason = review.gates.ci._tag === 'Pending'
      ? review.gates.ci.reason
      : 'Required checks are still running.'
  }
  else if (visionFit === 'Reconsider') {
    verdict = 'Review'
    reason = review.direction?.reason ?? 'Direction flagged Reconsider. Confirm trade-off before merging.'
  }
  else if (ease <= delicateMaxEase || worth === 5) {
    verdict = 'Delicate'
    const riskReason = review.mergeRisk?.combined !== undefined && 'reason' in review.mergeRisk.combined
      ? review.mergeRisk.combined.reason
      : undefined
    reason = riskReason ?? 'High coupling or sensitive paths require human review.'
  }
  else if (
    review.outcome._tag === 'Ready'
    && review.mergeRisk?.combined._tag === 'Contained'
    && !needsApproval
    && ease >= fastMinEase
    && confidence >= fastMinConfidence
  ) {
    verdict = 'Fast'
    reason = 'Proven and isolated pull request eligible for auto-merge.'
  }
  else {
    verdict = 'Review'
    reason = 'Proven pull request ready for human review.'
  }

  const value = verdict === 'Reject'
    ? 0
    : snapToValueGrid(worthToValue(worth, visionFit))
  return buildScoringFace({
    verdict,
    value,
    profile,
    breakdown: {
      worth,
      confidence,
      ease,
      visionFit,
      ...(hasDismissal
        ? { scopeFit: 'WrongPremise' as const }
        : {}),
      reason,
      source: 'derived',
    },
  })
}

/**
 * Derives an issue `ScoringFace` from a structured `IssueScore` or a completed
 * `issue_triage` task in the snapshot. Returns `undefined` for untriaged issues.
 */
export function deriveIssueScoringFace(
  target: {
    repository: string
    number: number
    revisionId?: string | undefined
    issueScore?: IssueScore | null | undefined
  },
  snapshot: DashboardSnapshot,
): ScoringFace | undefined {
  const repoRecord = snapshot.repositories.find(repo => repo.github === target.repository) as RepositoryWithPolicy | undefined
  const profile = resolveRepositoryProfile(repoRecord)

  const directScore = target.issueScore ?? undefined
  if (directScore !== undefined)
    return scoringFaceFromIssueScore(directScore, profile)

  const item = snapshot.items.find(candidate => candidate.kind === 'issue'
    && candidate.repository === target.repository
    && candidate.number === target.number)
  const itemScore = readIssueScore(item)
  if (itemScore !== undefined)
    return scoringFaceFromIssueScore(itemScore, profile)

  const triageTasks = snapshot.tasks
    .filter(task => task.kind === 'issue_triage'
      && task.repository === target.repository
      && task.issueNumber === target.number
      && task.state._tag === 'Completed')
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))

  const triageTask = (target.revisionId === undefined
    ? undefined
    : triageTasks.find(task => task.revisionId === target.revisionId)) ?? triageTasks[0]
  if (triageTask === undefined || triageTask.state._tag !== 'Completed')
    return undefined

  const triage = parseStoredIssueTriage(triageTask.state.evidence)
  if (triage === null)
    return undefined

  const isLowValueReject = triage._tag === 'WAIT_TO_IMPLEMENT' && triage.impact <= 1 && triage.duplicateIssue === null
  const worth: WorthTier = isLowValueReject
    ? 0
    : clampWorth(triage.impact)
  const ease: EaseTier = clampEase(6 - Math.max(1, Math.min(5, Math.round(triage.difficulty))))

  let verdict: ScoringVerdict
  let confidence: number
  switch (triage._tag) {
    case 'READY_TO_IMPLEMENT':
      verdict = 'Ready'
      confidence = triage.hasReproduction ? 90 : 80
      break
    case 'READY_TO_SPEC':
      verdict = 'Spec'
      confidence = triage.hasReproduction ? 70 : 60
      break
    case 'NEEDS_INFO':
      verdict = 'Needs info'
      confidence = 35
      break
    case 'WAIT_TO_IMPLEMENT':
      verdict = isLowValueReject ? 'Reject' : 'Pending'
      confidence = 80
      break
  }

  const value = verdict === 'Reject'
    ? 0
    : snapToValueGrid(worthToValue(worth))
  return buildScoringFace({
    verdict,
    value,
    profile,
    breakdown: {
      worth,
      confidence,
      ease,
      reason: triage.summary,
      source: 'derived',
    },
  })
}

/** Derives a `ScoringFace` for any open pull request or issue on `/watching`. */
export function deriveItemScoringFace(item: ItemSummary, snapshot: DashboardSnapshot): ScoringFace | undefined {
  if (item.kind === 'pull_request') {
    return derivePullRequestScoringFace({
      repository: item.repository,
      number: item.number,
      revisionId: item.revisionId,
      headSha: item.headSha,
      assessment: readPullRequestAssessment(item),
    }, snapshot)
  }
  return deriveIssueScoringFace({
    repository: item.repository,
    number: item.number,
    revisionId: item.revisionId,
    issueScore: readIssueScore(item),
  }, snapshot)
}

/** Derives a `ScoringFace` for any Board `QueueEntry`. */
export function deriveQueueEntryScoringFace(entry: QueueEntry, snapshot: DashboardSnapshot): ScoringFace | undefined {
  if (entry.kind === 'pull_request') {
    return derivePullRequestScoringFace({
      repository: entry.repository,
      number: entry.number,
      revisionId: entry.revisionId,
      headSha: entry.headSha,
      assessment: readPullRequestAssessment(entry),
    }, snapshot)
  }
  return deriveIssueScoringFace({
    repository: entry.repository,
    number: entry.number,
    revisionId: entry.revisionId,
    issueScore: readIssueScore(entry),
  }, snapshot)
}

/**
 * Derives a `ScoringFace` for a Board card.
 * `Done` card faces never render `V##`; pass `{ includeDone: true }` only for
 * detail slideovers that show the W / C / E breakdown.
 */
export function deriveBoardCardScoringFace(
  card: BoardCard,
  snapshot: DashboardSnapshot,
  options: { includeDone?: boolean } = {},
): ScoringFace | undefined {
  if (card._tag === 'Done') {
    if (options.includeDone !== true)
      return undefined
    if (card.record._tag === 'Review') {
      const { agent } = card.record
      return derivePullRequestScoringFace({
        repository: agent.repository,
        number: agent.pullRequestNumber,
        revisionId: agent.revisionId,
        headSha: agent.headSha,
        assessment: readPullRequestAssessment(agent),
      }, snapshot)
    }
    if (card.record._tag === 'Task' && card.record.task.kind === 'issue_triage') {
      const { task } = card.record
      return deriveIssueScoringFace({
        repository: task.repository,
        number: task.issueNumber,
        revisionId: task.revisionId,
      }, snapshot)
    }
    return undefined
  }
  if (card._tag === 'Running') {
    const { agent } = card
    return agent.subjectKind === 'pull_request'
      ? derivePullRequestScoringFace({ repository: agent.repository, number: agent.itemNumber, headSha: agent.headSha }, snapshot)
      : deriveIssueScoringFace({ repository: agent.repository, number: agent.itemNumber }, snapshot)
  }
  return deriveQueueEntryScoringFace(card.entry, snapshot)
}

/**
 * Compares two cross-repo scoring sort keys by `(Value desc, FleetPriority desc, Ease desc)`.
 * Scored items sort ahead of unscored items; two unscored items keep their existing order.
 */
export function compareScoringSortKeys(
  left: ScoringSortKey | undefined,
  right: ScoringSortKey | undefined,
): number {
  if (left === undefined && right === undefined)
    return 0
  if (left === undefined)
    return 1
  if (right === undefined)
    return -1
  if (right.value !== left.value)
    return right.value - left.value
  if (right.fleetPriority !== left.fleetPriority)
    return right.fleetPriority - left.fleetPriority
  return right.ease - left.ease
}

/** Returns a new array sorted by `(Value desc, FleetPriority desc, Ease desc)`. */
export function sortByScoringKey<T>(
  items: readonly T[],
  getKey: (item: T) => ScoringSortKey | undefined,
): T[] {
  return items
    .map((item, index) => ({
      item,
      index,
      key: getKey(item),
    }))
    .sort((left, right) => {
      const delta = compareScoringSortKeys(left.key, right.key)
      return delta !== 0
        ? delta
        : left.index - right.index
    })
    .map(entry => entry.item)
}
