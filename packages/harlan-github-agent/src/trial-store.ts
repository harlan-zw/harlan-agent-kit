import type { DatabaseSync } from 'node:sqlite'
import type { RoutineName } from './routines/index.ts'
import type { RoutineRunState } from './types.ts'

/** One window of time, start inclusive and end exclusive, as ISO instants. */
export interface TrialRange {
  from: string
  to: string
}

/** One Routine run, as a trial counts it. */
export interface TrialRoutineRun {
  repository: string
  scheduledFor: string
  state: RoutineRunState['_tag']
  evidence: string | null
  /** Input tokens of the run's Agent turn, or null when it recorded none. */
  inputTokens: number | null
}

/** One Discussion route reading for one issue state. */
export interface TrialIssueRoute {
  repository: string
  issueNumber: number
  route: string
  confidence: number
  needsCodebaseReview: number
  skipsTriage: boolean
  occurredAt: string
}

/** One `agent-retro` Candidate, and what it became. */
export interface TrialRetroCandidate {
  repository: string
  createdAt: string
  /** The issue the controller filed for it, or null while none is published. */
  issueNumber: number | null
  /** When the pull request that resolved it merged, or null while none has. */
  mergedAt: string | null
}

export interface TrialStore {
  /** Every run of one Routine whose cron instant falls in the range. */
  listTrialRoutineRuns: (input: { routineName: RoutineName, range: TrialRange }) => TrialRoutineRun[]
  /** Every Discussion route reading in the range. `unreadable` counts readings whose JSON did not parse. */
  listTrialIssueRoutes: (input: { event: 'discussion_shadow' | 'discussion_live', range: TrialRange }) => { readings: TrialIssueRoute[], unreadable: number }
  /** When one kind of workflow event was first recorded, or null when it never was. */
  firstTrialEventAt: (input: { stream: 'issue_triage_status', event: string }) => string | null
  /** `agent-retro` Candidates recorded in the range. */
  listTrialRetroCandidates: (range: TrialRange) => TrialRetroCandidate[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string | null): unknown {
  if (text === null)
    return null
  try {
    return JSON.parse(text)
  }
  catch {
    // A reading truncated in storage is counted as unreadable by its caller.
    return null
  }
}

interface RoutineRunRow {
  repository: string
  scheduled_for: string
  state_tag: RoutineRunState['_tag']
  evidence: string | null
  input_tokens: number | null
}

interface IssueRouteRow {
  repository: string
  item_number: number
  route: string
  reason: string | null
  occurred_at: string
}

interface RetroCandidateRow {
  repository: string
  created_at: string
  issue_number: number | null
  merged_at: string | null
}

export function createTrialStore(database: DatabaseSync): TrialStore {
  const routineRuns = database.prepare(`
    SELECT routines.repository, routine_runs.scheduled_for, routine_runs.state_tag, routine_runs.evidence,
      CASE WHEN json_extract(routine_runs.usage, '$._tag') = 'Available'
        THEN json_extract(routine_runs.usage, '$.input') END AS input_tokens
    FROM routine_runs
    JOIN routines ON routines.id = routine_runs.routine_id
    WHERE routines.name = ? AND routine_runs.scheduled_for >= ? AND routine_runs.scheduled_for < ?
    ORDER BY routine_runs.scheduled_for, routines.repository
  `)
  const issueRoutes = database.prepare(`
    SELECT repository, item_number, to_state AS route, reason, occurred_at
    FROM workflow_events
    WHERE stream = 'issue_triage_status' AND event = ? AND occurred_at >= ? AND occurred_at < ?
      AND repository IS NOT NULL AND item_number IS NOT NULL
    ORDER BY occurred_at, id
  `)
  const firstEvent = database.prepare(`
    SELECT min(occurred_at) AS at FROM workflow_events WHERE stream = ? AND event = ?
  `)
  const retroCandidates = database.prepare(`
    SELECT routines.repository, candidates.created_at, commands.github_issue_number AS issue_number,
      CASE WHEN candidates.result_tag = 'Merged' THEN json_extract(revisions.payload, '$.mergedAt') END AS merged_at
    FROM candidates
    JOIN routines ON routines.id = candidates.routine_id
    LEFT JOIN candidate_issue_commands AS commands ON commands.candidate_id = candidates.id AND commands.state_tag = 'Published'
    LEFT JOIN repositories ON repositories.github = commands.repository
    LEFT JOIN subjects ON subjects.repository_id = repositories.id
      AND subjects.kind = 'pull_request' AND subjects.github_number = candidates.pull_request
    LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE routines.name = 'agent-retro' AND candidates.created_at >= ? AND candidates.created_at < ?
    ORDER BY candidates.created_at, candidates.id
  `)

  return {
    listTrialRoutineRuns: ({ routineName, range }) => (routineRuns.all(routineName, range.from, range.to) as unknown as RoutineRunRow[])
      .map(row => ({
        repository: row.repository,
        scheduledFor: row.scheduled_for,
        state: row.state_tag,
        evidence: row.evidence,
        inputTokens: typeof row.input_tokens === 'number'
          ? row.input_tokens
          : null,
      })),
    listTrialIssueRoutes: ({ event, range }) => {
      const readings: TrialIssueRoute[] = []
      let unreadable = 0
      for (const row of issueRoutes.all(event, range.from, range.to) as unknown as IssueRouteRow[]) {
        const reason = parseJson(row.reason)
        if (!isRecord(reason) || typeof reason.confidence !== 'number' || typeof reason.needsCodebaseReview !== 'number' || typeof reason.skipsTriage !== 'boolean') {
          unreadable += 1
          continue
        }
        readings.push({
          repository: row.repository,
          issueNumber: row.item_number,
          route: row.route,
          confidence: reason.confidence,
          needsCodebaseReview: reason.needsCodebaseReview,
          skipsTriage: reason.skipsTriage,
          occurredAt: row.occurred_at,
        })
      }
      return { readings, unreadable }
    },
    firstTrialEventAt: ({ stream, event }) => (firstEvent.get(stream, event) as { at: string | null } | undefined)?.at ?? null,
    listTrialRetroCandidates: range => (retroCandidates.all(range.from, range.to) as unknown as RetroCandidateRow[])
      .map(row => ({
        repository: row.repository,
        createdAt: row.created_at,
        issueNumber: row.issue_number,
        mergedAt: row.merged_at,
      })),
  }
}
