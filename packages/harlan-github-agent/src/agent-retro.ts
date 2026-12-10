import type { AutoMergeHoldGroupRow, MergedPullRequestFunnelRecord, OutcomeWindowCounts } from './agent-retro-store.ts'
import type { PulldOutcomeTelemetry, PulldTelemetryStatus } from './pulld-outcome-telemetry.ts'
import type { RoutineYieldRun } from './routine-yield-store.ts'
import type { JournalStore } from './store.ts'
import { redactSecrets } from './agent-activity.ts'

export { aggregatePulldOutcomeTelemetry, collectPulldOutcomeTelemetryFromGitHub, unavailablePulldOutcomeTelemetry } from './pulld-outcome-telemetry.ts'
export type { PulldOutcomeTelemetry, PulldPullRequestSnapshot, PulldTelemetrySignalCoverage, PulldTelemetryStatus } from './pulld-outcome-telemetry.ts'

const failureGroupLimit = 150
const detailedGroupLimit = 20
const failureSampleLimit = 40
const sampleReasonLength = 400
const incidentLimit = 50
const autoMergeHoldLimit = 100
const autoMergeHoldCauseLimit = 20
const autoMergeHoldPairLimit = 25
const autoMergeCauseLength = 120
const dxFunnelLimit = 500
const hourMilliseconds = 60 * 60 * 1000
const dayMilliseconds = 24 * hourMilliseconds
const weekMilliseconds = 7 * dayMilliseconds
const monthMilliseconds = 30 * dayMilliseconds

const REVERT_RATE_TRIP_PER_THOUSAND = 5
const REVERT_COUNT_TRIP_MINIMUM = 2
const REVERT_RATE_ELEVATED_PER_THOUSAND = 2.5
const HUMAN_COMMIT_ESCAPE_ELEVATED_SHARE = 0.25
const HUMAN_COMMIT_ESCAPE_MINIMUM_MERGES = 5
const ESCAPE_RATE_ELEVATED_PER_THOUSAND = 25
const ESCAPE_COUNT_ELEVATED_MINIMUM = 2

// Rows with a legend: 150 keyed groups alone would fill the prompt budget.
const groupColumns = [
  'stream',
  'event',
  'to',
  'reason',
  'count',
  'retried',
  'examples',
] as const
const exampleColumns = [
  'id',
  'entityId',
  'repository',
  'itemNumber',
  'occurredAt',
] as const
const yieldColumns = [
  'routine',
  'mode',
  'repositories',
  'runs',
  'completed',
  'green',
  'amber',
  'red',
  'noVerdict',
  'coverageIncomplete',
  'candidates',
  'issuesRequested',
  'controllerRequests',
  'stalled',
  'requests',
] as const
/** A proposing Routine with this many non-GREEN runs and no Candidate in the window is stalled. */
const stalledRunThreshold = 5
const requestSampleLimit = 3
const requestLength = 200
/**
 * How reports name the Controller as next actor. Each capture starts where the request starts.
 * Worker reports from November 2026 used all three forms.
 */
const controllerRequestForms = [
  // `1. Controller: supply issue bodies.` or `- **Controller owner:** confirm the Worker version.`
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\*\*|__)?(Controller(?:\s+[a-z]+)?(?:\*\*|__)?\s*:.*)$/,
  // `Coverage incomplete. Next action: controller supplies issue bodies.`
  /\b(next(?:\s+(?:action|actor|step))?(?:\*\*|__)?\s*:\s*(?:the\s+)?controller\b.*)$/i,
  // `Scheduler owner: diagnose starvation. Controller must supply ownership records.`
  /\b(Controller\s+must\b.*)$/,
] as const

export type OutcomeCircuitBreaker
  = | { _tag: 'Ok', reasons: [] }
    | { _tag: 'Elevated', reasons: string[] }
    | { _tag: 'Tripped', reasons: string[] }
    | { _tag: 'Unavailable', reasons: string[] }

export interface OutcomeWindowHealth extends OutcomeWindowCounts {
  since: string
  until: string
  fixForwardCount: number
  /** Reverts per 1,000 merged pull requests, or null when no pull request merged in the window. */
  revertRatePerThousand: number | null
  /** Fix-forwards per 1,000 merged pull requests, or null when no pull request merged in the window. */
  fixForwardRatePerThousand: number | null
  /** Share of merged pull requests followed by a human commit after a READY review, or null when 0 merged. */
  humanCommitEscapeRate: number | null
  circuitBreaker: OutcomeCircuitBreaker
}

