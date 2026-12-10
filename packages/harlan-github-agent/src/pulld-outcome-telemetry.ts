import type { AutoMergeHoldGroupRow, MergedPullRequestFunnelRecord, OutcomeWindowCounts } from './agent-retro-store.ts'
import type { Result } from './result.ts'
import { redactSecrets } from './agent-activity.ts'

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const WEEK_MILLISECONDS = 7 * DAY_MILLISECONDS
const MONTH_MILLISECONDS = 30 * DAY_MILLISECONDS
const DEFAULT_MAX_PAGES_PER_REPO = 3
const DEFAULT_MAX_REPOSITORIES = 50
const DEFAULT_PAGE_SIZE = 100
const DEFAULT_MAX_REVERT_LOOKUPS = 20
const DEFAULT_MAX_REVERT_COMMENT_CHECKS = 20
const COMMENTS_PAGE_SIZE = 100
const MAX_REASON_LENGTH = 400
const REPOSITORY_CONCURRENCY = 4

const GITHUB_REVERT_TITLE_PATTERN = /^Revert\s+["'\u201C].+["'\u201D]/
const CONVENTIONAL_REVERT_TITLE_PATTERN = /^revert(?:\([^)\r\n]+\))?!?:\s*/i
const REVERTS_PR_REF_PATTERN = /\bReverts\s+([\w.-]+\/[\w.-]+)?#(\d+)\b/i
const REVERTS_PR_URL_PATTERN = /\bReverts\s+https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i
const TITLE_PR_NUMBER_PATTERN = /\(#(\d+)\)|#(\d+)\b/
const REVERTS_COMMIT_SHA_PATTERN = /\bThis reverts commit\s+([0-9a-f]{7,40})\b/i

const FIX_TITLE_PATTERN = /^fix(?:\([^)\r\n]+\))?!?:\s*/i
const FIX_FORWARD_REF_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug|breakage)\s+(?:from|in|introduced\s+(?:by|in))|fix[- ]forward(?:\s+(?:for|of|from))?|follow[- ]up(?:\s+fix)?\s+(?:for|to|from)|regression\s+(?:from|in|after))\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/i
const FIX_FORWARD_URL_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug|breakage)\s+(?:from|in|introduced\s+(?:by|in))|fix[- ]forward(?:\s+(?:for|of|from))?|follow[- ]up(?:\s+fix)?\s+(?:for|to|from)|regression\s+(?:from|in|after))\s+https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i
const FIX_FORWARD_SHA_PATTERN = /\b(?:fix(?:es|ed)?\s+(?:regression|bug)\s+(?:from|in)|regression\s+(?:from|in|after)|fix[- ]forward\s+(?:for|of))\s+(?:commit\s+)?([0-9a-f]{7,40})\b/i

const AUTO_MERGE_LABELS = new Set([
  'harlan-agent-auto-merge',
  'pulld:auto-merge',
  'auto-merge',
  'automerge',
])

const TRUSTED_PULLD_OVERVIEW_AUTHORS = new Set([
  'github-actions[bot]',
  'harlan-github-agent[bot]',
  'im-brundlefly',
])

const PULLD_OVERVIEW_MARKER = '<!-- pulld:overview:'
const PULLD_AUTO_MERGE_PATTERN = /\b(?:auto-merge|pulld:auto-merge)\b/i

export type PulldTelemetryStatus = 'complete' | 'incomplete' | 'unavailable'

export interface PulldTelemetrySignalCoverage {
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
  updatedAt?: string | null
  mergeCommitSha?: string | null
  labels?: readonly string[]
  /** True when GitHub's native `auto_merge` was set on the pull request. */
  githubAutoMerge?: boolean
  /** Optional Pulld overview comment body (`<!-- pulld:overview:pr-N -->`) when available. */
  pulldOverviewBody?: string | null
  /** Optional explicit auto-merge flag when already resolved. */
  autoMerged?: boolean
  /** Optional review round count when measured. */
  reviewRounds?: number
  /** Optional ISO timestamp when the first review started. */
  firstReviewStartedAt?: string | null
}

