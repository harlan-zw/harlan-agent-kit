import type { DatabaseSync } from 'node:sqlite'

/** Raw outcome counts for one retro window, read from durable pull request and signal records. */
export interface OutcomeWindowCounts {
  mergedCount: number
  revertCount: number
  revertedAutoMergedCount: number
  humanCommitCount: number
  closedUnmergedCount: number
  fixForwardCount?: number
}

/** One aggregated `(cause, repository)` bucket of `auto_merge_hold` workflow events. */
export interface AutoMergeHoldGroupRow {
  cause: string
  repository: string
  count: number
  pullRequests: number
  heldOnlyByLabel: number
  newestOccurredAt: string
}

/** One merged pull request's review-round and cycle-time timestamps for DX funnel metrics. */
export interface MergedPullRequestFunnelRecord {
  openedAt: string | null
  mergedAt: string
  /** Number of review rounds when measured, or null when review history was not collected. */
  reviewRounds: number | null
  firstReviewStartedAt: string | null
}

export interface AgentRetroStore {
  /** Counts merged pull requests and implicit outcome signals in `[since, until)`. */
  readOutcomeWindowCounts: (range: { since: string, until: string }) => OutcomeWindowCounts
  /** Aggregates `auto_merge_hold` workflow events by cause and repository in `[since, until)`. */
  listAutoMergeHoldGroups: (range: { since: string, until: string }) => AutoMergeHoldGroupRow[]
  /** Reads bounded review-round and cycle-time records for pull requests merged in `[since, until)`. */
  listMergedPullRequestFunnel: (range: { since: string, until: string }) => MergedPullRequestFunnelRecord[]
}

const autoMergeHoldQueryLimit = 101
const dxFunnelQueryLimit = 501

interface OutcomeMergedRow {
  merged_count: number
}

interface OutcomeSignalsRow {
  revert_count: number
  reverted_auto_merged_count: number
  human_commit_count: number
  closed_unmerged_count: number
}

interface AutoMergeHoldSqlRow {
  cause: string
  repository: string
  count: number
  pull_requests: number
  held_only_by_label: number
  newest_occurred_at: string
}

interface MergedPullRequestFunnelSqlRow {
  opened_at: string | null
  merged_at: string
  review_rounds: number
  first_review_started_at: string | null
}

export function createAgentRetroStore(database: DatabaseSync): AgentRetroStore {
  const mergedPullRequests = database.prepare(`
    SELECT COUNT(*) AS merged_count
    FROM subjects
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE subjects.kind = 'pull_request'
      AND json_extract(revisions.payload, '$.mergedAt') >= ?
      AND json_extract(revisions.payload, '$.mergedAt') < ?
  `)

  const outcomeSignals = database.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN implicit_signals.kind = 'Reverted' THEN 1 ELSE 0 END), 0) AS revert_count,
      COALESCE(SUM(CASE WHEN implicit_signals.kind = 'Reverted' AND json_extract(revisions.payload, '$.autoMerge') = 1 THEN 1 ELSE 0 END), 0) AS reverted_auto_merged_count,
      COALESCE(SUM(CASE WHEN implicit_signals.kind = 'HumanCommit' THEN 1 ELSE 0 END), 0) AS human_commit_count,
      COALESCE(SUM(CASE WHEN implicit_signals.kind = 'ClosedUnmerged' THEN 1 ELSE 0 END), 0) AS closed_unmerged_count
    FROM implicit_signals
    LEFT JOIN subjects ON subjects.id = implicit_signals.subject_id
    LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE implicit_signals.occurred_at >= ?
      AND implicit_signals.occurred_at < ?
  `)

  const autoMergeHoldGroups = database.prepare(`
    SELECT
      to_state AS cause,
      COALESCE(repository, 'unknown') AS repository,
      COUNT(*) AS count,
      COUNT(DISTINCT item_number) AS pull_requests,
      COALESCE(SUM(CASE WHEN reason IS NOT NULL AND json_valid(reason) AND json_extract(reason, '$.heldOnlyByLabel') = 1 THEN 1 ELSE 0 END), 0) AS held_only_by_label,
      MAX(occurred_at) AS newest_occurred_at
    FROM workflow_events
    WHERE event = 'auto_merge_hold'
      AND occurred_at >= ?
      AND occurred_at < ?
    GROUP BY to_state, COALESCE(repository, 'unknown')
    ORDER BY count DESC, newest_occurred_at DESC, cause, repository
    LIMIT ${autoMergeHoldQueryLimit}
  `)

  // Each gate-refresh restatement points at the original run via supersedes_review_run_id,
  // so counting rows with supersedes_review_run_id IS NULL counts actual review rounds once.
  const mergedFunnel = database.prepare(`
    SELECT
      json_extract(revisions.payload, '$.createdAt') AS opened_at,
      json_extract(revisions.payload, '$.mergedAt') AS merged_at,
      COUNT(review_runs.id) AS review_rounds,
      MIN(review_runs.started_at) AS first_review_started_at
    FROM subjects
    JOIN revisions ON revisions.id = subjects.current_revision_id
    LEFT JOIN review_runs
      ON review_runs.subject_id = subjects.id
      AND review_runs.kind = 'adversarial_review'
      AND review_runs.supersedes_review_run_id IS NULL
    WHERE subjects.kind = 'pull_request'
      AND json_extract(revisions.payload, '$.mergedAt') >= ?
      AND json_extract(revisions.payload, '$.mergedAt') < ?
    GROUP BY subjects.id
    ORDER BY merged_at DESC, subjects.id DESC
    LIMIT ${dxFunnelQueryLimit}
  `)

  return {
    readOutcomeWindowCounts: ({ since, until }) => {
      const merged = mergedPullRequests.get(since, until) as OutcomeMergedRow | undefined
      const signals = outcomeSignals.get(since, until) as OutcomeSignalsRow | undefined
      return {
        mergedCount: merged?.merged_count ?? 0,
        revertCount: signals?.revert_count ?? 0,
        revertedAutoMergedCount: signals?.reverted_auto_merged_count ?? 0,
        humanCommitCount: signals?.human_commit_count ?? 0,
        closedUnmergedCount: signals?.closed_unmerged_count ?? 0,
      }
    },
    listAutoMergeHoldGroups: ({ since, until }) =>
      (autoMergeHoldGroups.all(since, until) as unknown as AutoMergeHoldSqlRow[]).map(row => ({
        cause: row.cause,
        repository: row.repository,
        count: row.count,
        pullRequests: row.pull_requests,
        heldOnlyByLabel: row.held_only_by_label,
        newestOccurredAt: row.newest_occurred_at,
      })),
    listMergedPullRequestFunnel: ({ since, until }) =>
      (mergedFunnel.all(since, until) as unknown as MergedPullRequestFunnelSqlRow[]).map(row => ({
        openedAt: typeof row.opened_at === 'string'
          ? row.opened_at
          : null,
        mergedAt: row.merged_at,
        reviewRounds: row.review_rounds,
        firstReviewStartedAt: typeof row.first_review_started_at === 'string'
          ? row.first_review_started_at
          : null,
      })),
  }
}