export interface OutcomeHealthSummary {
  circuitBreaker: OutcomeCircuitBreaker
  last7Days: OutcomeWindowHealth
  last30Days: OutcomeWindowHealth
}

export interface AutoMergeHoldByCause {
  cause: string
  count: number
  pullRequests: number
  heldOnlyByLabel: number
  repositories: string[]
}

export interface AutoMergeHoldSummary {
  totalHolds: number
  byCause: AutoMergeHoldByCause[]
  byCauseAndRepository: AutoMergeHoldGroupRow[]
  omittedCauses: number
  omittedPairs: number
}

export interface DxFunnelMetrics {
  mergedPullRequests: number
  reviewedPullRequests: number
  reviewRoundsP50: number | null
  reviewRoundsP95: number | null
  medianHoursOpenToMerge: number | null
  medianHoursFirstReviewToMerge: number | null
}

export type AgentRetroEvidenceSource = Pick<
  JournalStore,
  | 'groupWorkflowFailures'
  | 'listAutoMergeHoldGroups'
  | 'listIncidents'
  | 'listMergedPullRequestFunnel'
  | 'listRoutineYieldRuns'
  | 'listWorkflowEvents'
  | 'readOutcomeWindowCounts'
  | 'summarizeWorkflowEvents'
>

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/** Reverts per 1,000 merged pull requests, or null when the denominator is zero or invalid. */
export function revertRatePerThousand(revertCount: number, mergedCount: number): number | null {
  if (!Number.isFinite(revertCount) || !Number.isFinite(mergedCount) || revertCount < 0 || mergedCount <= 0)
    return null
  return round2((revertCount / mergedCount) * 1000)
}

/** Deterministic outer-loop circuit breaker from merged pull requests and escape signals. */
export function evaluateOutcomeCircuitBreaker(
  counts: OutcomeWindowCounts,
  options?: { mergeCoverageComplete?: boolean },
): OutcomeCircuitBreaker {
  const mergeCoverageComplete = options?.mergeCoverageComplete ?? true
  const rate = revertRatePerThousand(counts.revertCount, counts.mergedCount)
  const humanCommitEscapeRate = counts.mergedCount > 0
    ? counts.humanCommitCount / counts.mergedCount
    : null

  const trippedReasons: string[] = []
  if (counts.revertedAutoMergedCount >= 1) {
    trippedReasons.push(`${counts.revertedAutoMergedCount} auto-merged ${counts.revertedAutoMergedCount === 1
      ? 'pull request was'
      : 'pull requests were'} reverted.`)
  }
  if (mergeCoverageComplete && counts.revertCount >= REVERT_COUNT_TRIP_MINIMUM && (rate === null || rate > REVERT_RATE_TRIP_PER_THOUSAND)) {
    trippedReasons.push(`Revert rate reached ${rate === null
      ? 'unbounded (0 merges in window)'
      : `${rate} per 1,000 merges`} across ${counts.revertCount} reverts.`)
  }
  if (trippedReasons.length > 0)
    return { _tag: 'Tripped', reasons: trippedReasons }

  if (!mergeCoverageComplete) {
    return {
      _tag: 'Unavailable',
      reasons: ['Merge coverage is incomplete; fleet rate thresholds cannot be evaluated.'],
    }
  }

  const elevatedReasons: string[] = []
  if (counts.revertCount === 1 && (rate === null || rate > REVERT_RATE_TRIP_PER_THOUSAND)) {
    elevatedReasons.push(`Single revert exceeded baseline rate (${rate === null
      ? '0 merges in window'
      : `${rate} per 1,000 merges`}).`)
  }
  else if (counts.revertCount >= REVERT_COUNT_TRIP_MINIMUM && rate !== null && rate > REVERT_RATE_ELEVATED_PER_THOUSAND) {
    elevatedReasons.push(`Revert rate approached threshold (${rate} per 1,000 merges across ${counts.revertCount} reverts).`)
  }
  if (
    counts.mergedCount >= HUMAN_COMMIT_ESCAPE_MINIMUM_MERGES
    && humanCommitEscapeRate !== null
    && humanCommitEscapeRate >= HUMAN_COMMIT_ESCAPE_ELEVATED_SHARE
  ) {
    elevatedReasons.push(`Human-commit follow-ups reached ${Math.round(humanCommitEscapeRate * 100)}% of ${counts.mergedCount} merges.`)
  }
  const fixForwardCount = counts.fixForwardCount ?? 0
  const totalEscapes = counts.revertCount + fixForwardCount
  const escapeRate = revertRatePerThousand(totalEscapes, counts.mergedCount)
  if (
    fixForwardCount > 0
    && totalEscapes >= ESCAPE_COUNT_ELEVATED_MINIMUM
    && escapeRate !== null
    && escapeRate > ESCAPE_RATE_ELEVATED_PER_THOUSAND
  ) {
    elevatedReasons.push(`Combined revert and fix-forward escape rate reached ${escapeRate} per 1,000 merges across ${totalEscapes} escapes.`)
  }
  if (elevatedReasons.length > 0)
    return { _tag: 'Elevated', reasons: elevatedReasons }

  if (counts.mergedCount <= 0) {
    return {
      _tag: 'Unavailable',
      reasons: ['No merged pull requests recorded in this window.'],
    }
  }

  return { _tag: 'Ok', reasons: [] }
}

