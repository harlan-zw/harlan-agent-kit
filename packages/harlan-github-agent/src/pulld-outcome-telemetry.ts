import type { AutoMergeHoldGroupRow, MergedPullRequestFunnelRecord, OutcomeWindowCounts } from './agent-retro-store.ts'
import type { Result } from './result.ts'
import { redactSecrets } from './agent-activity.ts'

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const WEEK_MILLISECONDS = 7 * DAY_MILLISECONDS
const MONTH_MILLISECONDS = 30 * DAY_MILLISECONDS
const DEFAULT_MAX_PAGES_PER_REPO = 3
const DEFAULT_MAX_REPOSITORIES = 50
const DEFAULT_PAGE_SIZE = 100
const DEFAULT_MAX_DETAILED_PULL_REQUESTS = 60
const DEFAULT_MAX_CHECK_RUN_COMMITS = 120
const DEFAULT_MAX_REVERT_LOOKUPS = 20
const DEFAULT_MAX_REVERT_COMMENT_CHECKS = 20
const DETAIL_PAGE_SIZE = 100
const MAX_REASON_LENGTH = 400
const REPOSITORY_CONCURRENCY = 4

const GITHUB_REVERT_TITLE_PATTERN = /^Revert\s+["'\u201C].+["'\u201D]/
const CONVENTIONAL_REVERT_TITLE_PATTERN = /^revert(?:\([^)\r\n]+\))?!?:\s*/i
const REVERTS_PR_REF_PATTERN = /\bReverts\s+([\w.-]+\/[\w.-]+)?#(\d+)\b/i
const REVERTS_PR_URL_PATTERN = /\bReverts\s+https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i
const TITLE_PR_NUMBER_PATTERN = /\(#(\d+)\)|#(\d+)\b/
const REVERTS_COMMIT_SHA_PATTERN = /\bThis reverts commit\s+([0-9a-f]{7,40})\b/i

const FIX_FORWARD_REF_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug|breakage)\s+(?:from|in|introduced\s+(?:by|in))|fix[- ]forward(?:\s+(?:for|of|from))?|follow[- ]up(?:\s+fix)?\s+(?:for|to|from)|regression\s+(?:from|in|after))\s+([\w.-]+\/[\w.-]+)?#(\d+)\b/i
const FIX_FORWARD_URL_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug|breakage)\s+(?:from|in|introduced\s+(?:by|in))|fix[- ]forward(?:\s+(?:for|of|from))?|follow[- ]up(?:\s+fix)?\s+(?:for|to|from)|regression\s+(?:from|in|after))\s+https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i
const FIX_FORWARD_SHA_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug)\s+(?:from|in)|regression\s+(?:from|in|after)|fix[- ]forward\s+(?:for|of))\s+(?:commit\s+)?([0-9a-f]{7,40})\b/i

const AUTO_MERGE_BOT_LOGINS = new Set([
  'github-actions[bot]',
  'harlan-github-agent[bot]',
  'dependabot[bot]',
  'renovate[bot]',
  'im-brundlefly',
])

const TRUSTED_PULLD_OVERVIEW_AUTHORS = new Set([
  'github-actions[bot]',
  'harlan-github-agent[bot]',
  'im-brundlefly',
])

const AUTOMATED_COMMIT_LOGINS = new Set([
  'github-actions[bot]',
  'harlan-github-agent[bot]',
  'dependabot[bot]',
  'renovate[bot]',
  'im-brundlefly',
])

const PULLD_OVERVIEW_MARKER = '<!-- pulld:overview:'
const PULLD_AUTO_MERGE_PATTERN = /\b(?:auto-merge|pulld:auto-merge)\b/i
const PULLD_REVIEWED_SHA_PATTERN = /<!--\s*pulld:reviewed-sha:([0-9a-f]{7,40})\s*-->/i
const PULLD_READY_VERDICT_PATTERN = /\*\*Ready\*\*/
const PULLD_BLOCKED_VERDICT_PATTERN = /\*\*Blocked\*\*/
const PULLD_REVIEW_CHECK_NAME = 'pulld / review'
const PULLD_CHECK_READY_TITLE_PATTERN = /^(?:Ready|Delicate|Review)\b/i
const PULLD_CHECK_BLOCKED_TITLE_PATTERN = /^(?:Changes needed|Blocked)\b/i

export type PulldTelemetryStatus = 'complete' | 'incomplete' | 'unavailable'

export interface PulldTelemetrySignalCoverage {
  /** Whether fleet-wide merged pull request lists were collected without missing repositories or page truncation. */
  mergeCoverage?: 'complete' | 'incomplete'
  /** Whether post-READY human follow-up commits (`humanCommitCount`) were measured. */
  humanCommits: 'complete' | 'incomplete'
  /** Whether per-pull-request review rounds and `firstReviewStartedAt` were measured. */
  reviewHistory: 'complete' | 'incomplete'
}

export interface PulldOutcomeTelemetry {
  status: PulldTelemetryStatus
  last7Days: OutcomeWindowCounts
  last30Days: OutcomeWindowCounts
  funnelRecords: MergedPullRequestFunnelRecord[]
  holdGroups?: AutoMergeHoldGroupRow[]
  /** Per-signal measurement completeness; when omitted on `status: 'complete'`, caller asserts full telemetry coverage. */
  signalCoverage?: PulldTelemetrySignalCoverage
  reason?: string
}

export interface PulldPullRequestSnapshot {
  repository: string
  number: number
  title: string
  body?: string | null
  createdAt: string | null
  closedAt?: string | null
  mergedAt: string | null
  /** False when the source payload omitted or corrupted merge status so unmerged cannot be proven. */
  mergeStatusKnown?: boolean
  updatedAt?: string | null
  mergeCommitSha?: string | null
  headSha?: string | null
  labels?: readonly string[]
  /** True when GitHub's native `auto_merge` was set on the pull request. */
  githubAutoMerge?: boolean
  /** Optional GitHub login of the actor who merged the pull request (`merged_by.login`). */
  mergedBy?: string | null
  /** Optional Pulld overview comment body (`<!-- pulld:overview:pr-N -->`) when available. */
  pulldOverviewBody?: string | null
  /** Optional explicit auto-merge flag when already resolved. */
  autoMerged?: boolean
  /** Optional review round count when measured. */
  reviewRounds?: number
  /** Optional ISO timestamp when the first review started. */
  firstReviewStartedAt?: string | null
  /** Optional flag indicating a non-bot commit landed after a Ready review before merge. */
  humanCommitAfterReady?: boolean
}

export interface PullRequestRevertTarget {
  targetRepository?: string
  targetPrNumber?: number
  targetSha?: string
}

export interface PullRequestFixForwardTarget {
  targetRepository?: string
  targetPrNumber?: number
  targetSha?: string
}

interface PulldOverviewComment {
  body: string
  createdAt: string | null
  updatedAt: string | null
  reviewedSha: string | null
  isReady: boolean
}

interface SubmittedPullRequestReview {
  submittedAt: string
  authorLogin: string | null
}

interface PullRequestCommitEntry {
  sha: string | null
  committedAt: string | null
  automated: boolean
}

interface PulldCheckRunVerdict {
  startedAt: string | null
  completedAt: string | null
  isReady: boolean
  isBlocked: boolean
}

function emptyCounts(): OutcomeWindowCounts {
  return {
    mergedCount: 0,
    revertCount: 0,
    revertedAutoMergedCount: 0,
    humanCommitCount: 0,
    closedUnmergedCount: 0,
    fixForwardCount: 0,
  }
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined)
    return undefined
  const value = Number.parseInt(raw, 10)
  return Number.isSafeInteger(value) && value > 0
    ? value
    : undefined
}

function safeReason(reason: string): string {
  return redactSecrets(reason).trim().slice(0, MAX_REASON_LENGTH)
}