export interface PullRequestRevertTarget {
  targetRepository?: string
  targetPrNumber?: number
  targetSha?: string
}

export interface PullRequestFixForwardTarget {
  targetPrNumber?: number
  targetSha?: string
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

/** Detects whether a pull request is a fix-forward addressing a regression or follow-up from an earlier pull request. */
export function detectPullRequestFixForward(title: string, body?: string | null): PullRequestFixForwardTarget | null {
  if (detectPullRequestRevert(title, body) !== null)
    return null

  const trimmedTitle = title.trim()
  const textBody = body ?? ''
  const combined = `${trimmedTitle}\n${textBody}`

  const prMatch = FIX_FORWARD_REF_PATTERN.exec(combined) ?? FIX_FORWARD_URL_PATTERN.exec(combined)
  const targetPrNumber = parsePositiveInt(prMatch?.[1])

  const shaMatch = FIX_FORWARD_SHA_PATTERN.exec(combined)
  const targetSha = shaMatch?.[1]?.toLowerCase()

  if (targetPrNumber !== undefined || targetSha !== undefined) {
    return {
      ...(targetPrNumber === undefined
        ? {}
        : { targetPrNumber }),
      ...(targetSha === undefined
        ? {}
        : { targetSha }),
    }
  }

  if (FIX_TITLE_PATTERN.test(trimmedTitle) && /\b(?:regression|fix[- ]forward)\b/i.test(combined))
    return {}

  return null
}

/** Detects whether a pull request merged via GitHub auto-merge, auto-merge labels, or Pulld overview auto-merge markers. */
export function isPullRequestAutoMerged(pullRequest: Pick<PulldPullRequestSnapshot, 'autoMerged' | 'githubAutoMerge' | 'labels' | 'pulldOverviewBody'>): boolean {
  if (pullRequest.autoMerged === true || pullRequest.githubAutoMerge === true)
    return true
  if (pullRequest.labels?.some(label => AUTO_MERGE_LABELS.has(label.trim().toLowerCase())))
    return true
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

function indexPullRequests(pullRequests: readonly PulldPullRequestSnapshot[]): {
  byRepoNumber: Map<string, PulldPullRequestSnapshot>
  byRepoSha: Map<string, PulldPullRequestSnapshot>
} {
  const byRepoNumber = new Map<string, PulldPullRequestSnapshot>()
  const byRepoSha = new Map<string, PulldPullRequestSnapshot>()
  for (const pr of pullRequests) {
    const repoKey = pr.repository.toLowerCase()
    const numberKey = `${repoKey}#${pr.number}`
    if (!byRepoNumber.has(numberKey))
      byRepoNumber.set(numberKey, pr)
    if (typeof pr.mergeCommitSha === 'string' && pr.mergeCommitSha.trim().length >= 7) {
      const shaKey = `${repoKey}@${pr.mergeCommitSha.trim().toLowerCase()}`
      if (!byRepoSha.has(shaKey))
        byRepoSha.set(shaKey, pr)
    }
  }
  return { byRepoNumber, byRepoSha }
}

function findIndexedRevertTarget(
  index: {
    byRepoNumber: Map<string, PulldPullRequestSnapshot>
    byRepoSha: Map<string, PulldPullRequestSnapshot>
  },
  defaultRepository: string,
  target: PullRequestRevertTarget,
): PulldPullRequestSnapshot | undefined {
  const repoKey = (target.targetRepository ?? defaultRepository).toLowerCase()
  if (target.targetPrNumber !== undefined) {
    const byNumber = index.byRepoNumber.get(`${repoKey}#${target.targetPrNumber}`)
    if (byNumber !== undefined)
      return byNumber
  }
  if (target.targetSha !== undefined) {
    const exact = index.byRepoSha.get(`${repoKey}@${target.targetSha}`)
    if (exact !== undefined)
      return exact
    const prefix = `${repoKey}@${target.targetSha}`
    for (const [key, candidate] of index.byRepoSha) {
      if (key.startsWith(prefix))
        return candidate
    }
  }
  return undefined
}

/** Aggregates bounded pull request snapshots into 7-day and 30-day Pulld outcome telemetry and DX funnel records. */
export function aggregatePulldOutcomeTelemetry(input: {
  now: Date
  pullRequests: readonly PulldPullRequestSnapshot[]
  externalRevertTargets?: readonly PulldPullRequestSnapshot[]
  status: PulldTelemetryStatus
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

  const recordCounts = (
    counts: OutcomeWindowCounts,
    revert: PullRequestRevertTarget | null,
    target: PulldPullRequestSnapshot | undefined,
    isFixForward: boolean,
  ): void => {
    counts.mergedCount += 1
    if (revert !== null) {
      counts.revertCount += 1
      if (target !== undefined && isPullRequestAutoMerged(target))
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
      const target = revert === null
        ? undefined
        : findIndexedRevertTarget(targetIndex, pr.repository, revert)
      if (revert !== null && target === undefined)
        unresolvedRevertPrs.push(`${pr.repository}#${pr.number}`)
      const isFixForward = revert === null && detectPullRequestFixForward(pr.title, pr.body) !== null

      recordCounts(last30Days, revert, target, isFixForward)
      if (in7d)
        recordCounts(last7Days, revert, target, isFixForward)

      funnelRecords.push({
        openedAt: pr.createdAt,
        mergedAt: pr.mergedAt,
        reviewRounds: pr.reviewRounds ?? 0,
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
  const humanCommitsMeasured = input.humanCommitsMeasured === true

  const reasons: string[] = []
  if (input.reason !== undefined && input.reason.trim() !== '')
    reasons.push(input.reason.trim())
  if (unresolvedRevertPrs.length > 0)
    reasons.push(`Unresolved revert target attribution for ${unresolvedRevertPrs.join(', ')}.`)
  if (input.status === 'complete' && (!humanCommitsMeasured || !reviewHistoryMeasured))
    reasons.push('Pull request snapshot omits live review history or post-READY human follow-up commits.')

  const effectiveStatus: PulldTelemetryStatus = input.status === 'complete'
    && (unresolvedRevertPrs.length > 0 || !humanCommitsMeasured || !reviewHistoryMeasured)
    ? 'incomplete'
    : input.status

  return {
    status: effectiveStatus,
    last7Days,
    last30Days,
    funnelRecords,
    signalCoverage: {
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
    mergedAt: typeof record.merged_at === 'string'
      ? record.merged_at
      : null,
    updatedAt: typeof record.updated_at === 'string'
      ? record.updated_at
      : null,
    mergeCommitSha: typeof record.merge_commit_sha === 'string'
      ? record.merge_commit_sha
      : null,
    labels: parseLabelNames(record.labels),
    githubAutoMerge: record.auto_merge !== null && record.auto_merge !== undefined,
  }
}

function extractPulldOverviewBody(rawComments: unknown, prNumber: number): string | null {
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
    if (login !== null && !TRUSTED_PULLD_OVERVIEW_AUTHORS.has(login))
      continue
    return comment.body
  }
  return null
}

/**
 * Collects bounded 30-day closed/merged pull request outcome telemetry across tracked repositories.
 *
 * Resolves revert targets independently of the 30-day list window and keeps coverage truthful:
 * because the pull request list scan does not measure review rounds, first-review timestamps,
 * or post-READY human follow-up commits, it returns `incomplete` (or `unavailable` on total failure)
 * so outcome health stays fail-closed unless an escape threshold trips.
 */
export async function collectPulldOutcomeTelemetryFromGitHub(input: {
  repositories: readonly string[]
  read: (path: string, repository: string) => Promise<Result<unknown, string>>
  now: () => Date
  signal?: AbortSignal
  maxPagesPerRepo?: number
  maxRepositories?: number
  maxRevertLookups?: number
  maxRevertCommentChecks?: number
}): Promise<PulldOutcomeTelemetry> {
  const maxPagesPerRepo = Math.max(1, input.maxPagesPerRepo ?? DEFAULT_MAX_PAGES_PER_REPO)
  const maxRepositories = Math.max(1, input.maxRepositories ?? DEFAULT_MAX_REPOSITORIES)
  const maxRevertLookups = Math.max(0, input.maxRevertLookups ?? DEFAULT_MAX_REVERT_LOOKUPS)
  const maxRevertCommentChecks = Math.max(0, input.maxRevertCommentChecks ?? DEFAULT_MAX_REVERT_COMMENT_CHECKS)
  const now = input.now()
  const since30dMs = now.getTime() - MONTH_MILLISECONDS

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

  const fetchRepository = async (repository: string): Promise<void> => {
    if (input.signal?.aborted) {
      reasons.push(`${repository}: aborted.`)
      return
    }
    const repoSnapshots: PulldPullRequestSnapshot[] = []
    for (let page = 1; page <= maxPagesPerRepo; page += 1) {
      const path = `/repos/${repository}/pulls?state=closed&sort=updated&direction=desc&per_page=${DEFAULT_PAGE_SIZE}&page=${page}`
      const response = await input.read(path, repository)
      if (response._tag === 'Err') {
        if (page === 1) {
          reasons.push(`${repository}: ${safeReason(response.error)}`)
          return
        }
        reasons.push(`${repository} page ${page}: ${safeReason(response.error)}`)
        break
      }
      if (!Array.isArray(response.value)) {
        if (page === 1) {
          reasons.push(`${repository}: GitHub returned an invalid pull request list.`)
          return
        }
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
      if (page === maxPagesPerRepo)
        reasons.push(`${repository}: reached ${maxPagesPerRepo}-page pull request scan cap.`)
    }

    succeededRepos += 1
    collected.push(...repoSnapshots)
  }

  for (let index = 0; index < selectedRepos.length; index += REPOSITORY_CONCURRENCY) {
    const batch = selectedRepos.slice(index, index + REPOSITORY_CONCURRENCY)
    await Promise.all(batch.map(repository => fetchRepository(repository)))
  }

  if (succeededRepos === 0)
    return unavailablePulldOutcomeTelemetry(reasons.join(' ') || 'Failed to read pull requests from GitHub.')

  // Resolve revert targets independently of the 30-day list window (supporting out-of-window PR numbers,
  // qualified repository references, and commit-SHA-only reverts) and verify Pulld overview markers.
  const targetIndex = indexPullRequests(collected)
  const externalRevertTargets: PulldPullRequestSnapshot[] = []
  const registerExternalTarget = (target: PulldPullRequestSnapshot): void => {
    externalRevertTargets.push(target)
    const repoKey = target.repository.toLowerCase()
    targetIndex.byRepoNumber.set(`${repoKey}#${target.number}`, target)
    if (typeof target.mergeCommitSha === 'string' && target.mergeCommitSha.trim().length >= 7)
      targetIndex.byRepoSha.set(`${repoKey}@${target.mergeCommitSha.trim().toLowerCase()}`, target)
  }

  let revertLookups = 0
  let commentChecks = 0
  for (const pr of collected) {
    if (pr.mergedAt === null || !inWindow(pr.mergedAt, since30dMs, now.getTime()))
      continue
    const revert = detectPullRequestRevert(pr.title, pr.body)
    if (revert === null)
      continue

    const targetRepo = revert.targetRepository ?? pr.repository
    let target = findIndexedRevertTarget(targetIndex, pr.repository, revert)

    if (target === undefined) {
      if (revert.targetPrNumber !== undefined) {
        if (input.signal?.aborted || revertLookups >= maxRevertLookups) {
          reasons.push(`${pr.repository}#${pr.number}: skipped lookup for revert target ${targetRepo}#${revert.targetPrNumber} (aborted or lookup cap reached).`)
          continue
        }
        revertLookups += 1
        const response = await input.read(`/repos/${targetRepo}/pulls/${revert.targetPrNumber}`, targetRepo)
        if (response._tag === 'Err') {
          reasons.push(`${pr.repository}#${pr.number}: failed to resolve revert target ${targetRepo}#${revert.targetPrNumber}: ${safeReason(response.error)}`)
          continue
        }
        const parsed = parseGitHubPullRequestSnapshot(targetRepo, response.value)
        if (parsed === null) {
          reasons.push(`${pr.repository}#${pr.number}: invalid pull request payload for revert target ${targetRepo}#${revert.targetPrNumber}.`)
          continue
        }
        target = parsed
        registerExternalTarget(target)
      }
      else if (revert.targetSha !== undefined) {
        if (input.signal?.aborted || revertLookups >= maxRevertLookups) {
          reasons.push(`${pr.repository}#${pr.number}: skipped commit lookup for revert ${revert.targetSha} (aborted or lookup cap reached).`)
          continue
        }
        revertLookups += 1
        const response = await input.read(`/repos/${targetRepo}/commits/${revert.targetSha}/pulls?per_page=10`, targetRepo)
        if (response._tag === 'Err' || !Array.isArray(response.value)) {
          const detail = response._tag === 'Err'
            ? safeReason(response.error)
            : 'invalid pull request list'
          reasons.push(`${pr.repository}#${pr.number}: failed to resolve revert commit ${revert.targetSha} in ${targetRepo}: ${detail}`)
          continue
        }
        const candidates = response.value
          .map(row => parseGitHubPullRequestSnapshot(targetRepo, row))
          .filter((entry): entry is PulldPullRequestSnapshot => entry !== null && entry.mergedAt !== null)
        const exactShaMatch = candidates.filter(candidate => candidate.mergeCommitSha?.toLowerCase().startsWith(revert.targetSha!))
        const matched = exactShaMatch.length === 1
          ? exactShaMatch[0]
          : candidates.length === 1
            ? candidates[0]
            : undefined
        if (matched === undefined) {
          reasons.push(`${pr.repository}#${pr.number}: could not uniquely resolve revert commit ${revert.targetSha} in ${targetRepo}.`)
          continue
        }
        target = matched.mergeCommitSha?.toLowerCase().startsWith(revert.targetSha)
          ? matched
          : { ...matched, mergeCommitSha: revert.targetSha }
        registerExternalTarget(target)
      }
      else {
        reasons.push(`${pr.repository}#${pr.number}: revert carries no target pull request or commit reference.`)
        continue
      }
    }

    if (isPullRequestAutoMerged(target) || target.pulldOverviewBody !== undefined)
      continue
    if (input.signal?.aborted || commentChecks >= maxRevertCommentChecks) {
      reasons.push(`${pr.repository}#${pr.number}: skipped comment check for revert target ${target.repository}#${target.number} (aborted or comment cap reached).`)
      continue
    }
    commentChecks += 1
    const comments = await input.read(`/repos/${target.repository}/issues/${target.number}/comments?per_page=${COMMENTS_PAGE_SIZE}`, target.repository)
    if (comments._tag === 'Err' || !Array.isArray(comments.value)) {
      const detail = comments._tag === 'Err'
        ? safeReason(comments.error)
        : 'invalid comment list'
      reasons.push(`${pr.repository}#${pr.number}: failed to inspect comments on revert target ${target.repository}#${target.number}: ${detail}`)
      continue
    }
    const overview = extractPulldOverviewBody(comments.value, target.number)
    if (overview === null && comments.value.length >= COMMENTS_PAGE_SIZE) {
      reasons.push(`${pr.repository}#${pr.number}: comments truncated on revert target ${target.repository}#${target.number} before Pulld overview marker.`)
      continue
    }
    target.pulldOverviewBody = overview
  }

  reasons.push('GitHub pull request list scan does not measure review rounds, first-review timestamps, or post-READY human follow-up commits.')

  return aggregatePulldOutcomeTelemetry({
    now,
    pullRequests: collected,
    externalRevertTargets,
    status: 'incomplete',
    humanCommitsMeasured: false,
    reviewHistoryMeasured: false,
    reason: reasons.join(' '),
  })
}