/** Builds one window's outcome health summary from raw counts. */
export function summarizeOutcomeWindow(input: {
  since: string
  until: string
  counts: OutcomeWindowCounts
}): OutcomeWindowHealth {
  const { counts } = input
  const fixForwardCount = counts.fixForwardCount ?? 0
  const humanCommitEscapeRate = counts.mergedCount > 0
    ? round2(counts.humanCommitCount / counts.mergedCount)
    : null
  return {
    since: input.since,
    until: input.until,
    ...counts,
    fixForwardCount,
    revertRatePerThousand: revertRatePerThousand(counts.revertCount, counts.mergedCount),
    fixForwardRatePerThousand: revertRatePerThousand(fixForwardCount, counts.mergedCount),
    humanCommitEscapeRate,
    circuitBreaker: evaluateOutcomeCircuitBreaker(counts),
  }
}

/** Combines 7-day and 30-day outcome health into one outer-loop circuit breaker reading. */
export function summarizeOutcomeHealth(
  windows: {
    last7Days: OutcomeWindowHealth
    last30Days: OutcomeWindowHealth
  },
  options?: {
    pulldTelemetryStatus?: PulldTelemetryStatus
    reason?: string
  },
): OutcomeHealthSummary {
  const labeled = [
    { label: '7d', breaker: windows.last7Days.circuitBreaker },
    { label: '30d', breaker: windows.last30Days.circuitBreaker },
  ]
  const tripped = labeled
    .filter(entry => entry.breaker._tag === 'Tripped')
    .flatMap(entry => entry.breaker.reasons.map(reason => `${entry.label}: ${reason}`))
  if (tripped.length > 0) {
    return {
      circuitBreaker: { _tag: 'Tripped', reasons: tripped },
      ...windows,
    }
  }
  const elevated = labeled
    .filter(entry => entry.breaker._tag === 'Elevated')
    .flatMap(entry => entry.breaker.reasons.map(reason => `${entry.label}: ${reason}`))
  if (elevated.length > 0) {
    return {
      circuitBreaker: { _tag: 'Elevated', reasons: elevated },
      ...windows,
    }
  }
  const unavailable = labeled
    .filter(entry => entry.breaker._tag === 'Unavailable')
    .flatMap(entry => entry.breaker.reasons.map(reason => `${entry.label}: ${reason}`))
  if (windows.last30Days.circuitBreaker._tag === 'Unavailable' || unavailable.length === labeled.length) {
    return {
      circuitBreaker: { _tag: 'Unavailable', reasons: unavailable },
      ...windows,
    }
  }
  if (options?.pulldTelemetryStatus === 'complete') {
    return {
      circuitBreaker: { _tag: 'Ok', reasons: [] },
      ...windows,
    }
  }
  const detail = options?.reason === undefined || options.reason.trim() === ''
    ? ''
    : ` (${redactSecrets(options.reason).trim().slice(0, sampleReasonLength)})`
  const reason = options?.pulldTelemetryStatus === 'incomplete'
    ? `Pulld telemetry is incomplete${detail}; Ok cannot be asserted.`
    : `Local journal holds historical review records only; Pulld telemetry is unavailable${detail} so Ok cannot be asserted.`
  return {
    circuitBreaker: {
      _tag: 'Unavailable',
      reasons: [reason],
    },
    ...windows,
  }
}