/** Builds an unavailable Pulld outcome telemetry record with an optional redacted reason. */
export function unavailablePulldOutcomeTelemetry(reason?: string): PulldOutcomeTelemetry {
  return {
    status: 'unavailable',
    last7Days: emptyCounts(),
    last30Days: emptyCounts(),
    funnelRecords: [],
    signalCoverage: {
      mergeCoverage: 'incomplete',
      humanCommits: 'incomplete',
      reviewHistory: 'incomplete',
    },
    ...(reason === undefined || reason.trim() === ''
      ? {}
      : {
          reason: safeReason(reason),
        }),
  }
}

/** Detects whether a pull request reverts an earlier pull request or commit. */
export function detectPullRequestRevert(title: string, body?: string | null): PullRequestRevertTarget | null {
  const trimmedTitle = title.trim()
  const textBody = body ?? ''

  const isRevertTitle = GITHUB_REVERT_TITLE_PATTERN.test(trimmedTitle)
    || CONVENTIONAL_REVERT_TITLE_PATTERN.test(trimmedTitle)

  const bodyRefMatch = REVERTS_PR_REF_PATTERN.exec(textBody)
  const bodyUrlMatch = bodyRefMatch === null
    ? REVERTS_PR_URL_PATTERN.exec(textBody)
    : null
  const titlePrMatch = isRevertTitle
    ? TITLE_PR_NUMBER_PATTERN.exec(trimmedTitle)
    : null

  const targetRepository = bodyRefMatch?.[1] ?? bodyUrlMatch?.[1]
  const targetPrNumber = parsePositiveInt(bodyRefMatch?.[2] ?? bodyUrlMatch?.[2] ?? titlePrMatch?.[1] ?? titlePrMatch?.[2])

  const shaMatch = REVERTS_COMMIT_SHA_PATTERN.exec(textBody)
  const targetSha = shaMatch?.[1]?.toLowerCase()

  if (!isRevertTitle && targetPrNumber === undefined && targetSha === undefined)
    return null

  return {
    ...(targetRepository === undefined
      ? {}
      : { targetRepository }),
    ...(targetPrNumber === undefined
      ? {}
      : { targetPrNumber }),
    ...(targetSha === undefined
      ? {}
      : { targetSha }),
  }
}

/** Detects whether a pull request explicitly references an earlier change as a fix-forward or regression fix. */
export function detectPullRequestFixForward(title: string, body?: string | null): PullRequestFixForwardTarget | null {
  if (detectPullRequestRevert(title, body) !== null)
    return null

  const trimmedTitle = title.trim()
  const textBody = body ?? ''
  const combined = `${trimmedTitle}\n${textBody}`

  const refMatch = FIX_FORWARD_REF_PATTERN.exec(combined)
  const urlMatch = refMatch === null
    ? FIX_FORWARD_URL_PATTERN.exec(combined)
    : null
  const targetRepository = refMatch?.[1] ?? urlMatch?.[1]
  const targetPrNumber = parsePositiveInt(refMatch?.[2] ?? urlMatch?.[2])

  const shaMatch = FIX_FORWARD_SHA_PATTERN.exec(combined)
  const targetSha = shaMatch?.[1]?.toLowerCase()

  if (targetPrNumber !== undefined || targetSha !== undefined) {
    return {
      ...(targetRepository === undefined
        ? {}
        : { targetRepository }),
      ...(targetPrNumber === undefined
        ? {}
        : { targetPrNumber }),
      ...(targetSha === undefined
        ? {}
        : { targetSha }),
    }
  }

  return null
}

/** Detects whether a pull request carries recorded automated merge proof from GitHub or Pulld. */
export function isPullRequestAutoMerged(pullRequest: Pick<PulldPullRequestSnapshot, 'autoMerged' | 'githubAutoMerge' | 'labels' | 'mergedBy' | 'pulldOverviewBody'>): boolean {
  if (pullRequest.autoMerged !== undefined)
    return pullRequest.autoMerged
  if (pullRequest.githubAutoMerge === true)
    return true
  if (typeof pullRequest.mergedBy === 'string' && pullRequest.mergedBy.trim() !== '')
    return AUTO_MERGE_BOT_LOGINS.has(pullRequest.mergedBy.trim().toLowerCase())
  const overview = pullRequest.pulldOverviewBody
  if (typeof overview === 'string' && overview.includes(PULLD_OVERVIEW_MARKER) && PULLD_AUTO_MERGE_PATTERN.test(overview))
    return true
  return false
}

function inWindow(isoTimestamp: string | null | undefined, sinceMs: number, untilMs: number): boolean {
  if (isoTimestamp === null || isoTimestamp === undefined)
    return false
  const parsed = Date.parse(isoTimestamp)
  return Number.isFinite(parsed) && parsed >= sinceMs && parsed <= untilMs
}

interface PullRequestTargetIndex {
  byRepoNumber: Map<string, PulldPullRequestSnapshot>
  byRepoMergeSha: Map<string, PulldPullRequestSnapshot[]>
  byRepoHeadSha: Map<string, PulldPullRequestSnapshot[]>
}

function pullRequestIdentityKey(pr: Pick<PulldPullRequestSnapshot, 'repository' | 'number'>): string {
  return `${pr.repository.toLowerCase()}#${pr.number}`
}

function addIndexedSha(
  index: Map<string, PulldPullRequestSnapshot[]>,
  repoKey: string,
  rawSha: string | null | undefined,
  pr: PulldPullRequestSnapshot,
): void {
  if (typeof rawSha !== 'string')
    return
  const normalized = rawSha.trim().toLowerCase()
  if (normalized.length < 7)
    return
  const shaKey = `${repoKey}@${normalized}`
  const prKey = pullRequestIdentityKey(pr)
  const existing = index.get(shaKey)
  if (existing === undefined) {
    index.set(shaKey, [pr])
  }
  else if (!existing.some(entry => pullRequestIdentityKey(entry) === prKey)) {
    existing.push(pr)
  }
}

function indexPullRequestShas(
  index: Pick<PullRequestTargetIndex, 'byRepoMergeSha' | 'byRepoHeadSha'>,
  pr: PulldPullRequestSnapshot,
): void {
  const repoKey = pr.repository.toLowerCase()
  addIndexedSha(index.byRepoMergeSha, repoKey, pr.mergeCommitSha, pr)
  addIndexedSha(index.byRepoHeadSha, repoKey, pr.headSha, pr)
}

function indexPullRequests(pullRequests: readonly PulldPullRequestSnapshot[]): PullRequestTargetIndex {
  const byRepoNumber = new Map<string, PulldPullRequestSnapshot>()
  const byRepoMergeSha = new Map<string, PulldPullRequestSnapshot[]>()
  const byRepoHeadSha = new Map<string, PulldPullRequestSnapshot[]>()
  for (const pr of pullRequests) {
    const numberKey = pullRequestIdentityKey(pr)
    if (!byRepoNumber.has(numberKey))
      byRepoNumber.set(numberKey, pr)
    indexPullRequestShas({ byRepoMergeSha, byRepoHeadSha }, pr)
  }
  return { byRepoNumber, byRepoMergeSha, byRepoHeadSha }
}

function shaMatchesPrefix(candidateSha: string | null | undefined, targetSha: string): boolean {
  if (typeof candidateSha !== 'string')
    return false
  const normalized = candidateSha.trim().toLowerCase()
  return normalized.length >= 7 && (normalized.startsWith(targetSha) || targetSha.startsWith(normalized))
}

