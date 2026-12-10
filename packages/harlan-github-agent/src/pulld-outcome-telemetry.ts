import type { AutoMergeHoldGroupRow, MergedPullRequestFunnelRecord, OutcomeWindowCounts } from './agent-retro-store.ts'
import type { Result } from './result.ts'
import { redactSecrets } from './agent-activity.ts'

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const WEEK_MILLISECONDS = 7 * DAY_MILLISECONDS
const MONTH_MILLISECONDS = 30 * DAY_MILLISECONDS
const DEFAULT_MAX_PAGES_PER_REPO = 3
const DEFAULT_MAX_REPOSITORIES = 50
const DEFAULT_PAGE_SIZE = 100
const MAX_REVERT_COMMENT_CHECKS = 5
const MAX_REASON_LENGTH = 400
const REPOSITORY_CONCURRENCY = 4

const GITHUB_REVERT_TITLE_PATTERN = /^Revert\s+["'\u201C].+["'\u201D]/
const CONVENTIONAL_REVERT_TITLE_PATTERN = /^revert(?:\([^)\r\n]+\))?!?:\s*/i
const REVERTS_PR_REF_PATTERN = /\bReverts\s+(?:[\w.-]+\/[\w.-]+)?#(\d+)\b/i
const REVERTS_PR_URL_PATTERN = /\bReverts\s+https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/i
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

export interface PulldOutcomeTelemetry {
  status: PulldTelemetryStatus
  last7Days: OutcomeWindowCounts
  last30Days: OutcomeWindowCounts
  funnelRecords: MergedPullRequestFunnelRecord[]
  holdGroups?: AutoMergeHoldGroupRow[]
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
  /** Optional review round count when known. */
  reviewRounds?: number
  /** Optional ISO timestamp when the first review started. */
  firstReviewStartedAt?: string | null
}

export interface PullRequestRevertTarget {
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

  const bodyPrMatch = REVERTS_PR_REF_PATTERN.exec(textBody) ?? REVERTS_PR_URL_PATTERN.exec(textBody)
  const titlePrMatch = isRevertTitle
    ? TITLE_PR_NUMBER_PATTERN.exec(trimmedTitle)
    : null
  const targetPrNumber = parsePositiveInt(bodyPrMatch?.[1] ?? titlePrMatch?.[1] ?? titlePrMatch?.[2])

  const shaMatch = REVERTS_COMMIT_SHA_PATTERN.exec(textBody)
  const targetSha = shaMatch?.[1]?.toLowerCase()

  if (!isRevertTitle && targetPrNumber === undefined && targetSha === undefined)
    return null