/** Aggregates `auto_merge_hold` buckets by cause and by `(cause, repository)`. */
export function aggregateAutoMergeHolds(
  rows: readonly AutoMergeHoldGroupRow[],
  options?: { causeLimit?: number, pairLimit?: number },
): AutoMergeHoldSummary {
  const causeLimit = options?.causeLimit ?? autoMergeHoldCauseLimit
  const pairLimit = options?.pairLimit ?? autoMergeHoldPairLimit
  const byPair = new Map<string, AutoMergeHoldGroupRow>()
  for (const row of rows) {
    const cause = redactSecrets(row.cause).trim().slice(0, autoMergeCauseLength) || 'Unknown'
    const repository = row.repository.trim() || 'unknown'
    const key = `${cause}\0${repository}`
    const existing = byPair.get(key)
    if (existing === undefined) {
      byPair.set(key, {
        cause,
        repository,
        count: row.count,
        pullRequests: row.pullRequests,
        heldOnlyByLabel: row.heldOnlyByLabel,
        newestOccurredAt: row.newestOccurredAt,
      })
    }
    else {
      existing.count += row.count
      existing.pullRequests += row.pullRequests
      existing.heldOnlyByLabel += row.heldOnlyByLabel
      if (row.newestOccurredAt > existing.newestOccurredAt)
        existing.newestOccurredAt = row.newestOccurredAt
    }
  }

  const pairs = [
    ...byPair.values(),
  ].sort(
    (left, right) =>
      right.count - left.count
      || right.newestOccurredAt.localeCompare(left.newestOccurredAt)
      || left.cause.localeCompare(right.cause)
      || left.repository.localeCompare(right.repository),
  )

  const byCauseMap = new Map<string, { cause: string, count: number, pullRequests: number, heldOnlyByLabel: number, repositories: Set<string> }>()
  for (const pair of pairs) {
    const existing = byCauseMap.get(pair.cause)
    if (existing === undefined) {
      byCauseMap.set(pair.cause, {
        cause: pair.cause,
        count: pair.count,
        pullRequests: pair.pullRequests,
        heldOnlyByLabel: pair.heldOnlyByLabel,
        repositories: new Set([pair.repository]),
      })
    }
    else {
      existing.count += pair.count
      existing.pullRequests += pair.pullRequests
      existing.heldOnlyByLabel += pair.heldOnlyByLabel
      existing.repositories.add(pair.repository)
    }
  }

  const causes: AutoMergeHoldByCause[] = [
    ...byCauseMap.values(),
  ]
    .map(entry => ({
      cause: entry.cause,
      count: entry.count,
      pullRequests: entry.pullRequests,
      heldOnlyByLabel: entry.heldOnlyByLabel,
      repositories: [...entry.repositories].sort(),
    }))
    .sort((left, right) => right.count - left.count || left.cause.localeCompare(right.cause))

  return {
    totalHolds: pairs.reduce((sum, pair) => sum + pair.count, 0),
    byCause: causes.slice(0, causeLimit),
    byCauseAndRepository: pairs.slice(0, pairLimit),
    omittedCauses: Math.max(0, causes.length - causeLimit),
    omittedPairs: Math.max(0, pairs.length - pairLimit),
  }
}

/** Linear-interpolated percentile (R-7), matching the mathematical median at `p = 50`. */
export function percentile(values: readonly number[], p: number): number | null {
  const finite = values.filter(value => Number.isFinite(value))
  if (finite.length === 0)
    return null
  const sorted = finite.sort((left, right) => left - right)
  const clamped = Math.min(100, Math.max(0, p))
  const index = (clamped / 100) * (sorted.length - 1)
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  const weight = index - lower
  const interpolated = sorted[lower]! + (sorted[upper]! - sorted[lower]!) * weight
  return round2(interpolated)
}

function elapsedHours(from: string | null, to: string): number | null {
  if (from === null)
    return null
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (!Number.isFinite(start) || !Number.isFinite(end))
    return null
  return Math.max(0, end - start) / hourMilliseconds
}