function findUniqueShaMatch(
  shaMap: Map<string, PulldPullRequestSnapshot[]>,
  repoKey: string,
  targetSha: string,
): { status: 'unique', pr: PulldPullRequestSnapshot } | { status: 'ambiguous' } | { status: 'none' } {
  const normalized = targetSha.trim().toLowerCase()
  if (normalized.length < 7)
    return { status: 'none' }
  const exactCandidates = shaMap.get(`${repoKey}@${normalized}`)
  if (exactCandidates !== undefined) {
    return exactCandidates.length === 1
      ? { status: 'unique', pr: exactCandidates[0]! }
      : { status: 'ambiguous' }
  }
  const repoPrefix = `${repoKey}@`
  let matched: PulldPullRequestSnapshot | undefined
  let matchedKey: string | undefined
  for (const [key, candidates] of shaMap) {
    if (!key.startsWith(repoPrefix))
      continue
    const indexedSha = key.slice(repoPrefix.length)
    if (!indexedSha.startsWith(normalized) && !normalized.startsWith(indexedSha))
      continue
    for (const candidate of candidates) {
      const candidateKey = pullRequestIdentityKey(candidate)
      if (matchedKey !== undefined && matchedKey !== candidateKey)
        return { status: 'ambiguous' }
      matched = candidate
      matchedKey = candidateKey
    }
  }
  return matched === undefined
    ? { status: 'none' }
    : { status: 'unique', pr: matched }
}

function findIndexedTarget(
  index: PullRequestTargetIndex,
  defaultRepository: string,
  target: PullRequestRevertTarget | PullRequestFixForwardTarget,
): PulldPullRequestSnapshot | undefined {
  const repoKey = (target.targetRepository ?? defaultRepository).toLowerCase()
  if (target.targetPrNumber !== undefined) {
    const byNumber = index.byRepoNumber.get(`${repoKey}#${target.targetPrNumber}`)
    if (byNumber !== undefined)
      return byNumber
  }
  if (target.targetSha !== undefined) {
    const mergeMatch = findUniqueShaMatch(index.byRepoMergeSha, repoKey, target.targetSha)
    if (mergeMatch.status === 'unique')
      return mergeMatch.pr
    if (mergeMatch.status === 'ambiguous')
      return undefined
    const headMatch = findUniqueShaMatch(index.byRepoHeadSha, repoKey, target.targetSha)
    if (headMatch.status === 'unique')
      return headMatch.pr
  }
  return undefined
}

function hasKnownMergeStatus(target: PulldPullRequestSnapshot): boolean {
  if (target.mergeStatusKnown === false)
    return false
  if (target.mergedAt === null)
    return true
  return Number.isFinite(Date.parse(target.mergedAt))
}

function isEarlierMergedTarget(pr: PulldPullRequestSnapshot, target: PulldPullRequestSnapshot | undefined): boolean {
  if (target === undefined || target.mergedAt === null || pr.mergedAt === null)
    return false
  if (target.repository.toLowerCase() === pr.repository.toLowerCase() && target.number === pr.number)
    return false
  const targetMergedMs = Date.parse(target.mergedAt)
  const prMergedMs = Date.parse(pr.mergedAt)
  return Number.isFinite(targetMergedMs) && Number.isFinite(prMergedMs) && targetMergedMs < prMergedMs
}

/** Aggregates bounded pull request snapshots into 7-day and 30-day Pulld outcome telemetry and DX funnel records. */
export function aggregatePulldOutcomeTelemetry(input: {
  now: Date
  pullRequests: readonly PulldPullRequestSnapshot[]
  externalRevertTargets?: readonly PulldPullRequestSnapshot[]
  status: PulldTelemetryStatus
  mergeCoverageComplete?: boolean
  humanCommitsMeasured?: boolean
  reviewHistoryMeasured?: boolean
  holdGroups?: AutoMergeHoldGroupRow[]
  reason?: string
}): PulldOutcomeTelemetry {
  const untilMs = input.now.getTime()
  const since7dMs = untilMs - WEEK_MILLISECONDS
  const since30dMs = untilMs - MONTH_MILLISECONDS

  // Deduplicate by (repository, number) in case pagination shifted across pages.
  const deduped = new Map<string, PulldPullRequestSnapshot>()
  for (const pr of input.pullRequests) {
    const key = `${pr.repository.toLowerCase()}#${pr.number}`
    if (!deduped.has(key))
      deduped.set(key, pr)
  }
  const uniquePullRequests = [
    ...deduped.values(),
  ]
  const targetIndex = indexPullRequests([
    ...uniquePullRequests,
    ...(input.externalRevertTargets ?? []),
  ])

  const last7Days = emptyCounts()
  const last30Days = emptyCounts()
  const funnelRecords: MergedPullRequestFunnelRecord[] = []
  const mergedIn30d: PulldPullRequestSnapshot[] = []
  const unresolvedRevertPrs: string[] = []
  const unresolvedFixForwardPrs: string[] = []

  const recordCounts = (
    counts: OutcomeWindowCounts,
    pr: PulldPullRequestSnapshot,
    validRevertTarget: PulldPullRequestSnapshot | undefined,
    isFixForward: boolean,
  ): void => {
    counts.mergedCount += 1
    if (pr.humanCommitAfterReady === true)
      counts.humanCommitCount += 1
    if (validRevertTarget !== undefined) {
      counts.revertCount += 1
      if (isPullRequestAutoMerged(validRevertTarget))
        counts.revertedAutoMergedCount += 1
    }
    else if (isFixForward) {
      counts.fixForwardCount = (counts.fixForwardCount ?? 0) + 1
    }
  }

  for (const pr of uniquePullRequests) {
    if (pr.mergedAt !== null) {
      const in30d = inWindow(pr.mergedAt, since30dMs, untilMs)
      if (!in30d)
        continue
      mergedIn30d.push(pr)
      const in7d = inWindow(pr.mergedAt, since7dMs, untilMs)
      const revert = detectPullRequestRevert(pr.title, pr.body)
      const rawRevertTarget = revert === null
        ? undefined
        : findIndexedTarget(targetIndex, pr.repository, revert)
      const validRevertTarget = revert !== null && isEarlierMergedTarget(pr, rawRevertTarget)
        ? rawRevertTarget
        : undefined
      if (revert !== null && validRevertTarget === undefined)
        unresolvedRevertPrs.push(`${pr.repository}#${pr.number}`)
      const fixForward = revert === null
        ? detectPullRequestFixForward(pr.title, pr.body)
        : null
      const fixForwardTarget = fixForward === null
        ? undefined
        : findIndexedTarget(targetIndex, pr.repository, fixForward)
      if (fixForward !== null && (fixForwardTarget === undefined || !hasKnownMergeStatus(fixForwardTarget)))
        unresolvedFixForwardPrs.push(`${pr.repository}#${pr.number}`)
      const isFixForward = fixForwardTarget !== undefined && hasKnownMergeStatus(fixForwardTarget) && isEarlierMergedTarget(pr, fixForwardTarget)

      recordCounts(last30Days, pr, validRevertTarget, isFixForward)
      if (in7d)
        recordCounts(last7Days, pr, validRevertTarget, isFixForward)

      funnelRecords.push({
        openedAt: pr.createdAt,
        mergedAt: pr.mergedAt,
        reviewRounds: pr.reviewRounds ?? null,
        firstReviewStartedAt: pr.firstReviewStartedAt ?? null,
      })
    }
    else if (inWindow(pr.closedAt, since30dMs, untilMs)) {
      last30Days.closedUnmergedCount += 1
      if (inWindow(pr.closedAt, since7dMs, untilMs))
        last7Days.closedUnmergedCount += 1
    }
  }

  funnelRecords.sort((left, right) => right.mergedAt.localeCompare(left.mergedAt))

  const reviewHistoryMeasured = input.reviewHistoryMeasured ?? (
    mergedIn30d.length > 0
    && mergedIn30d.every(pr => pr.reviewRounds !== undefined && (pr.reviewRounds === 0 || pr.firstReviewStartedAt !== undefined))
  )
  const humanCommitsMeasured = input.humanCommitsMeasured ?? (
    mergedIn30d.length > 0
    && mergedIn30d.every(pr => pr.humanCommitAfterReady !== undefined)
  )
  const mergeCoverageComplete = input.mergeCoverageComplete ?? (input.status === 'complete')

  const reasons: string[] = []
  if (input.reason !== undefined && input.reason.trim() !== '')
    reasons.push(input.reason.trim())
  if (unresolvedRevertPrs.length > 0)
    reasons.push(`Unresolved revert target attribution for ${unresolvedRevertPrs.join(', ')}.`)
  if (unresolvedFixForwardPrs.length > 0)
    reasons.push(`Unresolved fix-forward target attribution for ${unresolvedFixForwardPrs.join(', ')}.`)
  if (input.status === 'complete' && (!humanCommitsMeasured || !reviewHistoryMeasured))
    reasons.push('Pull request snapshot omits live review history or post-READY human follow-up commits.')

  const attributionComplete = unresolvedRevertPrs.length === 0 && unresolvedFixForwardPrs.length === 0
  const effectiveStatus: PulldTelemetryStatus = input.status === 'complete'
    && (!attributionComplete || !humanCommitsMeasured || !reviewHistoryMeasured || !mergeCoverageComplete)
    ? 'incomplete'
    : input.status

  return {
    status: effectiveStatus,
    last7Days,
    last30Days,
    funnelRecords,
    signalCoverage: {
      mergeCoverage: mergeCoverageComplete
        ? 'complete'
        : 'incomplete',
      humanCommits: effectiveStatus === 'complete' && humanCommitsMeasured
        ? 'complete'
        : 'incomplete',
      reviewHistory: effectiveStatus === 'complete' && reviewHistoryMeasured
        ? 'complete'
        : 'incomplete',
    },
    ...(input.holdGroups === undefined
      ? {}
      : { holdGroups: input.holdGroups }),
    ...(reasons.length === 0
      ? {}
      : {
          reason: safeReason(reasons.join(' ')),
        }),
  }
}

