import type { EaseTier, PresetBucket, PullRequestVerdict, ReviewPolicy, ScopeFit, VisionFit, WorthTier } from 'pulldemon/presets'
import type { DashboardIssueScore as IssueScore, DashboardAssessment as PullRequestAssessment } from '../../../src/pulld-score.ts'
import type { DashboardSnapshot, ItemSummary, QueueEntry, RepositoryStatus, ReviewAgent } from '../../../src/types.ts'
import type { BoardCard } from './dashboard.ts'
import { BUILTIN_REVIEW_POLICIES, isPresetBucket, sanitizeConfidence, sanitizeValue } from 'pulldemon/presets'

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
}

/** Cross-repo sort tuple: `(Value desc, FleetPriority desc, Ease desc)`. */
export interface ScoringSortKey {
  value: number
  fleetPriority: number
  ease: EaseTier
}

export interface ScoringFace {
  verdict: ScoringVerdict
  /** Service copy label: maps `Reject` to `Dismissal recommended`. */
  label: string
  value: number
  valueLabel: `V${number}`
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

  return {
    preset,
    label: repoProfileLabel(preset),
    ...(customName === undefined
      ? {}
      : { customName }),
    fleetPriority,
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

function buildScoringFace(params: {
  verdict: ScoringVerdict
  value: number
  breakdown: ScoringBreakdown
  profile: RepoProfilePresentation
}): ScoringFace {
  const label = verdictServiceLabel(params.verdict)
  const valueLabel: `V${number}` = `V${params.value}`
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
  const value = sanitizeValue(assessment.value)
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
    },
  })
}

/** Builds a `ScoringFace` directly from a structured `IssueScore`. */
export function scoringFaceFromIssueScore(
  score: IssueScore,
  profile: RepoProfilePresentation = resolveRepositoryProfile(),
): ScoringFace {
  const value = sanitizeValue(score.value)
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
    },
  })
}

function latestReviewForPullRequest(
  snapshot: DashboardSnapshot,
  target: { repository: string, number: number, revisionId?: string | undefined, headSha?: string | undefined },
): ReviewAgent | undefined {
  return snapshot.agents
    .filter((agent): agent is ReviewAgent => agent._tag === 'ReviewAgent'
      && agent.repository === target.repository
      && agent.pullRequestNumber === target.number
      && (target.headSha === undefined || agent.headSha === target.headSha)
      && (target.revisionId === undefined || agent.revisionId === target.revisionId))
    .toSorted((left, right) => right.completedAt.localeCompare(left.completedAt))[0]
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

/** Display only Pulldemon assessments for the requested revision. */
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
  const item = snapshot.items.find(candidate => candidate.kind === 'pull_request'
    && candidate.repository === target.repository
    && candidate.number === target.number
    && (target.headSha === undefined || candidate.headSha === target.headSha)
    && (target.revisionId === undefined || candidate.revisionId === target.revisionId))
  const assessment = target.assessment ?? readPullRequestAssessment(item)
    ?? readPullRequestAssessment(latestReviewForPullRequest(snapshot, {
      ...target,
      headSha: target.headSha ?? (item?.kind === 'pull_request'
        ? item.headSha
        : undefined),
      revisionId: target.revisionId ?? item?.revisionId,
    }))
  return assessment && scoringFaceFromPullRequestAssessment(assessment, profile)
}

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

  const item = snapshot.items.find(candidate => candidate.kind === 'issue'
    && candidate.repository === target.repository
    && candidate.number === target.number
    && (target.revisionId === undefined || candidate.revisionId === target.revisionId))
  const score = target.issueScore ?? readIssueScore(item)
  return score && scoringFaceFromIssueScore(score, profile)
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
    const task = snapshot.tasks.find(candidate => candidate.id === agent.id)
    if (!task)
      return undefined
    const target = { repository: agent.repository, number: agent.itemNumber, revisionId: task.revisionId }
    return agent.subjectKind === 'pull_request'
      ? derivePullRequestScoringFace({ ...target, headSha: agent.headSha }, snapshot)
      : deriveIssueScoringFace(target, snapshot)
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