/** Computes review-round and cycle-time funnel percentiles for merged pull requests. */
export function computeDxFunnel(records: readonly MergedPullRequestFunnelRecord[]): DxFunnelMetrics {
  const reviewRounds = records.flatMap(record => record.reviewRounds === null
    ? []
    : [record.reviewRounds])
  const openToMergeHours = records.flatMap((record) => {
    const hours = elapsedHours(record.openedAt, record.mergedAt)
    return hours === null
      ? []
      : [hours]
  })
  const firstReviewToMergeHours = records.flatMap((record) => {
    const hours = elapsedHours(record.firstReviewStartedAt, record.mergedAt)
    return hours === null
      ? []
      : [hours]
  })
  return {
    mergedPullRequests: records.length,
    reviewedPullRequests: records.filter(record => record.reviewRounds !== null && record.reviewRounds > 0).length,
    reviewRoundsP50: percentile(reviewRounds, 50),
    reviewRoundsP95: percentile(reviewRounds, 95),
    medianHoursOpenToMerge: percentile(openToMergeHours, 50),
    medianHoursFirstReviewToMerge: percentile(firstReviewToMergeHours, 50),
  }
}

function controllerRequests(report: string | null): string[] {
  return (report ?? '').split('\n').flatMap((line) => {
    const request = controllerRequestForms.map(form => form.exec(line)?.[1]).find(match => match !== undefined)
    return request === undefined
      ? []
      : [
          redactSecrets(request.replaceAll('**', '').trim()).slice(0, requestLength),
        ]
  })
}

/**
 * Counts what each Routine yielded, one row per name and mode, stalled Routines first.
 *
 * A Routine run that completes with no Candidate is no Workflow failure, so
 * the failure groups never show a Routine that stopped proposing. From
 * September to November 2026 every daily check-in completed AMBER with no
 * Candidate, and asked the Controller for issue bodies in report prose nobody
 * read. This row makes that pattern a failure the retro can see.
 */
function routineYieldRows(runs: readonly RoutineYieldRun[]) {
  return [
    ...Map.groupBy(runs, run => `${run.name} ${run.mode}`).values(),
  ]
    .flatMap((group) => {
      const [first] = group
      if (first === undefined)
        return []
      const count = (matches: (run: RoutineYieldRun) => boolean) => group.filter(matches).length
      const green = count(run => run.verdict?.severity === 'GREEN')
      const amber = count(run => run.verdict?.severity === 'AMBER')
      const red = count(run => run.verdict?.severity === 'RED')
      const candidates = group.reduce((sum, run) => sum + run.candidates, 0)
      const requests = group.map(run => controllerRequests(run.report))
      return [
        {
          name: first.name,
          mode: first.mode,
          stalled: first.mode === 'propose' && amber + red >= stalledRunThreshold && candidates === 0,
          row: [
            first.name,
            first.mode,
            new Set(group.map(run => run.repository)).size,
            group.length,
            count(run => run.state === 'Completed'),
            green,
            amber,
            red,
            count(run => run.verdict === null),
            count(run => run.verdict?.coverage === 'incomplete'),
            candidates,
            group.reduce((sum, run) => sum + run.issuesRequested, 0),
            requests.filter(lines => lines.length > 0).length,
          ] as const,
          requests: [
            ...new Set(requests.flat()),
          ].slice(0, requestSampleLimit),
        },
      ]
    })
    .sort((left, right) => Number(right.stalled) - Number(left.stalled) || left.name.localeCompare(right.name) || left.mode.localeCompare(right.mode))
    .map(entry => [...entry.row, entry.stalled, entry.requests] as const)
}

function mergeOutcomeWindowCounts(local: OutcomeWindowCounts, live: OutcomeWindowCounts): OutcomeWindowCounts {
  return {
    mergedCount: Math.max(local.mergedCount, live.mergedCount),
    revertCount: Math.max(local.revertCount, live.revertCount),
    revertedAutoMergedCount: Math.max(local.revertedAutoMergedCount, live.revertedAutoMergedCount),
    humanCommitCount: Math.max(local.humanCommitCount, live.humanCommitCount),
    closedUnmergedCount: Math.max(local.closedUnmergedCount, live.closedUnmergedCount),
    fixForwardCount: Math.max(local.fixForwardCount ?? 0, live.fixForwardCount ?? 0),
  }
}