function parseLabelNames(raw: unknown): string[] {
  if (!Array.isArray(raw))
    return []
  return raw.flatMap((entry) => {
    if (typeof entry === 'string')
      return [entry]
    if (typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string')
      return [entry.name]
    return []
  })
}

function parseGitHubPullRequestSnapshot(repository: string, raw: unknown): PulldPullRequestSnapshot | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return null
  const record = raw as Record<string, unknown>
  if (typeof record.number !== 'number' || !Number.isSafeInteger(record.number) || record.number <= 0)
    return null
  if (typeof record.title !== 'string')
    return null
  const head = typeof record.head === 'object' && record.head !== null && !Array.isArray(record.head)
    ? record.head as Record<string, unknown>
    : null
  const headSha = typeof head?.sha === 'string' && head.sha.trim() !== ''
    ? head.sha.trim()
    : null
  const mergedByRecord = typeof record.merged_by === 'object' && record.merged_by !== null && !Array.isArray(record.merged_by)
    ? record.merged_by as Record<string, unknown>
    : null
  const mergedBy = typeof mergedByRecord?.login === 'string' && mergedByRecord.login.trim() !== ''
    ? mergedByRecord.login.trim()
    : undefined
  const mergedAtRaw = record.merged_at
  let mergedAt: string | null = null
  let mergeStatusKnown = false
  if (typeof mergedAtRaw === 'string') {
    if (Number.isFinite(Date.parse(mergedAtRaw)) && record.merged !== false) {
      mergedAt = mergedAtRaw
      mergeStatusKnown = true
    }
  }
  else if (mergedAtRaw === null) {
    if (record.merged !== true)
      mergeStatusKnown = true
  }
  else if (mergedAtRaw === undefined) {
    if (record.merged === false || record.state === 'open')
      mergeStatusKnown = true
  }
  return {
    repository,
    number: record.number,
    title: record.title,
    body: typeof record.body === 'string'
      ? record.body
      : null,
    createdAt: typeof record.created_at === 'string'
      ? record.created_at
      : null,
    closedAt: typeof record.closed_at === 'string'
      ? record.closed_at
      : null,
    mergedAt,
    mergeStatusKnown,
    updatedAt: typeof record.updated_at === 'string'
      ? record.updated_at
      : null,
    mergeCommitSha: typeof record.merge_commit_sha === 'string'
      ? record.merge_commit_sha
      : null,
    headSha,
    labels: parseLabelNames(record.labels),
    githubAutoMerge: typeof record.auto_merge === 'object' && record.auto_merge !== null && !Array.isArray(record.auto_merge),
    ...(mergedBy === undefined
      ? {}
      : { mergedBy }),
  }
}

function extractPulldOverviewComment(rawComments: unknown, prNumber: number): PulldOverviewComment | null {
  if (!Array.isArray(rawComments))
    return null
  const marker = `<!-- pulld:overview:pr-${prNumber} -->`
  for (const entry of rawComments) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
      continue
    const comment = entry as Record<string, unknown>
    if (typeof comment.body !== 'string' || !comment.body.includes(marker))
      continue
    const user = typeof comment.user === 'object' && comment.user !== null && !Array.isArray(comment.user)
      ? comment.user as Record<string, unknown>
      : null
    const login = typeof user?.login === 'string'
      ? user.login.toLowerCase()
      : null
    // Require a present, allowlisted author login so forged or authorless comments are never trusted.
    if (login === null || !TRUSTED_PULLD_OVERVIEW_AUTHORS.has(login))
      continue
    const createdAt = typeof comment.created_at === 'string'
      ? comment.created_at
      : null
    const updatedAt = typeof comment.updated_at === 'string'
      ? comment.updated_at
      : createdAt
    const shaMatch = PULLD_REVIEWED_SHA_PATTERN.exec(comment.body)
    return {
      body: comment.body,
      createdAt,
      updatedAt,
      reviewedSha: shaMatch?.[1]?.toLowerCase() ?? null,
      isReady: PULLD_READY_VERDICT_PATTERN.test(comment.body) && !PULLD_BLOCKED_VERDICT_PATTERN.test(comment.body),
    }
  }
  return null
}

function parseSubmittedReviews(rawReviews: readonly unknown[]): SubmittedPullRequestReview[] {
  const out: SubmittedPullRequestReview[] = []
  for (const entry of rawReviews) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
      continue
    const review = entry as Record<string, unknown>
    if (typeof review.state === 'string' && review.state.toUpperCase() === 'PENDING')
      continue
    const submittedAt = typeof review.submitted_at === 'string'
      ? review.submitted_at
      : null
    if (submittedAt === null || !Number.isFinite(Date.parse(submittedAt)))
      continue
    const user = typeof review.user === 'object' && review.user !== null && !Array.isArray(review.user)
      ? review.user as Record<string, unknown>
      : null
    const authorLogin = typeof user?.login === 'string'
      ? user.login.toLowerCase()
      : null
    out.push({ submittedAt, authorLogin })
  }
  return out
}