  return {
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

/** Aggregates bounded pull request snapshots into 7-day and 30-day Pulld outcome telemetry and DX funnel records. */
export function aggregatePulldOutcomeTelemetry(input: {
  now: Date
  pullRequests: readonly PulldPullRequestSnapshot[]
  status: PulldTelemetryStatus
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

  const byRepoNumber = new Map<string, PulldPullRequestSnapshot>()
  const byRepoSha = new Map<string, PulldPullRequestSnapshot>()
  for (const pr of uniquePullRequests) {
    const repoKey = pr.repository.toLowerCase()
    byRepoNumber.set(`${repoKey}#${pr.number}`, pr)
    if (typeof pr.mergeCommitSha === 'string' && pr.mergeCommitSha.trim().length >= 7)
      byRepoSha.set(`${repoKey}@${pr.mergeCommitSha.trim().toLowerCase()}`, pr)
  }

  const findRevertTarget = (repository: string, target: PullRequestRevertTarget): PulldPullRequestSnapshot | undefined => {
    const repoKey = repository.toLowerCase()
    if (target.targetPrNumber !== undefined) {
      const byNumber = byRepoNumber.get(`${repoKey}#${target.targetPrNumber}`)
      if (byNumber !== undefined)
        return byNumber
    }
    if (target.targetSha !== undefined) {
      const exact = byRepoSha.get(`${repoKey}@${target.targetSha}`)
      if (exact !== undefined)
        return exact
      const prefix = `${repoKey}@${target.targetSha}`
      for (const [key, candidate] of byRepoSha) {
        if (key.startsWith(prefix))
          return candidate
      }
    }
    return undefined
  }

  const last7Days = emptyCounts()
  const last30Days = emptyCounts()
  const funnelRecords: MergedPullRequestFunnelRecord[] = []

  const recordCounts = (counts: OutcomeWindowCounts, pr: PulldPullRequestSnapshot, revert: PullRequestRevertTarget | null, isFixForward: boolean): void => {
    counts.mergedCount += 1
    if (revert !== null) {
      counts.revertCount += 1
      const target = findRevertTarget(pr.repository, revert)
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
      const in7d = inWindow(pr.mergedAt, since7dMs, untilMs)
      const revert = detectPullRequestRevert(pr.title, pr.body)
      const isFixForward = revert === null && detectPullRequestFixForward(pr.title, pr.body) !== null

      recordCounts(last30Days, pr, revert, isFixForward)
      if (in7d)
        recordCounts(last7Days, pr, revert, isFixForward)

      funnelRecords.push({
        openedAt: pr.createdAt,
        mergedAt: pr.mergedAt,
        reviewRounds: pr.reviewRounds ?? (pr.pulldOverviewBody?.includes(PULLD_OVERVIEW_MARKER)
          ? 1
          : 0),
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

  return {
    status: input.status,
    last7Days,
    last30Days,
    funnelRecords,
    ...(input.holdGroups === undefined
      ? {}
      : { holdGroups: input.holdGroups }),
    ...(input.reason === undefined || input.reason.trim() === ''
      ? {}
      : {
          reason: safeReason(input.reason),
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
 * Never throws on GitHub errors; degrades cleanly to `incomplete` or `unavailable` with a redacted reason.
 */
export async function collectPulldOutcomeTelemetryFromGitHub(input: {
  repositories: readonly string[]
  read: (path: string, repository: string) => Promise<Result<unknown, string>>
  now: () => Date
  signal?: AbortSignal
  maxPagesPerRepo?: number
  maxRepositories?: number
}): Promise<PulldOutcomeTelemetry> {
  const maxPagesPerRepo = Math.max(1, input.maxPagesPerRepo ?? DEFAULT_MAX_PAGES_PER_REPO)
  const maxRepositories = Math.max(1, input.maxRepositories ?? DEFAULT_MAX_REPOSITORIES)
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

  // Best-effort bounded check for Pulld overview auto-merge markers on reverted targets
  // whose PR list metadata did not already carry native auto_merge or an auto-merge label.
  const byRepoNumber = new Map<string, PulldPullRequestSnapshot>()
  for (const pr of collected)
    byRepoNumber.set(`${pr.repository.toLowerCase()}#${pr.number}`, pr)

  let commentChecks = 0
  for (const pr of collected) {
    if (commentChecks >= MAX_REVERT_COMMENT_CHECKS || input.signal?.aborted)
      break
    if (pr.mergedAt === null || !inWindow(pr.mergedAt, since30dMs, now.getTime()))
      continue
    const revert = detectPullRequestRevert(pr.title, pr.body)
    if (revert?.targetPrNumber === undefined)
      continue
    const target = byRepoNumber.get(`${pr.repository.toLowerCase()}#${revert.targetPrNumber}`)
    if (target === undefined || isPullRequestAutoMerged(target) || target.pulldOverviewBody !== undefined)
      continue
    commentChecks += 1
    const comments = await input.read(`/repos/${target.repository}/issues/${target.number}/comments?per_page=30`, target.repository)
    if (comments._tag === 'Ok')
      target.pulldOverviewBody = extractPulldOverviewBody(comments.value, target.number)
  }

  const status: PulldTelemetryStatus = failedRepos === 0 && truncatedRepos === 0 && uniqueRepos.length <= maxRepositories
    ? 'complete'
    : 'incomplete'

  return aggregatePulldOutcomeTelemetry({
    now,
    pullRequests: collected,
    status,
    ...(reasons.length === 0
      ? {}
      : {
          reason: reasons.join(' '),
        }),
  })
}