function combineWindowCircuitBreakers(breakers: readonly OutcomeCircuitBreaker[]): OutcomeCircuitBreaker {
  const tripped = [
    ...new Set(breakers.filter(breaker => breaker._tag === 'Tripped').flatMap(breaker => breaker.reasons)),
  ]
  if (tripped.length > 0)
    return { _tag: 'Tripped', reasons: tripped }
  const elevated = [
    ...new Set(breakers.filter(breaker => breaker._tag === 'Elevated').flatMap(breaker => breaker.reasons)),
  ]
  if (elevated.length > 0)
    return { _tag: 'Elevated', reasons: elevated }
  if (breakers.some(breaker => breaker._tag === 'Ok'))
    return { _tag: 'Ok', reasons: [] }
  const unavailable = [
    ...new Set(breakers.filter(breaker => breaker._tag === 'Unavailable').flatMap(breaker => breaker.reasons)),
  ]
  return { _tag: 'Unavailable', reasons: unavailable }
}

function summarizeCombinedOutcomeWindow(input: {
  since: string
  until: string
  local: OutcomeWindowCounts
  live?: OutcomeWindowCounts
  liveMergeCoverageComplete?: boolean
}): OutcomeWindowHealth {
  if (input.live === undefined)
    return summarizeOutcomeWindow({ since: input.since, until: input.until, counts: input.local })
  const mergedCounts = mergeOutcomeWindowCounts(input.local, input.live)
  const merged = summarizeOutcomeWindow({
    since: input.since,
    until: input.until,
    counts: mergedCounts,
  })
  const liveMergeCoverageComplete = input.liveMergeCoverageComplete ?? true
  const localBreaker = evaluateOutcomeCircuitBreaker(input.local)
  const liveBreaker = evaluateOutcomeCircuitBreaker(input.live, { mergeCoverageComplete: liveMergeCoverageComplete })
  const mergedBreaker = evaluateOutcomeCircuitBreaker(mergedCounts, { mergeCoverageComplete: liveMergeCoverageComplete })
  return {
    ...merged,
    // Evaluate local and live populations independently so higher live merge volume never
    // dilutes a known local warning, and gate fleet rate thresholds on complete merge coverage.
    circuitBreaker: combineWindowCircuitBreakers([
      mergedBreaker,
      localBreaker,
      liveBreaker,
    ]),
  }
}