function parsePulldCheckRunsResponse(raw: unknown): { ok: true, truncated: boolean, verdicts: PulldCheckRunVerdict[] } | { ok: false, reason: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, reason: 'invalid check-run payload' }
  const payload = raw as Record<string, unknown>
  if (!Array.isArray(payload.check_runs))
    return { ok: false, reason: 'missing check_runs array' }
  const totalCount = typeof payload.total_count === 'number' && Number.isFinite(payload.total_count)
    ? payload.total_count
    : payload.check_runs.length
  const truncated = payload.check_runs.length >= DETAIL_PAGE_SIZE || totalCount > payload.check_runs.length
  const verdicts: PulldCheckRunVerdict[] = []
  for (const entry of payload.check_runs) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
      continue
    const run = entry as Record<string, unknown>
    if (typeof run.name === 'string' && run.name !== PULLD_REVIEW_CHECK_NAME)
      continue
    if (run.status !== 'completed')
      continue
    const conclusion = typeof run.conclusion === 'string'
      ? run.conclusion.toLowerCase()
      : null
    const output = typeof run.output === 'object' && run.output !== null && !Array.isArray(run.output)
      ? run.output as Record<string, unknown>
      : null
    const title = typeof output?.title === 'string'
      ? output.title.trim()
      : ''
    const isReady = conclusion === 'success' && (title === '' || PULLD_CHECK_READY_TITLE_PATTERN.test(title))
    const isBlocked = conclusion === 'neutral' && PULLD_CHECK_BLOCKED_TITLE_PATTERN.test(title)
    if (!isReady && !isBlocked)
      continue
    const startedAt = typeof run.started_at === 'string' && Number.isFinite(Date.parse(run.started_at))
      ? run.started_at
      : null
    const completedAt = typeof run.completed_at === 'string' && Number.isFinite(Date.parse(run.completed_at))
      ? run.completed_at
      : startedAt
    verdicts.push({
      startedAt: startedAt ?? completedAt,
      completedAt,
      isReady,
      isBlocked,
    })
  }
  return { ok: true, truncated, verdicts }
}

function isAutomatedActor(rawActor: unknown): boolean | null {
  if (typeof rawActor !== 'object' || rawActor === null || Array.isArray(rawActor))
    return null
  const actor = rawActor as Record<string, unknown>
  if (typeof actor.type === 'string' && actor.type.toLowerCase() === 'bot')
    return true
  if (typeof actor.login === 'string') {
    const login = actor.login.toLowerCase()
    if (login.endsWith('[bot]') || AUTOMATED_COMMIT_LOGINS.has(login))
      return true
    return false
  }
  return null
}

function parsePullRequestCommits(rawCommits: readonly unknown[]): PullRequestCommitEntry[] {
  const out: PullRequestCommitEntry[] = []
  for (const entry of rawCommits) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
      continue
    const record = entry as Record<string, unknown>
    const sha = typeof record.sha === 'string' && record.sha.trim().length >= 7
      ? record.sha.trim().toLowerCase()
      : null
    const commit = typeof record.commit === 'object' && record.commit !== null && !Array.isArray(record.commit)
      ? record.commit as Record<string, unknown>
      : null
    const commitCommitter = typeof commit?.committer === 'object' && commit.committer !== null && !Array.isArray(commit.committer)
      ? commit.committer as Record<string, unknown>
      : null
    const commitAuthor = typeof commit?.author === 'object' && commit.author !== null && !Array.isArray(commit.author)
      ? commit.author as Record<string, unknown>
      : null
    const committedAt = typeof commitCommitter?.date === 'string'
      ? commitCommitter.date
      : typeof commitAuthor?.date === 'string'
        ? commitAuthor.date
        : null

    const authorAutomated = isAutomatedActor(record.author)
    const committerAutomated = isAutomatedActor(record.committer)
    const gitIdentity = `${typeof commitAuthor?.name === 'string'
      ? commitAuthor.name
      : ''} ${typeof commitAuthor?.email === 'string'
      ? commitAuthor.email
      : ''}`.toLowerCase()
    const automated = authorAutomated !== null
      ? authorAutomated
      : committerAutomated !== null
        ? committerAutomated
        : gitIdentity.includes('[bot]')

    out.push({ sha, committedAt, automated })
  }
  return out
}

function earliestTimestamp(timestamps: readonly (string | null | undefined)[]): string | null {
  let best: string | null = null
  let bestMs = Number.POSITIVE_INFINITY
  for (const candidate of timestamps) {
    if (candidate === null || candidate === undefined)
      continue
    const parsed = Date.parse(candidate)
    if (Number.isFinite(parsed) && parsed < bestMs) {
      bestMs = parsed
      best = candidate
    }
  }
  return best
}

function detectHumanCommitAfterReady(
  commits: readonly PullRequestCommitEntry[],
  checkRunsByCommitIndex: readonly (readonly PulldCheckRunVerdict[])[],
  overview: PulldOverviewComment | null,
  mergedAt: string | null,
): boolean {
  const mergedMs = mergedAt === null
    ? Number.POSITIVE_INFINITY
    : Date.parse(mergedAt)
  const upperBoundMs = Number.isFinite(mergedMs)
    ? mergedMs
    : Number.POSITIVE_INFINITY

  // Prefer historical per-commit `pulld / review` Ready check runs so in-place overview edits
  // on later commits never erase an earlier Ready verdict followed by a human commit.
  let earliestReadyIndex = -1
  let earliestReadyCompletedAt: string | null = null
  for (let index = 0; index < commits.length; index += 1) {
    const verdicts = checkRunsByCommitIndex[index] ?? []
    const readyVerdicts = verdicts.filter(verdict => verdict.isReady)
    if (readyVerdicts.length > 0) {
      if (earliestReadyIndex === -1)
        earliestReadyIndex = index
      earliestReadyCompletedAt = earliestTimestamp([
        earliestReadyCompletedAt,
        ...readyVerdicts.map(verdict => verdict.completedAt ?? verdict.startedAt),
      ])
    }
  }

  if (earliestReadyIndex >= 0) {
    if (commits.slice(earliestReadyIndex + 1).some(commit => !commit.automated))
      return true
    if (earliestReadyCompletedAt !== null) {
      const readyMs = Date.parse(earliestReadyCompletedAt)
      if (Number.isFinite(readyMs)) {
        return commits.some((commit) => {
          if (commit.automated || commit.committedAt === null)
            return false
          const commitMs = Date.parse(commit.committedAt)
          return Number.isFinite(commitMs) && commitMs > readyMs && commitMs <= upperBoundMs
        })
      }
    }
    return false
  }

  if (overview === null || !overview.isReady)
    return false

  if (overview.reviewedSha !== null) {
    const reviewedIndex = commits.findIndex(commit => commit.sha !== null
      && (commit.sha.startsWith(overview.reviewedSha!) || overview.reviewedSha!.startsWith(commit.sha)))
    if (reviewedIndex >= 0)
      return commits.slice(reviewedIndex + 1).some(commit => !commit.automated)
  }

  const readyTimestamp = overview.updatedAt ?? overview.createdAt
  if (readyTimestamp === null)
    return false
  const readyMs = Date.parse(readyTimestamp)
  if (!Number.isFinite(readyMs))
    return false

  return commits.some((commit) => {
    if (commit.automated || commit.committedAt === null)
      return false
    const commitMs = Date.parse(commit.committedAt)
    return Number.isFinite(commitMs) && commitMs > readyMs && commitMs <= upperBoundMs
  })
}

/**
 * Collects bounded 30-day closed/merged pull request outcome telemetry across tracked repositories.
 *
 * Inspects per-PR reviews, Pulld overview comments, commits, and per-commit `pulld / review`
 * check runs for merged PRs in the 30-day window, resolves revert targets independently of the
 * 30-day list window, and reports `complete` only after every required read succeeds without
 * errors, truncation, missing historical check runs, or cap overflow.
 */
export async function collectPulldOutcomeTelemetryFromGitHub(input: {
  repositories: readonly string[]
  read: (path: string, repository: string) => Promise<Result<unknown, string>>
  now: () => Date
  signal?: AbortSignal
  maxPagesPerRepo?: number
  maxRepositories?: number
  maxDetailedPullRequests?: number
  maxCheckRunCommits?: number
  maxRevertLookups?: number
  maxRevertCommentChecks?: number
}): Promise<PulldOutcomeTelemetry> {
  const maxPagesPerRepo = Math.max(1, input.maxPagesPerRepo ?? DEFAULT_MAX_PAGES_PER_REPO)
  const maxRepositories = Math.max(1, input.maxRepositories ?? DEFAULT_MAX_REPOSITORIES)
  const maxDetailedPullRequests = Math.max(0, input.maxDetailedPullRequests ?? DEFAULT_MAX_DETAILED_PULL_REQUESTS)
  const maxCheckRunCommits = Math.max(0, input.maxCheckRunCommits ?? DEFAULT_MAX_CHECK_RUN_COMMITS)
  const maxRevertLookups = Math.max(0, input.maxRevertLookups ?? DEFAULT_MAX_REVERT_LOOKUPS)
  const maxRevertCommentChecks = Math.max(0, input.maxRevertCommentChecks ?? DEFAULT_MAX_REVERT_COMMENT_CHECKS)
  const now = input.now()
  const nowMs = now.getTime()
  const since30dMs = nowMs - MONTH_MILLISECONDS

  const uniqueRepos: string[] = []
  const seenRepos = new Set<string>()
  for (const repo of input.repositories) {
    const trimmed = repo.trim()
    if (trimmed === '')
      continue
    const key = trimmed.toLowerCase()
    if (seenRepos.has(key))
      continue
    seenRepos.add(key)
    uniqueRepos.push(trimmed)
  }

  if (uniqueRepos.length === 0)
    return unavailablePulldOutcomeTelemetry('No tracked repositories configured for Pulld outcome telemetry.')

  const selectedRepos = uniqueRepos.slice(0, maxRepositories)
  const reasons: string[] = []
  if (uniqueRepos.length > maxRepositories)
    reasons.push(`Truncated to ${maxRepositories} of ${uniqueRepos.length} tracked repositories.`)

  const collected: PulldPullRequestSnapshot[] = []
  let succeededRepos = 0
  let failedRepos = 0
  let truncatedRepos = 0

  const fetchRepository = async (repository: string): Promise<void> => {
    if (input.signal?.aborted) {
      failedRepos += 1
      reasons.push(`${repository}: aborted.`)
      return
    }
    const repoSnapshots: PulldPullRequestSnapshot[] = []
    let repoTruncated = false
    for (let page = 1; page <= maxPagesPerRepo; page += 1) {
      const path = `/repos/${repository}/pulls?state=closed&sort=updated&direction=desc&per_page=${DEFAULT_PAGE_SIZE}&page=${page}`
      const response = await input.read(path, repository)
      if (response._tag === 'Err') {
        if (page === 1) {
          failedRepos += 1
          reasons.push(`${repository}: ${safeReason(response.error)}`)
          return
        }
        repoTruncated = true
        reasons.push(`${repository} page ${page}: ${safeReason(response.error)}`)
        break
      }
      if (!Array.isArray(response.value)) {
        if (page === 1) {
          failedRepos += 1
          reasons.push(`${repository}: GitHub returned an invalid pull request list.`)
          return
        }
        repoTruncated = true
        reasons.push(`${repository} page ${page}: GitHub returned an invalid pull request list.`)
        break
      }
      const rows = response.value
      let oldestUpdatedMs = Number.POSITIVE_INFINITY
      for (const row of rows) {
        const parsed = parseGitHubPullRequestSnapshot(repository, row)
        if (parsed === null)
          continue
        repoSnapshots.push(parsed)
        const updatedMs = parsed.updatedAt === null || parsed.updatedAt === undefined
          ? Number.NaN
          : Date.parse(parsed.updatedAt)
        if (Number.isFinite(updatedMs) && updatedMs < oldestUpdatedMs)
          oldestUpdatedMs = updatedMs
      }
      if (rows.length < DEFAULT_PAGE_SIZE || oldestUpdatedMs < since30dMs)
        break
      if (page === maxPagesPerRepo) {
        repoTruncated = true
        reasons.push(`${repository}: reached ${maxPagesPerRepo}-page pull request scan cap.`)
      }
    }

    succeededRepos += 1
    if (repoTruncated)
      truncatedRepos += 1
    collected.push(...repoSnapshots)
  }

  for (let index = 0; index < selectedRepos.length; index += REPOSITORY_CONCURRENCY) {
    const batch = selectedRepos.slice(index, index + REPOSITORY_CONCURRENCY)
    await Promise.all(batch.map(repository => fetchRepository(repository)))
  }

  if (succeededRepos === 0)
    return unavailablePulldOutcomeTelemetry(reasons.join(' ') || 'Failed to read pull requests from GitHub.')

  // Deduplicate before detailed per-PR inspection so each merged PR is read at most once.
  const dedupedByKey = new Map<string, PulldPullRequestSnapshot>()
  for (const pr of collected) {
    const key = `${pr.repository.toLowerCase()}#${pr.number}`
    if (!dedupedByKey.has(key))
      dedupedByKey.set(key, pr)
  }
  const uniqueCollected = [
    ...dedupedByKey.values(),
  ]
  const mergedIn30d = uniqueCollected
    .filter(pr => pr.mergedAt !== null && inWindow(pr.mergedAt, since30dMs, nowMs))
    .sort((left, right) => (right.mergedAt ?? '').localeCompare(left.mergedAt ?? ''))

  let reviewHistoryComplete = true
  let humanCommitsComplete = true
  let checkRunCommitsUsed = 0
  if (mergedIn30d.length > maxDetailedPullRequests) {
    reviewHistoryComplete = false
    humanCommitsComplete = false
    reasons.push(`Merged pull requests (${mergedIn30d.length}) exceeded ${maxDetailedPullRequests}-item live inspection cap.`)
  }

  const encodedCheckName = encodeURIComponent(PULLD_REVIEW_CHECK_NAME)
  const detailedTargets = mergedIn30d.slice(0, maxDetailedPullRequests)
  const inspectMergedPullRequest = async (pr: PulldPullRequestSnapshot): Promise<void> => {
    if (input.signal?.aborted) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      reasons.push(`${pr.repository}#${pr.number}: aborted during pull request detail inspection.`)
      return
    }
    const [reviewsRes, commentsRes, commitsRes] = await Promise.all([
      input.read(`/repos/${pr.repository}/pulls/${pr.number}/reviews?per_page=${DETAIL_PAGE_SIZE}`, pr.repository),
      input.read(`/repos/${pr.repository}/issues/${pr.number}/comments?per_page=${DETAIL_PAGE_SIZE}`, pr.repository),
      input.read(`/repos/${pr.repository}/pulls/${pr.number}/commits?per_page=${DETAIL_PAGE_SIZE}`, pr.repository),
    ])

    let reviewsOk = false
    let submittedReviews: SubmittedPullRequestReview[] = []
    if (reviewsRes._tag === 'Err' || !Array.isArray(reviewsRes.value)) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      const detail = reviewsRes._tag === 'Err'
        ? safeReason(reviewsRes.error)
        : 'invalid review list'
      reasons.push(`${pr.repository}#${pr.number}: failed to read pull request reviews: ${detail}`)
    }
    else if (reviewsRes.value.length >= DETAIL_PAGE_SIZE) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      reasons.push(`${pr.repository}#${pr.number}: pull request reviews truncated at ${DETAIL_PAGE_SIZE} items.`)
    }
    else {
      reviewsOk = true
      submittedReviews = parseSubmittedReviews(reviewsRes.value)
    }

    let commentsOk = false
    let overview: PulldOverviewComment | null = null
    if (commentsRes._tag === 'Err' || !Array.isArray(commentsRes.value)) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      const detail = commentsRes._tag === 'Err'
        ? safeReason(commentsRes.error)
        : 'invalid comment list'
      reasons.push(`${pr.repository}#${pr.number}: failed to read pull request comments: ${detail}`)
    }
    else if (commentsRes.value.length >= DETAIL_PAGE_SIZE) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      reasons.push(`${pr.repository}#${pr.number}: pull request comments truncated at ${DETAIL_PAGE_SIZE} items.`)
    }
    else {
      commentsOk = true
      overview = extractPulldOverviewComment(commentsRes.value, pr.number)
      pr.pulldOverviewBody = overview?.body ?? null
    }

    let commitsOk = false
    let commits: PullRequestCommitEntry[] = []
    if (commitsRes._tag === 'Err' || !Array.isArray(commitsRes.value)) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      const detail = commitsRes._tag === 'Err'
        ? safeReason(commitsRes.error)
        : 'invalid commit list'
      reasons.push(`${pr.repository}#${pr.number}: failed to read pull request commits: ${detail}`)
    }
    else if (commitsRes.value.length >= DETAIL_PAGE_SIZE) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      reasons.push(`${pr.repository}#${pr.number}: pull request commits truncated at ${DETAIL_PAGE_SIZE} items.`)
    }
    else {
      commitsOk = true
      commits = parsePullRequestCommits(commitsRes.value)
    }

    // Read historical per-commit `pulld / review` check runs so edited overview comments
    // never hide earlier Ready verdicts or earlier Pulld review rounds.
    let checkRunsOk = commitsOk
    const checkRunsByCommitIndex: PulldCheckRunVerdict[][] = commits.map(() => [])
    if (commitsOk && commits.length > 0) {
      if (commits.some(commit => commit.sha === null)) {
        checkRunsOk = false
        reviewHistoryComplete = false
        humanCommitsComplete = false
        reasons.push(`${pr.repository}#${pr.number}: commit list contains entries without a valid SHA.`)
      }
      else if (checkRunCommitsUsed + commits.length > maxCheckRunCommits) {
        checkRunsOk = false
        reviewHistoryComplete = false
        humanCommitsComplete = false
        reasons.push(`${pr.repository}#${pr.number}: commit check-run budget (${maxCheckRunCommits}) exceeded.`)
      }
      else {
        checkRunCommitsUsed += commits.length
        for (let commitIndex = 0; commitIndex < commits.length; commitIndex += REPOSITORY_CONCURRENCY) {
          const slice = commits.slice(commitIndex, commitIndex + REPOSITORY_CONCURRENCY)
          await Promise.all(slice.map(async (commit, offset) => {
            if (input.signal?.aborted) {
              checkRunsOk = false
              reviewHistoryComplete = false
              humanCommitsComplete = false
              reasons.push(`${pr.repository}#${pr.number}: aborted while reading commit check runs.`)
              return
            }
            const res = await input.read(
              `/repos/${pr.repository}/commits/${commit.sha!}/check-runs?check_name=${encodedCheckName}&per_page=${DETAIL_PAGE_SIZE}`,
              pr.repository,
            )
            if (res._tag === 'Err') {
              checkRunsOk = false
              reviewHistoryComplete = false
              humanCommitsComplete = false
              reasons.push(`${pr.repository}#${pr.number}: failed to read check runs for ${commit.sha!.slice(0, 7)}: ${safeReason(res.error)}`)
              return
            }
            const parsed = parsePulldCheckRunsResponse(res.value)
            if (!parsed.ok) {
              checkRunsOk = false
              reviewHistoryComplete = false
              humanCommitsComplete = false
              reasons.push(`${pr.repository}#${pr.number}: invalid check-run response for ${commit.sha!.slice(0, 7)}: ${parsed.reason}`)
              return
            }
            if (parsed.truncated) {
              checkRunsOk = false
              reviewHistoryComplete = false
              humanCommitsComplete = false
              reasons.push(`${pr.repository}#${pr.number}: check runs truncated for ${commit.sha!.slice(0, 7)}.`)
              return
            }
            checkRunsByCommitIndex[commitIndex + offset] = parsed.verdicts
          }))
        }
      }
    }

    const allPulldVerdicts = checkRunsByCommitIndex.flat()
    const missingMultiCommitPulldHistory = commentsOk && commitsOk && checkRunsOk
      && overview !== null
      && allPulldVerdicts.length === 0
      && (commits.length !== 1 || overview.reviewedSha === null || commits[0]?.sha === null || !commits[0]!.sha.startsWith(overview.reviewedSha))
    if (missingMultiCommitPulldHistory) {
      reviewHistoryComplete = false
      humanCommitsComplete = false
      reasons.push(`${pr.repository}#${pr.number}: Pulld overview comment lacks historical per-commit pulld / review check runs.`)
    }

    if (reviewsOk && commentsOk && checkRunsOk && !missingMultiCommitPulldHistory) {
      const nonPulldReviews = submittedReviews.filter(review => review.authorLogin === null || !TRUSTED_PULLD_OVERVIEW_AUTHORS.has(review.authorLogin))
      const pulldRounds = allPulldVerdicts.length > 0
        ? allPulldVerdicts.length
        : overview !== null && nonPulldReviews.length === submittedReviews.length
          ? 1
          : 0
      pr.reviewRounds = (allPulldVerdicts.length > 0
        ? nonPulldReviews.length
        : submittedReviews.length) + pulldRounds
      pr.firstReviewStartedAt = pr.reviewRounds === 0
        ? null
        : earliestTimestamp([
            ...submittedReviews.map(review => review.submittedAt),
            ...allPulldVerdicts.map(verdict => verdict.startedAt ?? verdict.completedAt),
            overview?.createdAt,
          ])
    }

    if (commentsOk && commitsOk && checkRunsOk && !missingMultiCommitPulldHistory)
      pr.humanCommitAfterReady = detectHumanCommitAfterReady(commits, checkRunsByCommitIndex, overview, pr.mergedAt)
  }

  for (let index = 0; index < detailedTargets.length; index += REPOSITORY_CONCURRENCY) {
    const batch = detailedTargets.slice(index, index + REPOSITORY_CONCURRENCY)
    await Promise.all(batch.map(pr => inspectMergedPullRequest(pr)))
  }

  // Resolve revert and fix-forward targets independently of the 30-day list window (supporting
  // out-of-window PR numbers, qualified repository references, and commit-SHA-only references)
  // and verify Pulld overview markers on revert targets.
  const targetIndex = indexPullRequests(uniqueCollected)
  const externalRevertTargets: PulldPullRequestSnapshot[] = []
  const hydratedDetailKeys = new Set<string>()
  const registerExternalTarget = (target: PulldPullRequestSnapshot): void => {
    externalRevertTargets.push(target)
    const repoKey = target.repository.toLowerCase()
    targetIndex.byRepoNumber.set(`${repoKey}#${target.number}`, target)
    indexPullRequestShas(targetIndex, target)
  }

  let targetLookups = 0
  let commentChecks = 0
  let unresolvedTargets = 0

  const resolveExternalTarget = async (
    pr: PulldPullRequestSnapshot,
    kind: 'revert' | 'fix-forward',
    ref: PullRequestRevertTarget | PullRequestFixForwardTarget,
  ): Promise<PulldPullRequestSnapshot | undefined> => {
    const existing = findIndexedTarget(targetIndex, pr.repository, ref)
    if (existing !== undefined)
      return existing

    const targetRepo = ref.targetRepository ?? pr.repository
    if (ref.targetPrNumber !== undefined) {
      if (input.signal?.aborted || targetLookups >= maxRevertLookups) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: skipped lookup for ${kind} target ${targetRepo}#${ref.targetPrNumber} (aborted or lookup cap reached).`)
        return undefined
      }
      targetLookups += 1
      const response = await input.read(`/repos/${targetRepo}/pulls/${ref.targetPrNumber}`, targetRepo)
      if (response._tag === 'Err') {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: failed to resolve ${kind} target ${targetRepo}#${ref.targetPrNumber}: ${safeReason(response.error)}`)
        return undefined
      }
      const parsed = parseGitHubPullRequestSnapshot(targetRepo, response.value)
      if (parsed === null || parsed.number !== ref.targetPrNumber || !hasKnownMergeStatus(parsed)) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: pull request payload for ${kind} target ${targetRepo}#${ref.targetPrNumber} lacks valid merge status.`)
        return undefined
      }
      hydratedDetailKeys.add(pullRequestIdentityKey(parsed))
      registerExternalTarget(parsed)
      return parsed
    }

    if (ref.targetSha !== undefined) {
      if (input.signal?.aborted || targetLookups >= maxRevertLookups) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: skipped commit lookup for ${kind} ${ref.targetSha} (aborted or lookup cap reached).`)
        return undefined
      }
      targetLookups += 1
      const response = await input.read(`/repos/${targetRepo}/commits/${ref.targetSha}/pulls?per_page=10`, targetRepo)
      if (response._tag === 'Err' || !Array.isArray(response.value)) {
        unresolvedTargets += 1
        const detail = response._tag === 'Err'
          ? safeReason(response.error)
          : 'invalid pull request list'
        reasons.push(`${pr.repository}#${pr.number}: failed to resolve ${kind} commit ${ref.targetSha} in ${targetRepo}: ${detail}`)
        return undefined
      }
      const normalizedTargetSha = ref.targetSha.toLowerCase()
      const uniqueCandidates = new Map<string, PulldPullRequestSnapshot>()
      for (const row of response.value) {
        const entry = parseGitHubPullRequestSnapshot(targetRepo, row)
        if (entry === null || !isEarlierMergedTarget(pr, entry))
          continue
        const entryKey = pullRequestIdentityKey(entry)
        if (!uniqueCandidates.has(entryKey))
          uniqueCandidates.set(entryKey, entry)
      }
      const candidates = [
        ...uniqueCandidates.values(),
      ]
      const mergeShaMatches = candidates.filter(candidate => shaMatchesPrefix(candidate.mergeCommitSha, normalizedTargetSha))
      const headShaMatches = candidates.filter(candidate => shaMatchesPrefix(candidate.headSha, normalizedTargetSha))
      const matched = mergeShaMatches.length === 1
        ? mergeShaMatches[0]
        : mergeShaMatches.length > 1
          ? undefined
          : headShaMatches.length === 1
            ? headShaMatches[0]
            : headShaMatches.length > 1
              ? undefined
              : candidates.length === 1
                ? candidates[0]
                : undefined
      if (matched === undefined) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: could not uniquely resolve ${kind} commit ${ref.targetSha} in ${targetRepo}.`)
        return undefined
      }
      const target = shaMatchesPrefix(matched.mergeCommitSha, normalizedTargetSha)
        || shaMatchesPrefix(matched.headSha, normalizedTargetSha)
        ? matched
        : { ...matched, mergeCommitSha: ref.targetSha }
      registerExternalTarget(target)
      return target
    }

    unresolvedTargets += 1
    reasons.push(`${pr.repository}#${pr.number}: ${kind} carries no target pull request or commit reference.`)
    return undefined
  }

  for (const pr of mergedIn30d) {
    const revert = detectPullRequestRevert(pr.title, pr.body)
    if (revert !== null) {
      const target = await resolveExternalTarget(pr, 'revert', revert)
      if (target === undefined)
        continue
      if (!isEarlierMergedTarget(pr, target)) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: revert target ${target.repository}#${target.number} did not merge earlier.`)
        continue
      }
      const targetKey = `${target.repository.toLowerCase()}#${target.number}`
      if (target.githubAutoMerge !== true && target.mergedBy === undefined && !hydratedDetailKeys.has(targetKey)) {
        if (input.signal?.aborted || targetLookups >= maxRevertLookups) {
          unresolvedTargets += 1
          reasons.push(`${pr.repository}#${pr.number}: skipped merger detail lookup for revert target ${target.repository}#${target.number} (aborted or lookup cap reached).`)
          continue
        }
        targetLookups += 1
        const detailResponse = await input.read(`/repos/${target.repository}/pulls/${target.number}`, target.repository)
        if (detailResponse._tag === 'Err') {
          unresolvedTargets += 1
          reasons.push(`${pr.repository}#${pr.number}: failed to read merger details for revert target ${target.repository}#${target.number}: ${safeReason(detailResponse.error)}`)
          continue
        }
        const detail = parseGitHubPullRequestSnapshot(target.repository, detailResponse.value)
        if (detail === null || detail.number !== target.number) {
          unresolvedTargets += 1
          reasons.push(`${pr.repository}#${pr.number}: invalid pull request detail payload for revert target ${target.repository}#${target.number}.`)
          continue
        }
        hydratedDetailKeys.add(targetKey)
        if (detail.githubAutoMerge === true)
          target.githubAutoMerge = true
        if (detail.mergedBy !== undefined)
          target.mergedBy = detail.mergedBy
        if ((target.mergeCommitSha === null || target.mergeCommitSha === undefined) && typeof detail.mergeCommitSha === 'string')
          target.mergeCommitSha = detail.mergeCommitSha
        if ((target.headSha === null || target.headSha === undefined) && typeof detail.headSha === 'string')
          target.headSha = detail.headSha
      }
      if (
        isPullRequestAutoMerged(target)
        || (typeof target.mergedBy === 'string' && target.mergedBy.trim() !== '')
        || target.pulldOverviewBody !== undefined
      ) {
        continue
      }
      if (input.signal?.aborted || commentChecks >= maxRevertCommentChecks) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: skipped comment check for revert target ${target.repository}#${target.number} (aborted or comment cap reached).`)
        continue
      }
      commentChecks += 1
      const comments = await input.read(`/repos/${target.repository}/issues/${target.number}/comments?per_page=${DETAIL_PAGE_SIZE}`, target.repository)
      if (comments._tag === 'Err' || !Array.isArray(comments.value)) {
        unresolvedTargets += 1
        const detail = comments._tag === 'Err'
          ? safeReason(comments.error)
          : 'invalid comment list'
        reasons.push(`${pr.repository}#${pr.number}: failed to inspect comments on revert target ${target.repository}#${target.number}: ${detail}`)
        continue
      }
      const overview = extractPulldOverviewComment(comments.value, target.number)
      if (overview === null && comments.value.length >= DETAIL_PAGE_SIZE) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: comments truncated on revert target ${target.repository}#${target.number} before Pulld overview marker.`)
        continue
      }
      target.pulldOverviewBody = overview?.body ?? null
      continue
    }

    const fixForward = detectPullRequestFixForward(pr.title, pr.body)
    if (fixForward !== null) {
      const target = await resolveExternalTarget(pr, 'fix-forward', fixForward)
      if (target !== undefined && !hasKnownMergeStatus(target)) {
        unresolvedTargets += 1
        reasons.push(`${pr.repository}#${pr.number}: fix-forward target ${target.repository}#${target.number} lacks valid merge status.`)
      }
    }
  }

  const listComplete = failedRepos === 0 && truncatedRepos === 0 && uniqueRepos.length <= maxRepositories
  const targetAttributionComplete = unresolvedTargets === 0
  const finalReviewHistoryComplete = listComplete && reviewHistoryComplete
  const finalHumanCommitsComplete = listComplete && targetAttributionComplete && humanCommitsComplete
  const status: PulldTelemetryStatus = finalReviewHistoryComplete && finalHumanCommitsComplete
    ? 'complete'
    : 'incomplete'

  return aggregatePulldOutcomeTelemetry({
    now,
    pullRequests: uniqueCollected,
    externalRevertTargets,
    status,
    mergeCoverageComplete: listComplete,
    humanCommitsMeasured: finalHumanCommitsComplete,
    reviewHistoryMeasured: finalReviewHistoryComplete,
    ...(reasons.length === 0
      ? {}
      : {
          reason: reasons.join(' '),
        }),
  })
}