/** Durable controller evidence. Never export credentials, prompts, or raw transcripts. */
export function collectAgentRetroEvidence(
  store: AgentRetroEvidenceSource,
  now: Date,
  pulldTelemetry?: PulldOutcomeTelemetry,
) {
  const until = now.toISOString()
  const since = new Date(now.getTime() - weekMilliseconds).toISOString()
  const since30Days = new Date(now.getTime() - monthMilliseconds).toISOString()
  // A busy week holds over a thousand failures; groups count all of them within one prompt.
  const groups = store.groupWorkflowFailures({ since })
  const sample = store.listWorkflowEvents({ since, failures: true, limit: failureSampleLimit })
  const summary = store.summarizeWorkflowEvents({ since })
  const incidents = store.listIncidents()
  const routineYield = routineYieldRows(store.listRoutineYieldRuns({ since }))

  const rawPulldStatus: PulldTelemetryStatus = pulldTelemetry?.status ?? 'unavailable'
  const hasLiveTelemetry = pulldTelemetry !== undefined && rawPulldStatus !== 'unavailable'
  const liveMergeCoverageComplete = rawPulldStatus === 'complete'
    || pulldTelemetry?.signalCoverage?.mergeCoverage === 'complete'
  const humanCommitsComplete = rawPulldStatus === 'complete'
    && (pulldTelemetry?.signalCoverage?.humanCommits ?? 'complete') === 'complete'
  const reviewHistoryComplete = rawPulldStatus === 'complete'
    && (pulldTelemetry?.signalCoverage?.reviewHistory ?? 'complete') === 'complete'
  const effectivePulldStatus: PulldTelemetryStatus = rawPulldStatus === 'complete' && (!humanCommitsComplete || !reviewHistoryComplete)
    ? 'incomplete'
    : rawPulldStatus
  const outcomeHealthStatus: PulldTelemetryStatus = rawPulldStatus === 'complete' && !humanCommitsComplete
    ? 'incomplete'
    : rawPulldStatus

  const store7d = store.readOutcomeWindowCounts({ since, until })
  const store30d = store.readOutcomeWindowCounts({ since: since30Days, until })
  const outcome7d = summarizeCombinedOutcomeWindow({
    since,
    until,
    local: store7d,
    ...(hasLiveTelemetry
      ? { live: pulldTelemetry.last7Days, liveMergeCoverageComplete }
      : {}),
  })
  const outcome30d = summarizeCombinedOutcomeWindow({
    since: since30Days,
    until,
    local: store30d,
    ...(hasLiveTelemetry
      ? { live: pulldTelemetry.last30Days, liveMergeCoverageComplete }
      : {}),
  })
  const outcomeHealth = summarizeOutcomeHealth(
    {
      last7Days: outcome7d,
      last30Days: outcome30d,
    },
    {
      pulldTelemetryStatus: outcomeHealthStatus,
      ...(pulldTelemetry?.reason === undefined
        ? {}
        : { reason: pulldTelemetry.reason }),
    },
  )

  const storeHoldRows = store.listAutoMergeHoldGroups({ since, until })
  const holdRows = hasLiveTelemetry && pulldTelemetry.holdGroups !== undefined
    ? [
        ...storeHoldRows,
        ...pulldTelemetry.holdGroups,
      ]
    : storeHoldRows
  const autoMergeHoldBlockers = aggregateAutoMergeHolds(holdRows.slice(0, autoMergeHoldLimit))

  const storeFunnelRows = store.listMergedPullRequestFunnel({ since: since30Days, until })
  const funnelRows = hasLiveTelemetry && (effectivePulldStatus === 'complete' || pulldTelemetry.funnelRecords.length > 0)
    ? pulldTelemetry.funnelRecords
    : storeFunnelRows
  const boundedFunnelRows = funnelRows.slice(0, dxFunnelLimit)
  const dxFunnel = {
    last7Days: computeDxFunnel(boundedFunnelRows.filter(record => record.mergedAt >= since)),
    last30Days: computeDxFunnel(boundedFunnelRows),
  }

  return {
    observedAt: until,
    since,
    coverage: {
      events: groups.length > failureGroupLimit
        ? 'incomplete' as const
        : 'complete' as const,
      windowEvents: summary.reduce((sum, row) => sum + row.count, 0),
      failureEvents: groups.reduce((sum, group) => sum + group.count, 0),
      failureGroups: groups.length,
      omittedFailureGroups: Math.max(0, groups.length - failureGroupLimit),
      sampledFailureEvents: sample.length,
      incidents: incidents.length > incidentLimit
        ? 'incomplete' as const
        : 'complete' as const,
      omittedIncidents: Math.max(0, incidents.length - incidentLimit),
      outcomeHealth: humanCommitsComplete
        ? 'complete' as const
        : 'incomplete' as const,
      autoMergeHolds: effectivePulldStatus === 'complete' && pulldTelemetry?.holdGroups !== undefined && holdRows.length <= autoMergeHoldLimit
        ? 'complete' as const
        : 'incomplete' as const,
      dxFunnel: reviewHistoryComplete && funnelRows.length <= dxFunnelLimit
        ? 'complete' as const
        : 'incomplete' as const,
      pulldTelemetry: effectivePulldStatus,
      ...(pulldTelemetry?.reason === undefined || pulldTelemetry.reason.trim() === ''
        ? {}
        : {
            pulldTelemetryReason: redactSecrets(pulldTelemetry.reason).trim().slice(0, sampleReasonLength),
          }),
      transcripts: 'unavailable' as const,
      resolvedIncidents: 'unavailable' as const,
      systemLogs: 'unavailable' as const,
    },
    summary,
    failureGroups: {
      columns: groupColumns,
      exampleColumns,
      rows: groups.slice(0, failureGroupLimit).map((group, index) => [
        group.stream,
        group.event,
        group.to,
        group.reason === null
          ? null
          : redactSecrets(group.reason),
        group.count,
        group.retried,
        (index < detailedGroupLimit
          ? group.examples
          : group.examples.slice(0, 1))
          .map(example => [
            example.id,
            example.entityId,
            example.repository,
            example.itemNumber,
            example.occurredAt,
          ] as const),
      ] as const),
    },
    routineYield: {
      columns: yieldColumns,
      rows: routineYield,
    },
    outcomeHealth,
    autoMergeHoldBlockers,
    dxFunnel,
    failureSample: sample.map(event => ({
      ...event,
      reason: event.reason === null
        ? null
        : redactSecrets(event.reason).slice(0, sampleReasonLength),
    })),
    incidents: incidents.slice(0, incidentLimit).map(incident => ({
      ...incident,
      message: redactSecrets(incident.message).slice(0, 1600),
    })),
  }
}
