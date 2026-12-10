import type { AgentProviderName, AgentTokenUsage } from './agent-provider.ts'
import type { AgentRetroStore } from './agent-retro-store.ts'
import type { AgentTurnStore } from './agent-turn-store.ts'
import type { BatchStore } from './batch-store.ts'
import type { TransientKind } from './failure.ts'
import type { AgentHost, AgentSlotSetting } from './host-capacity.ts'
import type { IncidentResolutionError, IncidentResolutionReceipt, IncidentResolutionRequest } from './incident-resolution.ts'
import type { IssueTriageState } from './issue-triage.ts'
import type { ReservationObservation } from './merge-reservation-observation.ts'
import type { PackageReleaseStore } from './package-release-store.ts'
import type { PaybackStore } from './payback-store.ts'
import type { PrivateDetails } from './public-text.ts'
import type { PullRequestWatchState } from './pull-request-watch.ts'
import type { Result } from './result.ts'
import type { RoutineYieldStore } from './routine-yield-store.ts'
import type { StatsFact, StatsRange, StatsSnapshot, StatsTaskKind } from './stats.ts'
import type { TakeOwnershipStore } from './take-ownership-store.ts'
import type { TimelineStore } from './timeline-store.ts'
import type { TrialStore } from './trial-store.ts'
import type { TrustedContributor } from './trusted-contributors.ts'
import type {
  AdversarialReviewTask,
  AgentFeedback,
  AgentProfile,
  AgentProgress,
  AgentRole,
  AgentSelection,
  AgentTask,
  BaselineRepairTask,
  Candidate,
  CandidateIssueCommand,
  CandidateIssueState,
  CandidateResult,
  ClaimedBaselineRepairTask,
  ClaimedCandidateIssueCommand,
  ClaimedConflictResolutionTask,
  ClaimedIssueWorkTask,
  ClaimedPublicationCommand,
  ClaimedReviewFixTask,
  ClaimedRoutineReportCommand,
  ClaimedRoutineRun,
  CodexReasoningEffort,
  ConflictResolutionTask,
  DashboardAgent,
  DashboardSnapshot,
  DashboardTask,
  GitHubIssueItem,
  GitHubItem,
  GitHubPullRequestItem,
  Incident,
  IncidentKind,
  IncidentRecovery,
  IncidentScope,
  IssueApprovalResult,
  IssueTriageTask,
  IssueWorkTask,
  ItemDismissalResult,
  ItemSummary,
  OpenAgentPullRequest,
  PinnedAgentSelection,
  PreparedPublication,
  ProviderCircuit,
  ProviderFailureClass,
  ProviderStartReservation,
  PullRequestApprovalKind,
  PullRequestApprovalResult,
  PullRequestApprovalState,
  PullRequestDiagram,
  QueueEntry,
  QueueState,
  RepairRound,
  ReportedCandidate,
  RepositoryMapping,
  RepositoryStatus,
  RestartOperation,
  RestartRequest,
  RestartRequestSource,
  ReviewDesiredOutcome,
  ReviewFinding,
  ReviewFixTask,
  ReviewGates,
  ReviewOutcome,
  ReviewPublication,
  ReviewPublicationResult,
  ReviewResolution,
  ReviewRun,
  RoleReasoningEfforts,
  Routine,
  RoutineIssueSource,
  RoutineReportCommand,
  RoutineReportCommandState,
  RoutineRun,
  RoutineRunState,
  RoutineSpecEntry,
  SelectionMode,
  ServiceUpdateStatus,
  StoredAgentControl,
  StoredReviewForHead,
  TaskState,
  TriageSkip,
  WorkflowEvent,
  WorkflowEventStream,
  WorkflowEventSummary,
  WorkflowFailureGroup,
} from './types.ts'
import type { AgentWorktreeLease } from './worktree.ts'
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { redactSecrets, truncateOutput } from './agent-activity.ts'
import { AGENT_MODELS, AGENT_PROVIDER_NAMES, CODEX_AGENT_PROFILE, parseAgentSelection, providerAgentSelection, REASONING_EFFORTS, resolveAgentProfile, resolveAgentSelection } from './agent-profile.ts'
import { RESULT_PHASE_RANK } from './agent-progress.ts'
import { createAgentRetroStore } from './agent-retro-store.ts'
import { createAgentTurnStore } from './agent-turn-store.ts'
import { createBatchStore } from './batch-store.ts'
import { conflictByHandStep, conflictStopReason } from './conflict-stop.ts'
import { canRecoverFailure, classifyFailure, MAXIMUM_RECOVERY_ATTEMPTS, mayRetryFailure, nextRecoveryAt, REVIEW_NOT_READY_REASON, REVIEW_REPAIR_REFUSALS } from './failure.ts'
import { isRepositoryWriteQuarantineReason } from './github-write-gate.ts'
import { isIssueTriageState } from './issue-triage.ts'
import { createReservationObservationStore } from './merge-reservation-store.ts'
import { createPackageReleaseStore } from './package-release-store.ts'
import { createPaybackStore } from './payback-store.ts'
import { createRepositoryHandoffStore } from './repository-handoff-store.ts'
import { canRepairBaseline, canRepairPullRequestHead, canWorkIssues, conflictWriteBoundary, requiresConflictOnlyApproval } from './repository-policy.ts'
import { foldCandidatesIntoDailyHeading, parseRunLogEntry, routineReportCommand } from './routine-report-controller.ts'
import { createRoutineYieldStore } from './routine-yield-store.ts'
import { isRoutineName, ROUTINE_NAMES } from './routines/index.ts'
import { buildStats } from './stats.ts'
import { installSchema } from './store-migrations.ts'
import { createTakeOwnershipStore } from './take-ownership-store.ts'
import { cleanLine } from './text.ts'
import { createTimelineStore } from './timeline-store.ts'
import { createTrialStore } from './trial-store.ts'
import { parseConflictCleanMergeEvidence } from './worktree.ts'

export interface RecordIncidentInput {
  scope: IncidentScope
  kind: IncidentKind
  severity: 'warning' | 'error'
  /** What the controller was doing, for example `poll` or `adversarial_review`. */
  operation: string
  message: string
  recovery: IncidentRecovery
  at: string
}

interface IncidentRow {
  id: string
  scope_tag: IncidentScope['_tag']
  repository: string | null
  task_id: string | null
  subject_number: number | null
  kind: IncidentKind
  severity: 'warning' | 'error'
  operation: string
  message: string
  recovery: string
  occurrences: number
  first_seen_at: string
  last_seen_at: string
}

interface RestartRequestRow {
  id: string
  source_tag: RestartRequestSource
  operation_tag: RestartOperation['_tag']
  target_commit: string | null
  preparation_tag: 'Pending' | 'Ready'
  state_tag: RestartRequest['_tag']
  requested_at: string
  restarting_at: string | null
  completed_at: string | null
  action_required_at: string | null
  reason: string | null
}

function incidentScope(row: IncidentRow): IncidentScope {
  if (row.scope_tag === 'Repository')
    return { _tag: 'Repository', repository: row.repository ?? '' }
  if (row.scope_tag === 'Task') {
    return {
      _tag: 'Task',
      taskId: row.task_id ?? '',
      repository: row.repository ?? '',
      itemNumber: row.subject_number,
    }
  }
  return { _tag: 'Service' }
}

function incidentFromRow(row: IncidentRow): Incident {
  const recordedRecovery = JSON.parse(row.recovery) as IncidentRecovery
  // Earlier Controller operations wrote the failure time as a retry deadline.
  // No scheduler owns that deadline. Keep real, later retry deadlines intact.
  const recovery: IncidentRecovery = recordedRecovery._tag === 'Retrying' && recordedRecovery.attempt === 0 && recordedRecovery.nextAttemptAt === row.last_seen_at
    ? { _tag: 'OnNextOperation' }
    : recordedRecovery
  return {
    id: row.id,
    scope: incidentScope(row),
    kind: row.kind,
    severity: row.severity,
    message: row.message,
    operation: row.operation,
    recovery,
    occurrences: row.occurrences,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  }
}

/**
 * Identifies one Incident by what it is, never by when it happened.
 *
 * A degraded GitHub hour repeats the same failure once a minute for every
 * repository. Folding those into one row per cause keeps the pane readable.
 */
function upsertIncident(database: DatabaseSync, input: RecordIncidentInput): Incident {
  const id = incidentId(input)
  const scope = input.scope
  database.prepare(`
    INSERT INTO incidents (
      id, scope_tag, repository, task_id, subject_number, kind, severity,
      operation, message, recovery, occurrences, first_seen_at, last_seen_at, resolved_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET
      occurrences = incidents.occurrences + 1,
      last_seen_at = excluded.last_seen_at,
      severity = excluded.severity,
      recovery = excluded.recovery,
      resolved_at = NULL
  `).run(
    id,
    scope._tag,
    scope._tag === 'Service'
      ? null
      : scope.repository,
    scope._tag === 'Task'
      ? scope.taskId
      : null,
    scope._tag === 'Task'
      ? scope.itemNumber
      : null,
    input.kind,
    input.severity,
    input.operation,
    input.message,
    JSON.stringify(input.recovery),
    input.at,
    input.at,
  )
  return incidentFromRow(database.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as unknown as IncidentRow)
}

/**
 * Names a Task that reached Failed, so the failure has one place a person reads.
 *
 * The recovery it reports is what the controller will actually do next, which
 * is what makes the difference between "this is handling itself" and "this is
 * waiting for you" visible without reading the journal.
 */
function recordTaskIncident(database: DatabaseSync, taskId: string, reason: string, at: string): void {
  const row = database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number, source.kind, source.recovery_attempts
    FROM (
      SELECT id, subject_id, kind, recovery_attempts FROM worker_tasks WHERE id = ?
      UNION ALL
      SELECT id, subject_id, kind, recovery_attempts FROM tasks WHERE id = ?
    ) AS source
    JOIN subjects ON subjects.id = source.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
  `).get(taskId, taskId) as { repository: string, github_number: number, kind: string, recovery_attempts: number } | undefined
  if (row === undefined)
    return
  // A Task has one current failure. A later failure replaces the earlier cause
  // instead of leaving several contradictory recovery instructions visible.
  resolveTaskIncidents(database, taskId, at)
  if (isRepositoryWriteQuarantineReason(reason))
    return
  const failure = classifyFailure({ message: reason })
  const providerWillRetry = failure._tag === 'Transient' && failure.kind === 'agent_provider'
  const exhausted = failure._tag === 'Transient' && !canRecoverFailure({ message: reason }, row.recovery_attempts)
  upsertIncident(database, {
    // One provider outage can stop every active Task. Keep each Task's retry
    // state in its own journal row, while the System pane reports one cause.
    scope: providerWillRetry
      ? { _tag: 'Service' }
      : {
          _tag: 'Task',
          taskId,
          repository: row.repository,
          itemNumber: row.github_number,
        },
    kind: failure.kind,
    severity: failure._tag === 'Transient' && !exhausted
      ? 'warning'
      : 'error',
    operation: providerWillRetry ? 'agent_provider' : row.kind,
    message: reason,
    recovery: failure._tag !== 'Transient'
      ? { _tag: 'ActionRequired' }
      : exhausted
        ? { _tag: 'Exhausted' }
        : {
            _tag: 'Retrying',
            attempt: row.recovery_attempts + 1,
            nextAttemptAt: nextRecoveryAt(at, row.recovery_attempts, { message: reason }),
          },
    at,
  })
}

/**
 * Closes every open Incident for one Task.
 *
 * An Incident describes work the controller still intends to do. Once the Task
 * completes, or a newer Revision supersedes it, that stops being true and the
 * Incident is only noise in the System pane.
 */
function resolveTaskIncidents(database: DatabaseSync, taskId: string, at: string): void {
  database.prepare(`
    UPDATE incidents SET resolved_at = ?
    WHERE resolved_at IS NULL AND scope_tag = 'Task' AND task_id = ?
  `).run(at, taskId)
}

/**
 * Names a conflict Task whose real base merged cleanly while GitHub still said
 * it conflicts.
 *
 * Nothing failed, so this is a warning and not an error, and it spends no
 * Recovery budget. It is recorded after the Task completes, because completion
 * closes every Incident the Task raised while it ran. The Task id already
 * identifies one head and base pair, so a stale state seen twice stays one row.
 */
function recordCleanMergeIncident(database: DatabaseSync, taskId: string, evidence: string, at: string): void {
  const cleanMerge = parseConflictCleanMergeEvidence(evidence)
  if (cleanMerge === undefined)
    return
  const row = database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number
    FROM tasks
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE tasks.id = ?
  `).get(taskId) as { repository: string, github_number: number } | undefined
  if (row === undefined)
    return
  upsertIncident(database, {
    scope: {
      _tag: 'Task',
      taskId,
      repository: row.repository,
      itemNumber: row.github_number,
    },
    kind: 'subject_changed',
    severity: 'warning',
    operation: 'resolve_conflict',
    message: `GitHub reports ${row.repository}#${row.github_number} as conflicting, but ${cleanMerge.baseRef} at ${cleanMerge.baseSha.slice(0, 12)} merges cleanly into head ${cleanMerge.headSha.slice(0, 12)}. GitHub's merge state is stale. Update the branch on GitHub, or push a new commit.`,
    recovery: { _tag: 'ActionRequired' },
    at,
  })
}

/**
 * Whether a completed conflict Task already proved this head and base merge cleanly.
 *
 * GitHub's stale state survives a Revision change that touches neither SHA,
 * such as a title edit, so the Revision alone cannot answer this.
 */
function hasCleanMergeCompletion(database: DatabaseSync, subjectId: number, headSha: string, baseSha: string): boolean {
  const rows = database.prepare(`
    SELECT evidence FROM tasks
    WHERE subject_id = ? AND kind = 'resolve_conflict' AND state_tag = 'Completed' AND evidence LIKE '{%'
  `).all(subjectId) as unknown as Array<{ evidence: string }>
  return rows.some((row) => {
    const cleanMerge = parseConflictCleanMergeEvidence(row.evidence)
    return cleanMerge !== undefined && cleanMerge.headSha === headSha && cleanMerge.baseSha === baseSha
  })
}

/** Closes the stale-state warnings once the head or base moved, or GitHub agrees. */
function resolveCleanMergeIncidents(database: DatabaseSync, subjectId: number, at: string): void {
  database.prepare(`
    UPDATE incidents SET resolved_at = ?
    WHERE resolved_at IS NULL AND scope_tag = 'Task' AND task_id IN (
      SELECT id FROM tasks WHERE subject_id = ? AND kind = 'resolve_conflict' AND state_tag = 'Completed'
    )
  `).run(at, subjectId)
}

/** Failure kinds an outage causes, and that a healthy GitHub therefore clears. */
const githubOutageKinds = new Set<TransientKind>([
  'github_access',
  'github_unavailable',
  'rate_limit',
  'network',
])

/**
 * Gives back the recovery budget an outage spent.
 *
 * Only failures GitHub itself caused qualify. A Task that exhausted its budget
 * on a real defect keeps its `Exhausted` recovery, because a healthy GitHub says
 * nothing about that defect.
 *
 * Returns how many Tasks were given another chance.
 */
function restoreRecoveryBudget(database: DatabaseSync, github: string, at: string): number {
  const candidates = (table: 'tasks' | 'worker_tasks') => database.prepare(`
    SELECT ${table}.id, ${table}.reason, ${table}.fence
    FROM ${table}
    JOIN subjects ON subjects.id = ${table}.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE ${table}.state_tag = 'Failed'
      AND ${table}.recovery_attempts >= ?
      AND ${table}.revision_id = subjects.current_revision_id
      AND repositories.github = ?
      AND repositories.enabled = 1
  `).all(MAXIMUM_RECOVERY_ATTEMPTS, github) as unknown as Array<{ id: string, reason: string | null, fence: number }>

  let restored = 0
  for (const table of ['tasks', 'worker_tasks'] as const) {
    const reset = database.prepare(`
      UPDATE ${table}
      SET recovery_attempts = 0, updated_at = ?
      WHERE id = ? AND state_tag = 'Failed'
    `)
    for (const row of candidates(table)) {
      if (row.reason === null)
        continue
      const failure = classifyFailure({ message: row.reason })
      if (failure._tag !== 'Transient' || !githubOutageKinds.has(failure.kind))
        continue
      if (reset.run(at, row.id).changes !== 1)
        continue
      restored += 1
      // The Task is recoverable again, so its Incident stops saying otherwise.
      // `retryRecoverableWorkerFailures` requeues it on the next pass.
      resolveTaskIncidents(database, row.id, at)
    }
  }
  return restored
}

/** How long a refused Candidate issue waits before the controller asks GitHub again. */
const CANDIDATE_ISSUE_RETRY_MILLISECONDS = 24 * 60 * 60_000

interface RecoveryCandidateRow {
  id: string
  fence: number
  reason: string | null
  recovery_attempts: number
  updated_at: string
  repository: string
  github_number: number
}

/**
 * Decides whether one Failed Task may be requeued now.
 *
 * A Task retries while its failure describes a passing condition, while it has
 * recovery budget left, and once its backoff has elapsed. All three matter: the
 * first stops the controller redoing genuine defects, the second stops one
 * broken repository holding an agent slot forever, and the third stops a
 * degraded GitHub minute turning into a spin.
 */
function isRecoverable(row: RecoveryCandidateRow, at: string): boolean {
  if (row.reason === null)
    return false
  if (!canRecoverFailure({ message: row.reason }, row.recovery_attempts))
    return false
  return Date.parse(at) >= Date.parse(nextRecoveryAt(row.updated_at, row.recovery_attempts, { message: row.reason }))
}

function incidentId(input: Pick<RecordIncidentInput, 'scope' | 'kind' | 'operation' | 'message'>): string {
  const scope = input.scope._tag === 'Repository'
    ? `Repository:${input.scope.repository}`
    : input.scope._tag === 'Task'
      ? `Task:${input.scope.taskId}`
      : 'Service'
  return digest(`${scope}:${input.kind}:${input.operation}:${input.message}`)
}

/**
 * How the pull request ended, as the last poll saw it.
 *
 * `Stopped` means the pull request is still open, so only the Task behind the
 * comment ended. The other two are final, and GitHub cannot take them back
 * without creating a Revision of its own.
 */
export type StoppedReviewDisposition
  = | { _tag: 'Stopped' }
    | { _tag: 'Merged' }
    | { _tag: 'Closed' }

export type ReviewClosureDisposition = Exclude<StoppedReviewDisposition, { _tag: 'Stopped' }>

/** A published clean Review whose moving controller gates need another read. */
export type BaselineRepairQueueResult
  = | { _tag: 'Queued' | 'Existing', taskId: string }
    | { _tag: 'Rejected', reason: string }
    | { _tag: 'NotAuthorized', reason: string }
    /**
     * The Baseline repair for this base commit ended without a repair and
     * names an Incident. A Review runs against the red base instead of waiting
     * for work no one will do.
     */
    | { _tag: 'ActionRequired', taskId: string, reason: string }

export interface BaselineRepairRetirementCandidate {
  _tag: 'ActionRequired' | 'Completed'
  taskId: string
  repository: string
  baseSha: string
  fence: number
  updatedAt: string
  policyDigest: string
  policyJson: string
  defaultBranch: string
}

export type BaselineRepairRetirementEvidence
  = | { _tag: 'BaseChanged', baseSha: string }
    | { _tag: 'ChecksPassed', baseSha: string }

/** The Agent answer that stopped a Baseline repair for one pull request head commit and one failure. */
export interface BaselineRepairBlocker {
  taskId: string
  baseSha: string
  reason: string
}

/** The pull request Revision one Baseline repair is queued for. */
interface BaselineRepairSubjectRow {
  subject_id: number
  revision_id: string
  payload: string
  policy_json: string
  github: string
}

export type RecordObservationResult
  = | { _tag: 'Inserted', revisionId: string }
    | { _tag: 'Duplicate', revisionId: string }
    | { _tag: 'Stale', revisionId: string, currentRevisionId: string }
    | { _tag: 'Conflict', existingRevisionId: string, receivedRevisionId: string }

export type StagePublicationResult
  = | { _tag: 'Staged', commandId: string }
    | { _tag: 'Duplicate', commandId: string }
    | { _tag: 'Rejected', reason: string }

export type CancelTaskResult
  = | { _tag: 'Cancelled' }
    | { _tag: 'AlreadyCancelled' }
    | { _tag: 'Rejected', reason: { _tag: 'TaskNotFound' | 'TaskFinished' } }

type UnpositionedQueueEntry = QueueEntry extends infer Entry
  ? Entry extends QueueEntry ? Omit<Entry, 'position'> : never
  : never

export interface JournalStore extends AgentRetroStore, BatchStore, PackageReleaseStore, TakeOwnershipStore, AgentTurnStore, PaybackStore, TrialStore, RoutineYieldStore, TimelineStore {
  getTask: (taskId: string) => DashboardTask | null
  listTasks: () => DashboardTask[]
  getOpenPullRequest: (repository: string, number: number) => GitHubPullRequestItem | null
  getPullRequestWatchState: (repository: string, number: number) => PullRequestWatchState | null
  /**
   * Approves one exact issue state from an outside author. The Approval unlocks
   * Issue triage, and Issue work follows on its own when triage says ready.
   */
  approveIssue: (input: {
    repository: string
    issueNumber: number
    revisionId: string
    at: string
  }) => IssueApprovalResult
  /** True while an outside author's open issue has triage or work that only an Approval can start. */
  isIssueApprovalPending: (repository: string, issueNumber: number, revisionId: string) => boolean
  approvePullRequest: (input: {
    repository: string
    pullRequestNumber: number
    revisionId: string
    kind: PullRequestApprovalKind
    source?: 'label' | 'direct'
    at: string
  }) => PullRequestApprovalResult
  authorizePublication: (input: { commandId: string, workerId: string, fence: number, at: string }) => boolean
  cancelTask: (input: { taskId: string, at: string }) => CancelTaskResult
  hasPriorityAgentTask: (now: string) => boolean
  claimNextBaselineRepairTask: (workerId: string, now: string, leaseMilliseconds: number) => ClaimedBaselineRepairTask | null
  claimNextConflictTask: (workerId: string, now: string, leaseMilliseconds: number) => ClaimedConflictResolutionTask | null
  claimNextIssueWorkTask: (workerId: string, now: string, leaseMilliseconds: number) => ClaimedIssueWorkTask | null
  /**
   * Stores the failure an Agent stopped on, under the Baseline repair lease.
   *
   * `failure` names each failing check and its failed step, never a run id or log.
   */
  recordBaselineRepairBlocker: (input: { taskId: string, workerId: string, fence: number, at: string, failure: string, reason: string }) => boolean
  /** The Agent blocker for this Task's pull request head commit and failure, or null when no Agent stopped on it. */
  findBaselineRepairBlocker: (input: { taskId: string, failure: string }) => BaselineRepairBlocker | null
  /**
   * Queues one Baseline repair from a completed review's gate refresh.
   *
   * A review that ended READY keeps its CI gate refreshed without an Agent.
   * When the default branch turns red under it, nothing held a review lease,
   * so the review path above could never queue the repair. This path binds
   * the repair to the reviewed Revision instead, and refuses once that
   * Revision is no longer the pull request's current one.
   */
  queueBaselineRepairForGate: (input: {
    repository: string
    pullRequestNumber: number
    revisionId: string
    baseSha: string
    at: string
  }) => BaselineRepairQueueResult
  claimNextPublication: (workerId: string, now: string, leaseMilliseconds: number) => ClaimedPublicationCommand | null
  listBaselineRepairRetirementCandidates: (repository: string) => BaselineRepairRetirementCandidate[]
  /** Open non-draft default-branch pull requests eligible to anchor a Baseline repair. */
  listBaselineRepairTriggers: (repository: string, defaultBranch: string) => Array<{
    pullRequestNumber: number
    revisionId: string
    baseSha: string
  }>
  retireBaselineRepairCandidate: (input: {
    candidate: BaselineRepairRetirementCandidate
    evidence: BaselineRepairRetirementEvidence
    at: string
  }) => boolean
  /**
   * Names every Baseline repair of one repository that ended without a repair
   * and releases the Reviews still waiting on it. Repairs journals written
   * before needsAttentionTask and failTask did this themselves.
   */
  settleEndedBaselineRepairs: (repository: string, at: string) => number
  close: () => void
  /** Replaces one repository's Routines with the spec its default branch declares. */
  syncRoutines: (input: { repository: string, specSha: string, entries: readonly RoutineSpecEntry[], at: string }) => Routine[]
  listRoutines: (repository?: string) => Routine[]
  /** Retires every active Routine of one repository and supersedes its Queued runs with `reason`. Returns the retired names. */
  retireRoutines: (input: { repository: string, reason: string, at: string }) => string[]
  /** Inserts one run for one exact cron instant. Answers null when it already exists. */
  openRoutineRun: (input: { routineId: string, scheduledFor: string, specSha: string, at: string, agentSelection?: PinnedAgentSelection }) => RoutineRun | null
  /** Records an instant that fell outside the catch-up window, so a missed run stays visible. */
  skipRoutineRun: (input: { routineId: string, scheduledFor: string, specSha: string, reason: string, at: string }) => RoutineRun | null
  getRoutineRun: (runId: string) => RoutineRun | null
  listRoutineRuns: (routineId: string, limit?: number) => RoutineRun[]
  recordCandidates: (input: { routineId: string, runId: string, candidates: ReadonlyArray<Omit<Candidate, 'id' | 'routineId' | 'runId' | 'result' | 'createdAt' | 'updatedAt'>>, at: string }) => Candidate[]
  listCandidates: (routineId: string) => Candidate[]
  reconcileRoutineCandidates: (at: string, repository?: string) => number
  /** Finds controller-owned Routine provenance for one published Candidate issue. */
  getRoutineIssueSource: (repository: string, issueNumber: number) => RoutineIssueSource | null
  /** Whether a published Candidate issue came from retired `vitals-review` and required local lab comparison proof. */
  hasRetiredVitalsProofRequirement: (repository: string, issueNumber: number) => boolean
  /** Requests one issue per Candidate. Answers how many are new. */
  stageCandidateIssues: (input: { commands: readonly CandidateIssueCommand[], at: string }) => number
  claimNextCandidateIssue: (workerId: string, now: string, leaseMilliseconds: number) => ClaimedCandidateIssueCommand | null
  completeCandidateIssue: (input: { commandId: string, workerId: string, fence: number, at: string, issueNumber: number, url: string }) => boolean
  /**
   * Records one failed attempt at filing a Candidate's issue.
   *
   * `Deferred` returns the command to Pending for the next pass. `Failed` is
   * terminal: GitHub refused in a way no retry changes, or the command spent
   * its attempts. `Unchanged` means the lease moved on before this call.
   */
  failCandidateIssue: (input: { commandId: string, workerId: string, fence: number, at: string, reason: string, status?: number | undefined }) => 'Deferred' | 'Failed' | 'Unchanged'
  /** Stages the latest pending run report. Answers false when its content already matches or publication owns it. */
  stageRoutineReport: (input: { command: RoutineReportCommand, at: string }) => boolean
  claimNextRoutineReport: (workerId: string, now: string, leaseMilliseconds: number, excludedCommandIds?: readonly string[]) => ClaimedRoutineReportCommand | null
  completeRoutineReport: (input: { commandId: string, workerId: string, fence: number, at: string, commentId: number, trackingIssueNumber: number }) => boolean
  recordRoutineReportReceipt: (input: { commandId: string, workerId: string, fence: number, at: string, sink: 'tracking_issue' | 'run_comment' }) => boolean
  failRoutineReport: (input: { commandId: string, workerId: string, fence: number, at: string, reason: string }) => boolean
  claimNextRoutineRun: (workerId: string, now: string, leaseMilliseconds: number, canStart?: (selection: PinnedAgentSelection | undefined, name: ClaimedRoutineRun['name']) => boolean) => ClaimedRoutineRun | null
  hasOverdueRoutineRun: (now: string) => boolean
  heartbeatRoutineRun: (input: { taskId: string, workerId: string, fence: number, at: string, leaseMilliseconds: number }) => boolean
  updateRoutineRunProgress: (input: { taskId: string, workerId: string, fence: number, progress: AgentProgress, at: string }) => boolean
  completeRoutineRun: (input: { taskId: string, workerId: string, fence: number, at: string, evidence: string, usage?: AgentTokenUsage }) => boolean
  failRoutineRun: (input: { taskId: string, workerId: string, fence: number, at: string, reason: string }) => 'Retrying' | 'Failed' | 'Rejected'
  /** Issues absent from the next open snapshot need one exact final GitHub read. */
  listOpenIssueNumbers: (github: string) => number[]
  /** Whether one item carries a Dismissal, which outranks every planner and classifier. */
  isItemDismissed: (github: string, kind: GitHubItem['kind'], itemNumber: number) => boolean
  /** Exact open pull request state, including Items beyond the dashboard limit. */
  getOpenPullRequestStatus: (github: string, pullRequestNumber: number) => { headSha: string, dismissed: boolean } | null
  getOpenIssueStatus: (github: string, issueNumber: number) => { revisionId: string, dismissed: boolean } | null
  /** Whether the routines table names one issue as a Routine's tracking issue. */
  isRoutineTrackingIssue: (github: string, issueNumber: number) => boolean
  /** Pull requests absent from the next open snapshot need one exact final GitHub read. */
  listOpenPullRequestNumbers: (github: string) => number[]
  /** Old inferred closures need one exact read before GitHub becomes final truth. */
  listUnverifiedClosedPullRequestNumbers: (github: string, limit?: number) => number[]
  /** Records one exact closed pull request read from GitHub. */
  recordVerifiedPullRequestClosure: (input: {
    repository: string
    pullRequestNumber: number
    revisionId: string
    headSha: string
    baseSha: string
    disposition: ReviewClosureDisposition
    at: string
  }) => boolean
  closeMissingItems: (github: string, seen: Array<{ kind: GitHubItem['kind'], number: number }>, observedAt: string) => number
  completeTask: (input: { taskId: string, workerId: string, fence: number, at: string, evidence: string }) => boolean
  completePublication: (input: { commandId: string, workerId: string, fence: number, at: string, evidence: string, pullRequestNumber?: number }) => boolean
  deferPublication: (input: { commandId: string, workerId: string, fence: number, at: string, reason: string, outcomeUnknown?: boolean }) => boolean
  failTask: (input: { taskId: string, workerId: string, fence: number, at: string, reason: string }) => 'Retrying' | 'Failed' | 'Rejected'
  failPublication: (input: { commandId: string, workerId: string, fence: number, at: string, reason: string }) => 'Retrying' | 'Failed' | 'Rejected'
  getDashboardSnapshot: (generatedAt: string) => DashboardSnapshot
  recordReservationObservation: (observation: ReservationObservation) => void
  listReservationObservations: () => ReservationObservation[]
  listHandoffs: ReturnType<typeof createRepositoryHandoffStore>['listHandoffs']
  findHandoff: ReturnType<typeof createRepositoryHandoffStore>['findHandoff']
  appendHandoff: ReturnType<typeof createRepositoryHandoffStore>['appendHandoff']
  getStats: (range: StatsRange, generatedAt: string) => StatsSnapshot
  /**
   * Newest append-only workflow events. Reasons are redacted before storage.
   * `since` bounds the window. `failures` keeps events with a reason or a retry.
   */
  listWorkflowEvents: (input?: { stream?: WorkflowEventStream, limit?: number, since?: string, failures?: boolean }) => WorkflowEvent[]
  /** Counts every workflow event since a time, by stream, event, and state. */
  summarizeWorkflowEvents: (input: { since: string }) => WorkflowEventSummary[]
  /** Groups every failed or retried workflow event since a time by cause, largest group first. */
  groupWorkflowFailures: (input: { since: string }) => WorkflowFailureGroup[]
  /** Whether one provider may accept a normal turn or one half-open canary. */
  providerCanStart: (input: { provider: AgentProviderName, credential: string, model?: string, at: string }) => boolean
  /** Atomically reserves the only half-open canary when one is due. */
  reserveProviderStart: (input: {
    provider: AgentProviderName
    credential: string
    model: string
    workerId: string
    at: string
    leaseMilliseconds: number
  }) => ProviderStartReservation
  /** Extends only the current, unexpired canary reservation. */
  renewProviderStart: (input: { circuitId: string, workerId: string, fence: number, at: string, leaseMilliseconds: number }) => boolean
  /** Releases a host-interrupted canary without claiming provider health evidence. */
  releaseProviderStart: (input: { circuitId: string, workerId: string, fence: number, at: string }) => boolean
  /** Ill-health opens and counts. A provider_config rejection claims no health evidence and releases only the canary it holds. */
  recordProviderFailure: (input: {
    provider: AgentProviderName
    credential: string
    model: string
    failureClass: ProviderFailureClass
    detail: string
    workerId?: string
    canaryCircuitId?: string
    canaryFence?: number
    at: string
  }) => ProviderCircuit | null
  recordProviderSuccess: (input: {
    provider: AgentProviderName
    credential: string
    model: string
    workerId: string
    canaryCircuitId?: string
    canaryFence?: number
    at: string
  }) => number
  /**
   * Ends Open usage limits that a later provider reading contradicts.
   * A usage limit holds every model of a provider, so a stale one stops the fleet.
   */
  closeStaleUsageLimitCircuits: (input: { provider: AgentProviderName, credential: string, readAt: string, at: string }) => number
  listProviderCircuits: () => ProviderCircuit[]
  getAgentControl: () => StoredAgentControl
  /** Never act on this Item again. Cancels live work and stops every planner. */
  dismissItem: (input: { repository: string, itemNumber: number, at: string }) => ItemDismissalResult
  /** Undoes a Dismissal, so the planners can queue work for the Item again. */
  restoreItem: (input: { repository: string, itemNumber: number, at: string }) => ItemDismissalResult
  /** The Selection mode in force. Manual waits for Harlan to select each pull request. */
  getSelectionMode: () => SelectionMode
  /** Sets the Selection mode. Active agents finish, matching how Pause behaves. */
  setSelectionMode: (mode: SelectionMode) => SelectionMode
  /** The Agent selection in force. It follows the configuration until pinned. */
  getAgentSelection: () => AgentSelection
  /** Pins the Agent provider, model, and reasoning effort, or follows the configuration. */
  selectAgent: (selection: AgentSelection, at: string) => AgentSelection
  /** The Agent slot count set for each host. A null host follows its default. */
  getAgentSlots: () => AgentSlotSetting
  /** Retains private roots and hosts across configuration changes and Service restarts. */
  retainPrivateDetails: (details: PrivateDetails) => PrivateDetails
  /** Sets the Agent slot count for one host. The next turn reads it. */
  setAgentSlots: (input: { host: AgentHost, slots: number | null, at: string }) => AgentSlotSetting
  getWorkerSession: (repository: string, itemNumber: number, role: AgentRole, scopeDigest?: string) => string | null
  heartbeatTask: (input: { taskId: string, workerId: string, fence: number, at: string, leaseMilliseconds: number }) => boolean
  heartbeatPublication: (input: { commandId: string, workerId: string, fence: number, at: string, leaseMilliseconds: number }) => boolean
  hasPullRequestApproval: (repository: string, pullRequestNumber: number, revisionId: string, kind: PullRequestApprovalKind) => boolean
  /**
   * The open pull requests this service opened in one repository.
   *
   * A new pull request may stack on one of these. Proof of authorship is a
   * Published Publication for the same head branch, so a branch a person opened
   * can never become a stack base.
   */
  listOpenAgentPullRequests: (repository: string) => OpenAgentPullRequest[]
  /**
   * Every Task lease that may still write, so a sweep can tell an agent
   * worktree still in use from one nothing will touch again.
   */
  listActiveTaskLeases: () => AgentWorktreeLease[]
  /** Every Item an Agent holds a Running Task on, so the Running label can answer for it. */
  listRunningTaskItems: () => Array<{ repository: string, itemNumber: number }>
  getReviewApprovalLabelIntent: (repository: string, pullRequestNumber: number) => { headSha: string, baseRef: string } | null
  clearReviewApprovalLabelIntent: (repository: string, pullRequestNumber: number, headSha: string, baseRef: string) => void
  listReviewRuns: (repository: string, pullRequestNumber: number) => ReviewRun[]
  /** What this service already holds for one head commit. */
  storedReviewForHead: (repository: string, pullRequestNumber: number, headSha: string) => StoredReviewForHead
  /** Evidence JSON of the Completed Issue triage Task for one issue Revision. */
  getIssueTriageEvidence: (repository: string, issueNumber: number, revisionId: string) => string | null
  /** Open pull requests across enabled repositories, which is the work waiting on Harlan. */
  countOpenPullRequests: () => number
  needsAttentionTask: (input: { taskId: string, workerId: string, fence: number, at: string, reason: string, evidence: string, usage?: AgentTokenUsage }) => boolean
  requestRestart: (input: { id: string, source: RestartRequestSource, operation: RestartOperation, at: string }) => RestartRequest
  finishUpdatePreparation: (input: { id: string, at: string } & ({ _tag: 'Ready' } | { _tag: 'Failed', reason: string })) => RestartRequest | null
  getRestartRequest: () => RestartRequest | null
  beginRestart: (input: { id: string, processId: string, at: string }) => RestartRequest | null
  completeRestart: (at: string) => RestartRequest | null
  requireRestartAction: (input: { id: string, at: string, reason: string }) => RestartRequest | null
  prepareForRestart: (at: string) => boolean
  isSafeToRestart: (at?: string) => boolean
  pauseAgents: (at: string) => StoredAgentControl
  setRepositoryPaused: (github: string, paused: boolean) => boolean
  /** True when a person has trusted the controller to write to this repository. */
  mayWriteRepository: (github: string) => boolean
  isRepositoryPaused: (github: string) => boolean
  /** Trusts, or stops trusting, the controller to write to one repository. */
  setRepositoryWritesEnabled: (github: string, writesEnabled: boolean) => boolean
  /** Outside contributors configured for across-repository Review and Issue triage. */
  listTrustedContributors: () => TrustedContributor[]
  /** True when this GitHub login is currently trusted for Review and Issue triage across repositories. */
  isTrustedContributor: (login: string) => boolean
  /** Adds or toggles an outside contributor's across-repository Review and Issue triage trust. */
  setTrustedContributor: (login: string, enabled: boolean, at: string) => { contributors: TrustedContributor[], affectedRepositories: string[] }
  /** Removes an outside contributor from the across-repository trust list. */
  removeTrustedContributor: (login: string, at: string) => { contributors: TrustedContributor[], affectedRepositories: string[] }
  /** Records a poll with identity derived from the normalized subject. */
  recordPollObservation: (input: Omit<Parameters<JournalStore['recordObservation']>[0], 'externalId' | 'source'>) => RecordObservationResult
  recordObservation: (input: {
    externalId: string
    observedAt: string
    source: 'poll' | 'webhook'
    subject: GitHubItem
  }) => RecordObservationResult
  recordPollAttempt: (github: string, at: string) => void
  recordPollFailure: (github: string, at: string, message: string, status?: number) => void
  recordPollSuccess: (github: string, at: string) => void
  /** Resolves one exact Incident and records verified evidence. */
  resolveIncident: (input: IncidentResolutionRequest & { at: string }) => Result<IncidentResolutionReceipt, IncidentResolutionError>
  /** Names one failure for the system pane. Repeats raise `occurrences`. */
  recordIncident: (input: RecordIncidentInput) => Incident
  /** Clears every open Incident for one scope once the work behind it succeeds. */
  resolveIncidents: (scope: IncidentScope, at: string, operation?: string, exceptMessages?: readonly string[]) => number
  resolveRunnerLostIncident: (input: { incident: Incident, repository: RepositoryMapping, at: string }) => boolean
  listIncidents: () => Incident[]
  listRunnerLostIncidents: (repository: string) => Incident[]
  resumeAgents: (at: string) => StoredAgentControl
  recoverInterruptedAgentTasks: (at: string) => number
  retryRecoverableWorkerFailures: (at: string) => number
  /**
   * Gives back the recovery budget a GitHub outage spent, for every repository
   * GitHub is currently answering. Returns how many Tasks were freed.
   */
  restoreOutageRecoveryBudget: (at: string) => number
  /** Closes Incidents whose Task can no longer run. Returns how many closed. */
  resolveStaleTaskIncidents: (at: string) => number
  saveWorkerSession: (repository: string, itemNumber: number, role: AgentRole, sessionId: string, at: string, scopeDigest?: string) => void
  updateAgentProgress: (input: { taskId: string, taskKind: AgentTask['kind'], workerId: string, fence: number, progress: AgentProgress, at: string }) => boolean
  stagePublication: (input: {
    taskId: string
    workerId: string
    fence: number
    at: string
    publication: PreparedPublication
    usage?: AgentTokenUsage
    /**
     * The Completed evidence a conflict resolution keeps once its push lands.
     *
     * Only a conflict Task may stage it. Staging a conflict Task without it
     * clears what an earlier run left, so a stale value never names a later push.
     */
    evidence?: string
  }) => StagePublicationResult
  supersedeTask: (input: { taskId: string, workerId: string, fence: number, at: string, reason: string, usage?: AgentTokenUsage }) => boolean
  supersedePublication: (input: { commandId: string, workerId: string, fence: number, at: string, reason: string }) => boolean
  syncRepositories: (repositories: RepositoryMapping[], at: string) => void
}

interface RepositoryRow {
  github: string
  enabled: number
  writes_enabled: number
  ownership: RepositoryStatus['ownership']
  last_attempt_at: string | null
  last_success_at: string | null
  last_error: string | null
  subject_count: number
  paused: number
}

interface SubjectRow {
  repository: string
  github_number: number
  kind: 'issue' | 'pull_request'
  state: 'open' | 'closed'
  title: string
  author: string
  url: string
  github_created_at: string
  github_updated_at: string
  content_digest: string | null
  draft: number | null
  base_sha: string | null
  head_sha: string | null
  head_repository: string | null
  head_ref: string | null
  merge_state: 'clean' | 'conflicting' | 'unknown' | null
  merged_at: string | null
  purpose_tag?: 'Change' | 'BaselineRepair' | null
  purpose_base_sha_prefix?: string | null
  revision_id: string
  observed_at: string
}

interface DashboardSubjectRow extends SubjectRow {
  policy_json: string
  review_approved_at: string | null
  triage_outcome: 'ReviewRequired' | 'ReviewSkipped' | 'ReviewRequiredAfterFailure' | null
  triage_reason: string | null
  dismissed: number
}

interface TaskRow {
  id: string
  kind: AgentTask['kind']
  repository: string
  github_number: number
  revision_id: string
  state_tag: 'Queued' | 'ActionRequired' | 'Running' | 'Publishing' | 'Completed' | 'Failed' | 'Superseded'
  reason: string | null
  worker_id: string | null
  evidence: string | null
  command_id: string | null
  fence: number
  lease_expires_at: string | null
  updated_at: string
  recovery_attempts: number
  progress_percent: number
  progress_label: string
}

interface PublicationRow {
  id: string
  task_id: string
  task_kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work'
  repository: string
  github_number: number
  commit_sha: string
  base_sha: string
  base_ref: string
  expected_head_sha: string
  head_ref: string
  artifact_ref: string
  patch_digest: string
  changed_files: number
  outcome_unknown: number
  pull_request_title: string | null
  pull_request_body: string | null
  diagram_json: string | null
  head_repository: string
  worker_id: string | null
  fence: number
  lease_expires_at: string | null
  policy_json: string
}

interface ClaimRow extends TaskRow {
  policy_json: string
  subject_id: number
  subject_payload: string
}

interface ReviewRunRow {
  gate_publication_id: string | null
  base_ref: string | null
  id: string
  repository: string
  github_number: number
  revision_id: string
  head_sha: string
  provider: 'codex' | 'opencode' | 'claude'
  session_id: string
  model: string
  agent_version: string
  skill_digest: string
  started_at: string
  completed_at: string
  usage: string
  gates: string
  outcome_tag: 'Ready' | 'Pending' | 'Blocked'
  confidence: number | null
  findings: string
  feedback_tag: AgentFeedback['_tag'] | null
  feedback_reason: string | null
  feedback_updated_at: string | null
  merge_risk: string | null
  reasoning_effort: string | null
  /** Absent from the dashboard selects, which never render the comment. */
  checked?: string | null
  not_checked?: string | null
  direction_json?: string | null
  direction_mode?: string | null
  plan_json?: string | null
}

interface DashboardReviewRunRow extends ReviewRunRow {
  title: string
  author: string
  subject_url: string
  head_repository: string
}

interface ActiveAgentRow extends TaskRow {
  subject_kind: 'issue' | 'pull_request'
  title: string
  author: string
  subject_url: string
  head_sha: string | null
  head_repository: string | null
  session_id: string | null
  started_at: string
}

interface ReviewPublicationRow {
  id: string
  review_run_id: string
  body: string
  body_sha256: string
  created_at: string
  result_tag: 'Published' | 'Failed'
  github_comment_id: number | null
  github_url: string | null
  reason: string | null
}

function canonicalPayload(subject: GitHubItem): string {
  const { approvalLabels: _approvalLabels, ...payload } = subject
  // Labels are mutable GitHub metadata, so they never belong to the stored Revision.
  delete (payload as Partial<GitHubPullRequestItem>).autoMerge
  return JSON.stringify(payload)
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * The repository policy a stored Review verdict depends on.
 *
 * A change here starts a fresh Review of every open pull request, so this
 * names only the fields the Review gates, Repair authority, and the stored
 * Merge risk verdict read. The Contained policy decides the stored verdict,
 * so tightening it must invalidate every verdict recorded under the old one;
 * a fresh Review then records the verdict the current policy calls for.
 * Digesting the whole mapping went further than that and sent the fleet back
 * through Review whenever a field was added for something else.
 */
export function reviewPolicyDigest(mapping: RepositoryMapping): string {
  return digest(JSON.stringify({
    github: mapping.github,
    authentication: mapping.authentication,
    ownership: mapping.ownership,
    defaultBranch: mapping.defaultBranch,
    writablePullRequestAuthors: mapping.writablePullRequestAuthors,
    writablePullRequestHeadPrefixes: mapping.writablePullRequestHeadPrefixes,
    // Absent, not null: JSON.stringify drops undefined keys, so a repository
    // that never opted in keeps its pre-upgrade digest and no fleet-wide
    // re-review starts on first deploy. A Contained policy still adds the key.
    mergeRiskPolicy: mapping.autoMerge._tag === 'Contained'
      ? mapping.autoMerge.policy
      : undefined,
  }))
}

function inferredClosureObservationId(subject: Pick<GitHubItem, 'repository' | 'kind' | 'number'>, observedAt: string): string {
  return digest(`poll-closure:${subject.repository}:${subject.kind}:${subject.number}:${observedAt}`)
}

function issueTriageState(evidence: string | null): IssueTriageState | undefined {
  if (evidence === null)
    return undefined
  const value = JSON.parse(evidence) as { _tag?: unknown }
  return isIssueTriageState(value._tag)
    ? value._tag
    : undefined
}

const freshIssueTriageReason = 'Fresh triage is required before approved issue work can continue.'

export function revisionIdFor(subject: GitHubItem): string {
  const { updatedAt: _activityAt, ...revision } = subject
  delete (revision as Partial<GitHubItem>).approvalLabels
  if (revision.kind === 'pull_request') {
    delete (revision as Partial<GitHubPullRequestItem>).autoMerge
    delete (revision as Partial<GitHubPullRequestItem>).maintainerCanModify
  }
  return digest(JSON.stringify(revision))
}

function publicationResultFromRow(row: ReviewPublicationRow): ReviewPublicationResult {
  if (row.result_tag === 'Published') {
    if (row.github_comment_id === null || row.github_url === null || row.reason !== null)
      throw new Error(`Review publication ${row.id} has invalid published state.`)
    return { _tag: 'Published', githubCommentId: row.github_comment_id, url: row.github_url }
  }
  if (row.reason === null || row.github_comment_id !== null || row.github_url !== null)
    throw new Error(`Review publication ${row.id} has invalid failed state.`)
  return { _tag: 'Failed', reason: row.reason }
}

function reviewPublicationFromRow(row: ReviewPublicationRow): ReviewPublication {
  return {
    id: row.id,
    reviewRunId: row.review_run_id,
    body: row.body,
    bodySha256: row.body_sha256,
    at: row.created_at,
    result: publicationResultFromRow(row),
  }
}

/** Reads one stored Reasoning effort, treating an unknown name as absent. */
function reasoningEffortFromRow(value: string | null | undefined): CodexReasoningEffort | null {
  const effort = REASONING_EFFORTS.find(candidate => candidate === value)
  return effort ?? null
}

function agentTokenUsageFromJson(value: string): AgentTokenUsage {
  const usage = JSON.parse(value) as Record<string, unknown>
  if (usage._tag === 'Unavailable')
    return { _tag: 'Unavailable' }
  const counts = [
    usage.input,
    usage.cachedInput,
    usage.cacheWrite,
    usage.output,
    usage.reasoning,
  ]
  if (usage._tag !== 'Available' || counts.some(count => typeof count !== 'number' || !Number.isInteger(count) || count < 0))
    throw new Error('A Review run has invalid token usage.')
  return {
    _tag: 'Available',
    input: usage.input as number,
    cachedInput: usage.cachedInput as number,
    cacheWrite: usage.cacheWrite as number,
    output: usage.output as number,
    reasoning: usage.reasoning as number,
  }
}

function reviewRunFromRow(row: ReviewRunRow, publications: ReviewPublication[]): ReviewRun {
  const outcome: ReviewOutcome = row.confidence === null
    ? { _tag: row.outcome_tag }
    : { _tag: row.outcome_tag, confidence: row.confidence }
  return {
    id: row.id,
    repository: row.repository,
    pullRequestNumber: row.github_number,
    revisionId: row.revision_id,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    provider: row.provider,
    sessionId: row.session_id,
    model: row.model,
    agentVersion: row.agent_version,
    skillDigest: row.skill_digest,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    usage: agentTokenUsageFromJson(row.usage),
    gates: JSON.parse(row.gates) as ReviewGates,
    outcome,
    findings: JSON.parse(row.findings) as ReviewFinding[],
    feedback: row.feedback_tag === null || row.feedback_updated_at === null
      ? null
      : row.feedback_tag === 'Useful'
        ? { _tag: 'Useful', reason: row.feedback_reason, updatedAt: row.feedback_updated_at }
        : { _tag: row.feedback_tag, reason: row.feedback_reason ?? '', updatedAt: row.feedback_updated_at },
    gatePublication: row.gate_publication_id === null
      ? { _tag: 'Unpublished' }
      : { _tag: 'Published', publicationId: row.gate_publication_id },
    publications,
    // Null covers every run recorded before the Reasoning effort band existed.
    reasoningEffort: reasoningEffortFromRow(row.reasoning_effort),
    // Null covers every run recorded before the Review named its coverage.
    checked: row.checked ?? null,
    notChecked: row.not_checked ?? null,
  }
}

function reviewAgentFromRow(row: DashboardReviewRunRow, publications: ReviewPublication[]): Extract<DashboardAgent, { _tag: 'ReviewAgent' }> {
  return {
    _tag: 'ReviewAgent',
    role: 'adversarial_review',
    repositoryUrl: `https://github.com/${row.repository}`,
    title: row.title,
    author: row.author,
    subjectUrl: row.subject_url,
    commitUrl: `https://github.com/${row.head_repository}/commit/${row.head_sha}`,
    pullRequestStatus: { _tag: 'Unknown' },
    updatedAt: row.completed_at,
    ...reviewRunFromRow(row, publications),
  }
}

function taskStateFromRow(row: TaskRow): TaskState {
  switch (row.state_tag) {
    case 'Queued':
      return { _tag: 'Queued' }
    case 'ActionRequired':
      if (row.reason === null)
        throw new Error(`Task ${row.id} has no attention reason.`)
      return { _tag: 'ActionRequired', reason: row.reason }
    case 'Running':
      if (row.worker_id === null || row.lease_expires_at === null)
        throw new Error(`Task ${row.id} has an invalid running state.`)
      return {
        _tag: 'Running',
        workerId: row.worker_id,
        fence: row.fence,
        leaseExpiresAt: row.lease_expires_at,
      }
    case 'Publishing':
      if (row.command_id === null)
        throw new Error(`Task ${row.id} has no publication command.`)
      return { _tag: 'Publishing', commandId: row.command_id }
    case 'Completed':
      if (row.evidence === null)
        throw new Error(`Task ${row.id} has no completion evidence.`)
      return { _tag: 'Completed', evidence: row.evidence }
    case 'Failed':
      if (row.reason === null)
        throw new Error(`Task ${row.id} has no failure reason.`)
      return { _tag: 'Failed', reason: row.reason }
    case 'Superseded':
      if (row.reason === null)
        throw new Error(`Task ${row.id} has no supersession reason.`)
      return { _tag: 'Superseded', reason: row.reason }
  }
}

function githubSubjectFromRow(row: SubjectRow): GitHubItem {
  const base = {
    repository: row.repository,
    number: row.github_number,
    state: row.state,
    title: row.title,
    author: row.author,
    url: row.url,
    createdAt: row.github_created_at,
    updatedAt: row.github_updated_at,
  }

  if (row.kind === 'issue') {
    return {
      ...base,
      kind: 'issue',
      approvalLabels: [],
      contentDigest: row.content_digest ?? row.revision_id,
      routineFiled: false,
      routineTracking: false,
    }
  }

  if (row.draft === null || row.base_sha === null || row.head_sha === null || row.head_repository === null || row.head_ref === null || row.merge_state === null)
    throw new Error(`Pull request ${row.repository}#${row.github_number} has incomplete state.`)

  return {
    ...base,
    kind: 'pull_request',
    approvalLabels: [],
    autoMerge: false,
    mergedAt: row.merged_at,
    draft: row.draft === 1,
    baseSha: row.base_sha,
    headSha: row.head_sha,
    headRepository: row.head_repository,
    headRef: row.head_ref,
    mergeState: row.merge_state,
    purpose: row.purpose_tag === 'BaselineRepair' && row.purpose_base_sha_prefix !== undefined && row.purpose_base_sha_prefix !== null
      ? { _tag: 'BaselineRepair', baseShaPrefix: row.purpose_base_sha_prefix }
      : { _tag: 'Change' },
  }
}

function selectionMode(database: DatabaseSync): SelectionMode {
  const row = database.prepare('SELECT selection_mode FROM agent_control WHERE singleton = 1').get() as { selection_mode: SelectionMode }
  return row.selection_mode
}

function isTrustedContributorRow(database: DatabaseSync, author: string): boolean {
  return database.prepare(`
    SELECT 1 FROM trusted_contributors WHERE lower(login) = lower(?) AND enabled = 1
  `).get(author) !== undefined
}

/**
 * Manual Selection mode requires Approval for every pull request, whoever
 * opened it. Auto skips Approval for writable authors and trusted contributors.
 */
function requiresPullRequestApproval(database: DatabaseSync, mapping: RepositoryMapping, author: string): boolean {
  return mapping.pullRequestReview
    && (selectionMode(database) === 'manual' || (!isTrustedAuthor(mapping, author) && !isTrustedContributorRow(database, author)))
}

/**
 * Repair writes to pull request branches, so across-repository contributor
 * trust never waives Repair Approval.
 */
function requiresPullRequestRepairApproval(database: DatabaseSync, mapping: RepositoryMapping, author: string): boolean {
  return mapping.pullRequestReview
    && (selectionMode(database) === 'manual' || !isTrustedAuthor(mapping, author))
}

function isTrustedAuthor(mapping: RepositoryMapping, author: string): boolean {
  return mapping.writablePullRequestAuthors.some(candidate => candidate.toLowerCase() === author.toLowerCase())
}

/** An issue the service filed for a Routine carries no outside text, so it never waits for a person. */
function requiresIssueWorkApproval(mapping: RepositoryMapping, issue: { author: string, routineFiled: boolean }): boolean {
  return !issue.routineFiled && !isTrustedAuthor(mapping, issue.author)
}

/** An Approval names one exact issue state. A new Revision needs a new one. */
function hasIssueApproval(database: DatabaseSync, subjectId: number, revisionId: string): boolean {
  return database.prepare(`
    SELECT 1 FROM issue_approvals WHERE subject_id = ? AND revision_id = ?
  `).get(subjectId, revisionId) !== undefined
}

function pullRequestApprovalState(database: DatabaseSync, input: {
  mapping: RepositoryMapping
  author: string
  reviewApprovedAt: string | null
}): PullRequestApprovalState {
  const reviewRequired = requiresPullRequestApproval(database, input.mapping, input.author)
  if (reviewRequired && input.reviewApprovedAt === null)
    return { _tag: 'ReviewRequired' }
  return reviewRequired
    ? { _tag: 'ReviewApproved', approvedAt: input.reviewApprovedAt as string }
    : { _tag: 'NotRequired' }
}

function subjectFromRow(database: DatabaseSync, row: DashboardSubjectRow): ItemSummary {
  const subject = githubSubjectFromRow(row)
  const dismissed = row.dismissed === 1
  if (subject.kind === 'issue') {
    return {
      ...subject,
      revisionId: row.revision_id,
      observedAt: row.observed_at,
      dismissed,
    }
  }
  return {
    ...subject,
    revisionId: row.revision_id,
    observedAt: row.observed_at,
    dismissed,
    approval: pullRequestApprovalState(database, {
      mapping: JSON.parse(row.policy_json) as RepositoryMapping,
      author: row.author,
      reviewApprovedAt: row.review_approved_at,
    }),
    ...(row.triage_outcome === null || row.triage_reason === null
      ? {}
      : {
          triage: { outcome: row.triage_outcome, reason: row.triage_reason },
        }),
  }
}

function taskFromRow(row: TaskRow): DashboardTask {
  const base = {
    id: row.id,
    repository: row.repository,
    revisionId: row.revision_id,
    state: taskStateFromRow(row),
    updatedAt: row.updated_at,
    recoveryAttempts: row.recovery_attempts,
    progress: { percent: row.progress_percent, label: row.progress_label },
  }
  if (row.kind === 'issue_triage' || row.kind === 'issue_work')
    return { ...base, kind: row.kind, issueNumber: row.github_number } satisfies IssueTriageTask | IssueWorkTask
  return { ...base, kind: row.kind, pullRequestNumber: row.github_number } satisfies ConflictResolutionTask | ReviewFixTask | BaselineRepairTask | AdversarialReviewTask
}

function activeAgentFromRow(row: ActiveAgentRow, provider: AgentProviderName): Extract<DashboardAgent, { _tag: 'ActiveAgent' }> {
  const taskState = taskStateFromRow(row)
  if (taskState._tag !== 'Running' && taskState._tag !== 'Publishing')
    throw new Error(`Task ${row.id} is not active.`)
  const head = row.head_sha === null || row.head_repository === null
    ? {}
    : {
        headSha: row.head_sha,
        commitUrl: `https://github.com/${row.head_repository}/commit/${row.head_sha}`,
      }
  return {
    _tag: 'ActiveAgent',
    id: row.id,
    provider,
    role: row.kind === 'resolve_conflict'
      ? 'conflict_resolution'
      : row.kind,
    session: row.session_id === null
      ? { _tag: 'Starting' }
      : { _tag: 'Connected', id: row.session_id },
    repository: row.repository,
    repositoryUrl: `https://github.com/${row.repository}`,
    subjectKind: row.subject_kind,
    itemNumber: row.github_number,
    title: row.title,
    author: row.author,
    subjectUrl: row.subject_url,
    ...head,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    progress: { percent: row.progress_percent, label: row.progress_label },
    // Activity is ephemeral runtime state, so the app layer attaches it, not the journal.
    activity: [],
    state: taskState._tag === 'Running'
      ? {
          _tag: 'Working',
          workerId: taskState.workerId,
          fence: taskState.fence,
          leaseExpiresAt: taskState.leaseExpiresAt,
        }
      : { _tag: 'Publishing', commandId: taskState.commandId },
  }
}

function queuePriority(entry: UnpositionedQueueEntry): number {
  switch (entry.state._tag) {
    case 'Active': return 0
    case 'ActionRequired': return 10
    case 'AwaitingApproval': return 20
    case 'Queued': return 30
    case 'Pending': return 60
  }
}

function failedQueueState(reason: string, recoveryAttempts?: number): QueueState {
  // A Task the controller can still requeue is Pending. An exhausted failure is
  // never requeued, so it needs a person and reads ActionRequired.
  const recoverable = canRecoverFailure({ message: reason }, recoveryAttempts ?? 0)
  return recoverable
    ? { _tag: 'Pending', reason: `${reason} The controller will retry.` }
    : { _tag: 'ActionRequired', reason }
}

function isProviderCircuitPause(reason: string): boolean {
  return reason.includes('The Agent provider circuit is open.')
    || reason.includes('Another Agent Task owns the provider health canary.')
}

const REPAIR_ROUND_LIMIT = 2

function triageDecider(reason: string): { _tag: 'Rule' } | { _tag: 'Model', confidence: number | null } {
  if (reason.startsWith('rule: '))
    return { _tag: 'Rule' }
  const match = /confidence (\d+(?:\.\d+)?)/.exec(reason)
  return {
    _tag: 'Model',
    confidence: match?.[1] === undefined
      ? null
      : Number(match[1]),
  }
}

function dashboardQueue(
  items: ItemSummary[],
  tasks: DashboardTask[],
  reviewAgents: Array<Extract<DashboardAgent, { _tag: 'ReviewAgent' }>>,
  mappings: Map<string, RepositoryMapping>,
  rejectedIssueWorkResults: Map<string, number>,
  openPullRequestsByRepository: Map<string, number>,
  currentSelectionMode: SelectionMode,
  globalPullRequestLimit: { count: number, maximum: number },
  reviewResolutions: Map<string, ReviewResolution>,
  desiredReviewOutcomes: Map<string, ReviewDesiredOutcome>,
  issueApprovals: Set<string> = new Set(),
  batchReservationReasons: Map<string, string> = new Map(),
  stoppedReviews: Set<string> = new Set(),
  trustedContributors: ReadonlySet<string> = new Set(),
  routineTrackingIssues: ReadonlySet<string> = new Set(),
): QueueEntry[] {
  const currentTasks = new Map<string, DashboardTask>()
  tasks.forEach((task) => {
    const itemNumber = task.kind === 'issue_triage' || task.kind === 'issue_work'
      ? task.issueNumber
      : task.pullRequestNumber
    const key = `${task.repository}:${itemNumber}:${task.revisionId}:${task.kind}`
    if (!currentTasks.has(key))
      currentTasks.set(key, task)
  })
  const currentReviews = new Map<string, Extract<DashboardAgent, { _tag: 'ReviewAgent' }>>()
  reviewAgents.forEach((agent) => {
    const key = `${agent.repository}:${agent.pullRequestNumber}:${agent.revisionId}`
    if (!currentReviews.has(key))
      currentReviews.set(key, agent)
  })

  const entries = items.flatMap((subject): UnpositionedQueueEntry[] => {
    const mapping = mappings.get(subject.repository)
    if (mapping === undefined)
      return []
    const base = {
      revisionId: subject.revisionId,
      repository: subject.repository,
      repositoryUrl: `https://github.com/${subject.repository}`,
      number: subject.number,
      title: subject.title,
      author: subject.author,
      subjectUrl: subject.url,
      createdAt: subject.createdAt,
      updatedAt: subject.observedAt,
    }
    if (subject.kind === 'issue') {
      const work = currentTasks.get(`${subject.repository}:${subject.number}:${subject.revisionId}:issue_work`)
      if (work?.kind === 'issue_work') {
        switch (work.state._tag) {
          case 'Running':
          case 'Publishing': return [
            {
              ...base,
              kind: 'issue',
              state: { _tag: 'Active', work: 'issue_work' },
            },
          ]
          case 'Queued': {
            const limit = mapping.maxOpenPullRequests
            const openPullRequests = openPullRequestsByRepository.get(subject.repository) ?? 0
            if (currentSelectionMode === 'auto') {
              const blocked = limit !== null && openPullRequests >= limit
                ? { name: subject.repository, count: openPullRequests, maximum: limit }
                : globalPullRequestLimit.count >= globalPullRequestLimit.maximum
                  ? { name: 'The service', ...globalPullRequestLimit }
                  : null
              if (blocked !== null) {
                const pullRequests = blocked.count === 1
                  ? 'pull request'
                  : 'pull requests'
                return [
                  {
                    ...base,
                    kind: 'issue',
                    state: {
                      _tag: 'ActionRequired',
                      reason: `${blocked.name} has ${blocked.count} open automated ${pullRequests}; its limit is ${blocked.maximum}. Merge or close a pull request to start Issue work.`,
                    },
                  },
                ]
              }
            }
            // A Batch reservation must not hide the limit that prevents its next claim.
            const reserved = batchReservationReasons.get(work.id)
            if (reserved !== undefined) {
              return [
                {
                  ...base,
                  kind: 'issue',
                  state: { _tag: 'Pending', reason: reserved },
                },
              ]
            }
            return [
              {
                ...base,
                kind: 'issue',
                state: { _tag: 'Queued', work: 'issue_work' },
              },
            ]
          }
          case 'ActionRequired': {
            const rejectedResults = rejectedIssueWorkResults.get(work.id)
            const reason = rejectedResults === undefined
              ? work.state.reason
              : `Issue work stopped after ${rejectedResults} invalid pull request titles or descriptions. Update the issue to start fresh Issue triage.`
            return [
              {
                ...base,
                kind: 'issue',
                state: { _tag: 'ActionRequired', reason },
              },
            ]
          }
          case 'Failed': return [
            {
              ...base,
              kind: 'issue',
              state: failedQueueState(work.state.reason, work.recoveryAttempts),
            },
          ]
          case 'Completed': return [
            {
              ...base,
              kind: 'issue',
              state: { _tag: 'Pending', reason: work.state.evidence },
            },
          ]
          case 'Superseded':
            if (work.state.reason !== freshIssueTriageReason) {
              return [
                {
                  ...base,
                  kind: 'issue',
                  state: {
                    _tag: work.state.reason === 'Cancelled from the dashboard.'
                      ? 'Pending'
                      : 'ActionRequired',
                    reason: work.state.reason,
                  },
                },
              ]
            }
            break
        }
      }
      const task = currentTasks.get(`${subject.repository}:${subject.number}:${subject.revisionId}:issue_triage`)
      const awaitingWorkApproval = (): UnpositionedQueueEntry[] => {
        if (
          !canWorkIssues(mapping)
          || routineTrackingIssues.has(`${subject.repository}:${subject.number}`)
          || !requiresIssueWorkApproval(mapping, subject)
          || issueApprovals.has(`${subject.repository}:${subject.number}:${subject.revisionId}`)
        ) {
          return []
        }
        return [
          {
            ...base,
            kind: 'issue',
            state: { _tag: 'AwaitingApproval', kind: 'issue_work' },
          },
        ]
      }
      if (task?.kind !== 'issue_triage')
        return awaitingWorkApproval()
      switch (task.state._tag) {
        case 'Running': return [
          {
            ...base,
            kind: 'issue',
            state: { _tag: 'Active', work: 'issue_triage' },
          },
        ]
        case 'Queued': {
          const awaiting = requiresIssueWorkApproval(mapping, subject)
            && !trustedContributors.has(subject.author.toLowerCase())
            && !issueApprovals.has(`${subject.repository}:${subject.number}:${subject.revisionId}`)
          return [
            {
              ...base,
              kind: 'issue',
              state: awaiting
                ? { _tag: 'AwaitingApproval', kind: 'issue_triage' }
                : { _tag: 'Queued', work: 'issue_triage' },
            },
          ]
        }
        case 'ActionRequired': return [
          {
            ...base,
            kind: 'issue',
            state: { _tag: 'ActionRequired', reason: task.state.reason },
          },
        ]
        case 'Failed': return [
          {
            ...base,
            kind: 'issue',
            state: failedQueueState(task.state.reason, task.recoveryAttempts),
          },
        ]
        case 'Completed': {
          const triage = JSON.parse(task.state.evidence) as { _tag?: unknown, nextAction?: unknown }
          if (triage._tag === 'READY_TO_IMPLEMENT' && canWorkIssues(mapping)) {
            return [
              {
                ...base,
                kind: 'issue',
                state: { _tag: 'AwaitingApproval', kind: 'issue_work' },
              },
            ]
          }
          if (triage._tag === 'NEEDS_INFO') {
            return [
              {
                ...base,
                kind: 'issue',
                state: {
                  _tag: 'ActionRequired',
                  reason: typeof triage.nextAction === 'string'
                    ? triage.nextAction
                    : 'The issue needs more information.',
                },
              },
            ]
          }
          if (triage._tag === 'READY_TO_SPEC') {
            return [
              {
                ...base,
                kind: 'issue',
                state: { _tag: 'ActionRequired', reason: `Ready to spec. ${typeof triage.nextAction === 'string'
                  ? triage.nextAction
                  : 'Write the specification before implementation.'}` },
              },
            ]
          }
          return []
        }
        case 'Superseded': return awaitingWorkApproval()
        case 'Publishing': throw new Error('Issue triage cannot enter publication state.')
      }
      return []
    }

    const pullRequest = {
      ...base,
      kind: 'pull_request' as const,
      headSha: subject.headSha,
      commitUrl: `https://github.com/${subject.headRepository}/commit/${subject.headSha}`,
    }
    const key = `${subject.repository}:${subject.number}:${subject.revisionId}`
    const task = currentTasks.get(`${key}:resolve_conflict`)
    if (task?.kind === 'resolve_conflict') {
      switch (task.state._tag) {
        case 'Running':
        case 'Publishing': return [
          {
            ...pullRequest,
            state: { _tag: 'Active', work: 'conflict_resolution' },
          },
        ]
        case 'ActionRequired': return [
          {
            ...pullRequest,
            state: { _tag: 'ActionRequired', reason: task.state.reason, work: 'conflict_resolution' },
          },
        ]
        case 'Failed': {
          // An exhausted failure reads like a controller error. The card still
          // owes Harlan one step, and merging by hand always works.
          const state = failedQueueState(task.state.reason, task.recoveryAttempts)
          return [
            {
              ...pullRequest,
              state: state._tag === 'ActionRequired'
                ? { _tag: 'ActionRequired', reason: `${state.reason} ${conflictByHandStep(mapping, subject)}`, work: 'conflict_resolution' }
                : state,
            },
          ]
        }
        case 'Queued': return [
          {
            ...pullRequest,
            state: { _tag: 'Queued', work: 'conflict_resolution' },
          },
        ]
        case 'Completed': return [
          {
            ...pullRequest,
            state: { _tag: 'Pending', reason: 'Waiting for GitHub to report the updated head.' },
          },
        ]
        case 'Superseded': break
      }
    }
    const baseline = currentTasks.get(`${key}:baseline_repair`)
    if (baseline?.kind === 'baseline_repair') {
      switch (baseline.state._tag) {
        case 'Running':
        case 'Publishing': return [
          {
            ...pullRequest,
            state: { _tag: 'Active', work: 'baseline_repair' },
          },
        ]
        case 'Queued': return [
          {
            ...pullRequest,
            state: { _tag: 'Queued', work: 'baseline_repair' },
          },
        ]
        case 'ActionRequired': return [
          {
            ...pullRequest,
            state: { _tag: 'ActionRequired', reason: baseline.state.reason },
          },
        ]
        case 'Failed': return [
          {
            ...pullRequest,
            state: failedQueueState(baseline.state.reason, baseline.recoveryAttempts),
          },
        ]
        case 'Completed': return [
          {
            ...pullRequest,
            state: { _tag: 'Pending', reason: 'Waiting for GitHub to report the Baseline repair pull request.' },
          },
        ]
        case 'Superseded': break
      }
    }
    if (subject.draft) {
      return [
        {
          ...pullRequest,
          state: { _tag: 'Pending', reason: 'Draft pull request.' },
        },
      ]
    }
    if (subject.mergeState === 'conflicting') {
      // No live conflict Task exists. Name the rule that stops one, never a
      // switch that may be on.
      const boundary = conflictWriteBoundary(mapping, subject)
      const reason = boundary === null
        ? `No conflict resolution is running for this head commit. ${conflictByHandStep(mapping, subject)} A new head commit starts another.`
        : conflictStopReason({ _tag: 'Boundary', boundary }, mapping, subject)
      return [
        {
          ...pullRequest,
          state: { _tag: 'ActionRequired', reason, work: 'conflict_resolution' },
        },
      ]
    }
    if (subject.mergeState === 'unknown') {
      return [
        {
          ...pullRequest,
          state: { _tag: 'Pending', reason: 'Waiting for mergeability.' },
        },
      ]
    }
    if (subject.approval._tag === 'ReviewRequired') {
      return [
        {
          ...pullRequest,
          state: { _tag: 'AwaitingApproval', kind: 'review' },
        },
      ]
    }

    if (stoppedReviews.has(`${subject.repository}:${subject.number}:${subject.headSha}`))
      return []

    const reviewTask = currentTasks.get(`${key}:adversarial_review`)
    const fixTask = currentTasks.get(`${key}:review_fix`)
    if (fixTask?.kind === 'review_fix') {
      switch (fixTask.state._tag) {
        case 'Running':
        case 'Publishing': return [
          {
            ...pullRequest,
            state: { _tag: 'Active', work: 'review_fix' },
          },
        ]
        case 'Queued': return [
          {
            ...pullRequest,
            state: { _tag: 'Queued', work: 'review_fix' },
          },
        ]
        case 'ActionRequired': return [
          {
            ...pullRequest,
            state: { _tag: 'ActionRequired', reason: fixTask.state.reason },
          },
        ]
        case 'Failed': return [
          {
            ...pullRequest,
            state: failedQueueState(fixTask.state.reason, fixTask.recoveryAttempts),
          },
        ]
        case 'Completed': return [
          {
            ...pullRequest,
            state: { _tag: 'Pending', reason: 'Waiting for GitHub to report the repaired head commit.' },
          },
        ]
        case 'Superseded': break
      }
    }

    const review = currentReviews.get(key)
    if (
      reviewTask?.kind === 'adversarial_review'
      && (review === undefined || (reviewTask.updatedAt > review.completedAt && reviewTask.progress.percent < RESULT_PHASE_RANK))
    ) {
      if (reviewTask.state._tag === 'Running') {
        return [
          {
            ...pullRequest,
            state: { _tag: 'Active', work: 'adversarial_review' },
          },
        ]
      }
      if (reviewTask.state._tag === 'Queued') {
        return [
          {
            ...pullRequest,
            state: { _tag: 'Queued', work: 'adversarial_review' },
          },
        ]
      }
    }

    const desiredOutcome = desiredReviewOutcomes.get(key)
    if (desiredOutcome === 'READY' || desiredOutcome === 'EXISTING' || desiredOutcome === 'SKIPPED')
      return []
    if (desiredOutcome === 'PENDING' || desiredOutcome === 'WAITING') {
      return [
        {
          ...pullRequest,
          state: {
            _tag: 'Pending',
            reason: desiredOutcome === 'WAITING'
              ? 'Waiting for Baseline repair.'
              : 'Review gates are waiting.',
          },
        },
      ]
    }

    const resolution = reviewResolutions.get(key)
    if (resolution?._tag === 'ExistingReview' || resolution?._tag === 'ReviewSkipped')
      return []
    if (resolution?._tag === 'WaitingForBaselineRepair') {
      return [
        {
          ...pullRequest,
          state: { _tag: 'Pending', reason: 'Waiting for Baseline repair.' },
        },
      ]
    }
    if (resolution?._tag === 'UnknownNeedsReconciliation') {
      return [
        {
          ...pullRequest,
          state: { _tag: 'ActionRequired', reason: resolution.reason },
        },
      ]
    }

    if (review?.outcome._tag === 'Ready')
      return []
    if (desiredOutcome === 'BLOCKED' || review?.outcome._tag === 'Blocked') {
      const findings = (review?.findings ?? []).filter(candidate => candidate._tag === 'Open')
      const finding = findings[0]
      const count = findings.length
      const prefix = count === 1
        ? 'Automated review found 1 open review issue.'
        : `Automated review found ${count} open review issues.`
      return [
        {
          ...pullRequest,
          state: {
            _tag: 'ActionRequired',
            reason: finding?._tag === 'Open'
              ? `${prefix}${count > 1
                ? ' First:'
                : ''} ${finding.summary} Next: ${finding.nextAction}`
              : 'Automated review is BLOCKED. Open GitHub for details.',
          },
        },
      ]
    }
    if (review?.outcome._tag === 'Pending') {
      return [
        {
          ...pullRequest,
          state: { _tag: 'Pending', reason: 'Review gates are waiting.' },
        },
      ]
    }
    if (reviewTask?.kind !== 'adversarial_review')
      return []
    switch (reviewTask.state._tag) {
      case 'Running':
      case 'Queued': throw new Error('Active review Tasks were handled before historical review results.')
      case 'ActionRequired': return [
        {
          ...pullRequest,
          state: { _tag: 'ActionRequired', reason: reviewTask.state.reason },
        },
      ]
      case 'Failed': return [
        {
          ...pullRequest,
          state: failedQueueState(reviewTask.state.reason, reviewTask.recoveryAttempts),
        },
      ]
      case 'Completed': return [
        {
          ...pullRequest,
          state: { _tag: 'Pending', reason: 'The review result is being recorded.' },
        },
      ]
      case 'Superseded': return []
      case 'Publishing': throw new Error('Adversarial review cannot enter publication state.')
    }
    return []
  })

  return entries
    .sort((left, right) => queuePriority(left) - queuePriority(right)
      || (mappings.get(right.repository)?.priority ?? 0) - (mappings.get(left.repository)?.priority ?? 0)
      || left.createdAt.localeCompare(right.createdAt))
    .map((entry, index) => ({ ...entry, position: index + 1 }))
}

interface WorkflowEventInput {
  stream: WorkflowEventStream
  event: string
  entityId: string
  repository?: string | null
  itemNumber?: number | null
  revisionId?: string | null
  taskId?: string | null
  from: string | null
  to: string
  reason?: string | null
  attempt?: number
  fence?: number
  usage?: AgentTokenUsage | null
  durationMilliseconds?: number | null
  at: string
}

interface WorkflowScope {
  repository: string | null
  item_number: number | null
  revision_id: string | null
  task_id: string | null
  attempts: number
}

interface ProviderCircuitRow {
  id: string
  provider: AgentProviderName
  credential: string
  model: string
  failure_class: ProviderFailureClass
  state_tag: 'Closed' | 'Open' | 'HalfOpen'
  failures: number
  retry_at: string | null
  canary_worker_id: string | null
  canary_fence: number
  canary_lease_expires_at: string | null
  last_detail: string
  updated_at: string
}

function providerCircuitFromRow(row: ProviderCircuitRow): ProviderCircuit {
  const state = row.state_tag === 'Open'
    ? { _tag: 'Open' as const, retryAt: row.retry_at ?? row.updated_at }
    : row.state_tag === 'HalfOpen'
      ? {
          _tag: 'HalfOpen' as const,
          workerId: row.canary_worker_id ?? '',
          fence: row.canary_fence,
          leaseExpiresAt: row.canary_lease_expires_at ?? row.updated_at,
        }
      : { _tag: 'Closed' as const }
  return {
    id: row.id,
    provider: row.provider,
    credential: row.credential,
    model: row.model,
    failureClass: row.failure_class,
    failures: row.failures,
    state,
    lastDetail: row.last_detail,
    updatedAt: row.updated_at,
  }
}

function recordProviderCircuitEvent(database: DatabaseSync, row: ProviderCircuitRow, event: string, from: string | null, to: string, at: string, reason?: string): void {
  recordWorkflowEvent(database, {
    stream: 'provider_circuit',
    event,
    entityId: row.id,
    taskId: row.canary_worker_id,
    from,
    to,
    ...(reason === undefined
      ? {}
      : { reason }),
    attempt: row.failures,
    fence: row.canary_fence,
    at,
  })
}

function telemetryReason(reason: string | null | undefined): string | null {
  if (reason === null || reason === undefined)
    return null
  return truncateOutput(redactSecrets(reason)).replace(/\s+/g, ' ').trim()
}

/**
 * A trial event stores its reading as JSON in `reason`: a shadow reading, or
 * an Auto merge hold. It is a measurement, never a failure, so the failure
 * queries leave it out.
 */
const trialEvent = '(event GLOB \'*_shadow\' OR event = \'auto_merge_hold\')'
const workflowFailureCondition = `((reason IS NOT NULL OR attempt > 1) AND NOT ${trialEvent})`

function recordWorkflowEvent(database: DatabaseSync, input: WorkflowEventInput): void {
  const previous = database.prepare(`
    SELECT occurred_at FROM workflow_events
    WHERE stream = ? AND entity_id = ?
    ORDER BY occurred_at DESC, id DESC LIMIT 1
  `).get(input.stream, input.entityId) as { occurred_at: string } | undefined
  const elapsed = previous === undefined
    ? null
    : Date.parse(input.at) - Date.parse(previous.occurred_at)
  const measuredDuration = elapsed === null || !Number.isFinite(elapsed)
    ? null
    : Math.max(0, elapsed)
  const duration = input.durationMilliseconds === undefined
    ? measuredDuration
    : input.durationMilliseconds
  database.prepare(`
    INSERT INTO workflow_events (
      stream, event, entity_id, repository, item_number, revision_id, task_id,
      from_state, to_state, reason, attempt, fence, duration_ms, usage, occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.stream,
    input.event,
    input.entityId,
    input.repository ?? null,
    input.itemNumber ?? null,
    input.revisionId ?? null,
    input.taskId ?? null,
    input.from,
    input.to,
    telemetryReason(input.reason),
    input.attempt ?? 0,
    input.fence ?? 0,
    duration,
    input.usage === undefined || input.usage === null
      ? null
      : JSON.stringify(input.usage),
    input.at,
  )
}

function workflowTransitionEvent(from: string | null, to: string): string {
  if (from === null)
    return 'Opened'
  if (to === 'Running')
    return 'Claimed'
  if ((to === 'Queued' || to === 'Pending') && from === 'Running')
    return 'Retrying'
  return to
}

function taskWorkflowScope(database: DatabaseSync, table: 'tasks' | 'worker_tasks', taskId: string): WorkflowScope {
  return database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number AS item_number,
      ${table}.revision_id, ${table}.id AS task_id,
      ${table}.attempts AS attempts
    FROM ${table}
    JOIN subjects ON subjects.id = ${table}.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE ${table}.id = ?
  `).get(taskId) as unknown as WorkflowScope
}

function publicationWorkflowScope(database: DatabaseSync, commandId: string): WorkflowScope {
  return database.prepare(`
    SELECT COALESCE(item_repositories.github, routines.repository) AS repository,
      subjects.github_number AS item_number, tasks.revision_id,
      publication_commands.task_id, publication_commands.attempts
    FROM publication_commands
    LEFT JOIN tasks ON tasks.id = publication_commands.task_id
    LEFT JOIN subjects ON subjects.id = tasks.subject_id
    LEFT JOIN repositories AS item_repositories ON item_repositories.id = subjects.repository_id
    LEFT JOIN routine_runs ON routine_runs.id = publication_commands.routine_run_id
    LEFT JOIN routines ON routines.id = routine_runs.routine_id
    WHERE publication_commands.id = ?
  `).get(commandId) as unknown as WorkflowScope
}

function issueTriageStatusWorkflowScope(database: DatabaseSync, commandId: string): WorkflowScope {
  return database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number AS item_number,
      issue_triage_comment_commands.revision_id, issue_triage_comment_commands.task_id,
      issue_triage_comment_commands.fence AS attempts
    FROM issue_triage_comment_commands
    JOIN worker_tasks ON worker_tasks.id = issue_triage_comment_commands.task_id
    JOIN subjects ON subjects.id = worker_tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE issue_triage_comment_commands.id = ?
  `).get(commandId) as unknown as WorkflowScope
}

function recordIssueTriageStatusEvent(database: DatabaseSync, input: {
  commandId: string
  event: string
  from: string | null
  to: string
  at: string
  reason?: string | null
  fence?: number
}): void {
  const scope = issueTriageStatusWorkflowScope(database, input.commandId)
  recordWorkflowEvent(database, {
    stream: 'issue_triage_status',
    event: input.event,
    entityId: input.commandId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    revisionId: scope.revision_id,
    taskId: scope.task_id,
    from: input.from,
    to: input.to,
    ...(input.reason === undefined
      ? {}
      : { reason: input.reason }),
    attempt: input.fence ?? scope.attempts,
    fence: input.fence ?? scope.attempts,
    at: input.at,
  })
}

function reviewStatusWorkflowScope(database: DatabaseSync, commandId: string): WorkflowScope {
  return database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number AS item_number,
      review_status_commands.revision_id, review_status_commands.task_id,
      review_status_commands.fence AS attempts
    FROM review_status_commands
    LEFT JOIN worker_tasks
      ON review_status_commands.task_kind = 'adversarial_review'
      AND worker_tasks.id = review_status_commands.task_id
    LEFT JOIN tasks
      ON review_status_commands.task_kind = 'review_fix'
      AND tasks.id = review_status_commands.task_id
    JOIN revisions AS status_revision ON status_revision.id = review_status_commands.revision_id
    JOIN subjects ON subjects.id = COALESCE(worker_tasks.subject_id, tasks.subject_id,
      CASE WHEN review_status_commands.task_kind = 'existing_review' THEN status_revision.subject_id END)
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE review_status_commands.id = ?
  `).get(commandId) as unknown as WorkflowScope
}

function recordReviewStatusEvent(database: DatabaseSync, input: {
  commandId: string
  event: string
  from: string | null
  to: string
  at: string
  reason?: string | null
  fence?: number
}): void {
  const scope = reviewStatusWorkflowScope(database, input.commandId)
  recordWorkflowEvent(database, {
    stream: 'review_status',
    event: input.event,
    entityId: input.commandId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    revisionId: scope.revision_id,
    taskId: scope.task_id,
    from: input.from,
    to: input.to,
    ...(input.reason === undefined
      ? {}
      : { reason: input.reason }),
    attempt: input.fence ?? scope.attempts,
    fence: input.fence ?? scope.attempts,
    at: input.at,
  })
}

function supersedeUnauthorizedReviewStatuses(database: DatabaseSync, at: string): void {
  const reason = 'Repository policy no longer permits this automated review.'
  const commands = database.prepare(`
    SELECT review_status_commands.id, review_status_commands.fence
    FROM review_status_commands
    LEFT JOIN worker_tasks
      ON review_status_commands.task_kind = 'adversarial_review'
      AND worker_tasks.id = review_status_commands.task_id
    LEFT JOIN tasks
      ON review_status_commands.task_kind = 'review_fix'
      AND tasks.id = review_status_commands.task_id
    JOIN revisions AS status_revision ON status_revision.id = review_status_commands.revision_id
    JOIN subjects ON subjects.id = COALESCE(worker_tasks.subject_id, tasks.subject_id,
      CASE WHEN review_status_commands.task_kind = 'existing_review' THEN status_revision.subject_id END)
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE review_status_commands.state_tag = 'Pending'
      AND (
        repositories.enabled = 0
        OR json_extract(repositories.policy_json, '$.pullRequestReview') != 1
      )
  `).all() as unknown as Array<{ id: string, fence: number }>
  const supersede = database.prepare(`
    UPDATE review_status_commands
    SET state_tag = 'Superseded', reason = ?, worker_id = NULL,
      lease_expires_at = NULL, updated_at = ?
    WHERE id = ? AND state_tag = 'Pending' AND fence = ?
  `)
  commands.forEach((command) => {
    if (supersede.run(reason, at, command.id, command.fence).changes !== 1)
      return
    recordReviewStatusEvent(database, {
      commandId: command.id,
      event: 'PolicySuperseded',
      from: 'Pending',
      to: 'Superseded',
      reason,
      fence: command.fence,
      at,
    })
  })
}

function routineWorkflowScope(database: DatabaseSync, runId: string): WorkflowScope {
  return database.prepare(`
    SELECT routines.repository, NULL AS item_number, NULL AS revision_id,
      routine_runs.id AS task_id, routine_runs.attempts
    FROM routine_runs
    JOIN routines ON routines.id = routine_runs.routine_id
    WHERE routine_runs.id = ?
  `).get(runId) as unknown as WorkflowScope
}

function recordRoutineRunEvent(database: DatabaseSync, input: {
  runId: string
  event: string
  from: string | null
  to: string
  at: string
  reason?: string | null
  fence?: number
  usage?: AgentTokenUsage | null
}): void {
  const scope = routineWorkflowScope(database, input.runId)
  recordWorkflowEvent(database, {
    stream: 'routine_run',
    event: input.event,
    entityId: input.runId,
    repository: scope.repository,
    taskId: input.runId,
    from: input.from,
    to: input.to,
    ...(input.reason === undefined
      ? {}
      : { reason: input.reason }),
    attempt: scope.attempts,
    fence: input.fence ?? 0,
    ...(input.usage === undefined
      ? {}
      : { usage: input.usage }),
    at: input.at,
  })
}

function durableCommandScope(
  database: DatabaseSync,
  stream: 'candidate_issue' | 'routine_report',
  commandId: string,
): WorkflowScope {
  if (stream === 'candidate_issue') {
    return database.prepare(`
      SELECT repository, github_issue_number AS item_number, NULL AS revision_id,
        candidate_id AS task_id, attempts
      FROM candidate_issue_commands WHERE id = ?
    `).get(commandId) as unknown as WorkflowScope
  }
  return database.prepare(`
    SELECT routine_report_commands.repository,
      routines.tracking_issue_number AS item_number, NULL AS revision_id,
      routine_report_commands.run_id AS task_id, routine_report_commands.attempts
    FROM routine_report_commands
    LEFT JOIN routines ON routines.id = routine_report_commands.routine_id
    WHERE routine_report_commands.id = ?
  `).get(commandId) as unknown as WorkflowScope
}

function recordDurableCommandEvent(database: DatabaseSync, input: {
  stream: 'candidate_issue' | 'routine_report'
  commandId: string
  event: string
  from: string | null
  to: string
  at: string
  reason?: string | null
  fence?: number
}): void {
  const scope = durableCommandScope(database, input.stream, input.commandId)
  recordWorkflowEvent(database, {
    stream: input.stream,
    event: input.event,
    entityId: input.commandId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    taskId: scope.task_id,
    from: input.from,
    to: input.to,
    ...(input.reason === undefined
      ? {}
      : { reason: input.reason }),
    attempt: scope.attempts,
    fence: input.fence ?? 0,
    at: input.at,
  })
}

function recordTransition(database: DatabaseSync, input: {
  taskId: string
  from: TaskRow['state_tag'] | null
  to: TaskRow['state_tag']
  reason: string | null
  fence: number
  usage?: AgentTokenUsage | null
  at: string
}): void {
  database.prepare(`
    INSERT INTO task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(input.taskId, input.from, input.to, input.reason, input.fence, input.at)
  const scope = taskWorkflowScope(database, 'tasks', input.taskId)
  recordWorkflowEvent(database, {
    stream: 'task',
    event: workflowTransitionEvent(input.from, input.to),
    entityId: input.taskId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    revisionId: scope.revision_id,
    taskId: input.taskId,
    from: input.from,
    to: input.to,
    reason: input.reason,
    attempt: scope.attempts,
    fence: input.fence,
    ...(input.usage === undefined
      ? {}
      : { usage: input.usage }),
    at: input.at,
  })
}

function recordWorkerTransition(database: DatabaseSync, input: {
  taskId: string
  from: 'Queued' | 'ActionRequired' | 'Running' | 'Completed' | 'Failed' | 'Superseded' | null
  to: 'Queued' | 'ActionRequired' | 'Running' | 'Completed' | 'Failed' | 'Superseded'
  reason: string | null
  fence: number
  usage?: AgentTokenUsage | null
  at: string
}): void {
  database.prepare(`
    INSERT INTO worker_task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(input.taskId, input.from, input.to, input.reason, input.fence, input.at)
  const scope = taskWorkflowScope(database, 'worker_tasks', input.taskId)
  recordWorkflowEvent(database, {
    stream: 'worker_task',
    event: workflowTransitionEvent(input.from, input.to),
    entityId: input.taskId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    revisionId: scope.revision_id,
    taskId: input.taskId,
    from: input.from,
    to: input.to,
    reason: input.reason,
    attempt: scope.attempts,
    fence: input.fence,
    ...(input.usage === undefined
      ? {}
      : { usage: input.usage }),
    at: input.at,
  })
}

function recordPublicationEvent(database: DatabaseSync, input: {
  commandId: string
  from: 'Pending' | 'Running' | null
  to: 'Pending' | 'Running' | 'Published' | 'Failed' | 'Superseded'
  reason: string | null
  fence: number
  at: string
}): void {
  database.prepare(`
    INSERT INTO publication_events (command_id, from_tag, to_tag, reason, fence, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(input.commandId, input.from, input.to, input.reason, input.fence, input.at)
  const scope = publicationWorkflowScope(database, input.commandId)
  recordWorkflowEvent(database, {
    stream: 'publication',
    event: workflowTransitionEvent(input.from, input.to),
    entityId: input.commandId,
    repository: scope.repository,
    itemNumber: scope.item_number,
    revisionId: scope.revision_id,
    taskId: scope.task_id,
    from: input.from,
    to: input.to,
    reason: input.reason,
    attempt: scope.attempts,
    fence: input.fence,
    at: input.at,
  })
}

/** A combined publication requires every linked issue's current authority. */
const COMBINED_ISSUE_AUTHORITY_SQL = `NOT EXISTS (
  SELECT 1 FROM combined_issue_publications AS combined
  JOIN tasks AS companion ON companion.id = combined.task_id
  JOIN subjects AS issue ON issue.id = companion.subject_id
  JOIN revisions AS companion_revision ON companion_revision.id = companion.revision_id
  WHERE combined.command_id = publication_commands.id
    AND (
      companion.kind != 'issue_work'
      OR companion.state_tag != 'Queued'
      OR companion.revision_id != issue.current_revision_id
      OR json_extract(companion_revision.payload, '$.state') != 'open'
      OR EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = issue.id)
    )
)`

const COMBINED_ISSUE_REVOKED_REASON = 'A combined issue changed or was cancelled before publication.'
const RETIRED_ROUTINE_REASON = 'The Routine definition is retired.'

/** Supersedes any unpublished combined pull request linked to a companion Task that lost authority. */
function supersedeCombinedPublicationsForCompanion(database: DatabaseSync, companionTaskId: string, at: string): void {
  const affected = database.prepare(`
    SELECT publication_commands.id, publication_commands.state_tag, publication_commands.fence,
      tasks.id AS task_id, tasks.fence AS task_fence
    FROM combined_issue_publications
    JOIN publication_commands ON publication_commands.id = combined_issue_publications.command_id
    JOIN tasks ON tasks.id = publication_commands.task_id
    WHERE combined_issue_publications.task_id = ?
      AND publication_commands.state_tag IN ('Pending', 'Running')
  `).all(companionTaskId) as Array<{
    id: string
    state_tag: 'Pending' | 'Running'
    fence: number
    task_id: string
    task_fence: number
  }>
  for (const command of affected) {
    const updatedCommand = database.prepare(`
      UPDATE publication_commands
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = ?
    `).run(COMBINED_ISSUE_REVOKED_REASON, at, command.id, command.state_tag)
    if (updatedCommand.changes !== 1)
      continue
    recordPublicationEvent(database, {
      commandId: command.id,
      from: command.state_tag,
      to: 'Superseded',
      reason: COMBINED_ISSUE_REVOKED_REASON,
      fence: command.fence,
      at,
    })
    const updatedTask = database.prepare(`
      UPDATE tasks
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, command_id = NULL,
        lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = 'Publishing' AND command_id = ?
    `).run(COMBINED_ISSUE_REVOKED_REASON, at, command.task_id, command.id)
    if (updatedTask.changes === 1) {
      recordTransition(database, {
        taskId: command.task_id,
        from: 'Publishing',
        to: 'Superseded',
        reason: COMBINED_ISSUE_REVOKED_REASON,
        fence: command.task_fence,
        at,
      })
      resolveTaskIncidents(database, command.task_id, at)
    }
  }
}

/** Retires stored Routine definitions, queued runs, and pending commands whose compiled definition was removed. */
function retireRemovedRoutineDefinitions(database: DatabaseSync, at: string): void {
  const placeholders = ROUTINE_NAMES.map(() => '?').join(', ')
  const activeNames = [...ROUTINE_NAMES]

  database.prepare(`
    UPDATE routines
    SET retired_at = ?, updated_at = ?
    WHERE retired_at IS NULL AND name NOT IN (${placeholders})
  `).run(at, at, ...activeNames)

  const queuedRuns = database.prepare(`
    SELECT routine_runs.id, routine_runs.fence
    FROM routine_runs
    JOIN routines ON routines.id = routine_runs.routine_id
    WHERE routine_runs.state_tag = 'Queued'
      AND routines.name NOT IN (${placeholders})
  `).all(...activeNames) as unknown as Array<{ id: string, fence: number }>
  for (const run of queuedRuns) {
    const updated = database.prepare(`
      UPDATE routine_runs
      SET state_tag = 'Superseded', reason = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'Queued'
    `).run(RETIRED_ROUTINE_REASON, at, run.id)
    if (updated.changes === 1) {
      recordRoutineRunEvent(database, {
        runId: run.id,
        event: 'Superseded',
        from: 'Queued',
        to: 'Superseded',
        reason: RETIRED_ROUTINE_REASON,
        fence: run.fence,
        at,
      })
    }
  }

  const pendingCandidateIssues = database.prepare(`
    SELECT id, candidate_id, fence
    FROM candidate_issue_commands
    WHERE state_tag = 'Pending' AND routine_name NOT IN (${placeholders})
  `).all(...activeNames) as unknown as Array<{ id: string, candidate_id: string, fence: number }>
  for (const command of pendingCandidateIssues) {
    const updated = database.prepare(`
      UPDATE candidate_issue_commands
      SET state_tag = 'Failed', reason = ?, attempts = max_attempts,
        worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = 'Pending'
    `).run(RETIRED_ROUTINE_REASON, at, command.id)
    if (updated.changes === 1) {
      recordDurableCommandEvent(database, {
        stream: 'candidate_issue',
        commandId: command.id,
        event: 'Failed',
        from: 'Pending',
        to: 'Failed',
        reason: RETIRED_ROUTINE_REASON,
        fence: command.fence,
        at,
      })
      database.prepare(`
        UPDATE candidates
        SET result_tag = 'Superseded', reason = ?, updated_at = ?
        WHERE id = ? AND result_tag = 'Proposed'
      `).run(RETIRED_ROUTINE_REASON, at, command.candidate_id)
    }
  }

  const pendingReports = database.prepare(`
    SELECT id, fence
    FROM routine_report_commands
    WHERE state_tag = 'Pending' AND routine_name NOT IN (${placeholders})
  `).all(...activeNames) as unknown as Array<{ id: string, fence: number }>
  for (const command of pendingReports) {
    const updated = database.prepare(`
      UPDATE routine_report_commands
      SET state_tag = 'Failed', reason = ?, attempts = max_attempts,
        worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = 'Pending'
    `).run(RETIRED_ROUTINE_REASON, at, command.id)
    if (updated.changes === 1) {
      recordDurableCommandEvent(database, {
        stream: 'routine_report',
        commandId: command.id,
        event: 'Failed',
        from: 'Pending',
        to: 'Failed',
        reason: RETIRED_ROUTINE_REASON,
        fence: command.fence,
        at,
      })
    }
  }
}

/**
 * Which Tasks a repository still lets the controller publish.
 *
 * Staging a publication, claiming it, and renewing its lease all ask this same
 * question. They drifted apart once: Baseline repair learned to run on a
 * repository Harlan maintains, and this clause kept demanding an owned one, so
 * every repair did its whole agent turn and was refused at staging. One
 * definition, three uses.
 *
 * Expects `tasks`, `subjects` and `repositories` to be in scope.
 */
// Baseline repair answers a repository commit. Its triggering Item is provenance.
// Other mutation Tasks still answer the current Item revision.
const mutationRevisionAuthoritySql = `((tasks.kind = 'baseline_repair' OR tasks.revision_id = subjects.current_revision_id)
  AND NOT EXISTS (SELECT 1 FROM logged_finding_requests AS selection WHERE selection.task_id = tasks.id AND selection.dismissed = 1))`

const PUBLICATION_AUTHORITY_SQL = `
  (
    NOT EXISTS (SELECT 1 FROM item_dismissals WHERE item_dismissals.subject_id = subjects.id)
    AND (
      (tasks.kind = 'resolve_conflict' AND json_extract(repositories.policy_json, '$.conflictResolution') = 1
        AND (
          EXISTS (
            SELECT 1 FROM revisions
            WHERE revisions.id = tasks.revision_id
              AND lower(json_extract(revisions.payload, '$.headRepository')) = lower(repositories.github)
          )
          OR EXISTS (
            SELECT 1 FROM pull_request_approvals
            WHERE pull_request_approvals.subject_id = subjects.id
              AND pull_request_approvals.revision_id = tasks.revision_id
              AND pull_request_approvals.kind = 'review'
          )
        )
      )
      OR (
        tasks.kind = 'review_fix'
        AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
        AND EXISTS (
          SELECT 1 FROM pull_request_approvals
          WHERE pull_request_approvals.subject_id = subjects.id
            AND pull_request_approvals.revision_id = tasks.revision_id
            AND pull_request_approvals.kind = 'fixes'
        )
      )
      OR (
        tasks.kind = 'baseline_repair'
        AND repositories.ownership != 'external'
        AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
      )
      OR (tasks.kind = 'issue_work' AND json_extract(repositories.policy_json, '$.issueWork') = 1)
    )
  )
`

function supersedeTasks(
  database: DatabaseSync,
  subjectId: number,
  at: string,
  reason: string,
  exceptRevisionId?: string,
  kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work' = 'resolve_conflict',
  preserveLoggedPickups = false,
  preserveOwnerRequests = preserveLoggedPickups,
): void {
  const rows = database.prepare(`
    SELECT id, state_tag, fence FROM tasks
    WHERE subject_id = ?
      AND kind = ?
      AND state_tag IN ('Queued', 'ActionRequired', 'Running', 'Publishing', 'Failed')
      AND (? IS NULL OR revision_id != ?)
      AND (NOT ? OR id NOT IN (SELECT task_id FROM logged_finding_requests WHERE task_id IS NOT NULL))
      AND (NOT ? OR id NOT IN (SELECT task_id FROM pull_request_change_requests))
  `).all(subjectId, kind, exceptRevisionId ?? null, exceptRevisionId ?? null, preserveLoggedPickups ? 1 : 0, preserveOwnerRequests ? 1 : 0) as unknown as Array<{ id: string, state_tag: TaskRow['state_tag'], fence: number }>

  const update = database.prepare(`
    UPDATE tasks
    SET state_tag = 'Superseded', reason = ?, worker_id = NULL, command_id = NULL, lease_expires_at = NULL, updated_at = ?
    WHERE id = ? AND state_tag = ?
  `)
  rows.forEach((row) => {
    const result = update.run(reason, at, row.id, row.state_tag)
    if (result.changes === 1) {
      database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE task_id = ? AND state_tag IN ('Pending', 'Running')
      `).run(reason, at, row.id)
      if (kind === 'issue_work')
        supersedeCombinedPublicationsForCompanion(database, row.id, at)
      if (kind === 'review_fix') {
        database.prepare(`
          UPDATE review_status_commands
          SET state_tag = 'Superseded', reason = ?, worker_id = NULL,
            lease_expires_at = NULL, updated_at = ?
          WHERE task_kind = 'review_fix' AND task_id = ?
            AND state_tag IN ('Pending', 'Running')
        `).run(reason, at, row.id)
      }
      recordTransition(database, {
        taskId: row.id,
        from: row.state_tag,
        to: 'Superseded',
        reason,
        fence: row.fence,
        at,
      })
      resolveTaskIncidents(database, row.id, at)
    }
  })
}

/**
 * Whether the last supersede of a Task caught it after it had left Queued.
 *
 * The state machine records this, not the reason text: a task superseded while
 * Running or Publishing had finished or started agent work for its head commit.
 */
function supersededAfterStarting(database: DatabaseSync, taskId: string): boolean {
  const row = database.prepare(`
    SELECT from_tag FROM task_transitions
    WHERE task_id = ? AND to_tag = 'Superseded'
    ORDER BY id DESC LIMIT 1
  `).get(taskId) as { from_tag: TaskRow['state_tag'] | null } | undefined
  return row?.from_tag === 'Running' || row?.from_tag === 'Publishing'
}

/** The state a Task last left for Action required. Null means it was created there. */
function actionRequiredSource(database: DatabaseSync, taskId: string): TaskRow['state_tag'] | null | undefined {
  const row = database.prepare(`
    SELECT from_tag FROM task_transitions
    WHERE task_id = ? AND to_tag = 'ActionRequired'
    ORDER BY id DESC LIMIT 1
  `).get(taskId) as { from_tag: TaskRow['state_tag'] | null } | undefined
  return row?.from_tag
}

/** Branch authority blocks creation or claiming. Agent blockers stop a running Task. */
function conflictTaskWaitsForAuthority(database: DatabaseSync, taskId: string): boolean {
  const source = actionRequiredSource(database, taskId)
  return source === null || source === 'Queued'
}

/** Wait for quiet base inputs, but never delay a burst beyond five minutes. */
const CONFLICT_BASE_QUIET_MS = 120_000
const CONFLICT_BASE_MAX_WAIT_MS = 300_000

function updateConflictDispatchWindow(database: DatabaseSync, subjectId: number, previous: GitHubItem | null, current: GitHubItem, at: string): void {
  const clear = () => database.prepare('DELETE FROM conflict_dispatch_windows WHERE subject_id = ?').run(subjectId)
  if (current.kind !== 'pull_request' || previous?.kind !== 'pull_request'
    || current.state !== 'open' || previous.state !== 'open' || current.draft || previous.draft
    || current.mergeState === 'clean' || previous.mergeState === 'clean'
    || current.headSha !== previous.headSha || current.baseRef !== previous.baseRef) {
    clear()
    return
  }
  if (current.baseSha === previous.baseSha)
    return
  const prior = database.prepare('SELECT first_movement_at FROM conflict_dispatch_windows WHERE subject_id = ?')
    .get(subjectId) as { first_movement_at: string } | undefined
  if (previous.mergeState !== 'conflicting' && prior === undefined)
    return
  const firstMovement = prior?.first_movement_at ?? at
  const dispatchAt = new Date(Math.min(Date.parse(at) + CONFLICT_BASE_QUIET_MS, Date.parse(firstMovement) + CONFLICT_BASE_MAX_WAIT_MS)).toISOString()
  database.prepare(`
    INSERT INTO conflict_dispatch_windows (subject_id, head_sha, base_ref, first_movement_at, dispatch_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(subject_id) DO UPDATE SET dispatch_at = excluded.dispatch_at
  `).run(subjectId, current.headSha, current.baseRef ?? null, firstMovement, dispatchAt)
}

function planConflictResolution(
  database: DatabaseSync,
  subject: GitHubItem,
  subjectId: number,
  revisionId: string,
  observedAt: string,
  mapping: RepositoryMapping,
  reviewApproved: boolean,
): void {
  const open = subject.kind === 'pull_request'
    && subject.state === 'open'
    && !subject.draft
    && mapping.enabled
    && mapping.conflictResolution
  const eligible = open && subject.mergeState === 'conflicting'

  if (!eligible) {
    // GitHub recomputes mergeability after each base move. A conflict Task on
    // this unanswered Revision is an Agent blocker that followed its head.
    const unanswered = open && subject.mergeState === 'unknown'
    supersedeTasks(database, subjectId, observedAt, 'The pull request no longer needs conflict resolution.', unanswered ? revisionId : undefined)
    resolveCleanMergeIncidents(database, subjectId, observedAt)
    return
  }

  supersedeTasks(database, subjectId, observedAt, 'A newer pull request head commit replaced this task.', revisionId)
  const taskId = digest(`${mapping.github}:pull_request:${subject.number}:${revisionId}:resolve_conflict`)
  // A Task that followed its head and then retired keeps the id of this
  // Revision. A draft round trip restores the Revision, so the Task returns.
  database.prepare('UPDATE tasks SET revision_id = ? WHERE id = ? AND revision_id != ?').run(revisionId, taskId, revisionId)
  const existing = database.prepare(`
    SELECT id, state_tag, reason, fence, recovery_attempts, updated_at,
      EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id) AS cancelled
    FROM tasks
    WHERE subject_id = ? AND kind = 'resolve_conflict' AND revision_id = ?
  `).get(subjectId, revisionId) as { id: string, state_tag: TaskRow['state_tag'], reason: string | null, fence: number, recovery_attempts: number, updated_at: string, cancelled: number } | undefined
  const boundary = conflictWriteBoundary(mapping, subject)
  const ready = boundary === null
    && (subject.headRepository.toLowerCase() === mapping.github.toLowerCase() || reviewApproved)
  // Recovery used to match two exact reasons collected from past incidents, so
  // every new transient failure left the conflict dead until someone added its
  // wording. The failure taxonomy decides instead: a transient failure can
  // succeed unchanged, and a permanent one still waits for a person.
  // Spending recovery budget is what stops a repeating transient failure from
  // spinning. One conflict task started twenty one agent turns on the same
  // unreadable worktree listing, because this path requeued it free of charge.
  // A pull request that conflicts again is not a failure and stays unbudgeted.
  const recoverableFailure = existing?.state_tag === 'Failed'
    && existing.reason !== null
    && existing.recovery_attempts < MAXIMUM_RECOVERY_ATTEMPTS
    && canRecoverFailure({ message: existing.reason }, existing.recovery_attempts)
    && (classifyFailure({ message: existing.reason }).kind !== 'resource_limit'
      || Date.parse(observedAt) >= Date.parse(nextRecoveryAt(existing.updated_at, existing.recovery_attempts, { message: existing.reason })))
  // A Superseded task that had already left Queued spent an agent turn on this
  // exact head commit, and the controller then threw that work away. Doing it
  // again is a retry, so it spends recovery budget. One stacked pull request
  // lost the publication base check two hundred times in two days because this
  // path requeued it free of charge. A task superseded while still Queued
  // never ran, so GitHub reporting the same conflict again stays unbudgeted.
  const repeatedTurn = existing?.state_tag === 'Superseded'
    && existing.cancelled === 0
    && supersededAfterStarting(database, existing.id)
  if (repeatedTurn && existing.recovery_attempts >= MAXIMUM_RECOVERY_ATTEMPTS) {
    const reason = `${existing.reason ?? 'The publication was retired.'} The controller resolved this conflict ${existing.recovery_attempts + 1} times without publishing. Resolve it by hand, or push a new commit to the pull request.`
    database.prepare(`
      UPDATE tasks
      SET state_tag = 'ActionRequired', reason = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'Superseded'
    `).run(reason, observedAt, existing.id)
    recordTransition(database, {
      taskId: existing.id,
      from: 'Superseded',
      to: 'ActionRequired',
      reason,
      fence: existing.fence,
      at: observedAt,
    })
    return
  }
  if (ready && ((existing?.state_tag === 'Superseded' && existing.cancelled === 0) || recoverableFailure)) {
    database.prepare(`
      UPDATE tasks
      SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
        command_id = NULL, lease_expires_at = NULL, updated_at = ?,
        recovery_attempts = recovery_attempts + ?
      WHERE id = ? AND state_tag = ?
    `).run(observedAt, recoverableFailure || repeatedTurn
      ? 1
      : 0, existing.id, existing.state_tag)
    recordTransition(database, {
      taskId: existing.id,
      from: existing.state_tag,
      to: 'Queued',
      reason: recoverableFailure
        ? 'The previous conflict resolution failed for a transient reason.'
        : repeatedTurn
          ? 'The previous conflict resolution was retired before publication.'
          : 'GitHub reports merge conflicts again.',
      fence: existing.fence,
      at: observedAt,
    })
    return
  }

  // Approval can unblock branch authority, but cannot clear an Agent verification blocker.
  // An exhausted budget waits for a person. A new head commit makes a new task.
  if (existing?.state_tag === 'ActionRequired' && existing.cancelled === 0 && ready
    && existing.recovery_attempts < MAXIMUM_RECOVERY_ATTEMPTS
    && conflictTaskWaitsForAuthority(database, existing.id)) {
    database.prepare(`
      UPDATE tasks
      SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
        command_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = 'ActionRequired'
    `).run(observedAt, existing.id)
    recordTransition(database, {
      taskId: existing.id,
      from: 'ActionRequired',
      to: 'Queued',
      reason: 'The pull request head branch is now approved for conflict resolution.',
      fence: existing.fence,
      at: observedAt,
    })
    return
  }
  if (existing !== undefined)
    return
  // The base merged cleanly for this exact head and base, and GitHub has not
  // caught up. Another turn proves the same thing and raises the same warning.
  if (hasCleanMergeCompletion(database, subjectId, subject.headSha, subject.baseSha))
    return
  resolveCleanMergeIncidents(database, subjectId, observedAt)

  // A pull request that conflicts again after every resolution is stale, not
  // unlucky. Each published merge commit is a new head, so a new Revision and
  // a fresh recovery budget: nuxtseo.com#725 took 148 turns in two days and
  // melbjs-clone#98 sixteen in three hours that way. Count the day's finished
  // turns across Revisions. A task superseded before it started never ran, so
  // a person pushing five times in a day spends nothing here.
  const finishedTurns = countFinishedConflictTurns(database, subjectId, revisionId, observedAt)
  const stale = finishedTurns >= MAXIMUM_RECOVERY_ATTEMPTS
  const state: TaskState = !ready
    ? {
        _tag: 'ActionRequired',
        reason: conflictStopReason(boundary === null
          ? { _tag: 'ApprovalRequired' }
          : { _tag: 'Boundary', boundary }, mapping, subject),
      }
    : stale
      ? { _tag: 'ActionRequired', reason: `The controller resolved this conflict ${finishedTurns} times in one day and the pull request conflicts again. Rebase it by hand.` }
      : { _tag: 'Queued' }
  const reason = state._tag === 'ActionRequired'
    ? state.reason
    : null
  // A stale task starts with its budget spent, so the approval path above
  // never wakes it. Only a new head commit makes a new task.
  const recoveryAttempts = stale ? MAXIMUM_RECOVERY_ATTEMPTS : 0

  database.prepare(`
    INSERT INTO tasks (id, subject_id, revision_id, kind, state_tag, reason, updated_at, recovery_attempts)
    VALUES (?, ?, ?, 'resolve_conflict', ?, ?, ?, ?)
  `).run(taskId, subjectId, revisionId, state._tag, reason, observedAt, recoveryAttempts)
  recordTransition(database, {
    taskId,
    from: null,
    to: state._tag,
    reason,
    fence: 0,
    at: observedAt,
  })
}

const STALE_CONFLICT_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * How many conflict resolutions for this subject ran to an end in the last
 * day, on other Revisions. Completed counts. Superseded counts only when the
 * turn had started, because a task retired while still Queued cost nothing.
 */
function countFinishedConflictTurns(database: DatabaseSync, subjectId: number, revisionId: string, observedAt: string): number {
  const windowStart = new Date(Date.parse(observedAt) - STALE_CONFLICT_WINDOW_MS).toISOString()
  const rows = database.prepare(`
    SELECT id, state_tag FROM tasks
    WHERE subject_id = ? AND kind = 'resolve_conflict' AND revision_id != ?
      AND state_tag IN ('Completed', 'Superseded') AND updated_at >= ?
  `).all(subjectId, revisionId, windowStart) as Array<{ id: string, state_tag: 'Completed' | 'Superseded' }>
  return rows.filter(row => row.state_tag === 'Completed' || supersededAfterStarting(database, row.id)).length
}

/**
 * What the controller may do with the exact findings one Review recorded.
 */
type ReviewFixPlan
  = | { _tag: 'Planned', taskId: string, rounds: { number: number, limit: number } }
    | { _tag: 'Refused', reason: string }

function openReviewFindings(database: DatabaseSync, subjectId: number, revisionId: string): Array<Extract<ReviewFinding, { _tag: 'Open' }>> {
  const row = database.prepare(`
    SELECT findings FROM review_runs
    WHERE subject_id = ? AND revision_id = ?
    ORDER BY completed_at DESC, id DESC
    LIMIT 1
  `).get(subjectId, revisionId) as { findings: string } | undefined
  return row === undefined
    ? []
    : (JSON.parse(row.findings) as ReviewFinding[]).filter((finding): finding is Extract<ReviewFinding, { _tag: 'Open' }> => finding._tag === 'Open')
}

/**
 * The chain of controller Repairs that produced the current head SHA, oldest first.
 *
 * Each published Repair commit names the Revision it repaired. That Revision's
 * head may itself be a Repair commit. The walk stops at the first head no
 * Repair published, which is a contributor commit, so a contributor push
 * always starts a fresh count.
 */
function reviewFixRounds(database: DatabaseSync, subjectId: number, headSha: string): RepairRound[] {
  const repairedBy = database.prepare(`
    SELECT tasks.id AS task_id, tasks.revision_id, publication_commands.commit_sha,
      json_extract(revisions.payload, '$.headSha') AS repaired_head_sha,
      repair_reports.summary, repair_reports.checks,
      EXISTS (SELECT 1 FROM logged_finding_requests WHERE task_id = tasks.id AND on_head = 1) AS selected_finding
    FROM publication_commands
    JOIN tasks ON tasks.id = publication_commands.task_id
    JOIN revisions ON revisions.id = tasks.revision_id
    LEFT JOIN repair_reports ON repair_reports.task_id = tasks.id
    WHERE tasks.subject_id = ? AND tasks.kind = 'review_fix'
      AND publication_commands.state_tag = 'Published'
      AND publication_commands.commit_sha = ?
    ORDER BY publication_commands.published_at DESC, publication_commands.id DESC
    LIMIT 1
  `)
  const rounds: RepairRound[] = []
  const seen = new Set<string>()
  let commitSha = headSha
  while (!seen.has(commitSha)) {
    seen.add(commitSha)
    const row = repairedBy.get(subjectId, commitSha) as {
      task_id: string
      revision_id: string
      commit_sha: string
      repaired_head_sha: string | null
      summary: string | null
      checks: string | null
      selected_finding: number
    } | undefined
    if (row === undefined || row.repaired_head_sha === null)
      break
    if (row.selected_finding === 0) {
      rounds.unshift({
        number: 0,
        revisionId: row.revision_id,
        commitSha: row.commit_sha,
        summary: row.summary,
        checks: row.checks === null
          ? []
          : JSON.parse(row.checks) as string[],
        findings: openReviewFindings(database, subjectId, row.revision_id).map(finding => finding.summary),
      })
    }
    commitSha = row.repaired_head_sha
  }
  return rounds.map((round, index) => ({ ...round, number: index + 1 }))
}

function requeueReviewFix(
  database: DatabaseSync,
  existing: { id: string, state_tag: TaskRow['state_tag'], fence: number },
  reason: string,
  observedAt: string,
  rounds: { number: number, limit: number },
): ReviewFixPlan {
  database.prepare(`
    UPDATE tasks
    SET state_tag = 'Queued', reason = NULL, evidence = NULL, attempts = 0,
      worker_id = NULL, command_id = NULL, lease_expires_at = NULL,
      progress_percent = 0, progress_label = 'Starting', updated_at = ?
    WHERE id = ? AND state_tag = ?
  `).run(observedAt, existing.id, existing.state_tag)
  recordTransition(database, {
    taskId: existing.id,
    from: existing.state_tag,
    to: 'Queued',
    reason,
    fence: existing.fence,
    at: observedAt,
  })
  return { _tag: 'Planned', taskId: existing.id, rounds }
}

/**
 * Plans a fresh Repair Agent from one Review's exact open findings.
 */
function planReviewFix(
  database: DatabaseSync,
  subject: GitHubPullRequestItem,
  subjectId: number,
  revisionId: string,
  observedAt: string,
  mapping: RepositoryMapping,
): ReviewFixPlan {
  // An owner request has its own scope. Review must not reuse its Task.
  if (database.prepare(`SELECT 1 FROM tasks JOIN pull_request_change_requests ON task_id = tasks.id
    WHERE subject_id = ? AND revision_id = ? AND state_tag IN ('Queued', 'Running', 'Publishing')`).get(subjectId, revisionId) !== undefined) {
    return { _tag: 'Refused', reason: 'An owner request already has Repair work.' }
  }
  const refuse = (reason: string): ReviewFixPlan => {
    supersedeTasks(database, subjectId, observedAt, 'The pull request no longer has an approved repair.', undefined, 'review_fix', true)
    return { _tag: 'Refused', reason }
  }
  if (!mapping.enabled || !mapping.pullRequestReview)
    return refuse(REVIEW_REPAIR_REFUSALS.policy)
  const merged = subject.state === 'closed' && subject.mergedAt !== null
  if (subject.state !== 'open' && !merged)
    return refuse(REVIEW_REPAIR_REFUSALS.closed)
  if (subject.draft)
    return refuse(REVIEW_REPAIR_REFUSALS.draft)
  if (!merged && subject.mergeState !== 'clean')
    return refuse(REVIEW_REPAIR_REFUSALS.conflict)
  if (merged
    ? !canRepairBaseline(mapping)
    : !canRepairPullRequestHead(mapping, subject)) {
    return refuse(REVIEW_REPAIR_REFUSALS.branch)
  }
  const reviewAuthorized = !requiresPullRequestRepairApproval(database, mapping, subject.author) || database.prepare(`
    SELECT 1 FROM pull_request_approvals
    WHERE subject_id = ? AND revision_id = ? AND kind = 'review'
  `).get(subjectId, revisionId) !== undefined
  if (!reviewAuthorized)
    return refuse(REVIEW_REPAIR_REFUSALS.approval)
  if (database.prepare(`SELECT 1 FROM tasks WHERE subject_id = ? AND kind = 'review_fix'
    AND state_tag IN ('Queued', 'Running', 'Publishing')
    AND id IN (SELECT task_id FROM logged_finding_requests WHERE task_id IS NOT NULL)`).get(subjectId) !== undefined) {
    return { _tag: 'Refused', reason: 'The selected finding already has Repair work.' }
  }
  const openFindings = openReviewFindings(database, subjectId, revisionId)
  const dismissal = openFindings.find(finding => finding.resolution === 'Dismissal')
  if (dismissal !== undefined)
    return refuse(`Review recommends Dismissal: ${cleanLine(dismissal.summary)}`)
  if (openFindings.length === 0)
    return refuse('The Review recorded no open finding to repair.')
  const priorRounds = reviewFixRounds(database, subjectId, subject.headSha)
  if (priorRounds.length >= REPAIR_ROUND_LIMIT)
    return refuse(`Repair reached its ${REPAIR_ROUND_LIMIT}-round limit on this pull request.`)
  const rounds = { number: priorRounds.length + 1, limit: REPAIR_ROUND_LIMIT }

  database.prepare(`
    INSERT OR IGNORE INTO pull_request_approvals (subject_id, revision_id, kind, approved_at)
    VALUES (?, ?, 'fixes', ?)
  `).run(subjectId, revisionId, observedAt)
  supersedeTasks(database, subjectId, observedAt, 'A newer pull request head commit replaced this repair.', revisionId, 'review_fix')

  const existing = database.prepare(`
    SELECT id, state_tag, fence,
      EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id) AS cancelled
    FROM tasks
    WHERE subject_id = ? AND kind = 'review_fix' AND revision_id = ?
      AND id NOT IN (SELECT task_id FROM logged_finding_requests WHERE task_id IS NOT NULL)
      AND id NOT IN (SELECT task_id FROM pull_request_change_requests)
  `).get(subjectId, revisionId) as { id: string, state_tag: TaskRow['state_tag'], fence: number, cancelled: number } | undefined
  if (existing === undefined) {
    const taskId = digest(`${mapping.github}:pull_request:${subject.number}:${revisionId}:review_fix`)
    database.prepare(`
      INSERT INTO tasks (id, subject_id, revision_id, kind, state_tag, reason, updated_at)
      VALUES (?, ?, ?, 'review_fix', 'Queued', NULL, ?)
    `).run(taskId, subjectId, revisionId, observedAt)
    recordTransition(database, {
      taskId,
      from: null,
      to: 'Queued',
      reason: null,
      fence: 0,
      at: observedAt,
    })
    return { _tag: 'Planned', taskId, rounds }
  }
  if (existing.cancelled === 1)
    return { _tag: 'Refused', reason: REVIEW_REPAIR_REFUSALS.cancelled }
  if (existing.state_tag === 'Queued')
    return { _tag: 'Planned', taskId: existing.id, rounds }
  // A newer Review recorded exact findings for this same head commit.
  if (existing.state_tag === 'Superseded')
    return requeueReviewFix(database, existing, 'The exact pull request head commit is active again.', observedAt, rounds)
  if (existing.state_tag === 'Failed' || existing.state_tag === 'ActionRequired')
    return requeueReviewFix(database, existing, 'The review made a newer repair for this head commit.', observedAt, rounds)
  if (existing.state_tag === 'Completed')
    return { _tag: 'Refused', reason: REVIEW_REPAIR_REFUSALS.published }
  return { _tag: 'Refused', reason: REVIEW_REPAIR_REFUSALS.owned }
}

const REVIEW_ALREADY_RECORDED_REASON = 'The current head commit already has an automated review.'

/**
 * Moves Review work to the Revision that now carries the same head commit.
 *
 * A Review answers a head commit. The base branch moving, or GitHub
 * recomputing mergeability, makes a new Revision of the same head, and every
 * Review row keyed by Revision read as stale: the running Review was
 * superseded, a READY verdict stopped refreshing, and a Repair lost its
 * findings. 208 Reviews died that way in one fortnight. Rows follow the head.
 *
 * A different target branch changes the reviewed diff. Those rows stay on their original Revision.
 * Conflict resolution and Baseline repair answer a base commit, so they stay.
 * One exception: a conflict resolution its Agent blocked follows the head, so
 * only a new head commit starts another Agent turn on that blocker.
 */
function followHeadCommit(database: DatabaseSync, subjectId: number, revisionId: string, headSha: string): void {
  const sameHead = `
    SELECT id FROM revisions
    WHERE subject_id = ? AND id != ? AND json_extract(payload, '$.headSha') = ?
      AND json_extract(payload, '$.baseRef') IS (SELECT json_extract(payload, '$.baseRef') FROM revisions WHERE id = ?)
  `
  const sameHeadArgs = [
    subjectId,
    revisionId,
    headSha,
    revisionId,
  ]
  database.prepare(`
    UPDATE review_runs SET revision_id = ?
    WHERE subject_id = ? AND revision_id IN (${sameHead})
  `).run(revisionId, subjectId, ...sameHeadArgs)
  // A Review that queued a Baseline repair answers that base commit. It stays,
  // and the moved base gets a fresh Review that can read the repaired base.
  const waitsOnBaseline = `
    SELECT revision_id FROM tasks WHERE subject_id = ? AND kind = 'baseline_repair'
  `
  database.prepare(`
    UPDATE worker_tasks SET revision_id = ?
    WHERE subject_id = ? AND kind = 'adversarial_review'
      AND (
        state_tag != 'Superseded'
        OR (
          reason = ? AND fence > 0
          AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = worker_tasks.id)
          AND NOT EXISTS (
            SELECT 1 FROM review_status_commands AS terminal
            WHERE terminal.task_id = worker_tasks.id AND terminal.phase = 'terminal'
              AND terminal.state_tag IN ('Pending', 'Running', 'Published')
          )
          AND NOT EXISTS (
            SELECT 1 FROM review_publications
            WHERE review_run_id = (
              SELECT id FROM review_runs
              WHERE subject_id = worker_tasks.subject_id AND revision_id = ?
              ORDER BY completed_at DESC, id DESC LIMIT 1
            ) AND result_tag = 'Published'
          )
        )
      )
      AND revision_id IN (${sameHead})
      AND revision_id NOT IN (${waitsOnBaseline})
  `).run(revisionId, subjectId, REVIEW_ALREADY_RECORDED_REASON, revisionId, ...sameHeadArgs, subjectId)
  database.prepare(`
    UPDATE tasks SET revision_id = ?
    WHERE subject_id = ? AND kind = 'review_fix' AND state_tag != 'Superseded'
      AND revision_id IN (${sameHead})
  `).run(revisionId, subjectId, ...sameHeadArgs)
  // gscdump.com#1094 ran 48 Agent turns on one head commit in 6 days, one Task per base move.
  const blockedConflicts = database.prepare(`
    SELECT id FROM tasks
    WHERE subject_id = ? AND kind = 'resolve_conflict' AND state_tag = 'ActionRequired'
      AND revision_id IN (${sameHead})
  `).all(subjectId, ...sameHeadArgs) as unknown as Array<{ id: string }>
  const followConflict = database.prepare('UPDATE tasks SET revision_id = ? WHERE id = ?')
  blockedConflicts
    .filter(task => actionRequiredSource(database, task.id) === 'Running')
    .forEach(task => followConflict.run(revisionId, task.id))
  database.prepare(`
    UPDATE review_status_commands SET revision_id = ?
    WHERE revision_id IN (${sameHead})
      AND (
        (task_kind = 'adversarial_review' AND task_id IN (SELECT id FROM worker_tasks WHERE subject_id = ? AND revision_id = ?))
        OR (task_kind = 'review_fix' AND task_id IN (SELECT id FROM tasks WHERE subject_id = ? AND revision_id = ?))
      )
  `).run(revisionId, ...sameHeadArgs, subjectId, revisionId, subjectId, revisionId)
  // One row per subject and Revision. The row a Task recorded outranks one a
  // poll derived, then the newest wins.
  database.prepare(`
    DELETE FROM review_resolutions
    WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
      AND resolution_tag != 'WaitingForBaselineRepair'
      AND rowid != (
        SELECT rowid FROM review_resolutions
        WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
          AND resolution_tag != 'WaitingForBaselineRepair'
        ORDER BY (task_id IS NOT NULL) DESC, created_at DESC, rowid DESC
        LIMIT 1
      )
  `).run(subjectId, revisionId, ...sameHeadArgs, subjectId, revisionId, ...sameHeadArgs)
  database.prepare(`
    UPDATE review_resolutions SET revision_id = ?
    WHERE subject_id = ? AND revision_id IN (${sameHead})
      AND resolution_tag != 'WaitingForBaselineRepair'
      AND NOT EXISTS (SELECT 1 FROM review_resolutions AS held WHERE held.subject_id = ? AND held.revision_id = ?)
  `).run(revisionId, subjectId, ...sameHeadArgs, subjectId, revisionId)
  database.prepare(`
    DELETE FROM pull_request_triage_runs
    WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
      AND rowid != (
        SELECT rowid FROM pull_request_triage_runs
        WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
        ORDER BY completed_at DESC, rowid DESC
        LIMIT 1
      )
  `).run(subjectId, revisionId, ...sameHeadArgs, subjectId, revisionId, ...sameHeadArgs)
  database.prepare(`
    UPDATE pull_request_triage_runs SET revision_id = ?
    WHERE subject_id = ? AND revision_id IN (${sameHead})
  `).run(revisionId, subjectId, ...sameHeadArgs)
  database.prepare(`
    DELETE FROM approval_prompt_comments
    WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
      AND rowid != (
        SELECT rowid FROM approval_prompt_comments
        WHERE subject_id = ? AND (revision_id = ? OR revision_id IN (${sameHead}))
        ORDER BY updated_at DESC, rowid DESC
        LIMIT 1
      )
  `).run(subjectId, revisionId, ...sameHeadArgs, subjectId, revisionId, ...sameHeadArgs)
  database.prepare(`
    UPDATE approval_prompt_comments SET revision_id = ?
    WHERE subject_id = ? AND revision_id IN (${sameHead})
  `).run(revisionId, subjectId, ...sameHeadArgs)
  // An Approval follows the head only while its target branch stays unchanged.
  database.prepare(`
    INSERT OR IGNORE INTO pull_request_approvals (subject_id, revision_id, kind, approved_at)
    SELECT subject_id, ?, kind, MIN(approved_at)
    FROM pull_request_approvals
    WHERE subject_id = ? AND revision_id IN (${sameHead})
    GROUP BY kind
  `).run(revisionId, subjectId, ...sameHeadArgs)
}

function supersedeWorkerTasks(
  database: DatabaseSync,
  subjectId: number,
  kind: 'adversarial_review' | 'issue_triage',
  at: string,
  reason: string,
  exceptRevisionId?: string,
  keepRunningRevisionId?: string,
): void {
  const rows = database.prepare(`
    SELECT id, state_tag, fence FROM worker_tasks
    WHERE subject_id = ? AND kind = ?
      AND state_tag IN ('Queued', 'ActionRequired', 'Running', 'Failed')
      AND (? IS NULL OR revision_id != ?)
      AND NOT (? IS NOT NULL AND state_tag = 'Running' AND revision_id = ? AND lease_expires_at > ?)
  `).all(subjectId, kind, exceptRevisionId ?? null, exceptRevisionId ?? null, keepRunningRevisionId ?? null, keepRunningRevisionId ?? null, at) as unknown as Array<{
    id: string
    state_tag: 'Queued' | 'ActionRequired' | 'Running' | 'Failed'
    fence: number
  }>
  rows.forEach((row) => {
    const update = database.prepare(`
      UPDATE worker_tasks
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = ?
    `).run(reason, at, row.id, row.state_tag)
    if (update.changes === 1) {
      recordWorkerTransition(database, {
        taskId: row.id,
        from: row.state_tag,
        to: 'Superseded',
        reason,
        fence: row.fence,
        at,
      })
      resolveTaskIncidents(database, row.id, at)
    }
  })
}

function cancelStoredTask(database: DatabaseSync, taskId: string, at: string, reason: string): CancelTaskResult {
  if (database.prepare('SELECT 1 FROM task_cancellations WHERE task_id = ?').get(taskId) !== undefined)
    return { _tag: 'AlreadyCancelled' }

  const conflict = database.prepare('SELECT id, state_tag, fence FROM tasks WHERE id = ?').get(taskId) as {
    id: string
    state_tag: TaskRow['state_tag']
    fence: number
  } | undefined
  if (conflict !== undefined) {
    if (conflict.state_tag === 'Completed' || conflict.state_tag === 'Superseded') {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'TaskFinished' },
      }
    }
    const publications = database.prepare(`
      SELECT id, state_tag, fence FROM publication_commands
      WHERE task_id = ? AND state_tag IN ('Pending', 'Running')
    `).all(taskId) as unknown as Array<{ id: string, state_tag: 'Pending' | 'Running', fence: number }>
    database.prepare(`
      UPDATE publication_commands
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE task_id = ? AND state_tag IN ('Pending', 'Running')
    `).run(reason, at, taskId)
    publications.forEach(command => recordPublicationEvent(database, {
      commandId: command.id,
      from: command.state_tag,
      to: 'Superseded',
      reason,
      fence: command.fence,
      at,
    }))
    supersedeCombinedPublicationsForCompanion(database, taskId, at)
    database.prepare(`
      UPDATE review_status_commands
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL,
        lease_expires_at = NULL, updated_at = ?
      WHERE task_kind = 'review_fix' AND task_id = ?
        AND state_tag IN ('Pending', 'Running')
    `).run(reason, at, taskId)
    database.prepare(`
      UPDATE tasks
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, command_id = NULL,
        lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = ?
    `).run(reason, at, taskId, conflict.state_tag)
    recordTransition(database, {
      taskId,
      from: conflict.state_tag,
      to: 'Superseded',
      reason,
      fence: conflict.fence,
      at,
    })
  }
  else {
    const worker = database.prepare('SELECT id, state_tag, fence FROM worker_tasks WHERE id = ?').get(taskId) as {
      id: string
      state_tag: Exclude<TaskRow['state_tag'], 'Publishing'>
      fence: number
    } | undefined
    if (worker === undefined) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'TaskNotFound' },
      }
    }
    if (worker.state_tag === 'Completed' || worker.state_tag === 'Superseded') {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'TaskFinished' },
      }
    }
    database.prepare(`
      UPDATE review_status_commands
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE task_kind = 'adversarial_review' AND task_id = ?
        AND state_tag IN ('Pending', 'Running')
    `).run(reason, at, taskId)
    database.prepare(`
      UPDATE issue_triage_comment_commands
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE task_id = ? AND state_tag IN ('Pending', 'Running')
    `).run(reason, at, taskId)
    database.prepare(`
      UPDATE worker_tasks
      SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE id = ? AND state_tag = ?
    `).run(reason, at, taskId, worker.state_tag)
    recordWorkerTransition(database, {
      taskId,
      from: worker.state_tag,
      to: 'Superseded',
      reason,
      fence: worker.fence,
      at,
    })
  }

  database.prepare('DELETE FROM conflict_dispatch_windows WHERE subject_id IN (SELECT subject_id FROM tasks WHERE id = ? AND kind = \'resolve_conflict\')').run(taskId)
  database.prepare('INSERT INTO task_cancellations (task_id, cancelled_at, reason) VALUES (?, ?, ?)')
    .run(taskId, at, reason)
  resolveTaskIncidents(database, taskId, at)
  return { _tag: 'Cancelled' }
}

function mergedReviewCanContinue(worker: {
  state_tag: Exclude<TaskRow['state_tag'], 'Publishing'>
  fence: number
  recovery_attempts: number
  reason: string | null
}): boolean {
  if (worker.state_tag === 'Running'
    || (worker.state_tag === 'Queued' && worker.fence > 0)) {
    return true
  }
  if (worker.state_tag !== 'Failed' || worker.reason === null)
    return false
  return canRecoverFailure({ message: worker.reason }, worker.recovery_attempts)
}

function cancelSubjectTasks(database: DatabaseSync, subjectId: number, at: string, reason: string, preserveMergedReview = false, preserveBaseline = false): void {
  const taskIds = database.prepare(`
    SELECT id FROM tasks
    WHERE subject_id = ? AND state_tag IN ('Queued', 'ActionRequired', 'Running', 'Publishing', 'Failed')
      AND NOT (? AND kind = 'baseline_repair')
      AND NOT (? AND kind = 'review_fix' AND revision_id IN (SELECT id FROM revisions WHERE json_extract(payload, '$.mergedAt') IS NOT NULL))
  `).all(subjectId, preserveBaseline ? 1 : 0, preserveMergedReview ? 1 : 0) as unknown as Array<{ id: string }>
  const workers = database.prepare(`
    SELECT worker_tasks.id, worker_tasks.kind, worker_tasks.state_tag, worker_tasks.fence,
      worker_tasks.recovery_attempts, worker_tasks.reason,
      json_extract(revisions.payload, '$.mergedAt') AS merged_at
    FROM worker_tasks JOIN revisions ON revisions.id = worker_tasks.revision_id
    WHERE worker_tasks.subject_id = ? AND worker_tasks.state_tag IN ('Queued', 'ActionRequired', 'Running', 'Failed')
  `).all(subjectId) as unknown as Array<{
    id: string
    kind: 'adversarial_review' | 'issue_triage'
    state_tag: Exclude<TaskRow['state_tag'], 'Publishing'>
    fence: number
    recovery_attempts: number
    reason: string | null
    merged_at: string | null
  }>
  workers.forEach((worker) => {
    // Merge preserves a report already in progress, including bounded recovery.
    // A terminal failure cannot finish that report and must retire its Incident.
    if (preserveMergedReview && worker.kind === 'adversarial_review'
      && worker.merged_at !== null && mergedReviewCanContinue(worker)) {
      return
    }
    taskIds.push(worker)
  })
  taskIds.forEach(task => cancelStoredTask(database, task.id, at, reason))
}

/**
 * Whether the routines table names one issue as a Routine's tracking issue.
 */
function routineTrackingIssueInDatabase(database: DatabaseSync, repository: string, issueNumber: number): boolean {
  return database.prepare(`
    SELECT 1 FROM routines WHERE repository = ? AND tracking_issue_number = ?
  `).get(repository, issueNumber) !== undefined
}

function planIssueWork(
  database: DatabaseSync,
  subject: GitHubItem,
  subjectId: number,
  revisionId: string,
  observedAt: string,
  mapping: RepositoryMapping,
): void {
  const routineTrackingIssue = subject.kind === 'issue' && (
    subject.routineTracking === true
    || routineTrackingIssueInDatabase(database, subject.repository, subject.number)
  )
  const eligible = subject.kind === 'issue'
    && subject.state === 'open'
    && !routineTrackingIssue
    && canWorkIssues(mapping)
  if (!eligible) {
    supersedeWorkerTasks(database, subjectId, 'issue_triage', observedAt, 'The issue no longer needs triage.')
    supersedeTasks(database, subjectId, observedAt, 'The issue no longer authorizes work.', undefined, 'issue_work')
    return
  }

  // Local Issue triage is retired; Pulld owns issue triage. Supersede any
  // remaining non-completed local triage tasks while keeping historical
  // Completed triage rows untouched on disk.
  supersedeWorkerTasks(
    database,
    subjectId,
    'issue_triage',
    observedAt,
    'Local Issue triage is retired; Pulld owns issue triage.',
  )
  supersedeTasks(database, subjectId, observedAt, 'Updated issue state replaced this work.', revisionId, 'issue_work')
  const existingTriage = database.prepare(`
    SELECT state_tag, evidence FROM worker_tasks
    WHERE subject_id = ? AND kind = 'issue_triage' AND revision_id = ?
  `).get(subjectId, revisionId) as { state_tag: TaskRow['state_tag'], evidence: string | null } | undefined
  if (
    existingTriage?.state_tag === 'Completed'
    && existingTriage.evidence !== null
    && issueTriageState(existingTriage.evidence) !== 'READY_TO_IMPLEMENT'
  ) {
    return
  }
  const classificationHeld = database.prepare(`
    SELECT 1 FROM issue_triage_runs WHERE subject_id = ? AND revision_id = ? AND route_tag != 'AGENT_TRIAGE'
  `).get(subjectId, revisionId) !== undefined
  if (classificationHeld)
    return

  if (!requiresIssueWorkApproval(mapping, subject) || hasIssueApproval(database, subjectId, revisionId))
    queueIssueWork(database, subjectId, revisionId, subject, mapping, observedAt)
}

/** A staged change proves approval for this exact issue. A base update does not revoke it. */
function issuePublicationLostBase(database: DatabaseSync, subjectId: number, revisionId: string): boolean {
  return database.prepare(`
    SELECT 1 FROM tasks
    JOIN publication_commands ON publication_commands.task_id = tasks.id
    WHERE tasks.subject_id = ? AND tasks.revision_id = ? AND tasks.kind = 'issue_work'
      AND tasks.state_tag = 'Superseded' AND tasks.reason = 'The base branch changed before publication.'
      AND publication_commands.state_tag = 'Superseded' AND publication_commands.reason = tasks.reason
      AND publication_commands.outcome_unknown = 0
  `).get(subjectId, revisionId) !== undefined
}

/** Controller recovery preserves Approval for the same Issue Revision. */
function queueIssueWork(
  database: DatabaseSync,
  subjectId: number,
  revisionId: string,
  issue: Extract<GitHubItem, { kind: 'issue' }>,
  mapping: RepositoryMapping,
  at: string,
): { inserted: boolean, taskId: string } {
  const taskId = digest(`${mapping.github}:issue:${issue.number}:${revisionId}:issue_work`)
  let inserted = database.prepare(`
    INSERT OR IGNORE INTO tasks (id, subject_id, revision_id, kind, state_tag, updated_at)
    VALUES (?, ?, ?, 'issue_work', 'Queued', ?)
  `).run(taskId, subjectId, revisionId, at).changes === 1
  let resumed = false
  if (!inserted) {
    if (issuePublicationLostBase(database, subjectId, revisionId)) {
      const existing = database.prepare('SELECT fence, recovery_attempts FROM tasks WHERE id = ?')
        .get(taskId) as { fence: number, recovery_attempts: number }
      const exhausted = existing.recovery_attempts >= MAXIMUM_RECOVERY_ATTEMPTS
      const reason = exhausted
        ? 'The base branch kept changing before publication. Update the issue after checking the unpublished changes.'
        : 'The base branch changed. Retry Issue work against its current commit.'
      database.prepare(`
        UPDATE tasks SET state_tag = ?, reason = ?, evidence = NULL, attempts = 0,
          recovery_attempts = recovery_attempts + ?, progress_percent = 0, progress_label = 'Starting', updated_at = ?
        WHERE id = ? AND state_tag = 'Superseded'
      `).run(exhausted ? 'ActionRequired' : 'Queued', exhausted ? reason : null, exhausted ? 0 : 1, at, taskId)
      recordTransition(database, {
        taskId,
        from: 'Superseded',
        to: exhausted ? 'ActionRequired' : 'Queued',
        reason,
        fence: existing.fence,
        at,
      })
      if (exhausted)
        recordTaskIncident(database, taskId, reason, at)
      return { inserted: !exhausted, taskId }
    }
    const existing = database.prepare(`
      SELECT state_tag, reason, fence FROM tasks WHERE id = ? AND kind = 'issue_work'
    `).get(taskId) as { state_tag: TaskRow['state_tag'], reason: string | null, fence: number } | undefined
    if (
      existing?.state_tag === 'Superseded'
      && (
        existing.reason === freshIssueTriageReason
        || existing.reason === 'The item is dismissed.'
        || existing.reason === 'The issue closed.'
      )
    ) {
      const resumeReason = existing.reason === freshIssueTriageReason
        ? 'Fresh Issue triage confirmed the approved work.'
        : 'The issue is eligible for work again.'
      inserted = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Queued', reason = NULL, evidence = NULL, attempts = 0,
          worker_id = NULL, command_id = NULL, lease_expires_at = NULL,
          progress_percent = 0, progress_label = 'Starting', updated_at = ?
        WHERE id = ? AND state_tag = 'Superseded' AND reason = ?
      `).run(at, taskId, existing.reason).changes === 1
      if (inserted) {
        resumed = true
        database.prepare('DELETE FROM task_cancellations WHERE task_id = ?').run(taskId)
        recordTransition(database, {
          taskId,
          from: 'Superseded',
          to: 'Queued',
          reason: resumeReason,
          fence: existing.fence,
          at,
        })
      }
    }
  }
  if (inserted && !resumed) {
    recordTransition(database, {
      taskId,
      from: null,
      to: 'Queued',
      reason: null,
      fence: 0,
      at,
    })
  }
  return { inserted, taskId }
}

function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') {
    const directory = dirname(path)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (lstatSync(directory).isSymbolicLink())
      throw new Error('Database directory must not be a symbolic link.')
    chmodSync(directory, 0o700)
    try {
      if (lstatSync(path).isSymbolicLink())
        throw new Error('Database path must not be a symbolic link.')
    }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
        throw error
    }
  }

  const database = new DatabaseSync(path)
  if (path !== ':memory:')
    chmodSync(path, 0o600)
  installSchema(database)
  return database
}

function taskRows(database: DatabaseSync, filter: { _tag: 'Dashboard' } | { _tag: 'Subject', id: number } | { _tag: 'Task', id: string } = { _tag: 'Dashboard' }): TaskRow[] {
  const predicate = (table: string) => filter._tag === 'Dashboard'
    ? ''
    : `${table}.${filter._tag === 'Subject'
      ? 'subject_id'
      : 'id'} = ?`
  const rows = (table: 'tasks' | 'worker_tasks', current: boolean): TaskRow[] => database.prepare(`
    SELECT
      ${table}.id,
      ${table}.kind,
      repositories.github AS repository,
      subjects.github_number,
      ${table}.revision_id,
      ${table}.state_tag,
      ${table}.reason,
      ${table}.worker_id,
      ${table}.evidence,
      ${table === 'tasks'
        ? 'tasks.command_id'
        : 'NULL'} AS command_id,
      ${table}.fence,
      ${table}.lease_expires_at,
      ${table}.updated_at,
      ${table}.recovery_attempts,
      ${table}.progress_percent,
      ${table}.progress_label
    FROM ${table}
    JOIN subjects ON subjects.id = ${table}.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    ${current
      ? `JOIN revisions ON revisions.id = subjects.current_revision_id
         WHERE ${table}.revision_id = subjects.current_revision_id
           AND repositories.enabled = 1
           AND json_extract(revisions.payload, '$.state') = 'open'
           ${filter._tag === 'Dashboard'
              ? ''
              : `AND ${predicate(table)}`}`
      : filter._tag === 'Dashboard'
        ? ''
        : `WHERE ${predicate(table)}`}
    ORDER BY ${table}.updated_at DESC
    ${current || filter._tag !== 'Dashboard'
      ? ''
      : 'LIMIT 100'}
  `).all(...(filter._tag === 'Dashboard'
    ? []
    : [filter.id])) as unknown as TaskRow[]
  if (filter._tag === 'Task') {
    return [
      ...rows('tasks', false),
      ...rows('worker_tasks', false),
    ]
  }
  const current = [
    ...rows('tasks', true),
    ...rows('worker_tasks', true),
  ]
  const currentIds = new Set(current.map(row => row.id))
  const historyLimit = filter._tag === 'Dashboard'
    ? Math.max(0, 100 - current.length)
    : Number.POSITIVE_INFINITY
  const history = [
    ...rows('tasks', false),
    ...rows('worker_tasks', false),
  ]
    .filter(row => !currentIds.has(row.id))
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id))
    .slice(0, historyLimit)
  const tableOrder = (row: TaskRow): number => row.kind === 'adversarial_review' || row.kind === 'issue_triage'
    ? 1
    : 0
  return [
    ...current,
    ...history,
  ]
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at)
      || tableOrder(left) - tableOrder(right)
      || left.id.localeCompare(right.id))
}

function activeAgentRows(database: DatabaseSync, provider: AgentProviderName): ActiveAgentRow[] {
  const conflicts = database.prepare(`
    SELECT
      tasks.id,
      tasks.kind,
      repositories.github AS repository,
      subjects.github_number,
      tasks.revision_id,
      tasks.state_tag,
      tasks.reason,
      tasks.worker_id,
      tasks.evidence,
      tasks.command_id,
      tasks.fence,
      tasks.lease_expires_at,
      tasks.updated_at,
      subjects.kind AS subject_kind,
      json_extract(revisions.payload, '$.title') AS title,
      json_extract(revisions.payload, '$.author') AS author,
      json_extract(revisions.payload, '$.url') AS subject_url,
      json_extract(revisions.payload, '$.headSha') AS head_sha,
      json_extract(revisions.payload, '$.headRepository') AS head_repository,
      COALESCE(worker_sessions.session_id, (
        SELECT sessions.session_id FROM subject_worker_sessions AS sessions
        WHERE sessions.subject_id = subjects.id AND sessions.role = 'issue_triage'
          AND sessions.provider = ?
        ORDER BY sessions.updated_at DESC, sessions.id DESC
        LIMIT 1
      )) AS session_id,
      tasks.progress_percent,
      tasks.progress_label,
      COALESCE((
        SELECT MAX(task_transitions.created_at)
        FROM task_transitions
        WHERE task_transitions.task_id = tasks.id AND task_transitions.to_tag = 'Running'
      ), tasks.updated_at) AS started_at
    FROM tasks
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = tasks.revision_id
    LEFT JOIN worker_sessions ON worker_sessions.subject_id = subjects.id
      AND worker_sessions.role = CASE tasks.kind
        WHEN 'resolve_conflict' THEN 'conflict_resolution'
        WHEN 'review_fix' THEN 'review_fix'
        WHEN 'baseline_repair' THEN 'baseline_repair'
      END
      AND worker_sessions.provider = ?
    WHERE tasks.state_tag IN ('Running', 'Publishing')
    ORDER BY CASE tasks.state_tag WHEN 'Running' THEN 0 ELSE 1 END, tasks.updated_at
  `).all(provider, provider) as unknown as ActiveAgentRow[]
  const workers = database.prepare(`
    SELECT
      worker_tasks.id,
      worker_tasks.kind,
      repositories.github AS repository,
      subjects.github_number,
      worker_tasks.revision_id,
      worker_tasks.state_tag,
      worker_tasks.reason,
      worker_tasks.worker_id,
      worker_tasks.evidence,
      NULL AS command_id,
      worker_tasks.fence,
      worker_tasks.lease_expires_at,
      worker_tasks.updated_at,
      subjects.kind AS subject_kind,
      json_extract(revisions.payload, '$.title') AS title,
      json_extract(revisions.payload, '$.author') AS author,
      json_extract(revisions.payload, '$.url') AS subject_url,
      json_extract(revisions.payload, '$.headSha') AS head_sha,
      json_extract(revisions.payload, '$.headRepository') AS head_repository,
      subject_worker_sessions.session_id,
      worker_tasks.progress_percent,
      worker_tasks.progress_label,
      COALESCE((
        SELECT MAX(worker_task_transitions.created_at)
        FROM worker_task_transitions
        WHERE worker_task_transitions.task_id = worker_tasks.id AND worker_task_transitions.to_tag = 'Running'
      ), worker_tasks.updated_at) AS started_at
    FROM worker_tasks
    JOIN subjects ON subjects.id = worker_tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = worker_tasks.revision_id
    LEFT JOIN subject_worker_sessions ON subject_worker_sessions.id = (
      SELECT sessions.id FROM subject_worker_sessions AS sessions
      WHERE sessions.subject_id = subjects.id AND sessions.role = worker_tasks.kind
        AND sessions.provider = ?
      ORDER BY sessions.updated_at DESC, sessions.id DESC
      LIMIT 1
    )
    WHERE worker_tasks.state_tag = 'Running'
    ORDER BY worker_tasks.updated_at
  `).all(provider) as unknown as ActiveAgentRow[]
  return [
    ...conflicts,
    ...workers,
  ].sort((left, right) =>
    left.started_at.localeCompare(right.started_at) || left.id.localeCompare(right.id),
  )
}

function dashboardReviewAgents(database: DatabaseSync): Array<Extract<DashboardAgent, { _tag: 'ReviewAgent' }>> {
  const reviewRuns = database.prepare(`
    SELECT
      review_runs.id,
      repositories.github AS repository,
      subjects.github_number,
      review_runs.revision_id,
      review_runs.head_sha,
      review_runs.base_ref,
      review_runs.provider,
      review_runs.session_id,
      review_runs.model,
      review_runs.agent_version,
      review_runs.skill_digest,
      review_runs.started_at,
      review_runs.completed_at,
      review_runs.usage,
      (
        SELECT published.id FROM review_publications AS published
        JOIN review_status_commands AS command ON command.id = published.id
        JOIN review_evidence_scopes AS scope ON scope.review_run_id = review_runs.id
        WHERE command.id = review_gate_projections.command_id
          AND command.review_run_id = review_runs.id
          AND command.state_tag = 'Published' AND published.result_tag = 'Published'
          AND published.review_run_id = review_runs.id
          AND published.id = (
            SELECT latest.id FROM review_publications AS latest
            WHERE latest.review_run_id = review_runs.id
            ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
          )
          AND published.body_sha256 = command.body_sha256
          AND command.desired_outcome = UPPER(review_gate_projections.outcome_tag)
          AND scope.policy_digest = repositories.policy_digest
      ) AS gate_publication_id,
      COALESCE(review_gate_projections.gates, review_runs.gates) AS gates,
      COALESCE(review_gate_projections.outcome_tag, review_runs.outcome_tag) AS outcome_tag,
      COALESCE(review_gate_projections.confidence, review_runs.confidence) AS confidence,
      review_runs.findings,
      review_runs.merge_risk,
      review_runs.reasoning_effort,
      review_runs.direction_json,
      review_runs.direction_mode,
      review_runs.plan_json,
      agent_feedback.kind AS feedback_tag,
      agent_feedback.reason AS feedback_reason,
      agent_feedback.updated_at AS feedback_updated_at,
      json_extract(revisions.payload, '$.title') AS title,
      json_extract(revisions.payload, '$.author') AS author,
      json_extract(revisions.payload, '$.url') AS subject_url,
      json_extract(revisions.payload, '$.headRepository') AS head_repository
    FROM review_runs
    JOIN subjects ON subjects.id = review_runs.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = review_runs.revision_id AND revisions.subject_id = subjects.id
    LEFT JOIN review_gate_projections ON review_gate_projections.review_run_id = review_runs.id
    LEFT JOIN agent_feedback ON agent_feedback.review_run_id = review_runs.id
    WHERE review_runs.kind = 'adversarial_review'
      AND NOT EXISTS (
        SELECT 1 FROM review_runs AS settled
        WHERE settled.supersedes_review_run_id = review_runs.id
      )
      AND (
        (
          subjects.current_revision_id = review_runs.revision_id
          AND json_extract(revisions.payload, '$.state') = 'open'
        )
        OR review_runs.id IN (
          SELECT recent.id
          FROM review_runs AS recent
          WHERE recent.kind = 'adversarial_review'
            AND NOT EXISTS (
              SELECT 1 FROM review_runs AS settled
              WHERE settled.supersedes_review_run_id = recent.id
            )
          ORDER BY recent.completed_at DESC, recent.id
          LIMIT 30
        )
      )
    ORDER BY review_runs.completed_at DESC, review_runs.id
  `).all() as unknown as DashboardReviewRunRow[]
  const publications = reviewRuns.length === 0
    ? []
    : database.prepare(`
        SELECT
          review_publications.id,
          review_publications.review_run_id,
          review_publications.body,
          review_publications.body_sha256,
          review_publications.created_at,
          review_publications.result_tag,
          review_publications.github_comment_id,
          review_publications.github_url,
          review_publications.reason
        FROM review_publications
        WHERE review_publications.review_run_id IN (${reviewRuns.map(() => '?').join(', ')})
        ORDER BY review_publications.created_at, review_publications.id
      `).all(...reviewRuns.map(run => run.id)) as unknown as ReviewPublicationRow[]
  const publicationsByRun = Map.groupBy(publications.map(reviewPublicationFromRow), publication => publication.reviewRunId)
  return reviewRuns.map(row => reviewAgentFromRow(row, publicationsByRun.get(row.id) ?? []))
}

export function openJournalStore(
  path: string,
  mutationsEnabled = false,
  profile: AgentProfile = CODEX_AGENT_PROFILE,
  /** Issue work stops when open pull requests reach this limit. Matches the configuration default. */
  maxOpenPullRequests = 8,
  serviceUpdate: () => ServiceUpdateStatus = () => ({ _tag: 'Checking', deployedCommit: '' }),
  /** Reasoning effort overrides the configuration names, per Agent provider and role. */
  roleReasoningEfforts: RoleReasoningEfforts = {},
): JournalStore {
  const database = openDatabase(path)
  database.exec('BEGIN IMMEDIATE')
  try {
    retireRemovedRoutineDefinitions(database, new Date().toISOString())
    database.exec('COMMIT')
  }
  catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
  const packageReleaseStore = createPackageReleaseStore(database)
  const takeOwnershipStore = createTakeOwnershipStore(database)
  const reservationObservationStore = createReservationObservationStore(database)
  const handoffStore = createRepositoryHandoffStore(database)
  const configuredSelection = providerAgentSelection(profile.provider)
  const repositoryWriteAuthoritySql = mutationsEnabled ? 'AND repositories.writes_enabled = 1' : ''
  const agentRetroStore = createAgentRetroStore(database)
  const agentTurnStore = createAgentTurnStore(database)
  const paybackStore = createPaybackStore(database)
  const trialStore = createTrialStore(database)
  const routineYieldStore = createRoutineYieldStore(database)
  const timelineStore = createTimelineStore(database)
  // Retained gates answer the current head, target, and policy through stored Review evidence.
  const reviewGateEvidenceAuthoritySql = `
    subjects.kind = 'pull_request'
    AND json_extract(revisions.payload, '$.state') = 'open'
    AND json_extract(revisions.payload, '$.headSha') = review_runs.head_sha
    AND json_extract(revisions.payload, '$.baseRef') = review_runs.base_ref
    AND review_runs.id = (
      SELECT candidate.id FROM review_runs AS candidate
      WHERE candidate.subject_id = subjects.id
        AND candidate.head_sha = review_runs.head_sha AND candidate.base_ref = review_runs.base_ref
        AND NOT EXISTS (SELECT 1 FROM review_runs AS settled WHERE settled.supersedes_review_run_id = candidate.id)
      ORDER BY candidate.completed_at DESC, candidate.id DESC LIMIT 1
    )
    AND EXISTS (
      SELECT 1 FROM review_evidence_scopes
      WHERE review_run_id = review_runs.id AND policy_digest = repositories.policy_digest
    )
    AND repositories.enabled = 1
    ${repositoryWriteAuthoritySql}
    AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
    AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
    AND NOT EXISTS (
      SELECT 1 FROM task_cancellations
      JOIN worker_tasks AS cancelled ON cancelled.id = task_cancellations.task_id
      JOIN revisions AS cancelled_revision ON cancelled_revision.id = cancelled.revision_id
      WHERE cancelled.subject_id = subjects.id AND cancelled.kind = 'adversarial_review'
        AND json_extract(cancelled_revision.payload, '$.headSha') = review_runs.head_sha
        AND task_cancellations.cancelled_at >= review_runs.started_at
    )`
  const reviewGateAuthoritySql = `${reviewGateEvidenceAuthoritySql} AND repositories.paused = 0`

  const getAgentSelection = (): AgentSelection => {
    const row = database.prepare('SELECT tag, provider, model, reasoning_effort, provider_order FROM agent_selection WHERE singleton = 1').get() as {
      tag: string
      provider: string | null
      model: string | null
      reasoning_effort: string | null
      provider_order: string | null
    } | undefined
    if (row === undefined || row.tag === 'FollowsConfiguration')
      return { _tag: 'FollowsConfiguration' }
    if (row.tag === 'Automatic') {
      let rawOrder: unknown = row.provider_order === null
        ? undefined
        : JSON.parse(row.provider_order)
      // Drop retired providers from persisted preference order so upgrades stay Automatic when active providers remain.
      if (Array.isArray(rawOrder))
        rawOrder = rawOrder.filter(entry => entry !== 'agy')
      const parsedOrder = parseAgentSelection({
        _tag: 'Automatic',
        order: rawOrder,
      })
      return parsedOrder._tag === 'Ok'
        ? parsedOrder.value
        : { _tag: 'FollowsConfiguration' }
    }
    const parsed = parseAgentSelection({
      _tag: 'Pinned',
      provider: row.provider,
      model: row.model,
      reasoningEffort: row.reasoning_effort,
    })
    // A build that drops a model leaves a stored selection nothing can answer.
    // The configuration is the safe answer, and the dashboard shows what it names.
    return parsed._tag === 'Ok'
      ? parsed.value
      : { _tag: 'FollowsConfiguration' }
  }

  const getAgentSlots = (): AgentSlotSetting => {
    const row = database.prepare('SELECT hogwild, desktop FROM agent_slots WHERE singleton = 1').get() as {
      hogwild: number | null
      desktop: number | null
    } | undefined
    return { hogwild: row?.hogwild ?? null, desktop: row?.desktop ?? null }
  }

  const setAgentSlots = (input: { host: AgentHost, slots: number | null, at: string }): AgentSlotSetting => {
    if (input.slots !== null && (!Number.isSafeInteger(input.slots) || input.slots < 0))
      throw new Error('Agent slots must be a nonnegative integer.')
    const current = getAgentSlots()
    const next = { ...current, [input.host]: input.slots }
    database.prepare(`
      INSERT INTO agent_slots (singleton, hogwild, desktop, updated_at)
      VALUES (1, ?, ?, ?)
      ON CONFLICT (singleton) DO UPDATE SET
        hogwild = excluded.hogwild,
        desktop = excluded.desktop,
        updated_at = excluded.updated_at
    `).run(next.hogwild, next.desktop, input.at)
    return getAgentSlots()
  }

  /** The Agent provider, model, and reasoning effort in force right now. */
  const activeSelection = (): PinnedAgentSelection => resolveAgentSelection(getAgentSelection(), configuredSelection)

  const selectAgent = (selection: AgentSelection, at: string): AgentSelection => {
    const pinned = selection._tag === 'Pinned'
      ? selection
      : null
    const order = selection._tag === 'Automatic'
      ? JSON.stringify(selection.order)
      : null
    database.prepare(`
      INSERT INTO agent_selection (singleton, tag, provider, model, reasoning_effort, provider_order, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (singleton) DO UPDATE SET
        tag = excluded.tag,
        provider = excluded.provider,
        model = excluded.model,
        reasoning_effort = excluded.reasoning_effort,
        provider_order = excluded.provider_order,
        updated_at = excluded.updated_at
    `).run(selection._tag, pinned?.provider ?? null, pinned?.model ?? null, pinned?.reasoningEffort ?? null, order, at)
    return getAgentSelection()
  }

  /** Sessions belong to the provider that created them, so every read is scoped. */
  const provider = (): AgentProviderName => activeSelection().provider

  const syncRepositories = (repositories: RepositoryMapping[], at: string): void => {
    const statement = database.prepare(`
      INSERT INTO repositories (github, policy_json, policy_digest, enabled, ownership)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (github) DO UPDATE SET
        policy_json = excluded.policy_json,
        policy_digest = excluded.policy_digest,
        enabled = excluded.enabled,
        ownership = excluded.ownership
    `)
    database.exec('BEGIN IMMEDIATE')
    try {
      database.prepare('UPDATE repositories SET enabled = 0').run()
      repositories.forEach((mapping) => {
        statement.run(mapping.github, JSON.stringify(mapping), reviewPolicyDigest(mapping), mapping.enabled ? 1 : 0, mapping.ownership)
      })
      const unauthorized = database.prepare(`
        SELECT tasks.id, tasks.kind, tasks.state_tag, tasks.fence, tasks.subject_id
        FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE tasks.state_tag IN ('Queued', 'ActionRequired', 'Running', 'Publishing')
          AND (
            repositories.enabled = 0
            OR (tasks.kind = 'resolve_conflict' AND json_extract(repositories.policy_json, '$.conflictResolution') != 1)
            OR (tasks.kind = 'review_fix' AND json_extract(repositories.policy_json, '$.pullRequestReview') != 1)
            OR (tasks.kind = 'baseline_repair' AND json_extract(repositories.policy_json, '$.pullRequestReview') != 1)
            OR (tasks.kind = 'issue_work' AND json_extract(repositories.policy_json, '$.issueWork') != 1)
          )
      `).all() as unknown as Array<{ id: string, kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work', state_tag: TaskRow['state_tag'], fence: number, subject_id: number }>
      unauthorized.forEach(row => supersedeTasks(database, row.subject_id, at, 'Repository policy no longer permits this change.', undefined, row.kind))
      const unauthorizedWorkers = database.prepare(`
        SELECT worker_tasks.subject_id, worker_tasks.kind
        FROM worker_tasks
        JOIN repositories ON repositories.id = (
          SELECT subjects.repository_id FROM subjects WHERE subjects.id = worker_tasks.subject_id
        )
        WHERE worker_tasks.state_tag IN ('Queued', 'ActionRequired', 'Running')
          AND (
            repositories.enabled = 0
            OR (worker_tasks.kind = 'adversarial_review' AND json_extract(repositories.policy_json, '$.pullRequestReview') != 1)
            OR (worker_tasks.kind = 'issue_triage' AND json_extract(repositories.policy_json, '$.issueWork') != 1)
          )
      `).all() as unknown as Array<{ subject_id: number, kind: 'adversarial_review' | 'issue_triage' }>
      unauthorizedWorkers.forEach(row => supersedeWorkerTasks(
        database,
        row.subject_id,
        row.kind,
        at,
        'Repository policy no longer permits this Worker.',
      ))
      supersedeUnauthorizedReviewStatuses(database, at)
      database.prepare(`
        UPDATE incidents SET resolved_at = ?
        WHERE resolved_at IS NULL AND scope_tag = 'Repository' AND repository IN (
          SELECT github FROM repositories WHERE enabled = 0
        )
      `).run(at)
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const cancelTask: JournalStore['cancelTask'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = cancelStoredTask(database, input.taskId, input.at, 'Cancelled from the dashboard.')
      database.exec('COMMIT')
      return result
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const writeObservation = (
    observed: Omit<Parameters<JournalStore['recordObservation']>[0], 'externalId'> & { externalId?: string },
    exactPullRequest: boolean,
  ): RecordObservationResult => {
    const normalized = settledMergeability(observed.subject)
    // Normalize once for both identities. A poll has no external delivery ID.
    // Webhook delivery IDs retain their explicit replay-conflict contract.
    const input = {
      ...observed,
      subject: normalized,
      externalId: observed.externalId ?? digest(`normalized-poll-v3:${JSON.stringify(normalized)}`),
    }
    const payload = canonicalPayload(input.subject)
    const revisionId = revisionIdFor(input.subject)
    database.exec('BEGIN IMMEDIATE')
    try {
      const external = database.prepare('SELECT revision_id FROM observations WHERE external_id = ?').get(input.externalId) as { revision_id: string } | undefined
      if (external !== undefined && external.revision_id !== revisionId) {
        database.exec('COMMIT')
        return { _tag: 'Conflict', existingRevisionId: external.revision_id, receivedRevisionId: revisionId }
      }

      const repository = database.prepare(`
        SELECT id, policy_json FROM repositories WHERE github = ? AND enabled = 1
      `).get(input.subject.repository) as { id: number, policy_json: string } | undefined
      if (repository === undefined)
        throw new Error(`Enabled repository mapping is not stored: ${input.subject.repository}.`)

      database.prepare(`
        INSERT OR IGNORE INTO subjects (repository_id, github_number, kind)
        VALUES (?, ?, ?)
      `).run(repository.id, input.subject.number, input.subject.kind)
      const subject = database.prepare(`
        SELECT subjects.id, subjects.current_revision_id, revisions.payload AS current_payload,
          revisions.source AS current_source
        FROM subjects
        LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
        WHERE subjects.repository_id = ? AND subjects.github_number = ? AND subjects.kind = ?
      `).get(repository.id, input.subject.number, input.subject.kind) as {
        id: number
        current_revision_id: string | null
        current_payload: string | null
        current_source: 'poll' | 'webhook' | null
      }
      const mapping = JSON.parse(repository.policy_json) as RepositoryMapping
      if (input.subject.kind === 'pull_request' && input.subject.state === 'open' && subject.current_revision_id !== null) {
        // A pushed commit can arrive before its receipt. Keep the exact staged
        // publication's revision authoritative until the publisher confirms it.
        const publishing = database.prepare(`SELECT 1 FROM publication_commands AS publication
          JOIN tasks ON tasks.id = publication.task_id
          JOIN logged_finding_requests AS selected ON selected.task_id = tasks.id
          WHERE tasks.subject_id = ? AND tasks.revision_id = ? AND selected.on_head = 1
            AND publication.state_tag IN ('Pending', 'Running') AND tasks.state_tag = 'Publishing'
            AND publication.commit_sha = ? AND publication.base_ref = ?
            AND publication.head_ref = ?`).get(subject.id, subject.current_revision_id, input.subject.headSha, input.subject.baseRef ?? '', input.subject.headRef)
        // An older in-flight read cannot revoke selections carried by a receipt.
        // Reconciliation stamps observedAt before its remote read. A later
        // read of a contributor push still revokes the carried authority.
        const prior = subject.current_payload === null
          ? null
          : JSON.parse(subject.current_payload) as GitHubItem
        const stale = database.prepare(`SELECT 1 FROM publication_commands AS publication
          JOIN tasks ON tasks.id = publication.task_id
          JOIN logged_finding_requests AS selected ON selected.task_id = tasks.id
          WHERE tasks.subject_id = ? AND selected.on_head = 1 AND publication.state_tag = 'Published'
            AND publication.expected_head_sha = ? AND publication.base_ref = ? AND publication.head_ref = ?
            AND publication.published_at >= ? AND (? = publication.expected_head_sha OR ? = publication.commit_sha)`)
          .get(subject.id, input.subject.headSha, input.subject.baseRef ?? '', input.subject.headRef, input.observedAt, prior?.kind === 'pull_request'
            ? prior.headSha
            : '', prior?.kind === 'pull_request'
            ? prior.headSha
            : '')
        if (publishing !== undefined || stale !== undefined) {
          database.exec('COMMIT')
          return { _tag: 'Stale', revisionId, currentRevisionId: subject.current_revision_id }
        }
      }
      const dismissed = (): boolean =>
        database.prepare('SELECT 1 FROM item_dismissals WHERE subject_id = ?').get(subject.id) !== undefined
      const planCurrentWork = (): void => {
        // Bind each observed label application once, including before a conflict appears.
        // The exact Revision includes the head and base branch.
        // Stripped payloads omit approvalLabels; leave existing bindings untouched until labels are observed.
        if (input.subject.kind === 'pull_request' && Array.isArray(input.subject.approvalLabels)) {
          if (input.subject.approvalLabels.includes('review')) {
            database.prepare(`INSERT OR IGNORE INTO conflict_approval_labels (subject_id, revision_id)
              VALUES (?, ?)`)
              .run(subject.id, revisionId)
          }
          else {
            database.prepare('DELETE FROM conflict_approval_labels WHERE subject_id = ?').run(subject.id)
          }
        }
        // Delete pending authority on the first accepted scope change. Returning
        // to an old revision cannot restore it. Confirmed Repair carries it first.
        if (input.subject.kind === 'pull_request') {
          database.prepare(`DELETE FROM logged_finding_requests
            WHERE subject_id = ? AND on_head = 1 AND task_id IS NULL AND dismissed = 0
              AND (head_sha != ? OR base_ref != ? OR ? != 'open')`)
            .run(subject.id, input.subject.headSha, input.subject.baseRef ?? '', input.subject.state)
        }
        updateConflictDispatchWindow(database, subject.id, subject.current_payload === null
          ? null
          : JSON.parse(subject.current_payload) as GitHubItem, input.subject, input.observedAt)
        // A Dismissal outranks every planner. Nothing is queued, whatever changed.
        if (dismissed()) {
          database.prepare('DELETE FROM conflict_dispatch_windows WHERE subject_id = ?').run(subject.id)
          cancelSubjectTasks(database, subject.id, input.observedAt, 'The item is dismissed.')
          return
        }
        if (input.subject.state === 'closed') {
          const merged = input.subject.kind === 'pull_request' && input.subject.mergedAt !== null
          if (merged && input.subject.kind === 'pull_request') {
            // Only an already running Review survives its first merge observation.
            const running = database.prepare(`
              SELECT 1 FROM worker_tasks JOIN revisions ON revisions.id = worker_tasks.revision_id
              WHERE worker_tasks.subject_id = ? AND worker_tasks.kind = 'adversarial_review'
                AND worker_tasks.state_tag = 'Running'
                AND json_extract(revisions.payload, '$.headSha') = ?
                AND json_extract(revisions.payload, '$.baseRef') IS ?
            `).get(subject.id, input.subject.headSha, input.subject.baseRef ?? null)
            const prior = subject.current_payload === null
              ? null
              : JSON.parse(subject.current_payload) as GitHubItem
            if (running !== undefined || (prior?.kind === 'pull_request' && prior.mergedAt !== null && prior.headSha === input.subject.headSha && prior.baseRef === input.subject.baseRef)) {
              const oldRepairs = database.prepare(`
                SELECT tasks.id FROM tasks JOIN revisions ON revisions.id = tasks.revision_id
                WHERE tasks.subject_id = ? AND tasks.kind = 'review_fix'
                  AND json_extract(revisions.payload, '$.mergedAt') IS NULL
                  AND tasks.state_tag IN ('Queued', 'Running', 'Publishing')
              `).all(subject.id) as Array<{ id: string }>
              oldRepairs.forEach(task => cancelStoredTask(database, task.id, input.observedAt, 'The pull request merged.'))
              followHeadCommit(database, subject.id, revisionId, input.subject.headSha)
              // Review may finish its report just before this merge observation.
              if (running !== undefined && openReviewFindings(database, subject.id, revisionId).length > 0)
                planReviewFix(database, input.subject, subject.id, revisionId, input.observedAt, mapping)
            }
          }
          if (merged) {
            database.prepare(`
              UPDATE review_status_commands SET state_tag = 'Superseded', reason = 'The pull request merged.',
                worker_id = NULL, lease_expires_at = NULL, updated_at = ?
              WHERE revision_id IN (SELECT id FROM revisions WHERE subject_id = ?)
                AND state_tag IN ('Pending', 'Running')
            `).run(input.observedAt, subject.id)
          }
          cancelSubjectTasks(
            database,
            subject.id,
            input.observedAt,
            input.subject.kind === 'pull_request'
              ? 'The pull request closed.'
              : 'The issue closed.',
            merged,
            true,
          )
          return
        }
        if (input.subject.kind === 'pull_request') {
          if (subject.current_revision_id !== revisionId)
            followHeadCommit(database, subject.id, revisionId, input.subject.headSha)
          // Every mutation Task is claimable only on the subject's current
          // Revision, so one left on an older Revision can never run again. It
          // still holds the one active Task slot for its kind, which blocked
          // the next Repair. Two sat Queued for a fortnight before this.
          supersedeTasks(
            database,
            subject.id,
            input.observedAt,
            'A newer pull request Revision replaced this Repair.',
            revisionId,
            'review_fix',
          )
          supersedeTasks(
            database,
            subject.id,
            input.observedAt,
            'A newer pull request Revision replaced this conflict resolution.',
            revisionId,
            'resolve_conflict',
          )
        }
        if (input.subject.kind === 'pull_request' && requiresPullRequestRepairApproval(database, mapping, input.subject.author)) {
          const approvedRepair = database.prepare(`
            SELECT 1
            FROM publication_commands
            JOIN tasks ON tasks.id = publication_commands.task_id
            WHERE tasks.subject_id = ? AND tasks.kind IN ('review_fix', 'resolve_conflict')
              AND publication_commands.state_tag = 'Published'
              AND publication_commands.commit_sha = ?
              AND EXISTS (
                SELECT 1 FROM pull_request_approvals
                WHERE pull_request_approvals.subject_id = tasks.subject_id
                  AND pull_request_approvals.revision_id = tasks.revision_id
                  AND pull_request_approvals.kind = 'review'
              )
            LIMIT 1
          `).get(subject.id, input.subject.headSha)
          if (approvedRepair !== undefined) {
            database.prepare(`
              INSERT OR IGNORE INTO pull_request_approvals (subject_id, revision_id, kind, approved_at)
              VALUES (?, ?, 'review', ?), (?, ?, 'fixes', ?)
            `).run(subject.id, revisionId, input.observedAt, subject.id, revisionId, input.observedAt)
          }
        }
        const reviewApproved = database.prepare(`
          SELECT 1 FROM pull_request_approvals
          WHERE subject_id = ? AND revision_id = ? AND kind = 'review'
        `).get(subject.id, revisionId) !== undefined
        planConflictResolution(database, input.subject, subject.id, revisionId, input.observedAt, mapping, reviewApproved)
        supersedeWorkerTasks(
          database,
          subject.id,
          'adversarial_review',
          input.observedAt,
          'Internal pull request Review is retired; Pulld owns pull request reviews.',
        )
        planIssueWork(database, input.subject, subject.id, revisionId, input.observedAt, mapping)
      }
      const isStaleAgainstCurrent = (current: GitHubItem, currentRevisionId: string): boolean => {
        const older = input.subject.updatedAt < current.updatedAt
        const weakerAtSameVersion = input.subject.updatedAt === current.updatedAt
          && input.source === 'webhook'
          && subject.current_source === 'poll'
        if (!older && !weakerAtSameVersion)
          return false
        // Older controllers stamped guessed issue closures with their own clock.
        // A later GitHub poll can correct that guess even when GitHub's timestamp is older.
        if (input.source === 'poll' && input.subject.kind === 'issue'
          && current.kind === 'issue' && current.state === 'closed' && subject.current_source === 'poll') {
          const inferredClosure = database.prepare(`
            SELECT 1 FROM observations
            WHERE subject_id = ? AND revision_id = ? AND external_id = ? AND observed_at < ?
          `).get(subject.id, currentRevisionId, inferredClosureObservationId(current, current.updatedAt), input.observedAt)
          if (inferredClosure !== undefined)
            return false
        }
        if (
          !exactPullRequest
          || input.subject.kind !== 'pull_request'
          || current.kind !== 'pull_request'
          || current.state !== 'closed'
          || subject.current_source !== 'poll'
          || input.subject.headSha !== current.headSha
          || input.subject.baseSha !== current.baseSha
        ) {
          return true
        }
        const inferredClosure = database.prepare(`
          SELECT 1 FROM observations
          WHERE subject_id = ? AND revision_id = ? AND external_id = ?
        `).get(subject.id, currentRevisionId, inferredClosureObservationId(current, current.updatedAt)) !== undefined
        if (!inferredClosure)
          return true
        return database.prepare(`
          SELECT 1 FROM pull_request_closure_verifications
          WHERE subject_id = ? AND revision_id = ?
        `).get(subject.id, currentRevisionId) !== undefined
      }

      if (external !== undefined) {
        if (subject.current_payload !== null && subject.current_revision_id !== null) {
          const current = JSON.parse(subject.current_payload) as GitHubItem
          if (isStaleAgainstCurrent(current, subject.current_revision_id)) {
            database.exec('COMMIT')
            return { _tag: 'Stale', revisionId, currentRevisionId: subject.current_revision_id }
          }
        }
        database.prepare('UPDATE revisions SET observed_at = ?, source = ?, payload = ? WHERE id = ?')
          .run(input.observedAt, input.source, payload, revisionId)
        database.prepare('UPDATE subjects SET current_revision_id = ? WHERE id = ?').run(revisionId, subject.id)
        planCurrentWork()
        database.exec('COMMIT')
        return { _tag: 'Duplicate', revisionId }
      }

      const revisionExists = database.prepare('SELECT 1 FROM revisions WHERE id = ?').get(revisionId) !== undefined
      database.prepare(`
        INSERT OR IGNORE INTO revisions (id, subject_id, observed_at, source, payload)
        VALUES (?, ?, ?, ?, ?)
      `).run(revisionId, subject.id, input.observedAt, input.source, payload)
      database.prepare(`
        INSERT INTO observations (external_id, subject_id, revision_id, observed_at, source)
        VALUES (?, ?, ?, ?, ?)
      `).run(input.externalId, subject.id, revisionId, input.observedAt, input.source)

      if (subject.current_payload !== null && subject.current_revision_id !== null) {
        const current = JSON.parse(subject.current_payload) as GitHubItem
        if (isStaleAgainstCurrent(current, subject.current_revision_id)) {
          database.exec('COMMIT')
          return { _tag: 'Stale', revisionId, currentRevisionId: subject.current_revision_id }
        }
      }

      if (revisionExists) {
        database.prepare(`
          UPDATE revisions SET observed_at = ?, source = ?, payload = ? WHERE id = ?
        `).run(input.observedAt, input.source, payload, revisionId)
      }

      database.prepare('UPDATE subjects SET current_revision_id = ? WHERE id = ?').run(revisionId, subject.id)
      planCurrentWork()

      database.exec('COMMIT')
      return revisionExists
        ? { _tag: 'Duplicate', revisionId }
        : { _tag: 'Inserted', revisionId }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * GitHub reads `unknown` while it recomputes mergeability. Only a head or
   * base change can move the answer, so on the same pair `unknown` is not an
   * observation, and the stored answer stands. Recording it minted a new
   * Revision, which retired the running conflict resolution; the flip back to
   * `conflicting` requeued it and spent its recovery budget. That was 93 of
   * 134 retired conflict resolutions in September 2026.
   */
  const settledMergeability = (subject: GitHubItem): GitHubItem => {
    if (subject.kind !== 'pull_request' || subject.mergeState !== 'unknown')
      return subject
    const current = database.prepare(`
      SELECT revisions.payload FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'pull_request'
    `).get(subject.repository, subject.number) as { payload: string } | undefined
    if (current === undefined)
      return subject
    const prior = JSON.parse(current.payload) as GitHubItem
    if (prior.kind !== 'pull_request' || prior.mergeState === 'unknown'
      || prior.headSha !== subject.headSha || prior.baseSha !== subject.baseSha || prior.baseRef !== subject.baseRef) {
      return subject
    }
    return { ...subject, mergeState: prior.mergeState }
  }

  const recordPollObservation: JournalStore['recordPollObservation'] = input => writeObservation({
    ...input,
    source: 'poll',
  }, input.subject.kind === 'pull_request')

  const recordObservation: JournalStore['recordObservation'] = input => writeObservation(input, false)

  const storedApprovalState = (input: {
    subjectId: number
    revisionId: string
    mapping: RepositoryMapping
    author: string
  }): PullRequestApprovalState => {
    const approvals = database.prepare(`
      SELECT MAX(CASE WHEN kind = 'review' THEN approved_at END) AS review_approved_at
      FROM pull_request_approvals
      WHERE subject_id = ? AND revision_id = ?
    `).get(input.subjectId, input.revisionId) as { review_approved_at: string | null }
    return pullRequestApprovalState(database, {
      mapping: input.mapping,
      author: input.author,
      reviewApprovedAt: approvals.review_approved_at,
    })
  }

  const approvePullRequest: JournalStore['approvePullRequest'] = (input) => {
    const row = database.prepare(`
      SELECT subjects.id AS subject_id, subjects.current_revision_id, revisions.payload, repositories.policy_json
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'pull_request'
    `).get(input.repository, input.pullRequestNumber) as {
      subject_id: number
      current_revision_id: string | null
      payload: string | null
      policy_json: string
    } | undefined
    if (row === undefined || row.payload === null) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }
    if (row.current_revision_id !== input.revisionId) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'RevisionMismatch' },
      }
    }

    const pullRequest = JSON.parse(row.payload) as GitHubItem
    if (pullRequest.kind !== 'pull_request' || pullRequest.state !== 'open') {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }
    const mapping = JSON.parse(row.policy_json) as RepositoryMapping
    const conflictApproval = requiresConflictOnlyApproval(mapping, pullRequest)
    if (conflictApproval && input.source === 'label') {
      const bound = database.prepare(`SELECT 1 FROM conflict_approval_labels
        WHERE subject_id = ? AND revision_id = ?`)
        .get(row.subject_id, input.revisionId)
      if (bound === undefined) {
        return {
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }
      }
    }
    if (input.kind === 'review' && !requiresPullRequestApproval(database, mapping, pullRequest.author) && !conflictApproval) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ApprovalNotRequired' },
      }
    }

    database.exec('BEGIN IMMEDIATE')
    try {
      const inserted = database.prepare(`
        INSERT OR IGNORE INTO pull_request_approvals (subject_id, revision_id, kind, approved_at)
        VALUES (?, ?, ?, ?)
      `).run(row.subject_id, input.revisionId, input.kind, input.at)
      const approval = storedApprovalState({
        subjectId: row.subject_id,
        revisionId: input.revisionId,
        mapping,
        author: pullRequest.author,
      })
      if (conflictApproval)
        planConflictResolution(database, pullRequest, row.subject_id, input.revisionId, input.at, mapping, true)
      database.exec('COMMIT')
      return {
        _tag: inserted.changes === 1
          ? 'Approved'
          : 'Duplicate',
        approval,
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const approveIssue: JournalStore['approveIssue'] = (input) => {
    const row = database.prepare(`
      SELECT subjects.id AS subject_id, subjects.current_revision_id, revisions.payload, repositories.policy_json,
        triage.id AS triage_id, triage.state_tag AS triage_state, triage.evidence AS triage_evidence,
        EXISTS (SELECT 1 FROM item_dismissals WHERE item_dismissals.subject_id = subjects.id) AS dismissed,
        EXISTS (
          SELECT 1 FROM issue_triage_runs
          WHERE issue_triage_runs.subject_id = subjects.id
            AND issue_triage_runs.revision_id = subjects.current_revision_id
            AND issue_triage_runs.route_tag != 'AGENT_TRIAGE'
        ) AS classification_held
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
      LEFT JOIN worker_tasks AS triage ON triage.subject_id = subjects.id
        AND triage.revision_id = subjects.current_revision_id
        AND triage.kind = 'issue_triage'
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'issue'
    `).get(input.repository, input.issueNumber) as {
      subject_id: number
      current_revision_id: string | null
      payload: string | null
      policy_json: string
      triage_id: string | null
      triage_state: TaskRow['state_tag'] | null
      triage_evidence: string | null
      dismissed: number
      classification_held: number
    } | undefined
    if (row === undefined || row.payload === null) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }
    if (row.current_revision_id !== input.revisionId) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'RevisionMismatch' },
      }
    }

    const issue = JSON.parse(row.payload) as GitHubItem
    if (issue.kind !== 'issue' || issue.state !== 'open') {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }
    const mapping = JSON.parse(row.policy_json) as RepositoryMapping
    if (!canWorkIssues(mapping)) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'NotAuthorized' },
      }
    }

    if (
      row.dismissed === 1
      || row.classification_held === 1
      || issue.routineTracking
      || routineTrackingIssueInDatabase(database, input.repository, input.issueNumber)
    ) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'NothingToStart' },
      }
    }
    if (row.triage_state === 'Completed' && issueTriageState(row.triage_evidence) !== 'READY_TO_IMPLEMENT') {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'NothingToStart' },
      }
    }
    if (!requiresIssueWorkApproval(mapping, issue)) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ApprovalNotRequired' },
      }
    }

    database.exec('BEGIN IMMEDIATE')
    try {
      const dismissedNow = database.prepare('SELECT 1 FROM item_dismissals WHERE subject_id = ?')
        .get(row.subject_id) !== undefined
      if (dismissedNow) {
        database.exec('COMMIT')
        return {
          _tag: 'Rejected',
          reason: { _tag: 'NothingToStart' },
        }
      }
      const inserted = database.prepare(`
        INSERT OR IGNORE INTO issue_approvals (subject_id, revision_id, approved_at) VALUES (?, ?, ?)
      `).run(row.subject_id, input.revisionId, input.at).changes === 1
      const queued = queueIssueWork(database, row.subject_id, input.revisionId, issue, mapping, input.at)
      database.exec('COMMIT')
      return {
        _tag: inserted || queued.inserted
          ? 'Approved'
          : 'Duplicate',
        work: 'issue_work',
        taskId: queued.taskId,
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const isIssueApprovalPending: JournalStore['isIssueApprovalPending'] = (repository, issueNumber, revisionId) => {
    const row = database.prepare(`
      SELECT subjects.current_revision_id, revisions.payload, repositories.policy_json,
        triage.state_tag AS triage_state, triage.evidence AS triage_evidence,
        EXISTS (SELECT 1 FROM item_dismissals WHERE item_dismissals.subject_id = subjects.id) AS dismissed,
        EXISTS (
          SELECT 1 FROM issue_triage_runs
          WHERE issue_triage_runs.subject_id = subjects.id
            AND issue_triage_runs.revision_id = subjects.current_revision_id
            AND issue_triage_runs.route_tag != 'AGENT_TRIAGE'
        ) AS classification_held,
        EXISTS (
          SELECT 1 FROM issue_approvals
          WHERE issue_approvals.subject_id = subjects.id
            AND issue_approvals.revision_id = subjects.current_revision_id
        ) AS approved
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
      LEFT JOIN worker_tasks AS triage ON triage.subject_id = subjects.id
        AND triage.revision_id = subjects.current_revision_id
        AND triage.kind = 'issue_triage'
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'issue'
    `).get(repository, issueNumber) as {
      current_revision_id: string | null
      payload: string | null
      policy_json: string
      triage_state: TaskRow['state_tag'] | null
      triage_evidence: string | null
      dismissed: number
      classification_held: number
      approved: number
    } | undefined
    if (
      row === undefined
      || row.current_revision_id !== revisionId
      || row.payload === null
      || row.approved === 1
      || row.dismissed === 1
      || row.classification_held === 1
    ) {
      return false
    }
    const issue = JSON.parse(row.payload) as GitHubItem
    const mapping = JSON.parse(row.policy_json) as RepositoryMapping
    if (
      issue.kind !== 'issue'
      || issue.state !== 'open'
      || issue.routineTracking
      || routineTrackingIssueInDatabase(database, repository, issueNumber)
      || !canWorkIssues(mapping)
    ) {
      return false
    }
    if (row.triage_state === 'Completed' && issueTriageState(row.triage_evidence) !== 'READY_TO_IMPLEMENT')
      return false
    return requiresIssueWorkApproval(mapping, issue)
  }

  const hasPullRequestApproval: JournalStore['hasPullRequestApproval'] = (repository, pullRequestNumber, revisionId, kind) => database.prepare(`
    SELECT 1
    FROM pull_request_approvals
    JOIN subjects ON subjects.id = pull_request_approvals.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE repositories.github = ? AND subjects.kind = 'pull_request'
      AND subjects.github_number = ? AND subjects.current_revision_id = ?
      AND pull_request_approvals.revision_id = ? AND pull_request_approvals.kind = ?
      AND json_extract(revisions.payload, '$.state') = 'open'
  `).get(repository, pullRequestNumber, revisionId, revisionId, kind) !== undefined

  const listOpenItemNumbers = (github: string, kind: GitHubItem['kind']): number[] => (database.prepare(`
    SELECT subjects.github_number
    FROM subjects
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE repositories.github = ?
      AND subjects.kind = ?
      AND json_extract(revisions.payload, '$.state') = 'open'
    ORDER BY subjects.github_number
  `).all(github, kind) as unknown as Array<{ github_number: number }>).map(row => row.github_number)

  const listOpenIssueNumbers: JournalStore['listOpenIssueNumbers'] = github => listOpenItemNumbers(github, 'issue')
  const listOpenPullRequestNumbers: JournalStore['listOpenPullRequestNumbers'] = github => listOpenItemNumbers(github, 'pull_request')

  const isItemDismissed: JournalStore['isItemDismissed'] = (github, kind, itemNumber) => database.prepare(`
    SELECT 1
    FROM item_dismissals
    JOIN subjects ON subjects.id = item_dismissals.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE repositories.github = ? AND subjects.kind = ? AND subjects.github_number = ?
  `).get(github, kind, itemNumber) !== undefined

  const getOpenIssueStatus: JournalStore['getOpenIssueStatus'] = (github, issueNumber) => {
    const row = database.prepare(`
      SELECT subjects.current_revision_id AS revision_id,
        EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id) AS dismissed
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND repositories.enabled = 1
        AND subjects.kind = 'issue' AND subjects.github_number = ?
        AND json_extract(revisions.payload, '$.state') = 'open'
    `).get(github, issueNumber) as { revision_id: string, dismissed: number } | undefined
    return row === undefined
      ? null
      : { revisionId: row.revision_id, dismissed: row.dismissed === 1 }
  }

  const getTask: JournalStore['getTask'] = (taskId) => {
    const row = taskRows(database, { _tag: 'Task', id: taskId })[0]
    return row === undefined
      ? null
      : taskFromRow(row)
  }
  const listTasks: JournalStore['listTasks'] = () => taskRows(database).map(taskFromRow)
  const getOpenPullRequest: JournalStore['getOpenPullRequest'] = (github, number) => {
    const row = database.prepare(`
      SELECT revisions.payload
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND repositories.enabled = 1
        AND subjects.kind = 'pull_request' AND subjects.github_number = ?
        AND json_extract(revisions.payload, '$.state') = 'open'
    `).get(github, number) as { payload: string } | undefined
    return row === undefined
      ? null
      : JSON.parse(row.payload) as GitHubPullRequestItem
  }

  const getOpenPullRequestStatus: JournalStore['getOpenPullRequestStatus'] = (github, pullRequestNumber) => {
    const row = database.prepare(`
      SELECT json_extract(revisions.payload, '$.headSha') AS head_sha,
        EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id) AS dismissed
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND repositories.enabled = 1
        AND subjects.kind = 'pull_request' AND subjects.github_number = ?
        AND json_extract(revisions.payload, '$.state') = 'open'
    `).get(github, pullRequestNumber) as { head_sha: string, dismissed: number } | undefined
    return row === undefined
      ? null
      : { headSha: row.head_sha, dismissed: row.dismissed === 1 }
  }

  const getPullRequestWatchState: JournalStore['getPullRequestWatchState'] = (github, number) => {
    const repository = database.prepare('SELECT github FROM repositories WHERE github = ? COLLATE NOCASE AND enabled = 1')
      .get(github) as { github: string } | undefined
    if (repository === undefined)
      return null
    const row = database.prepare(`
      SELECT subjects.id, revisions.id AS revision_id, revisions.payload,
        EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id) AS dismissed,
        EXISTS (SELECT 1 FROM pull_request_closure_verifications AS verified
          WHERE verified.subject_id = subjects.id AND verified.revision_id = revisions.id
            AND verified.head_sha = json_extract(revisions.payload, '$.headSha')
            AND verified.base_sha = json_extract(revisions.payload, '$.baseSha')
            AND verified.disposition_tag = CASE WHEN json_extract(revisions.payload, '$.mergedAt') IS NULL THEN 'Closed' ELSE 'Merged' END)
          AS verified
      FROM subjects JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND subjects.kind = 'pull_request' AND subjects.github_number = ?
    `).get(repository.github, number) as { id: number, revision_id: string, payload: string, dismissed: number, verified: number } | undefined
    if (row === undefined)
      return { _tag: 'NotObserved', repository: repository.github, number }
    const pullRequest = JSON.parse(row.payload) as GitHubPullRequestItem
    const sameHeadRevisions = new Set((database.prepare(`SELECT id FROM revisions WHERE subject_id = ?
      AND json_extract(payload, '$.headSha') = ?`).all(row.id, pullRequest.headSha) as unknown as Array<{ id: string }>).map(row => row.id))
    const tasks = taskRows(database, { _tag: 'Subject', id: row.id }).filter(task => task.repository === repository.github && task.github_number === number
      && task.kind !== 'issue_work' && task.kind !== 'issue_triage' && sameHeadRevisions.has(task.revision_id)).filter((task, index, rows) => rows.findIndex(candidate => candidate.kind === task.kind) === index).map(taskFromRow)
    const observed = { pullRequest, tasks }
    if (pullRequest.state === 'closed') {
      return {
        ...observed,
        _tag: row.verified === 0
          ? 'PendingClosure'
          : pullRequest.mergedAt === null
            ? 'Closed'
            : 'Merged',
      }
    }
    if (row.dismissed === 1)
      return { ...observed, _tag: 'Dismissed' }
    const active = tasks.some(task => ['Queued', 'Running', 'Publishing'].includes(task.state._tag))
    if (!active) {
      const blocked = tasks.find(task => task.state._tag === 'ActionRequired' || task.state._tag === 'Failed')
      if (blocked?.state._tag === 'ActionRequired' || blocked?.state._tag === 'Failed')
        return { ...observed, _tag: 'ActionRequired', reason: blocked.state.reason }
    }
    const review = storedReviewForHead(repository.github, number, pullRequest.headSha)
    if (review._tag === 'Current' && review.run.revisionId === row.revision_id && !active) {
      if (review.run.outcome._tag === 'Ready' && review.run.gatePublication._tag === 'Published')
        return { ...observed, _tag: 'Ready' }
      if (review.run.outcome._tag === 'Blocked') {
        const findings = review.run.findings.filter(finding => finding._tag === 'Open')
        const gates = Object.values(review.run.gates).filter(gate => gate._tag === 'Failed')
        const reasons = [
          ...findings.map(finding => `${finding.summary} ${finding.nextAction}`),
          ...gates.map(gate => gate.reason),
        ]
        return { ...observed, _tag: 'ActionRequired', reason: reasons.join('\n') || 'Service Review is BLOCKED.' }
      }
    }
    return { ...observed, _tag: 'Open' }
  }

  const isRoutineTrackingIssue: JournalStore['isRoutineTrackingIssue'] = (github, issueNumber) => routineTrackingIssueInDatabase(database, github, issueNumber)

  const listUnverifiedClosedPullRequestNumbers: JournalStore['listUnverifiedClosedPullRequestNumbers'] = (github, limit = 5) => {
    const safeLimit = Math.max(0, Math.min(20, Math.trunc(limit)))
    return (database.prepare(`
      SELECT subjects.github_number
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ?
        AND subjects.kind = 'pull_request'
        AND json_extract(revisions.payload, '$.state') = 'closed'
        AND NOT EXISTS (
          SELECT 1 FROM pull_request_closure_verifications AS verification
          WHERE verification.subject_id = subjects.id AND verification.revision_id = revisions.id
        )
        AND (
          EXISTS (
            SELECT 1 FROM revisions AS status_revision
            WHERE status_revision.subject_id = subjects.id
              AND EXISTS (
                SELECT 1 FROM review_status_commands AS status
                WHERE status.revision_id = status_revision.id AND status.state_tag = 'Published'
              )
          )
          OR EXISTS (
            SELECT 1 FROM review_publications AS publication
            JOIN review_runs ON review_runs.id = publication.review_run_id
            WHERE review_runs.subject_id = subjects.id AND publication.result_tag = 'Published'
          )
        )
        AND (
          EXISTS (
            SELECT 1 FROM worker_tasks
            WHERE worker_tasks.subject_id = subjects.id AND worker_tasks.kind = 'adversarial_review'
              AND worker_tasks.state_tag IN ('Completed', 'Failed', 'ActionRequired', 'Superseded')
          )
          OR EXISTS (
            SELECT 1 FROM tasks
            WHERE tasks.subject_id = subjects.id AND tasks.kind = 'review_fix'
              AND tasks.state_tag IN ('Completed', 'Failed', 'ActionRequired', 'Superseded')
          )
        )
      ORDER BY revisions.observed_at DESC, subjects.github_number DESC
      LIMIT ?
    `).all(github, safeLimit) as unknown as Array<{ github_number: number }>).map(row => row.github_number)
  }

  const closeMissingItems: JournalStore['closeMissingItems'] = (github, seen, observedAt) => {
    const seenKeys = new Set(seen.map(subject => `${subject.kind}:${subject.number}`))
    const rows = database.prepare(`
      SELECT
        repositories.github AS repository,
        repositories.policy_json,
        subjects.id AS subject_id,
        subjects.github_number,
        subjects.kind,
        json_extract(revisions.payload, '$.state') AS state,
        json_extract(revisions.payload, '$.title') AS title,
        json_extract(revisions.payload, '$.author') AS author,
        json_extract(revisions.payload, '$.url') AS url,
        json_extract(revisions.payload, '$.createdAt') AS github_created_at,
        json_extract(revisions.payload, '$.updatedAt') AS github_updated_at,
        json_extract(revisions.payload, '$.contentDigest') AS content_digest,
        json_extract(revisions.payload, '$.draft') AS draft,
        json_extract(revisions.payload, '$.baseSha') AS base_sha,
        json_extract(revisions.payload, '$.headSha') AS head_sha,
        json_extract(revisions.payload, '$.headRepository') AS head_repository,
        json_extract(revisions.payload, '$.headRef') AS head_ref,
        json_extract(revisions.payload, '$.mergeState') AS merge_state,
        json_extract(revisions.payload, '$.mergedAt') AS merged_at,
        json_extract(revisions.payload, '$.purpose._tag') AS purpose_tag,
        json_extract(revisions.payload, '$.purpose.baseShaPrefix') AS purpose_base_sha_prefix,
        revisions.id AS revision_id,
        revisions.observed_at
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND json_extract(revisions.payload, '$.state') = 'open'
    `).all(github) as unknown as SubjectRow[]
    const missing = rows.filter(row => !seenKeys.has(`${row.kind}:${row.github_number}`))
    missing.forEach((row) => {
      const current = githubSubjectFromRow(row)
      const subject: GitHubItem = current.kind === 'issue'
        ? {
            kind: 'issue',
            approvalLabels: [],
            contentDigest: current.contentDigest,
            routineFiled: false,
            routineTracking: false,
            repository: current.repository,
            number: current.number,
            state: 'closed',
            title: current.title,
            author: current.author,
            url: current.url,
            createdAt: current.createdAt,
            updatedAt: observedAt,
          }
        : {
            kind: 'pull_request',
            approvalLabels: [],
            autoMerge: false,
            repository: current.repository,
            number: current.number,
            state: 'closed',
            mergedAt: current.mergedAt,
            title: current.title,
            author: current.author,
            url: current.url,
            createdAt: current.createdAt,
            updatedAt: observedAt,
            draft: current.draft,
            baseSha: current.baseSha,
            headSha: current.headSha,
            headRepository: current.headRepository,
            headRef: current.headRef,
            mergeState: 'unknown',
            purpose: current.purpose,
          }
      recordObservation({
        externalId: inferredClosureObservationId(subject, observedAt),
        observedAt,
        source: 'poll',
        subject,
      })
    })
    return missing.length
  }

  const resolveIncident: JournalStore['resolveIncident'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare('SELECT * FROM incidents WHERE id = ?').get(input.incidentId) as unknown as (IncidentRow & { resolved_at: string | null }) | undefined
      const refusal = row === undefined
        ? 'NotFound'
        : row.last_seen_at !== input.lastSeenAt
          ? 'Changed'
          : null
      if (refusal !== null) {
        database.exec('COMMIT')
        return {
          _tag: 'Err',
          error: { _tag: refusal },
        }
      }
      if (row === undefined)
        throw new Error('Expected an Incident after the existence check.')
      const active = row.task_id !== null && ['tasks', 'worker_tasks'].some(table => database.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND state_tag IN ('Queued', 'Running', 'Publishing')`).get(row.task_id) !== undefined)
      if (active) {
        database.exec('COMMIT')
        return {
          _tag: 'Err',
          error: { _tag: 'TaskActive' },
        }
      }
      const receipt = database.prepare('SELECT evidence_digest FROM incident_resolutions WHERE incident_id = ? AND last_seen_at = ?').get(input.incidentId, input.lastSeenAt) as { evidence_digest: string } | undefined
      if (row.resolved_at !== null) {
        database.exec('COMMIT')
        return receipt?.evidence_digest === digest(input.evidence)
          ? {
              _tag: 'Ok',
              value: { _tag: 'AlreadyResolved' },
            }
          : {
              _tag: 'Err',
              error: { _tag: 'Changed' },
            }
      }
      if (receipt !== undefined) {
        database.exec('COMMIT')
        return {
          _tag: 'Err',
          error: { _tag: 'Changed' },
        }
      }
      database.prepare('UPDATE incidents SET resolved_at = ? WHERE id = ?').run(input.at, input.incidentId)
      database.prepare('INSERT INTO incident_resolutions (incident_id, last_seen_at, evidence_digest, resolved_at) VALUES (?, ?, ?, ?)').run(input.incidentId, input.lastSeenAt, digest(input.evidence), input.at)
      recordWorkflowEvent(database, {
        stream: 'incident',
        event: 'resolved',
        entityId: input.incidentId,
        repository: row.repository,
        itemNumber: row.subject_number,
        taskId: row.task_id,
        from: 'Open',
        to: 'Resolved',
        reason: input.evidence,
        at: input.at,
      })
      database.exec('COMMIT')
      return {
        _tag: 'Ok',
        value: { _tag: 'Resolved' },
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recordIncident: JournalStore['recordIncident'] = input => upsertIncident(database, input)

  const resolveIncidents: JournalStore['resolveIncidents'] = (scope, at, operation, exceptMessages = []) => {
    const operationClause = operation === undefined
      ? ''
      : ' AND operation = ?'
    const operationArgs = operation === undefined
      ? []
      : [operation]
    const exceptClause = exceptMessages.length === 0
      ? ''
      : ` AND message NOT IN (${exceptMessages.map(() => '?').join(', ')})`
    const filterArgs = [
      ...operationArgs,
      ...exceptMessages,
    ]
    const changes = scope._tag === 'Service'
      ? database.prepare(`
        UPDATE incidents SET resolved_at = ? WHERE resolved_at IS NULL AND scope_tag = 'Service'${operationClause}${exceptClause}
      `).run(at, ...filterArgs).changes
      : scope._tag === 'Repository'
        ? database.prepare(`
          UPDATE incidents SET resolved_at = ?
          WHERE resolved_at IS NULL AND scope_tag = 'Repository' AND repository = ?${operationClause}${exceptClause}
        `).run(at, scope.repository, ...filterArgs).changes
        : database.prepare(`
          UPDATE incidents SET resolved_at = ?
          WHERE resolved_at IS NULL AND scope_tag = 'Task' AND task_id = ?${operationClause}${exceptClause}
        `).run(at, scope.taskId, ...filterArgs).changes
    return Number(changes)
  }

  const listIncidents: JournalStore['listIncidents'] = () => {
    const rows = database.prepare(`
      SELECT * FROM incidents WHERE resolved_at IS NULL
      ORDER BY CASE severity WHEN 'error' THEN 0 ELSE 1 END, last_seen_at DESC
    `).all() as unknown as IncidentRow[]
    return rows.map(incidentFromRow)
  }

  const resolveRunnerLostIncident: JournalStore['resolveRunnerLostIncident'] = (input) => {
    if (!mutationsEnabled || input.incident.scope._tag !== 'Repository'
      || input.incident.scope.repository !== input.repository.github) {
      return false
    }
    return database.prepare(`
      UPDATE incidents SET resolved_at = ?
      WHERE id = ? AND resolved_at IS NULL AND scope_tag = 'Repository'
        AND repository = ? AND kind = 'runner_lost' AND operation = 'read_checks'
        AND occurrences = ? AND last_seen_at = ?
        AND EXISTS (SELECT 1 FROM repositories
          WHERE github = incidents.repository AND enabled = 1 AND writes_enabled = 1
            AND paused = 0 AND ownership != 'external' AND policy_json = ?)
    `).run(input.at, input.incident.id, input.repository.github, input.incident.occurrences, input.incident.lastSeenAt, JSON.stringify(input.repository)).changes === 1
  }

  const listRunnerLostIncidents: JournalStore['listRunnerLostIncidents'] = repository => (database.prepare(`
    SELECT * FROM incidents WHERE resolved_at IS NULL AND scope_tag = 'Repository'
      AND repository = ? AND kind = 'runner_lost' AND operation = 'read_checks'
    ORDER BY last_seen_at, id
  `).all(repository) as unknown as IncidentRow[]).map(incidentFromRow)

  const recordPollAttempt = (github: string, at: string): void => {
    database.prepare('UPDATE repositories SET last_attempt_at = ? WHERE github = ?').run(at, github)
  }

  const recordPollSuccess = (github: string, at: string): void => {
    const recovering = database.prepare(
      'SELECT last_error FROM repositories WHERE github = ? AND last_error IS NOT NULL',
    ).get(github) !== undefined
    database.prepare(`
      UPDATE repositories SET last_attempt_at = ?, last_success_at = ?, last_error = NULL WHERE github = ?
    `).run(at, at, github)
    // A successful poll proves only its own operation recovered. Each controller resolves the Incidents it owns.
    resolveIncidents({ _tag: 'Repository', repository: github }, at, 'poll')
    // Edge triggered, on the poll that recovers. A long GitHub outage spends the
    // whole recovery budget of every Task it touches, and those Tasks would then
    // stay dead after GitHub came back. Checking `last_error` first keeps this
    // from firing on every healthy poll, which would retry a genuinely broken
    // Task forever.
    if (recovering)
      restoreRecoveryBudget(database, github, at)
  }

  const resolveStaleTaskIncidents: JournalStore['resolveStaleTaskIncidents'] = (at) => {
    // An Incident belongs to the current failure of work that can still run.
    // Startup repairs journals written before that invariant was enforced.
    // Retired mappings cannot retry, even when an old Task identity is missing.
    const retiredResolved = Number(database.prepare(`
      UPDATE incidents SET resolved_at = ?
      WHERE resolved_at IS NULL AND scope_tag = 'Task'
        AND repository IN (SELECT github FROM repositories WHERE enabled = 0)
    `).run(at).changes)
    const stale = (table: 'tasks' | 'worker_tasks') => `
      UPDATE incidents SET resolved_at = ?
      WHERE resolved_at IS NULL AND scope_tag = 'Task' AND task_id IN (
        SELECT ${table}.id FROM ${table}
        JOIN subjects ON subjects.id = ${table}.subject_id
        WHERE (${table}.state_tag IN ('Completed', 'Superseded')
          OR (${table}.revision_id != subjects.current_revision_id${table === 'tasks'
            ? ` AND tasks.kind != 'baseline_repair'`
            : ''})
          OR (${table}.state_tag = 'Failed' AND incidents.message != ${table}.reason)
          OR (${table}.state_tag = 'ActionRequired'
            AND incidents.message != ${table}.reason
            AND incidents.last_seen_at < ${table}.updated_at)
          OR incidents.kind = 'agent_provider')
      )
    `
    const resolved = (['tasks', 'worker_tasks'] as const)
      .reduce((total, table) => total + Number(database.prepare(stale(table)).run(at).changes), 0)

    // Provider failures now share one Service-scoped Incident per message. It
    // belongs to the Task that raised it, so once no current Failed Task still
    // carries that reason the Incident is stale and must not linger after the
    // work that caused it is superseded or closed.
    const serviceProviderResolved = Number(database.prepare(`
      UPDATE incidents SET resolved_at = ?
      WHERE resolved_at IS NULL AND scope_tag = 'Service' AND kind = 'agent_provider'
        AND NOT EXISTS (
          SELECT 1 FROM tasks t
          JOIN subjects s ON s.id = t.subject_id
          JOIN repositories r ON r.id = s.repository_id
          WHERE t.state_tag = 'Failed'
            AND t.revision_id = s.current_revision_id
            AND r.enabled = 1
            AND t.reason = incidents.message
        )
        AND NOT EXISTS (
          SELECT 1 FROM worker_tasks wt
          JOIN subjects ws ON ws.id = wt.subject_id
          JOIN repositories wr ON wr.id = ws.repository_id
          WHERE wt.state_tag = 'Failed'
            AND wt.revision_id = ws.current_revision_id
            AND wr.enabled = 1
            AND wt.reason = incidents.message
        )
    `).run(at).changes)

    for (const table of ['tasks', 'worker_tasks'] as const) {
      const missing = database.prepare(`
        SELECT ${table}.id, ${table}.reason
        FROM ${table}
        JOIN subjects ON subjects.id = ${table}.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE ${table}.state_tag = 'Failed'
          AND ${table}.reason IS NOT NULL
          AND ${table}.revision_id = subjects.current_revision_id
          AND repositories.enabled = 1
          AND NOT EXISTS (
            SELECT 1 FROM incidents
            JOIN incident_resolutions ON incident_resolutions.incident_id = incidents.id
              AND incident_resolutions.last_seen_at = incidents.last_seen_at
            WHERE incidents.resolved_at IS NOT NULL
              AND incidents.message = ${table}.reason
              AND ((incidents.scope_tag = 'Task' AND incidents.task_id = ${table}.id)
                OR (incidents.scope_tag = 'Service' AND incidents.kind = 'agent_provider'))
          )
          AND NOT EXISTS (
            SELECT 1 FROM incidents
            WHERE incidents.resolved_at IS NULL
              AND incidents.message = ${table}.reason
              AND ((incidents.scope_tag = 'Task' AND incidents.task_id = ${table}.id)
                OR (incidents.scope_tag = 'Service' AND incidents.kind = 'agent_provider'))
          )
      `).all() as unknown as Array<{ id: string, reason: string }>
      for (const task of missing)
        recordTaskIncident(database, task.id, task.reason, at)
    }
    return retiredResolved + resolved + serviceProviderResolved
  }

  const restoreOutageRecoveryBudget: JournalStore['restoreOutageRecoveryBudget'] = (at) => {
    // Only repositories GitHub is answering right now. A repository still
    // failing has said nothing that would justify giving its budget back.
    const healthy = database.prepare(`
      SELECT github FROM repositories WHERE enabled = 1 AND last_error IS NULL AND last_success_at IS NOT NULL
    `).all() as unknown as Array<{ github: string }>
    return healthy.reduce((total, row) => total + restoreRecoveryBudget(database, row.github, at), 0)
  }

  const recordPollFailure = (github: string, at: string, message: string, status?: number): void => {
    database.prepare('UPDATE repositories SET last_attempt_at = ?, last_error = ? WHERE github = ?').run(at, message, github)
    const failure = classifyFailure({ message, status })
    recordIncident({
      scope: { _tag: 'Repository', repository: github },
      kind: failure.kind,
      severity: failure._tag === 'Transient'
        ? 'warning'
        : 'error',
      operation: 'poll',
      message,
      recovery: failure._tag === 'Transient'
        ? { _tag: 'OnNextOperation' }
        : { _tag: 'ActionRequired' },
      at,
    })
  }

  const countOpenPullRequests: JournalStore['countOpenPullRequests'] = () => {
    const row = database.prepare(`
      SELECT COUNT(*) AS total
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE subjects.kind = 'pull_request'
        AND repositories.enabled = 1
        AND json_extract(revisions.payload, '$.state') = 'open'
        AND json_extract(revisions.payload, '$.controllerOwned') = 1
    `).get() as { total: number }
    return row.total
  }

  // The planner requeues a reviewed head when no evidence scope carries the
  // repository's current policy digest. A worker that then resumed the old
  // run, or accepted its comment on GitHub as an existing review, completed
  // with no new scope, and the planner requeued it on every poll. Only a run
  // recorded under the current policy and target branch is worth resuming.
  const storedReviewForHead: JournalStore['storedReviewForHead'] = (repository, pullRequestNumber, headSha) => {
    const row = database.prepare(`
      SELECT
        review_runs.id,
        EXISTS (
          SELECT 1 FROM review_evidence_scopes
          WHERE review_evidence_scopes.review_run_id = review_runs.id
            AND review_evidence_scopes.policy_digest = repositories.policy_digest
            AND review_runs.base_ref = json_extract(current.payload, '$.baseRef')
        ) AS current
      FROM review_runs
      JOIN subjects ON subjects.id = review_runs.subject_id
      JOIN revisions AS current ON current.id = subjects.current_revision_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ?
        AND subjects.kind = 'pull_request' AND review_runs.kind = 'adversarial_review'
        AND review_runs.head_sha = ?
      ORDER BY current DESC, review_runs.completed_at DESC, review_runs.id DESC
      LIMIT 1
    `).get(repository, pullRequestNumber, headSha) as { id: string, current: number } | undefined
    if (row === undefined)
      return { _tag: 'None' }
    const run = row.current === 1
      ? listReviewRuns(repository, pullRequestNumber).find(candidate => candidate.id === row.id)
      : undefined
    return run === undefined
      ? { _tag: 'Stale' }
      : { _tag: 'Current', run }
  }

  const listReviewRuns: JournalStore['listReviewRuns'] = (repository, pullRequestNumber) => {
    const reviewRuns = database.prepare(`
      SELECT
        review_runs.id,
        repositories.github AS repository,
        subjects.github_number,
        review_runs.revision_id,
        review_runs.head_sha,
        review_runs.base_ref,
        review_runs.provider,
        review_runs.session_id,
        review_runs.model,
        review_runs.agent_version,
        review_runs.skill_digest,
        review_runs.started_at,
        review_runs.completed_at,
        review_runs.usage,
        (
          SELECT published.id FROM review_publications AS published
          JOIN review_status_commands AS command ON command.id = published.id
          JOIN review_evidence_scopes AS scope ON scope.review_run_id = review_runs.id
          WHERE command.id = review_gate_projections.command_id
            AND command.review_run_id = review_runs.id
            AND command.state_tag = 'Published' AND published.result_tag = 'Published'
            AND published.review_run_id = review_runs.id
            AND published.id = (
              SELECT latest.id FROM review_publications AS latest
              WHERE latest.review_run_id = review_runs.id
              ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
            )
            AND published.body_sha256 = command.body_sha256
            AND command.desired_outcome = UPPER(review_gate_projections.outcome_tag)
            AND scope.policy_digest = repositories.policy_digest
            AND ${reviewGateAuthoritySql}
        ) AS gate_publication_id,
        COALESCE(review_gate_projections.gates, review_runs.gates) AS gates,
        COALESCE(review_gate_projections.outcome_tag, review_runs.outcome_tag) AS outcome_tag,
        COALESCE(review_gate_projections.confidence, review_runs.confidence) AS confidence,
        review_runs.findings,
        agent_feedback.kind AS feedback_tag,
        agent_feedback.reason AS feedback_reason,
        agent_feedback.updated_at AS feedback_updated_at,
        review_runs.merge_risk,
        review_runs.reasoning_effort,
        review_runs.checked,
        review_runs.not_checked,
        review_runs.direction_json,
        review_runs.direction_mode,
        review_runs.plan_json
      FROM review_runs
      JOIN subjects ON subjects.id = review_runs.subject_id
      JOIN revisions ON revisions.id = review_runs.revision_id
      JOIN repositories ON repositories.id = subjects.repository_id
      LEFT JOIN review_gate_projections ON review_gate_projections.review_run_id = review_runs.id
      LEFT JOIN agent_feedback ON agent_feedback.review_run_id = review_runs.id
      WHERE repositories.github = ? AND subjects.github_number = ?
        AND subjects.kind = 'pull_request' AND review_runs.kind = 'adversarial_review'
        AND NOT EXISTS (
          SELECT 1 FROM review_runs AS settled
          WHERE settled.supersedes_review_run_id = review_runs.id
        )
      ORDER BY review_runs.completed_at DESC, review_runs.id
      LIMIT 100
    `).all(repository, pullRequestNumber) as unknown as ReviewRunRow[]
    const publications = database.prepare(`
      SELECT
        review_publications.id,
        review_publications.review_run_id,
        review_publications.body,
        review_publications.body_sha256,
        review_publications.created_at,
        review_publications.result_tag,
        review_publications.github_comment_id,
        review_publications.github_url,
        review_publications.reason
      FROM review_publications
      JOIN review_runs ON review_runs.id = review_publications.review_run_id
      JOIN subjects ON subjects.id = review_runs.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ?
        AND subjects.kind = 'pull_request'
      ORDER BY review_publications.created_at, review_publications.id
    `).all(repository, pullRequestNumber) as unknown as ReviewPublicationRow[]
    const publicationsByRun = Map.groupBy(publications.map(reviewPublicationFromRow), publication => publication.reviewRunId)
    return reviewRuns.map(row => reviewRunFromRow(row, publicationsByRun.get(row.id) ?? []))
  }

  const getIssueTriageEvidence: JournalStore['getIssueTriageEvidence'] = (repository, issueNumber, revisionId) => {
    const row = database.prepare(`
      SELECT worker_tasks.evidence
      FROM worker_tasks
      JOIN subjects ON subjects.id = worker_tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'issue'
        AND worker_tasks.revision_id = ?
        AND worker_tasks.kind = 'issue_triage' AND worker_tasks.state_tag = 'Completed'
      ORDER BY worker_tasks.updated_at DESC, worker_tasks.id DESC
      LIMIT 1
    `).get(repository, issueNumber, revisionId) as { evidence: string } | undefined
    return row === undefined
      ? null
      : row.evidence
  }

  const recoverExpiredTasks = (now: string): void => {
    const expired = database.prepare(`
      SELECT id, state_tag, fence FROM tasks
      WHERE state_tag = 'Running' AND lease_expires_at <= ?
    `).all(now) as unknown as Array<{ id: string, state_tag: 'Running', fence: number }>
    expired.forEach((row) => {
      database.prepare(`
        UPDATE tasks SET state_tag = 'Queued', reason = NULL, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND fence = ?
      `).run(now, row.id, row.fence)
      recordTransition(database, {
        taskId: row.id,
        from: 'Running',
        to: 'Queued',
        reason: 'Worker lease expired.',
        fence: row.fence,
        at: now,
      })
    })
  }

  const nextMutationTask = (kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work' | null, now: string, exactTaskId?: string, includeQueuedBatches = false, held: readonly { repository: string, pullRequestNumber: number }[] = []): ClaimRow | undefined => database.prepare(`
        SELECT
          tasks.id,
          tasks.kind,
          repositories.github AS repository,
          subjects.id AS subject_id,
          subjects.github_number,
          tasks.revision_id,
          tasks.state_tag,
          tasks.reason,
          tasks.worker_id,
          tasks.evidence,
          tasks.command_id,
          tasks.fence,
          tasks.lease_expires_at,
          tasks.updated_at,
          repositories.policy_json,
          revisions.payload AS subject_payload
        FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        JOIN revisions ON revisions.id = tasks.revision_id
        WHERE (? IS NULL OR tasks.kind = ?) AND tasks.state_tag = 'Queued'
          AND NOT EXISTS (SELECT 1 FROM json_each(?) AS held
            WHERE json_extract(held.value, '$.repository') = repositories.github
              AND json_extract(held.value, '$.pullRequestNumber') = subjects.github_number)
          AND (tasks.kind != 'resolve_conflict' OR NOT EXISTS (
            SELECT 1 FROM conflict_dispatch_windows AS window
            WHERE window.subject_id = tasks.subject_id
              AND window.head_sha = json_extract(revisions.payload, '$.headSha')
              AND window.base_ref IS json_extract(revisions.payload, '$.baseRef')
              AND window.dispatch_at > ?
          ))
          -- Retained recovery belongs only to explicit Control. A future
          -- planner must never send its proof-tagged Task to an implementation Agent.
          AND COALESCE(CASE WHEN json_valid(tasks.evidence) THEN json_extract(tasks.evidence, '$._tag') END, '') != 'RepairRecovery'
          AND (? IS NULL OR tasks.id = ?)
          -- A Task a Batch reserved runs under that Batch's lease. Only the
          -- exact-Task claim the Batch makes may take it. Priority checks also
          -- see eligible Tasks in queued Batches that need a free Agent permit.
          AND (
            ? IS NOT NULL
            OR NOT EXISTS (SELECT 1 FROM batch_tasks WHERE batch_tasks.task_id = tasks.id)
            OR (? = 1 AND EXISTS (
              SELECT 1 FROM batch_tasks
              JOIN batches ON batches.id = batch_tasks.batch_id
              LEFT JOIN batch_units ON batch_units.id = batch_tasks.unit_id
              WHERE batch_tasks.task_id = tasks.id AND batches.state_tag = 'Queued'
                AND batches.attempts < batches.max_attempts
                AND (batch_units.id IS NULL OR (batch_units.state_tag = 'Waiting' AND batch_units.primary_task_id = tasks.id))
            ))
          )
          AND NOT EXISTS (
            SELECT 1 FROM combined_issue_publications AS combined
            JOIN publication_commands AS commands ON commands.id = combined.command_id
            WHERE combined.task_id = tasks.id AND commands.state_tag IN ('Pending', 'Running')
          )
          AND ${mutationRevisionAuthoritySql}
          AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE item_dismissals.subject_id = subjects.id)
          AND NOT EXISTS (SELECT 1 FROM tasks AS scoped
            WHERE scoped.subject_id = subjects.id AND scoped.id != tasks.id AND scoped.state_tag IN ('Running', 'Publishing')
              AND (EXISTS (SELECT 1 FROM pull_request_change_requests WHERE task_id = scoped.id)
                OR EXISTS (SELECT 1 FROM logged_finding_requests WHERE task_id = scoped.id AND on_head = 1)))
          AND ((NOT EXISTS (SELECT 1 FROM pull_request_change_requests WHERE task_id = tasks.id)
            AND NOT EXISTS (SELECT 1 FROM logged_finding_requests WHERE task_id = tasks.id AND on_head = 1)) OR (
            NOT EXISTS (SELECT 1 FROM worker_tasks WHERE subject_id = subjects.id AND state_tag IN ('Queued', 'Running', 'Publishing'))
            AND NOT EXISTS (SELECT 1 FROM tasks AS sibling WHERE sibling.subject_id = subjects.id AND sibling.id != tasks.id
              AND (sibling.state_tag IN ('Running', 'Publishing') OR (sibling.state_tag = 'Queued' AND (sibling.updated_at < tasks.updated_at OR (sibling.updated_at = tasks.updated_at AND sibling.id < tasks.id)))))
            AND NOT EXISTS (SELECT 1 FROM review_stops WHERE subject_id = subjects.id AND head_sha = json_extract(revisions.payload, '$.headSha'))
            AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
          ))
          AND repositories.enabled = 1
          ${repositoryWriteAuthoritySql}
          AND repositories.paused = 0
          AND (
            (tasks.kind = 'resolve_conflict' AND json_extract(repositories.policy_json, '$.conflictResolution') = 1)
            OR (tasks.kind = 'review_fix' AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1)
            OR (tasks.kind = 'baseline_repair' AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1)
            OR (tasks.kind = 'issue_work' AND json_extract(repositories.policy_json, '$.issueWork') = 1)
          )
          -- Approval is a live condition of the claim, not something checked
          -- after one is picked. A repair whose Approval went away used to be
          -- selected anyway, throw, roll back, and be selected again on the very
          -- next pass. One repair spent a day doing that. It becomes claimable
          -- again by itself if Harlan approves this same head commit again.
          AND (
            tasks.kind != 'review_fix'
            OR EXISTS (
              SELECT 1 FROM pull_request_approvals
              WHERE pull_request_approvals.subject_id = subjects.id
                AND pull_request_approvals.revision_id = tasks.revision_id
                AND pull_request_approvals.kind = 'fixes'
            )
          )
          -- Repair waits until the terminal Review status reaches GitHub.
          AND (
            tasks.kind != 'review_fix'
            OR NOT EXISTS (
              SELECT 1 FROM review_status_commands
              WHERE review_status_commands.revision_id = tasks.revision_id
                AND review_status_commands.phase = 'terminal'
                AND review_status_commands.state_tag IN ('Pending', 'Running')
            )
          )
          -- The throttle asks how much automated work already waits on Harlan,
          -- so it counts only pull requests the controller opened. Counting
          -- everybody's held every issue Task queued for a day behind thirty
          -- open pull requests the controller could never close.
          AND (
            tasks.kind != 'issue_work'
            OR (SELECT selection_mode FROM agent_control WHERE singleton = 1) = 'manual'
            OR (
              (
                SELECT COUNT(*)
                FROM subjects AS open_subjects
                JOIN repositories AS open_repositories ON open_repositories.id = open_subjects.repository_id
                JOIN revisions AS open_revisions ON open_revisions.id = open_subjects.current_revision_id
                WHERE open_subjects.kind = 'pull_request'
                  AND open_repositories.enabled = 1
                  AND json_extract(open_revisions.payload, '$.state') = 'open'
                  AND json_extract(open_revisions.payload, '$.controllerOwned') = 1
              ) < ?
              AND (
                json_extract(repositories.policy_json, '$.maxOpenPullRequests') IS NULL
                OR (
                  SELECT COUNT(*)
                  FROM subjects AS repository_subjects
                  JOIN revisions AS repository_revisions ON repository_revisions.id = repository_subjects.current_revision_id
                  WHERE repository_subjects.repository_id = subjects.repository_id
                    AND repository_subjects.kind = 'pull_request'
                    AND json_extract(repository_revisions.payload, '$.state') = 'open'
                    AND json_extract(repository_revisions.payload, '$.controllerOwned') = 1
                ) < json_extract(repositories.policy_json, '$.maxOpenPullRequests')
              )
            )
          )
        ORDER BY COALESCE(json_extract(repositories.policy_json, '$.priority'), 0) DESC,
          CASE WHEN tasks.kind != 'issue_work' THEN 1 WHEN tasks.updated_at <= ? THEN 2 ELSE 0 END DESC,
          tasks.updated_at, tasks.id
        LIMIT 1
      `).get(kind, kind, JSON.stringify(held), now, exactTaskId ?? null, exactTaskId ?? null, exactTaskId ?? null, includeQueuedBatches ? 1 : 0, maxOpenPullRequests, new Date(Date.parse(now) - issueWaitMilliseconds).toISOString()) as ClaimRow | undefined

  const issueWaitMilliseconds = 30 * 60 * 1_000
  const deliveryPriority = (kind: AgentTask['kind'], queuedAt: string, now: string): number =>
    kind === 'issue_work' || kind === 'issue_triage'
      ? 2 * Number(Date.parse(now) - Date.parse(queuedAt) >= issueWaitMilliseconds)
      : 1

  // Fresh issues yield to delivery. Older issues take the next free permit to prevent starvation.
  // Compare only claimable work, so missing Approval never holds the Queue.
  const hasHigherPriorityTask = (priority: number, now: string, kind: AgentTask['kind'] = 'issue_work', queuedAt = now, held: readonly { repository: string, pullRequestNumber: number }[] = []): boolean =>
    [
      nextMutationTask(null, now, undefined, true, held),
      nextWorkerTask('issue_triage', now),
    ].some((row) => {
      if (row === undefined)
        return false
      const candidatePriority = (JSON.parse(row.policy_json) as RepositoryMapping).priority ?? 0
      return candidatePriority > priority
        || (candidatePriority === priority && deliveryPriority(row.kind, row.updated_at, now) > deliveryPriority(kind, queuedAt, now))
    })

  const claimMutationTask = (
    kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work',
    workerId: string,
    now: string,
    leaseMilliseconds: number,
    exactTaskId?: string,
    held: readonly { repository: string, pullRequestNumber: number }[] = [],
  ): ClaimedConflictResolutionTask | ClaimedReviewFixTask | ClaimedBaselineRepairTask | ClaimedIssueWorkTask | null => {
    database.exec('BEGIN IMMEDIATE')
    try {
      recoverExpiredTasks(now)
      const row = nextMutationTask(kind, now, exactTaskId, false, held)
      if (row === undefined) {
        database.exec('COMMIT')
        return null
      }

      // A Batch already owns an Agent permit when it claims an exact unit Task.
      // New priority work competes for free permits without interrupting that Batch.
      if (exactTaskId === undefined && hasHigherPriorityTask((JSON.parse(row.policy_json) as RepositoryMapping).priority ?? 0, now, kind, row.updated_at, held)) {
        database.exec('COMMIT')
        return null
      }

      const subject = JSON.parse(row.subject_payload) as GitHubItem
      if (kind === 'issue_work' && subject.kind !== 'issue')
        throw new Error(`Issue work Task ${row.id} does not reference an issue.`)
      if (kind !== 'issue_work' && subject.kind !== 'pull_request')
        throw new Error(`Pull request Task ${row.id} does not reference a pull request.`)
      const repositoryMapping = JSON.parse(row.policy_json) as RepositoryMapping
      // A policy update can revoke branch authority before the next observation.
      // Decline the lease before any Worktree or Agent starts.
      const conflictBoundary = kind === 'resolve_conflict' && subject.kind === 'pull_request'
        ? conflictWriteBoundary(repositoryMapping, subject)
        : null
      if (conflictBoundary !== null && subject.kind === 'pull_request') {
        const reason = conflictStopReason({ _tag: 'Boundary', boundary: conflictBoundary }, repositoryMapping, subject)
        database.prepare('UPDATE tasks SET state_tag = \'ActionRequired\', reason = ?, updated_at = ? WHERE id = ?')
          .run(reason, now, row.id)
        recordTransition(database, {
          taskId: row.id,
          from: 'Queued',
          to: 'ActionRequired',
          reason,
          fence: row.fence,
          at: now,
        })
        database.exec('COMMIT')
        return null
      }
      // The query above cannot return an unapproved repair. This stays as the
      // second half of the boundary that decides who may write a contributor's
      // branch, and it declines the claim rather than throwing, so a broken
      // guard above can never spin the claim path again.
      if (kind === 'review_fix') {
        const approved = database.prepare(`
          SELECT 1 FROM pull_request_approvals
          WHERE subject_id = ? AND revision_id = ? AND kind = 'fixes'
        `).get(row.subject_id, row.revision_id)
        if (approved === undefined) {
          database.exec('COMMIT')
          return null
        }
      }
      const fence = row.fence + 1
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMilliseconds).toISOString()
      const update = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Running', reason = NULL, worker_id = ?, fence = ?, attempts = attempts + 1,
          lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Queued' AND fence = ?
      `).run(workerId, fence, leaseExpiresAt, now, row.id, row.fence)
      if (update.changes !== 1)
        throw new Error(`Task claim lost for ${row.id}.`)
      recordTransition(database, {
        taskId: row.id,
        from: 'Queued',
        to: 'Running',
        reason: null,
        fence,
        at: now,
      })
      if (kind === 'resolve_conflict')
        database.prepare('DELETE FROM conflict_dispatch_windows WHERE subject_id = ?').run(row.subject_id)
      database.exec('COMMIT')

      const taskBase = {
        id: row.id,
        repository: row.repository,
        revisionId: row.revision_id,
        updatedAt: now,
        state: {
          _tag: 'Running' as const,
          workerId,
          fence,
          leaseExpiresAt,
        },
        repositoryMapping,
      }
      if (kind === 'issue_work' && subject.kind === 'issue') {
        return {
          ...taskBase,
          kind,
          issueNumber: row.github_number,
          issue: subject,
        }
      }
      if (subject.kind !== 'pull_request')
        throw new Error(`Pull request Task ${row.id} crossed the issue claim boundary.`)
      const task = {
        ...taskBase,
        kind,
        pullRequestNumber: row.github_number,
        pullRequest: subject,
      }
      if (kind === 'review_fix') {
        const prior = reviewFixRounds(database, row.subject_id, subject.headSha)
        const request = database.prepare('SELECT id, instruction, requested_by FROM pull_request_change_requests WHERE task_id = ?')
          .get(row.id) as { id: string, instruction: string, requested_by: string } | undefined
        return {
          ...task,
          kind,
          ...(request === undefined
            ? {}
            : {
                request: {
                  _tag: 'OwnerComment' as const,
                  instruction: request.instruction,
                  requestedBy: request.requested_by,
                  requestId: request.id,
                },
              }),
          rounds: { number: prior.length + 1, limit: REPAIR_ROUND_LIMIT, prior },
        }
      }
      if (kind === 'resolve_conflict')
        return { ...task, kind }
      if (kind === 'baseline_repair')
        return { ...task, kind }
      throw new Error(`Issue work Task ${row.id} crossed the pull request claim boundary.`)
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const batchStore = createBatchStore(database, {
    recoverExpiredTasks,
    canClaimIssueWorkTask: (exactTaskId, now) => nextMutationTask('issue_work', now, exactTaskId) !== undefined,
    hasHigherPriorityTask: (priority, now, queuedAt) => hasHigherPriorityTask(priority, now, 'issue_work', queuedAt),
    claimIssueWorkTask: (workerId, now, leaseMilliseconds, exactTaskId) => {
      const task = claimMutationTask('issue_work', workerId, now, leaseMilliseconds, exactTaskId)
      if (task === null || task.kind === 'issue_work')
        return task
      throw new Error(`Batch unit claim returned a ${task.kind} Task.`)
    },
  })

  const claimNextConflictTask: JournalStore['claimNextConflictTask'] = (workerId, now, leaseMilliseconds) => {
    const task = claimMutationTask('resolve_conflict', workerId, now, leaseMilliseconds)
    if (task === null || task.kind === 'resolve_conflict')
      return task
    throw new Error('Repair Task crossed the conflict resolution claim boundary.')
  }

  const claimNextBaselineRepairTask: JournalStore['claimNextBaselineRepairTask'] = (workerId, now, leaseMilliseconds) => {
    const task = claimMutationTask('baseline_repair', workerId, now, leaseMilliseconds)
    if (task === null || task.kind === 'baseline_repair')
      return task
    throw new Error('Pull request Task crossed the Baseline repair claim boundary.')
  }

  const recordBaselineRepairBlocker: JournalStore['recordBaselineRepairBlocker'] = input => database.prepare(`
    INSERT INTO baseline_repair_blockers (subject_id, head_sha, failure, task_id, base_sha, reason, recorded_at)
    SELECT tasks.subject_id, json_extract(revisions.payload, '$.headSha'), ?, tasks.id,
      json_extract(revisions.payload, '$.baseSha'), ?, ?
    FROM tasks
    JOIN revisions ON revisions.id = tasks.revision_id
    WHERE tasks.id = ? AND tasks.kind = 'baseline_repair' AND tasks.state_tag = 'Running'
      AND tasks.worker_id = ? AND tasks.fence = ? AND tasks.lease_expires_at > ?
    ON CONFLICT (subject_id, head_sha, failure) DO UPDATE SET
      task_id = excluded.task_id, base_sha = excluded.base_sha,
      reason = excluded.reason, recorded_at = excluded.recorded_at
  `).run(input.failure, input.reason, input.at, input.taskId, input.workerId, input.fence, input.at).changes === 1

  const findBaselineRepairBlocker: JournalStore['findBaselineRepairBlocker'] = (input) => {
    const row = database.prepare(`
      SELECT blockers.task_id, blockers.base_sha, blockers.reason
      FROM tasks
      JOIN revisions ON revisions.id = tasks.revision_id
      JOIN baseline_repair_blockers AS blockers ON blockers.subject_id = tasks.subject_id
        AND blockers.head_sha = json_extract(revisions.payload, '$.headSha')
      WHERE tasks.id = ? AND tasks.kind = 'baseline_repair' AND blockers.failure = ?
    `).get(input.taskId, input.failure) as { task_id: string, base_sha: string, reason: string } | undefined
    return row === undefined
      ? null
      : { taskId: row.task_id, baseSha: row.base_sha, reason: row.reason }
  }

  /**
   * Queues one Baseline repair for the red base commit of one pull request.
   *
   * `lookup` names the pull request Revision that authorizes the repair. The
   * review path binds it to a live review lease; the gate refresh path binds it
   * to the reviewed Revision that is still current. `missing` is the reason
   * when the lookup finds nothing.
   */
  const queueBaselineRepairForSubject = (
    lookup: () => BaselineRepairSubjectRow | undefined,
    missing: string,
    input: { baseSha: string, at: string },
  ): BaselineRepairQueueResult => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = lookup()
      if (row === undefined) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: missing }
      }
      const subject = JSON.parse(row.payload) as GitHubItem
      const mapping = JSON.parse(row.policy_json) as RepositoryMapping
      if (subject.kind !== 'pull_request' || subject.baseSha !== input.baseSha) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'The base commit changed before Baseline repair was queued.' }
      }
      // A pull request based on another pull request's head is a stack, and its
      // red base CI belongs to the parent. Baseline repair fetches the default
      // branch tip and requires it to equal the base commit, so a stack could
      // never finish one.
      if (subject.baseRef !== mapping.defaultBranch) {
        database.exec('COMMIT')
        return { _tag: 'NotAuthorized', reason: 'This pull request is stacked on another pull request, not on the default branch.' }
      }
      // Baseline repair opens a pull request against the default branch. Harlan
      // may do that on every repository he owns or maintains. Only a repository
      // he merely watches refuses it, and that refusal must not stop the review.
      if (!canRepairBaseline(mapping)) {
        database.exec('COMMIT')
        return { _tag: 'NotAuthorized', reason: 'Repository policy does not authorize Baseline repair for this base commit.' }
      }
      const taskId = digest(`${row.github}:baseline:${input.baseSha}`)
      if (database.prepare('SELECT 1 FROM task_cancellations WHERE task_id = ?').get(taskId) !== undefined) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'This Baseline repair was cancelled.' }
      }
      const existing = database.prepare('SELECT state_tag, fence, reason, recovery_attempts FROM tasks WHERE id = ?').get(taskId) as
        { state_tag: TaskRow['state_tag'], fence: number, reason: string | null, recovery_attempts: number } | undefined
      const openRepair = database.prepare(`
        SELECT subjects.github_number, json_extract(revisions.payload, '$.url') AS url
        FROM subjects
        JOIN repositories ON repositories.id = subjects.repository_id
        JOIN revisions ON revisions.id = subjects.current_revision_id
        WHERE repositories.github = ? AND subjects.kind = 'pull_request'
          AND json_extract(revisions.payload, '$.state') = 'open'
          AND json_extract(revisions.payload, '$.purpose._tag') = 'BaselineRepair'
          AND lower(substr(?, 1, length(json_extract(revisions.payload, '$.purpose.baseShaPrefix'))))
            = lower(json_extract(revisions.payload, '$.purpose.baseShaPrefix'))
        LIMIT 1
      `).get(row.github, input.baseSha) as { github_number: number, url: string } | undefined
      if (openRepair !== undefined) {
        const evidence = `GitHub reports Baseline repair pull request #${openRepair.github_number}: ${openRepair.url}`
        if (existing === undefined) {
          database.prepare(`
            INSERT INTO tasks (id, subject_id, revision_id, kind, state_tag, evidence, updated_at)
            VALUES (?, ?, ?, 'baseline_repair', 'Completed', ?, ?)
          `).run(taskId, row.subject_id, row.revision_id, evidence, input.at)
          recordTransition(database, {
            taskId,
            from: null,
            to: 'Completed',
            reason: 'Recovered from GitHub.',
            fence: 0,
            at: input.at,
          })
        }
        else if (existing.state_tag === 'Queued' || existing.state_tag === 'ActionRequired' || existing.state_tag === 'Failed' || existing.state_tag === 'Superseded') {
          database.prepare(`
            UPDATE tasks
            SET state_tag = 'Completed', reason = NULL, evidence = ?, worker_id = NULL,
              command_id = NULL, lease_expires_at = NULL, updated_at = ?
            WHERE id = ? AND state_tag = ?
          `).run(evidence, input.at, taskId, existing.state_tag)
          recordTransition(database, {
            taskId,
            from: existing.state_tag,
            to: 'Completed',
            reason: 'Recovered from GitHub.',
            fence: existing.fence,
            at: input.at,
          })
        }
        database.exec('COMMIT')
        return { _tag: 'Existing', taskId }
      }
      // A Baseline repair that ended without a repair has an Incident and a
      // person to act. A Review that waited on it would wait for good, and one
      // that requeued it would spend an Agent turn on the same answer. Only a
      // failure the taxonomy calls recoverable earns a bounded retry here.
      const recoverable = existing?.state_tag === 'Failed' && existing.reason !== null
        && canRecoverFailure({ message: existing.reason }, existing.recovery_attempts)
      if ((existing?.state_tag === 'ActionRequired' || existing?.state_tag === 'Failed') && !recoverable) {
        database.exec('COMMIT')
        return { _tag: 'ActionRequired', taskId, reason: existing.reason ?? 'The Baseline repair ended without a repair.' }
      }
      if (existing !== undefined && existing.state_tag !== 'Failed' && existing.state_tag !== 'Superseded') {
        database.exec('COMMIT')
        return { _tag: 'Existing', taskId }
      }
      // Review snapshots do not order different base commits. Only the live
      // default branch read in the Baseline repair Agent can retire old work.
      // Keep the Item's unique active Task slot until that read settles it.
      const active = database.prepare(`
        SELECT 1 FROM tasks
        WHERE subject_id = ? AND kind = 'baseline_repair' AND id != ?
          AND state_tag IN ('Queued', 'ActionRequired', 'Running', 'Publishing')
      `).get(row.subject_id, taskId)
      if (active !== undefined) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'Another Baseline repair is active for this pull request.' }
      }
      if (existing !== undefined) {
        // A dead Baseline repair leaves every review of this base commit waiting forever.
        const fence = existing.fence + 1
        const requeued = database.prepare(`
          UPDATE tasks
          SET state_tag = 'Queued', reason = NULL, worker_id = NULL, command_id = NULL,
            lease_expires_at = NULL, attempts = 0, fence = ?, updated_at = ?,
            recovery_attempts = recovery_attempts + CASE WHEN state_tag = 'Failed' THEN 1 ELSE 0 END
          WHERE id = ? AND state_tag = ?
        `).run(fence, input.at, taskId, existing.state_tag)
        if (requeued.changes !== 1) {
          database.exec('COMMIT')
          return { _tag: 'Existing', taskId }
        }
        recordTransition(database, {
          taskId,
          from: existing.state_tag,
          to: 'Queued',
          reason: 'The previous Baseline repair did not finish.',
          fence,
          at: input.at,
        })
        database.exec('COMMIT')
        return { _tag: 'Queued', taskId }
      }
      database.prepare(`
        INSERT INTO tasks (id, subject_id, revision_id, kind, state_tag, updated_at)
        VALUES (?, ?, ?, 'baseline_repair', 'Queued', ?)
      `).run(taskId, row.subject_id, row.revision_id, input.at)
      recordTransition(database, {
        taskId,
        from: null,
        to: 'Queued',
        reason: null,
        fence: 0,
        at: input.at,
      })
      database.exec('COMMIT')
      return { _tag: 'Queued', taskId }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const listBaselineRepairTriggers: JournalStore['listBaselineRepairTriggers'] = (repository, defaultBranch) => (database.prepare(`
    SELECT subjects.github_number AS pull_request_number,
      subjects.current_revision_id AS revision_id,
      json_extract(revisions.payload, '$.baseSha') AS base_sha
    FROM subjects
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE repositories.github = ? AND repositories.enabled = 1
      AND subjects.kind = 'pull_request'
      AND json_extract(revisions.payload, '$.state') = 'open'
      AND json_extract(revisions.payload, '$.draft') = 0
      AND json_extract(revisions.payload, '$.baseRef') = ?
      AND coalesce(json_extract(revisions.payload, '$.purpose._tag'), 'Change') != 'BaselineRepair'
      AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE item_dismissals.subject_id = subjects.id)
    ORDER BY subjects.github_number ASC
  `).all(repository, defaultBranch) as Array<{
    pull_request_number: number
    revision_id: string
    base_sha: string
  }>).map(row => ({
    pullRequestNumber: row.pull_request_number,
    revisionId: row.revision_id,
    baseSha: row.base_sha,
  }))

  const queueBaselineRepairForGate: JournalStore['queueBaselineRepairForGate'] = input => queueBaselineRepairForSubject(
    () => database.prepare(`
      SELECT subjects.id AS subject_id, revisions.id AS revision_id, revisions.payload,
        repositories.policy_json, repositories.github
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND subjects.kind = 'pull_request'
        AND subjects.github_number = ? AND revisions.id = ?
        AND repositories.enabled = 1
    `).get(input.repository, input.pullRequestNumber, input.revisionId) as BaselineRepairSubjectRow | undefined,
    'The reviewed pull request Revision is no longer current.',
    input,
  )

  const claimNextIssueWorkTask: JournalStore['claimNextIssueWorkTask'] = (workerId, now, leaseMilliseconds) => {
    const task = claimMutationTask('issue_work', workerId, now, leaseMilliseconds)
    if (task === null || task.kind === 'issue_work')
      return task
    throw new Error('Pull request Task crossed the issue work claim boundary.')
  }

  const nextWorkerTask = (kind: 'adversarial_review' | 'issue_triage' | null, now: string): (ClaimRow & { rerun_requested: number }) | undefined => database.prepare(`
        SELECT
          worker_tasks.id,
          worker_tasks.kind,
          repositories.github AS repository,
          subjects.github_number,
          worker_tasks.revision_id,
          worker_tasks.state_tag,
          worker_tasks.reason,
          worker_tasks.worker_id,
          worker_tasks.evidence,
          NULL AS command_id,
          worker_tasks.fence,
          worker_tasks.lease_expires_at,
          worker_tasks.updated_at,
          repositories.policy_json,
          revisions.payload AS subject_payload,
          EXISTS (
            SELECT 1 FROM review_rerun_requests
            WHERE review_rerun_requests.task_id = worker_tasks.id
          ) OR (
            worker_tasks.kind = 'adversarial_review'
            AND EXISTS (SELECT 1 FROM review_runs WHERE review_runs.subject_id = worker_tasks.subject_id)
            AND NOT EXISTS (
              SELECT 1 FROM review_runs
              WHERE review_runs.subject_id = worker_tasks.subject_id
                AND review_runs.revision_id = worker_tasks.revision_id
            )
          ) AS rerun_requested
        FROM worker_tasks
        JOIN subjects ON subjects.id = worker_tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        JOIN revisions ON revisions.id = worker_tasks.revision_id
        WHERE (? IS NULL OR worker_tasks.kind = ?) AND worker_tasks.state_tag = 'Queued'
          AND NOT EXISTS (SELECT 1 FROM tasks AS owner_task JOIN pull_request_change_requests ON task_id = owner_task.id
            WHERE owner_task.subject_id = subjects.id AND owner_task.state_tag IN ('Running', 'Publishing'))
          AND worker_tasks.revision_id = subjects.current_revision_id
          -- A different base needs the Item's active Baseline repair slot.
          -- Wait before claiming Review, so it spends no retry attempts.
          AND (worker_tasks.kind != 'adversarial_review' OR NOT EXISTS (
            SELECT 1 FROM tasks AS baseline
            JOIN revisions AS baseline_revision ON baseline_revision.id = baseline.revision_id
            WHERE baseline.subject_id = worker_tasks.subject_id AND baseline.kind = 'baseline_repair'
              AND baseline.state_tag IN ('Queued', 'ActionRequired', 'Running', 'Publishing')
              AND json_extract(baseline_revision.payload, '$.baseSha') != json_extract(revisions.payload, '$.baseSha')
          ))
          AND repositories.enabled = 1
          ${repositoryWriteAuthoritySql}
          AND repositories.paused = 0
          AND (worker_tasks.kind != 'adversarial_review' OR NOT EXISTS (
            SELECT 1 FROM review_stops
            WHERE review_stops.subject_id = worker_tasks.subject_id
              AND review_stops.head_sha = json_extract(revisions.payload, '$.headSha')
          ))
          AND (
            (worker_tasks.kind = 'adversarial_review' AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1)
            OR (worker_tasks.kind = 'issue_triage' AND json_extract(repositories.policy_json, '$.issueWork') = 1)
          )
          AND (
            worker_tasks.kind != 'adversarial_review'
            OR (
              (SELECT selection_mode FROM agent_control WHERE singleton = 1) = 'auto'
              AND (
                EXISTS (
                  SELECT 1 FROM json_each(repositories.policy_json, '$.writablePullRequestAuthors') AS author
                  WHERE lower(author.value) = lower(json_extract(revisions.payload, '$.author'))
                )
                OR EXISTS (
                  SELECT 1 FROM trusted_contributors
                  WHERE lower(trusted_contributors.login) = lower(json_extract(revisions.payload, '$.author'))
                    AND trusted_contributors.enabled = 1
                )
              )
            )
            OR EXISTS (
              SELECT 1 FROM pull_request_approvals
              WHERE pull_request_approvals.revision_id = worker_tasks.revision_id
                AND pull_request_approvals.kind = 'review'
            )
          )
          AND (
            worker_tasks.kind != 'issue_triage'
            OR json_extract(revisions.payload, '$.routineFiled') = 1
            OR EXISTS (
              SELECT 1 FROM json_each(repositories.policy_json, '$.writablePullRequestAuthors') AS author
              WHERE lower(author.value) = lower(json_extract(revisions.payload, '$.author'))
            )
            OR EXISTS (
              SELECT 1 FROM trusted_contributors
              WHERE lower(trusted_contributors.login) = lower(json_extract(revisions.payload, '$.author'))
                AND trusted_contributors.enabled = 1
            )
            OR EXISTS (
              SELECT 1 FROM issue_approvals
              WHERE issue_approvals.subject_id = worker_tasks.subject_id
                AND issue_approvals.revision_id = worker_tasks.revision_id
            )
          )
        ORDER BY COALESCE(json_extract(repositories.policy_json, '$.priority'), 0) DESC,
          CASE WHEN worker_tasks.kind = 'adversarial_review' THEN 1 WHEN worker_tasks.updated_at <= ? THEN 2 ELSE 0 END DESC,
          worker_tasks.updated_at, worker_tasks.id
        LIMIT 1
      `).get(kind, kind, new Date(Date.parse(now) - issueWaitMilliseconds).toISOString()) as (ClaimRow & { rerun_requested: number }) | undefined

  const retryRecoverableWorkerFailures: JournalStore['retryRecoverableWorkerFailures'] = (at) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      // Verified closed PRs leave the poll set. Retire their terminal Reviews
      // here so deployment also repairs journals written before merge retirement.
      if (mutationsEnabled) {
        const merged = database.prepare(`
          SELECT worker_tasks.id, worker_tasks.state_tag, worker_tasks.fence,
            worker_tasks.recovery_attempts, worker_tasks.reason
          FROM worker_tasks
          JOIN subjects ON subjects.id = worker_tasks.subject_id
          JOIN revisions ON revisions.id = subjects.current_revision_id
          JOIN repositories ON repositories.id = subjects.repository_id
          JOIN pull_request_closure_verifications AS verified
            ON verified.subject_id = subjects.id AND verified.revision_id = revisions.id
              AND verified.disposition_tag = 'Merged'
              AND verified.head_sha = json_extract(revisions.payload, '$.headSha')
              AND verified.base_sha = json_extract(revisions.payload, '$.baseSha')
          WHERE worker_tasks.kind = 'adversarial_review'
            AND worker_tasks.revision_id = subjects.current_revision_id
            AND worker_tasks.state_tag IN ('Queued', 'ActionRequired', 'Failed')
            AND json_extract(revisions.payload, '$.state') = 'closed'
            AND json_extract(revisions.payload, '$.mergedAt') IS NOT NULL
            AND repositories.enabled = 1 AND repositories.writes_enabled = 1
            AND repositories.paused = 0 AND repositories.ownership != 'external'
            AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
        `).all() as unknown as Array<{
          id: string
          state_tag: Exclude<TaskRow['state_tag'], 'Publishing'>
          fence: number
          recovery_attempts: number
          reason: string | null
        }>
        merged.filter(worker => !mergedReviewCanContinue(worker))
          .forEach(worker => cancelStoredTask(database, worker.id, at, 'The pull request merged.'))
      }
      // Every Failed Task on the current revision is a candidate. What it says
      // decides whether it retries, not a list of failures someone saw before.
      const rows = (database.prepare(`
        SELECT worker_tasks.id, worker_tasks.fence, worker_tasks.reason,
          worker_tasks.recovery_attempts, worker_tasks.updated_at,
          repositories.github AS repository, subjects.github_number
        FROM worker_tasks
        JOIN subjects ON subjects.id = worker_tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE worker_tasks.state_tag = 'Failed'
          AND worker_tasks.revision_id = subjects.current_revision_id
          AND repositories.enabled = 1
          AND NOT EXISTS (
            SELECT 1 FROM worker_tasks AS other
            WHERE other.subject_id = worker_tasks.subject_id AND other.kind = worker_tasks.kind
              AND other.id != worker_tasks.id
              AND (
                other.state_tag IN ('Queued', 'ActionRequired', 'Running')
                OR (other.revision_id = worker_tasks.revision_id AND (
                  other.updated_at > worker_tasks.updated_at
                  OR (other.updated_at = worker_tasks.updated_at AND other.id > worker_tasks.id)
                ))
              )
          )
          AND (
            (worker_tasks.kind = 'adversarial_review' AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1)
            OR (worker_tasks.kind = 'issue_triage' AND json_extract(repositories.policy_json, '$.issueWork') = 1)
          )
      `).all() as unknown as RecoveryCandidateRow[]).filter(row => isRecoverable(row, at))
      const taskRows = (database.prepare(`
        SELECT tasks.id, tasks.fence, tasks.reason, tasks.recovery_attempts, tasks.updated_at,
          repositories.github AS repository, subjects.github_number
        FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE tasks.state_tag = 'Failed'
          AND COALESCE(CASE WHEN json_valid(tasks.evidence) THEN json_extract(tasks.evidence, '$._tag') END, '') != 'RepairRecovery'
          AND tasks.revision_id = subjects.current_revision_id
          AND repositories.enabled = 1
          -- Recovery belongs to the newest attempt. Older failures remain history.
          -- An active owner on any revision also holds this subject's work slot.
          AND NOT EXISTS (
            SELECT 1 FROM tasks AS other
            WHERE other.subject_id = tasks.subject_id AND other.kind = tasks.kind
              AND other.id != tasks.id
              AND (
                other.state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing')
                OR (other.revision_id = tasks.revision_id AND (
                  other.updated_at > tasks.updated_at
                  OR (other.updated_at = tasks.updated_at AND other.id > tasks.id)
                ))
              )
          )
          -- Issue work whose scope moved before starting waits for the next
          -- GitHub observation to record the updated revision rather than
          -- blindly requeuing against the stale approval.
          AND NOT (tasks.kind = 'issue_work' AND tasks.reason = 'The issue changed before work started.')
      `).all() as unknown as RecoveryCandidateRow[]).filter(row => isRecoverable(row, at))
      // Only the newest run of a Routine recovers. Once the next instant has
      // its own run, yesterday's failure is history, not work.
      const routineRows = (database.prepare(`
        SELECT routine_runs.id, routine_runs.fence, routine_runs.reason,
          routine_runs.recovery_attempts, routine_runs.updated_at,
          routines.repository, 0 AS github_number
        FROM routine_runs
        JOIN routines ON routines.id = routine_runs.routine_id
        JOIN repositories ON repositories.github = routines.repository
        WHERE routine_runs.state_tag = 'Failed'
          AND routines.enabled = 1
          AND routines.retired_at IS NULL
          AND repositories.enabled = 1
          AND NOT EXISTS (
            SELECT 1 FROM routine_runs AS newer
            WHERE newer.routine_id = routine_runs.routine_id
              AND newer.scheduled_for > routine_runs.scheduled_for
          )
      `).all() as unknown as RecoveryCandidateRow[]).filter(row => isRecoverable(row, at))
      const retry = database.prepare(`
        UPDATE worker_tasks
        SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
          recovery_attempts = recovery_attempts + 1,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Failed'
      `)
      const retryTask = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
          recovery_attempts = recovery_attempts + 1,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Failed'
      `)
      const retryRoutineRun = database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
          recovery_attempts = recovery_attempts + 1,
          lease_expires_at = NULL, progress_percent = 0, progress_label = 'Starting', updated_at = ?
        WHERE id = ? AND state_tag = 'Failed'
      `)
      let retried = 0
      rows.forEach((row) => {
        if (retry.run(at, row.id).changes !== 1)
          return
        retried += 1
        recordWorkerTransition(database, {
          taskId: row.id,
          from: 'Failed',
          to: 'Queued',
          reason: 'A recoverable controller failure was repaired.',
          fence: row.fence,
          at,
        })
      })
      taskRows.forEach((row) => {
        if (retryTask.run(at, row.id).changes !== 1)
          return
        retried += 1
        recordTransition(database, {
          taskId: row.id,
          from: 'Failed',
          to: 'Queued',
          reason: 'A recoverable controller failure was repaired.',
          fence: row.fence,
          at,
        })
      })
      routineRows.forEach((row) => {
        if (retryRoutineRun.run(at, row.id).changes !== 1)
          return
        retried += 1
        recordRoutineRunEvent(database, {
          runId: row.id,
          event: 'Retrying',
          from: 'Failed',
          to: 'Queued',
          reason: 'A recoverable controller failure was repaired.',
          fence: row.fence,
          at,
        })
      })
      database.exec('COMMIT')
      return retried
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recoverInterruptedAgentTasks: JournalStore['recoverInterruptedAgentTasks'] = (at) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const conflictRows = database.prepare(`
        SELECT id, fence, state_tag, reason, evidence FROM tasks
        WHERE state_tag = 'Running'
          OR (state_tag = 'Failed' AND reason LIKE '%operation was aborted%')
      `).all() as unknown as Array<{ id: string, fence: number, state_tag: 'Running' | 'Failed', reason: string | null, evidence: string | null }>
      const workerRows = database.prepare(`
        SELECT id, fence, state_tag FROM worker_tasks
        WHERE state_tag = 'Running'
          OR (state_tag = 'Failed' AND reason LIKE '%operation was aborted%')
      `).all() as unknown as Array<{ id: string, fence: number, state_tag: 'Running' | 'Failed' }>
      const routineRows = database.prepare(`
        SELECT id, fence FROM routine_runs WHERE state_tag = 'Running'
      `).all() as unknown as Array<{ id: string, fence: number }>
      const terminalReviewStatusRows = database.prepare(`
        SELECT id, fence FROM review_status_commands
        WHERE state_tag = 'Running' AND phase = 'terminal'
      `).all() as unknown as Array<{ id: string, fence: number }>
      const transientReviewStatusRows = database.prepare(`
        SELECT id, fence FROM review_status_commands
        WHERE state_tag = 'Running' AND phase != 'terminal'
      `).all() as unknown as Array<{ id: string, fence: number }>
      const issueTriageStatusRows = database.prepare(`
        SELECT id, fence FROM issue_triage_comment_commands WHERE state_tag = 'Running'
      `).all() as unknown as Array<{ id: string, fence: number }>
      const recoverConflict = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = ?
      `)
      const recoverWorker = database.prepare(`
        UPDATE worker_tasks
        SET state_tag = 'Queued', reason = NULL, attempts = 0, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = ?
      `)
      const recoverRoutine = database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Queued', reason = NULL, attempts = MAX(0, attempts - 1),
          worker_id = NULL, lease_expires_at = NULL, progress_percent = 0,
          progress_label = 'Starting', updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND fence = ?
      `)
      let recovered = 0
      conflictRows.forEach((row) => {
        if (recoverConflict.run(at, row.id, row.state_tag).changes !== 1)
          return
        recovered += 1
        recordTransition(database, {
          taskId: row.id,
          from: row.state_tag,
          to: 'Queued',
          reason: 'The service restarted.',
          fence: row.fence,
          at,
        })
      })
      workerRows.forEach((row) => {
        if (recoverWorker.run(at, row.id, row.state_tag).changes !== 1)
          return
        recovered += 1
        recordWorkerTransition(database, {
          taskId: row.id,
          from: row.state_tag,
          to: 'Queued',
          reason: 'The service restarted.',
          fence: row.fence,
          at,
        })
      })
      routineRows.forEach((row) => {
        if (recoverRoutine.run(at, row.id, row.fence).changes !== 1)
          return
        recovered += 1
        recordRoutineRunEvent(database, {
          runId: row.id,
          event: 'RestartRecovered',
          from: 'Running',
          to: 'Queued',
          reason: 'The service restarted.',
          fence: row.fence,
          at,
        })
      })
      database.prepare(`
        UPDATE review_status_commands
        SET state_tag = 'Pending', outcome_unknown = 1,
          reason = 'The service restarted during terminal Publication.',
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE state_tag = 'Running' AND phase = 'terminal'
      `).run(at)
      terminalReviewStatusRows.forEach(row => recordReviewStatusEvent(database, {
        commandId: row.id,
        event: 'RestartRecovered',
        from: 'Running',
        to: 'Pending',
        reason: 'The service restarted during terminal Publication.',
        fence: row.fence,
        at,
      }))
      database.prepare(`
        UPDATE review_status_commands
        SET state_tag = 'Superseded', reason = 'The service restarted.',
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE state_tag = 'Running' AND phase != 'terminal'
      `).run(at)
      transientReviewStatusRows.forEach(row => recordReviewStatusEvent(database, {
        commandId: row.id,
        event: 'RestartSuperseded',
        from: 'Running',
        to: 'Superseded',
        reason: 'The service restarted.',
        fence: row.fence,
        at,
      }))
      database.prepare(`
        UPDATE issue_triage_comment_commands
        SET state_tag = 'Superseded', reason = 'The service restarted.',
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE state_tag = 'Running'
      `).run(at)
      issueTriageStatusRows.forEach(row => recordIssueTriageStatusEvent(database, {
        commandId: row.id,
        event: 'RestartSuperseded',
        from: 'Running',
        to: 'Superseded',
        reason: 'The service restarted.',
        fence: row.fence,
        at,
      }))
      database.exec('COMMIT')
      return recovered
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const heartbeatTask: JournalStore['heartbeatTask'] = (input) => {
    const leaseExpiresAt = new Date(new Date(input.at).getTime() + input.leaseMilliseconds).toISOString()
    return database.prepare(`
      UPDATE tasks SET lease_expires_at = ?
      WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
        AND lease_expires_at > ?
    `).run(leaseExpiresAt, input.taskId, input.workerId, input.fence, input.at).changes === 1
  }

  const completeTask: JournalStore['completeTask'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Completed', evidence = ?, reason = NULL, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
          AND (kind = 'baseline_repair' OR revision_id = (SELECT current_revision_id FROM subjects WHERE subjects.id = tasks.subject_id))
      `).run(input.evidence, input.at, input.taskId, input.workerId, input.fence, input.at)
      if (result.changes === 1) {
        recordTransition(database, {
          taskId: input.taskId,
          from: 'Running',
          to: 'Completed',
          reason: null,
          fence: input.fence,
          at: input.at,
        })
        resolveTaskIncidents(database, input.taskId, input.at)
        recordCleanMergeIncident(database, input.taskId, input.evidence, input.at)
      }
      database.exec('COMMIT')
      return result.changes === 1
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const resumeReviewsWaitingForBaseline = (baselineTaskId: string, at: string): void => {
    if (!mutationsEnabled)
      return
    // Retirement releases only the current Review that recorded this wait.
    // A newer head, verdict, cancellation, or Review keeps its own authority.
    const waitingReviews = database.prepare(`
    SELECT worker_tasks.id, worker_tasks.fence, worker_tasks.subject_id, worker_tasks.revision_id,
      (SELECT review_runs.id FROM review_runs
        JOIN review_evidence_scopes ON review_evidence_scopes.review_run_id = review_runs.id
        WHERE review_runs.subject_id = subjects.id AND review_runs.kind = 'adversarial_review'
          AND review_runs.head_sha = json_extract(revisions.payload, '$.headSha')
          AND review_runs.base_ref IS json_extract(revisions.payload, '$.baseRef')
          AND review_evidence_scopes.policy_digest = repositories.policy_digest
          AND NOT EXISTS (SELECT 1 FROM review_runs AS settled WHERE settled.supersedes_review_run_id = review_runs.id)
        ORDER BY review_runs.completed_at DESC, review_runs.id DESC LIMIT 1) AS review_run_id
    FROM review_resolutions
    JOIN worker_tasks ON worker_tasks.id = review_resolutions.task_id
    JOIN subjects ON subjects.id = worker_tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE review_resolutions.resolution_tag = 'WaitingForBaselineRepair'
      AND review_resolutions.baseline_task_id = ?
      AND review_resolutions.subject_id = worker_tasks.subject_id
      AND review_resolutions.revision_id = worker_tasks.revision_id
      AND review_resolutions.task_fence = worker_tasks.fence
      AND worker_tasks.kind = 'adversarial_review' AND worker_tasks.state_tag = 'Completed'
      AND worker_tasks.revision_id = subjects.current_revision_id
      AND json_extract(revisions.payload, '$.state') = 'open'
      AND repositories.enabled = 1 AND repositories.writes_enabled = 1 AND repositories.paused = 0
      AND repositories.ownership != 'external'
      AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
      AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = ?)
      AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
      AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = worker_tasks.id)
      AND NOT EXISTS (
        SELECT 1 FROM review_stops
        WHERE subject_id = subjects.id AND head_sha = json_extract(revisions.payload, '$.headSha')
      )
      AND NOT EXISTS (
        SELECT 1 FROM review_cancel_requests
        WHERE subject_id = subjects.id AND head_sha = json_extract(revisions.payload, '$.headSha')
          AND requested_at >= worker_tasks.updated_at
      )
      AND NOT EXISTS (
        SELECT 1 FROM worker_tasks AS newer
        WHERE newer.subject_id = subjects.id AND newer.revision_id = subjects.current_revision_id
          AND newer.kind = 'adversarial_review' AND newer.id != worker_tasks.id
          AND newer.state_tag != 'Superseded' AND newer.updated_at >= worker_tasks.updated_at
      )
  `).all(baselineTaskId, baselineTaskId) as unknown as Array<{ id: string, fence: number, subject_id: number, revision_id: string, review_run_id: string | null }>
    for (const review of waitingReviews) {
      if (review.review_run_id !== null) {
        database.prepare(`
        UPDATE review_resolutions
        SET resolution_tag = 'Reviewed', review_run_id = ?, baseline_task_id = NULL,
          github_url = NULL, reason = NULL, created_at = ?
        WHERE subject_id = ? AND revision_id = ? AND task_id = ? AND task_fence = ?
          AND resolution_tag = 'WaitingForBaselineRepair' AND baseline_task_id = ?
      `).run(review.review_run_id, at, review.subject_id, review.revision_id, review.id, review.fence, baselineTaskId)
        continue
      }
      database.prepare(`
      UPDATE worker_tasks
      SET state_tag = 'Queued', reason = NULL, evidence = NULL, attempts = 0,
        worker_id = NULL, lease_expires_at = NULL, progress_percent = 0,
        progress_label = 'Starting', updated_at = ?
      WHERE id = ? AND state_tag = 'Completed' AND fence = ?
    `).run(at, review.id, review.fence)
      database.prepare(`
      DELETE FROM review_resolutions
      WHERE subject_id = ? AND revision_id = ? AND task_id = ? AND task_fence = ?
        AND resolution_tag = 'WaitingForBaselineRepair' AND baseline_task_id = ?
    `).run(review.subject_id, review.revision_id, review.id, review.fence, baselineTaskId)
      recordWorkerTransition(database, {
        taskId: review.id,
        from: 'Completed',
        to: 'Queued',
        reason: 'Baseline repair no longer blocks this Review.',
        fence: review.fence,
        at,
      })
    }
  }

  const supersedeTask: JournalStore['supersedeTask'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Superseded', reason = ?, evidence = NULL, worker_id = NULL,
          command_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
          AND (kind = 'baseline_repair' OR revision_id = (SELECT current_revision_id FROM subjects WHERE subjects.id = tasks.subject_id))
      `).run(input.reason, input.at, input.taskId, input.workerId, input.fence, input.at)
      if (result.changes === 1) {
        recordTransition(database, {
          taskId: input.taskId,
          from: 'Running',
          to: 'Superseded',
          reason: input.reason,
          fence: input.fence,
          ...(input.usage === undefined
            ? {}
            : { usage: input.usage }),
          at: input.at,
        })
        resolveTaskIncidents(database, input.taskId, input.at)
        if (database.prepare('SELECT 1 FROM tasks WHERE id = ? AND kind = \'baseline_repair\'').get(input.taskId) !== undefined)
          resumeReviewsWaitingForBaseline(input.taskId, input.at)
      }
      database.exec('COMMIT')
      return result.changes === 1
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const needsAttentionTask: JournalStore['needsAttentionTask'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = database.prepare(`
        UPDATE tasks
        SET state_tag = 'ActionRequired', reason = ?, evidence = ?, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
          AND (kind = 'baseline_repair' OR revision_id = (SELECT current_revision_id FROM subjects WHERE subjects.id = tasks.subject_id))
      `).run(input.reason, input.evidence, input.at, input.taskId, input.workerId, input.fence, input.at)
      if (result.changes === 1) {
        recordTransition(database, {
          taskId: input.taskId,
          from: 'Running',
          to: 'ActionRequired',
          reason: input.reason,
          fence: input.fence,
          ...(input.usage === undefined
            ? {}
            : { usage: input.usage }),
          at: input.at,
        })
        settleEndedBaselineRepair(input.taskId, input.at)
      }
      database.exec('COMMIT')
      return result.changes === 1
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Names a Baseline repair that ended without a repair, and frees its Reviews.
   *
   * Every Review of a red base commit waits on one Baseline repair. When that
   * repair ended ActionRequired, nothing else moved those Reviews, so
   * gscdump.com#1172 read "Waiting for Baseline repair" for good with no
   * Incident. The Incident is named by the Task's kind and state, never by
   * its wording. A released Review runs against the red base, and its CI gate
   * reports that base.
   */
  const settleEndedBaselineRepair = (taskId: string, at: string): void => {
    const row = database.prepare(`
      SELECT tasks.state_tag, tasks.reason, repositories.github AS repository, subjects.github_number
      FROM tasks
      JOIN subjects ON subjects.id = tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE tasks.id = ? AND tasks.kind = 'baseline_repair' AND tasks.state_tag IN ('ActionRequired', 'Failed')
    `).get(taskId) as { state_tag: 'ActionRequired' | 'Failed', reason: string | null, repository: string, github_number: number } | undefined
    if (row === undefined)
      return
    // failTask already raised the classified Incident of a Failed repair.
    const open = database.prepare(`SELECT 1 FROM incidents WHERE resolved_at IS NULL AND scope_tag = 'Task' AND task_id = ?`).get(taskId)
    if (row.state_tag === 'ActionRequired' && open === undefined) {
      upsertIncident(database, {
        scope: {
          _tag: 'Task',
          taskId,
          repository: row.repository,
          itemNumber: row.github_number,
        },
        kind: 'baseline_repair_action_required',
        severity: 'error',
        operation: 'baseline_repair',
        message: row.reason ?? 'The Baseline repair ended without a repair.',
        recovery: { _tag: 'ActionRequired' },
        at,
      })
    }
    resumeReviewsWaitingForBaseline(taskId, at)
  }

  const settleEndedBaselineRepairs: JournalStore['settleEndedBaselineRepairs'] = (repository, at) => {
    if (!mutationsEnabled)
      return 0
    database.exec('BEGIN IMMEDIATE')
    try {
      const ended = database.prepare(`
        SELECT tasks.id FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE repositories.github = ? AND tasks.kind = 'baseline_repair'
          AND tasks.state_tag IN ('ActionRequired', 'Failed')
          AND (EXISTS (
            SELECT 1 FROM review_resolutions
            WHERE review_resolutions.baseline_task_id = tasks.id
              AND review_resolutions.resolution_tag = 'WaitingForBaselineRepair'
          ) OR (tasks.state_tag = 'ActionRequired' AND NOT EXISTS (
            SELECT 1 FROM incidents
            WHERE incidents.resolved_at IS NULL AND incidents.scope_tag = 'Task' AND incidents.task_id = tasks.id
          )))
      `).all(repository) as Array<{ id: string }>
      ended.forEach(task => settleEndedBaselineRepair(task.id, at))
      database.exec('COMMIT')
      return ended.length
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const baselineRetirementAuthoritySql = `

    tasks.kind = 'baseline_repair'
    AND (
      tasks.state_tag = 'ActionRequired'
      OR (tasks.state_tag = 'Completed' AND EXISTS (
        SELECT 1 FROM review_resolutions AS waiting
        JOIN worker_tasks AS review ON review.id = waiting.task_id
        JOIN subjects AS reviewed ON reviewed.id = review.subject_id
        WHERE waiting.baseline_task_id = tasks.id AND waiting.resolution_tag = 'WaitingForBaselineRepair'
          AND waiting.subject_id = review.subject_id AND waiting.revision_id = review.revision_id
          AND waiting.task_fence = review.fence
          AND review.kind = 'adversarial_review' AND review.state_tag = 'Completed'
          AND review.revision_id = reviewed.current_revision_id
      ))
    )
    AND repositories.enabled = 1 AND repositories.writes_enabled = 1 AND repositories.paused = 0
    AND repositories.ownership != 'external'
    AND json_extract(repositories.policy_json, '$.pullRequestReview') = 1
    AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id)
  `

  const listBaselineRepairRetirementCandidates: JournalStore['listBaselineRepairRetirementCandidates'] = repository => !mutationsEnabled
    ? []
    : (database.prepare(`
    SELECT tasks.id AS taskId, tasks.state_tag AS _tag, repositories.github AS repository,
      json_extract(revisions.payload, '$.baseSha') AS baseSha,
      tasks.fence, tasks.updated_at AS updatedAt, repositories.policy_digest AS policyDigest,
      repositories.policy_json AS policyJson,
      json_extract(repositories.policy_json, '$.defaultBranch') AS defaultBranch
    FROM tasks
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = tasks.revision_id
    WHERE repositories.github = ? AND ${baselineRetirementAuthoritySql}
    ORDER BY tasks.updated_at, tasks.id
  `).all(repository) as unknown as BaselineRepairRetirementCandidate[])

  const retireBaselineRepairCandidate: JournalStore['retireBaselineRepairCandidate'] = (input) => {
    if (!mutationsEnabled)
      return false
    const { candidate, evidence } = input
    if ((evidence._tag === 'BaseChanged') === (evidence.baseSha === candidate.baseSha))
      return false
    database.exec('BEGIN IMMEDIATE')
    try {
      const authorized = database.prepare(`
        SELECT 1 FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        JOIN revisions ON revisions.id = tasks.revision_id
        WHERE tasks.id = ? AND repositories.github = ?
          AND tasks.fence = ? AND tasks.updated_at = ? AND tasks.state_tag = ?
          AND json_extract(revisions.payload, '$.baseSha') = ?
          AND repositories.policy_digest = ? AND repositories.policy_json = ? AND ${baselineRetirementAuthoritySql}
      `).get(candidate.taskId, candidate.repository, candidate.fence, candidate.updatedAt, candidate._tag, candidate.baseSha, candidate.policyDigest, candidate.policyJson)
      if (authorized === undefined) {
        database.exec('COMMIT')
        return false
      }
      const reason = evidence._tag === 'BaseChanged'
        ? 'The default branch moved beyond this Baseline repair.'
        : 'Default branch CI passed for this Baseline repair.'
      database.prepare(`
        UPDATE tasks SET state_tag = 'Superseded', reason = ?, evidence = ?, updated_at = ?
        WHERE id = ? AND state_tag = ? AND fence = ? AND updated_at = ?
      `).run(reason, JSON.stringify(evidence), input.at, candidate.taskId, candidate._tag, candidate.fence, candidate.updatedAt)
      recordTransition(database, {
        taskId: candidate.taskId,
        from: candidate._tag,
        to: 'Superseded',
        reason,
        fence: candidate.fence,
        at: input.at,
      })
      resolveTaskIncidents(database, candidate.taskId, input.at)
      resumeReviewsWaitingForBaseline(candidate.taskId, input.at)
      database.exec('COMMIT')
      return true
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const failTask: JournalStore['failTask'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare(`
        SELECT tasks.attempts, tasks.max_attempts, tasks.fence, tasks.reason, tasks.evidence, repositories.writes_enabled
        FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE tasks.id = ? AND tasks.state_tag = 'Running'
          AND tasks.worker_id = ? AND tasks.fence = ?
          AND tasks.lease_expires_at > ?
      `).get(input.taskId, input.workerId, input.fence, input.at) as { attempts: number, max_attempts: number, fence: number, reason: string | null, evidence: string | null, writes_enabled: number } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return 'Rejected'
      }
      // An agent Task pays for a retry with a whole agent turn, so a reason no
      // retry can satisfy ends the Task now and names an Incident instead.
      const providerPaused = isProviderCircuitPause(input.reason)
      const writesDisabled = mutationsEnabled && row.writes_enabled === 0
      const retry = writesDisabled || providerPaused || (row.attempts < row.max_attempts && mayRetryFailure({ message: input.reason }))
      const nextTag = retry ? 'Queued' : 'Failed'
      database.prepare(`
        UPDATE tasks SET state_tag = ?, reason = ?,
          attempts = CASE WHEN ? THEN MAX(0, attempts - 1) ELSE attempts END,
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
      `).run(nextTag, retry ? null : input.reason, writesDisabled || providerPaused
        ? 1
        : 0, input.at, input.taskId, input.workerId, input.fence, input.at)
      recordTransition(database, {
        taskId: input.taskId,
        from: 'Running',
        to: nextTag,
        reason: input.reason,
        fence: input.fence,
        at: input.at,
      })
      // Conflict resolution, repair, Baseline repair, and issue work all fail
      // through here. Without this they never reached the System pane, so half
      // the Task kinds could die silently.
      if (writesDisabled)
        resolveTaskIncidents(database, input.taskId, input.at)
      else if (!retry)
        recordTaskIncident(database, input.taskId, input.reason, input.at)
      if (!retry)
        settleEndedBaselineRepair(input.taskId, input.at)
      database.exec('COMMIT')
      return retry ? 'Retrying' : 'Failed'
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const stagePublication: JournalStore['stagePublication'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const combinedNumbers = input.publication._tag === 'OpenPullRequest' && input.publication.taskKind === 'issue_work'
        ? input.publication.combinedIssueNumbers ?? []
        : []
      const combinedTargets = input.publication._tag === 'OpenPullRequest' && input.publication.taskKind === 'issue_work'
        ? input.publication.combinedIssues
        : undefined
      const existing = database.prepare(`
        SELECT id, commit_sha, base_sha, base_ref, expected_head_sha, head_ref, artifact_ref, patch_digest,
          changed_files, pull_request_title, pull_request_body
        FROM publication_commands
        WHERE task_id = ? AND state_tag IN ('Pending', 'Running', 'Published')
      `).get(input.taskId) as {
        id: string
        commit_sha: string
        base_sha: string
        base_ref: string
        expected_head_sha: string
        head_ref: string
        artifact_ref: string
        patch_digest: string
        changed_files: number
        pull_request_title: string | null
        pull_request_body: string | null
      } | undefined
      if (existing !== undefined) {
        const publication = input.publication
        const linkedRows = database.prepare(`
          SELECT subjects.github_number, tasks.id AS task_id, tasks.revision_id
          FROM combined_issue_publications
          JOIN tasks ON tasks.id = combined_issue_publications.task_id
          JOIN subjects ON subjects.id = tasks.subject_id
          WHERE combined_issue_publications.command_id = ? ORDER BY subjects.github_number
        `).all(existing.id) as Array<{ github_number: number, task_id: string, revision_id: string }>
        const linkedNumbers = linkedRows.map(row => row.github_number)
        const expectedNumbers = combinedTargets !== undefined
          ? [
              ...combinedTargets.map(target => target.issueNumber),
            ].sort((a, b) => a - b)
          : [...combinedNumbers].sort((a, b) => a - b)
        const linkedTargetsMatch = combinedTargets === undefined
          || JSON.stringify(linkedRows.map(row => ({
            issueNumber: row.github_number,
            taskId: row.task_id,
            revisionId: row.revision_id,
          }))) === JSON.stringify([...combinedTargets].sort((left, right) => left.issueNumber - right.issueNumber))
        const duplicate = JSON.stringify(linkedNumbers) === JSON.stringify(expectedNumbers)
          && linkedTargetsMatch
          && existing.commit_sha === publication.commitSha
          && existing.base_sha === publication.baseSha
          && existing.base_ref === publication.baseRef
          && existing.expected_head_sha === publication.expectedHeadSha
          && existing.head_ref === publication.headRef
          && existing.artifact_ref === publication.artifactRef
          && existing.patch_digest === publication.patchDigest
          && existing.changed_files === publication.changedFiles
          && existing.pull_request_title === (publication._tag === 'OpenPullRequest'
            ? publication.pullRequestTitle
            : null)
          && existing.pull_request_body === (publication._tag === 'OpenPullRequest'
            ? publication.pullRequestBody
            : null)
        database.exec('COMMIT')
        return duplicate
          ? { _tag: 'Duplicate', commandId: existing.id }
          : { _tag: 'Rejected', reason: 'The task already has a different publication command.' }
      }

      const task = database.prepare(`
        SELECT revisions.payload, tasks.kind
        FROM tasks
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN revisions ON revisions.id = tasks.revision_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE tasks.id = ? AND tasks.state_tag = 'Running'
          AND tasks.worker_id = ? AND tasks.fence = ?
          AND tasks.lease_expires_at > ?
          AND ${mutationRevisionAuthoritySql}
          AND repositories.enabled = 1
          ${repositoryWriteAuthoritySql}
          AND ${PUBLICATION_AUTHORITY_SQL}
      `).get(input.taskId, input.workerId, input.fence, input.at) as { payload: string, kind: AgentTask['kind'] } | undefined
      if (task === undefined) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'The task fence or repository policy no longer authorizes publication.' }
      }
      // Other Task kinds keep their own evidence through publication, such as
      // a retained Repair recovery proof, so only a conflict Task may stage one.
      if (input.evidence !== undefined && task.kind !== 'resolve_conflict') {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'Only a conflict resolution stages its own Completed evidence.' }
      }
      const subject = JSON.parse(task.payload) as GitHubItem
      const publication = input.publication
      const matches = publication._tag === 'UpdatePullRequest'
        ? task.kind === publication.taskKind
        && subject.kind === 'pull_request'
        && subject.headSha === publication.expectedHeadSha
        && subject.headRef === publication.headRef
        && (publication.headRepository === undefined || subject.headRepository === publication.headRepository)
        : (task.kind === 'issue_work' && subject.kind === 'issue')
          || (
            task.kind === 'baseline_repair'
            && publication.taskKind === 'baseline_repair'
            && subject.kind === 'pull_request'
            && subject.baseSha === publication.expectedHeadSha
          )
          || (task.kind === 'review_fix' && publication.taskKind === 'review_fix'
            && subject.kind === 'pull_request' && subject.state === 'closed' && subject.mergedAt !== null)
      if (!matches) {
        database.exec('COMMIT')
        return { _tag: 'Rejected', reason: 'The publication does not match the current GitHub state.' }
      }

      const combinedTasks: string[] = []
      if (combinedTargets !== undefined) {
        if (
          combinedNumbers.length > 0
          && JSON.stringify([...combinedNumbers].sort((a, b) => a - b)) !== JSON.stringify([
            ...combinedTargets.map(target => target.issueNumber),
          ].sort((a, b) => a - b))
        ) {
          database.exec('COMMIT')
          return { _tag: 'Rejected', reason: 'A combined issue no longer authorizes this change.' }
        }
        for (const target of combinedTargets) {
          const combined = database.prepare(`
            SELECT tasks.id FROM tasks
            JOIN subjects ON subjects.id = tasks.subject_id
            JOIN revisions ON revisions.id = tasks.revision_id
            JOIN repositories ON repositories.id = subjects.repository_id
            WHERE repositories.github = ? AND subjects.kind = 'issue' AND subjects.github_number = ?
              AND tasks.id = ? AND tasks.revision_id = ?
              AND tasks.kind = 'issue_work' AND tasks.state_tag = 'Queued'
              AND tasks.revision_id = subjects.current_revision_id AND tasks.id != ?
              AND json_extract(revisions.payload, '$.state') = 'open'
              AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
              AND NOT EXISTS (
                SELECT 1 FROM combined_issue_publications AS combined
                JOIN publication_commands AS commands ON commands.id = combined.command_id
                WHERE combined.task_id = tasks.id AND commands.state_tag IN ('Pending', 'Running')
              )
          `).get(subject.repository, target.issueNumber, target.taskId, target.revisionId, input.taskId) as { id: string } | undefined
          if (combined === undefined || combinedTasks.includes(combined.id)) {
            database.exec('COMMIT')
            return { _tag: 'Rejected', reason: 'A combined issue no longer authorizes this change.' }
          }
          combinedTasks.push(combined.id)
        }
      }
      else {
        for (const number of combinedNumbers) {
          const combined = database.prepare(`
            SELECT tasks.id FROM tasks
            JOIN subjects ON subjects.id = tasks.subject_id
            JOIN revisions ON revisions.id = tasks.revision_id
            JOIN repositories ON repositories.id = subjects.repository_id
            WHERE repositories.github = ? AND subjects.kind = 'issue' AND subjects.github_number = ?
              AND tasks.kind = 'issue_work' AND tasks.state_tag = 'Queued'
              AND tasks.revision_id = subjects.current_revision_id AND tasks.id != ?
              AND json_extract(revisions.payload, '$.state') = 'open'
              AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
              AND NOT EXISTS (
                SELECT 1 FROM combined_issue_publications AS combined
                JOIN publication_commands AS commands ON commands.id = combined.command_id
                WHERE combined.task_id = tasks.id AND commands.state_tag IN ('Pending', 'Running')
              )
          `).get(subject.repository, number, input.taskId) as { id: string } | undefined
          if (combined === undefined || combinedTasks.includes(combined.id)) {
            database.exec('COMMIT')
            return { _tag: 'Rejected', reason: 'A combined issue no longer authorizes this change.' }
          }
          combinedTasks.push(combined.id)
        }
      }

      const commandId = digest(JSON.stringify({
        taskId: input.taskId,
        publication,
      }))
      database.prepare(`
        INSERT INTO publication_commands (
          id, task_id, state_tag, commit_sha, base_sha, base_ref, expected_head_sha, head_ref,
          artifact_ref, patch_digest, changed_files, pull_request_title, pull_request_body, diagram_json, updated_at
        ) VALUES (?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        commandId,
        input.taskId,
        publication.commitSha,
        publication.baseSha,
        publication.baseRef,
        publication.expectedHeadSha,
        publication.headRef,
        publication.artifactRef,
        publication.patchDigest,
        publication.changedFiles,
        publication._tag === 'OpenPullRequest'
          ? publication.pullRequestTitle
          : null,
        publication._tag === 'OpenPullRequest'
          ? publication.pullRequestBody
          : null,
        publication._tag === 'OpenPullRequest' && publication.taskKind === 'issue_work' && publication.diagram !== null
          ? JSON.stringify(publication.diagram)
          : null,
        input.at,
      )
      for (const taskId of combinedTasks)
        database.prepare('INSERT INTO combined_issue_publications (command_id, task_id) VALUES (?, ?)').run(commandId, taskId)
      recordPublicationEvent(database, {
        commandId,
        from: null,
        to: 'Pending',
        reason: null,
        fence: 0,
        at: input.at,
      })
      const update = database.prepare(`
        UPDATE tasks
        SET state_tag = 'Publishing', worker_id = NULL, lease_expires_at = NULL,
          command_id = ?, updated_at = ?,
          evidence = CASE WHEN kind = 'resolve_conflict' THEN ? ELSE evidence END
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(commandId, input.at, input.evidence ?? null, input.taskId, input.workerId, input.fence)
      if (update.changes !== 1)
        throw new Error(`Publication staging lost the task fence for ${input.taskId}.`)
      recordTransition(database, {
        taskId: input.taskId,
        from: 'Running',
        to: 'Publishing',
        reason: null,
        fence: input.fence,
        ...(input.usage === undefined
          ? {}
          : { usage: input.usage }),
        at: input.at,
      })
      database.exec('COMMIT')
      return { _tag: 'Staged', commandId }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recoverExpiredPublications = (now: string): void => {
    const expired = database.prepare(`
      SELECT id, fence FROM publication_commands
      WHERE state_tag = 'Running' AND lease_expires_at <= ?
    `).all(now) as unknown as Array<{ id: string, fence: number }>
    expired.forEach((command) => {
      const reason = 'Publication lease expired. Remote state requires reconciliation.'
      const update = database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Pending', outcome_unknown = 1, reason = ?, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND fence = ?
      `).run(reason, now, command.id, command.fence)
      if (update.changes === 1) {
        recordPublicationEvent(database, {
          commandId: command.id,
          from: 'Running',
          to: 'Pending',
          reason,
          fence: command.fence,
          at: now,
        })
      }
    })
  }

  const claimNextPublication: JournalStore['claimNextPublication'] = (workerId, now, leaseMilliseconds) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      recoverExpiredPublications(now)
      const invalid = database.prepare(`
        SELECT publication_commands.id, publication_commands.fence, tasks.id AS task_id, tasks.fence AS task_fence
        FROM publication_commands JOIN tasks ON tasks.id = publication_commands.task_id
        WHERE publication_commands.state_tag = 'Pending' AND tasks.state_tag = 'Publishing'
          AND NOT (${COMBINED_ISSUE_AUTHORITY_SQL})
      `).all() as Array<{ id: string, fence: number, task_id: string, task_fence: number }>
      for (const command of invalid) {
        const reason = 'A combined issue changed or was cancelled before publication.'
        database.prepare('UPDATE publication_commands SET state_tag = \'Superseded\', reason = ?, updated_at = ? WHERE id = ?').run(reason, now, command.id)
        database.prepare('UPDATE tasks SET state_tag = \'Superseded\', reason = ?, command_id = NULL, updated_at = ? WHERE id = ?').run(reason, now, command.task_id)
        recordPublicationEvent(database, {
          commandId: command.id,
          from: 'Pending',
          to: 'Superseded',
          reason,
          fence: command.fence,
          at: now,
        })
        recordTransition(database, {
          taskId: command.task_id,
          from: 'Publishing',
          to: 'Superseded',
          reason,
          fence: command.task_fence,
          at: now,
        })
      }
      const row = database.prepare(`
        SELECT
          publication_commands.id,
          publication_commands.task_id,
          tasks.kind AS task_kind,
          repositories.github AS repository,
          subjects.github_number,
          publication_commands.commit_sha,
          publication_commands.base_sha,
          publication_commands.base_ref,
          publication_commands.expected_head_sha,
          publication_commands.head_ref,
          publication_commands.artifact_ref,
          publication_commands.patch_digest,
          publication_commands.changed_files,
          publication_commands.outcome_unknown,
          publication_commands.pull_request_title,
          publication_commands.pull_request_body,
          publication_commands.diagram_json,
          json_extract(revisions.payload, '$.headRepository') AS head_repository,
          publication_commands.worker_id,
          publication_commands.fence,
          publication_commands.lease_expires_at,
          repositories.policy_json
        FROM publication_commands
        JOIN tasks ON tasks.id = publication_commands.task_id
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        JOIN revisions ON revisions.id = tasks.revision_id
        WHERE publication_commands.state_tag = 'Pending'
          AND tasks.state_tag = 'Publishing'
          AND tasks.command_id = publication_commands.id
          AND ${mutationRevisionAuthoritySql}
          AND repositories.enabled = 1
          ${repositoryWriteAuthoritySql}
          AND ${PUBLICATION_AUTHORITY_SQL}
        ORDER BY publication_commands.updated_at, publication_commands.id
        LIMIT 1
      `).get() as PublicationRow | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return null
      }

      const fence = row.fence + 1
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMilliseconds).toISOString()
      const update = database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Running', worker_id = ?, fence = ?, attempts = attempts + 1,
          lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Pending' AND fence = ?
      `).run(workerId, fence, leaseExpiresAt, now, row.id, row.fence)
      if (update.changes !== 1)
        throw new Error(`Publication claim lost for ${row.id}.`)
      recordPublicationEvent(database, {
        commandId: row.id,
        from: 'Pending',
        to: 'Running',
        reason: null,
        fence,
        at: now,
      })
      database.exec('COMMIT')
      const common = {
        id: row.id,
        taskId: row.task_id,
        repository: row.repository,
        commitSha: row.commit_sha,
        baseSha: row.base_sha,
        baseRef: row.base_ref,
        expectedHeadSha: row.expected_head_sha,
        headRef: row.head_ref,
        artifactRef: row.artifact_ref,
        patchDigest: row.patch_digest,
        changedFiles: row.changed_files,
        outcomeUnknown: row.outcome_unknown === 1,
        workerId,
        fence,
        leaseExpiresAt,
        repositoryMapping: JSON.parse(row.policy_json) as RepositoryMapping,
      }
      if (row.task_kind === 'issue_work' || row.task_kind === 'baseline_repair' || (row.task_kind === 'review_fix' && row.pull_request_title !== null)) {
        if (row.pull_request_title === null || row.pull_request_body === null)
          throw new Error(`Pull request Publication ${row.id} has no pull request content.`)
        // The publisher decides the Auto merge label from every issue the pull request closes.
        const combinedIssueNumbers = row.task_kind === 'issue_work'
          ? (database.prepare(`
              SELECT subjects.github_number FROM combined_issue_publications
              JOIN tasks ON tasks.id = combined_issue_publications.task_id
              JOIN subjects ON subjects.id = tasks.subject_id
              WHERE combined_issue_publications.command_id = ? ORDER BY subjects.github_number
            `).all(row.id) as Array<{ github_number: number }>).map(combined => combined.github_number)
          : []
        return row.task_kind === 'issue_work'
          ? {
              ...common,
              _tag: 'OpenPullRequest',
              taskKind: row.task_kind,
              issueNumber: row.github_number,
              ...(combinedIssueNumbers.length === 0
                ? {}
                : { combinedIssueNumbers }),
              pullRequestTitle: row.pull_request_title,
              pullRequestBody: row.pull_request_body,
              diagram: row.diagram_json === null
                ? null
                : JSON.parse(row.diagram_json) as PullRequestDiagram,
            }
          : {
              ...common,
              _tag: 'OpenPullRequest',
              taskKind: row.task_kind,
              pullRequestNumber: row.github_number,
              pullRequestTitle: row.pull_request_title,
              pullRequestBody: row.pull_request_body,
            }
      }
      return {
        ...common,
        _tag: 'UpdatePullRequest',
        taskKind: row.task_kind,
        pullRequestNumber: row.github_number,
        headRepository: row.head_repository,
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const authorizePublication: JournalStore['authorizePublication'] = input => database.prepare(`
    SELECT 1
    FROM publication_commands
    JOIN tasks ON tasks.id = publication_commands.task_id
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE publication_commands.id = ? AND publication_commands.state_tag = 'Running'
      AND publication_commands.worker_id = ? AND publication_commands.fence = ?
      AND publication_commands.lease_expires_at > ?
      AND tasks.state_tag = 'Publishing' AND tasks.command_id = publication_commands.id
      AND ${mutationRevisionAuthoritySql}
      AND repositories.enabled = 1
      ${repositoryWriteAuthoritySql}
      AND ${PUBLICATION_AUTHORITY_SQL}
      AND ${COMBINED_ISSUE_AUTHORITY_SQL}
  `).get(input.commandId, input.workerId, input.fence, input.at) !== undefined

  const heartbeatPublication: JournalStore['heartbeatPublication'] = (input) => {
    const leaseExpiresAt = new Date(new Date(input.at).getTime() + input.leaseMilliseconds).toISOString()
    return database.prepare(`
      UPDATE publication_commands SET lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
        AND lease_expires_at > ?
        AND ${COMBINED_ISSUE_AUTHORITY_SQL}
    `).run(leaseExpiresAt, input.at, input.commandId, input.workerId, input.fence, input.at).changes === 1
  }

  const completePublication: JournalStore['completePublication'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const command = database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Published', worker_id = NULL, lease_expires_at = NULL,
          published_at = ?, updated_at = ?, pull_request_number = COALESCE(?, pull_request_number)
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND task_id IN (
            SELECT tasks.id FROM tasks
            JOIN subjects ON subjects.id = tasks.subject_id
            WHERE tasks.state_tag = 'Publishing' AND tasks.command_id = publication_commands.id
              AND ${mutationRevisionAuthoritySql}
          )
      `).run(input.at, input.at, input.pullRequestNumber ?? null, input.commandId, input.workerId, input.fence)
      if (command.changes !== 1) {
        database.exec('COMMIT')
        return false
      }
      const task = database.prepare(`
        SELECT publication_commands.task_id, tasks.fence AS task_fence
        FROM publication_commands
        JOIN tasks ON tasks.id = publication_commands.task_id
        WHERE publication_commands.id = ?
      `).get(input.commandId) as { task_id: string, task_fence: number }
      // A conflict Task that staged its own evidence keeps it, because the
      // Review of the pushed head reads it. Staging cleared any older value.
      database.prepare(`
        UPDATE tasks
        SET state_tag = 'Completed', command_id = NULL, updated_at = ?,
          evidence = CASE WHEN kind = 'resolve_conflict' AND evidence IS NOT NULL THEN evidence ELSE ? END
        WHERE id = ? AND state_tag = 'Publishing' AND command_id = ?
      `).run(input.at, input.evidence, task.task_id, input.commandId)
      recordPublicationEvent(database, {
        commandId: input.commandId,
        from: 'Running',
        to: 'Published',
        reason: null,
        fence: input.fence,
        at: input.at,
      })
      recordTransition(database, {
        taskId: task.task_id,
        from: 'Publishing',
        to: 'Completed',
        reason: null,
        fence: task.task_fence,
        at: input.at,
      })
      // Carry selections only through a confirmed Repair from their exact head.
      // A contributor push or base change ends their authority.
      database.prepare(`
        UPDATE OR IGNORE logged_finding_requests SET head_sha = publication.commit_sha
        FROM publication_commands AS publication
        JOIN logged_finding_requests AS selected ON selected.task_id = publication.task_id
        WHERE publication.id = ? AND selected.on_head = 1
          AND logged_finding_requests.task_id IS NULL AND logged_finding_requests.on_head = 1 AND logged_finding_requests.dismissed = 0
          AND logged_finding_requests.subject_id = selected.subject_id
          AND logged_finding_requests.head_sha = publication.expected_head_sha
          AND logged_finding_requests.base_ref = publication.base_ref
      `).run(input.commandId)
      resolveTaskIncidents(database, task.task_id, input.at)
      const combined = database.prepare(`
        SELECT tasks.id, tasks.fence FROM combined_issue_publications
        JOIN tasks ON tasks.id = combined_issue_publications.task_id
        JOIN subjects ON subjects.id = tasks.subject_id
        WHERE combined_issue_publications.command_id = ? AND tasks.state_tag = 'Queued'
          AND tasks.revision_id = subjects.current_revision_id
          AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
      `).all(input.commandId) as Array<{ id: string, fence: number }>
      for (const companion of combined) {
        database.prepare(`UPDATE tasks SET state_tag = 'Completed', evidence = ?, updated_at = ? WHERE id = ?`)
          .run(input.evidence, input.at, companion.id)
        recordTransition(database, {
          taskId: companion.id,
          from: 'Queued',
          to: 'Completed',
          reason: 'The combined pull request was published.',
          fence: companion.fence,
          at: input.at,
        })
        resolveTaskIncidents(database, companion.id, input.at)
      }
      database.exec('COMMIT')
      return true
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const supersedePublication: JournalStore['supersedePublication'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const command = database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Superseded', reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
      `).run(input.reason, input.at, input.commandId, input.workerId, input.fence, input.at)
      if (command.changes !== 1) {
        database.exec('COMMIT')
        return false
      }
      const task = database.prepare(`
        SELECT publication_commands.task_id, tasks.fence AS task_fence
        FROM publication_commands
        JOIN tasks ON tasks.id = publication_commands.task_id
        WHERE publication_commands.id = ?
      `).get(input.commandId) as { task_id: string, task_fence: number }
      database.prepare(`
        UPDATE tasks
        SET state_tag = 'Superseded', reason = ?, command_id = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Publishing' AND command_id = ?
      `).run(input.reason, input.at, task.task_id, input.commandId)
      recordPublicationEvent(database, {
        commandId: input.commandId,
        from: 'Running',
        to: 'Superseded',
        reason: input.reason,
        fence: input.fence,
        at: input.at,
      })
      recordTransition(database, {
        taskId: task.task_id,
        from: 'Publishing',
        to: 'Superseded',
        reason: input.reason,
        fence: task.task_fence,
        at: input.at,
      })
      database.exec('COMMIT')
      return true
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const deferPublication: JournalStore['deferPublication'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const update = database.prepare(`
        UPDATE publication_commands
        SET state_tag = 'Pending', outcome_unknown = ?, reason = ?, worker_id = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
      `).run(Number(input.outcomeUnknown ?? true), input.reason, input.at, input.commandId, input.workerId, input.fence, input.at)
      if (update.changes === 1) {
        recordPublicationEvent(database, {
          commandId: input.commandId,
          from: 'Running',
          to: 'Pending',
          reason: input.reason,
          fence: input.fence,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return update.changes === 1
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const failPublication: JournalStore['failPublication'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare(`
        SELECT publication_commands.task_id, publication_commands.attempts,
          publication_commands.max_attempts, tasks.fence AS task_fence,
          repositories.writes_enabled
        FROM publication_commands
        JOIN tasks ON tasks.id = publication_commands.task_id
        JOIN subjects ON subjects.id = tasks.subject_id
        JOIN repositories ON repositories.id = subjects.repository_id
        WHERE publication_commands.id = ? AND publication_commands.state_tag = 'Running'
          AND publication_commands.worker_id = ? AND publication_commands.fence = ?
          AND publication_commands.lease_expires_at > ?
      `).get(input.commandId, input.workerId, input.fence, input.at) as { task_id: string, attempts: number, max_attempts: number, task_fence: number, writes_enabled: number } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return 'Rejected'
      }
      const writesDisabled = mutationsEnabled && row.writes_enabled === 0
      const retry = writesDisabled || row.attempts < row.max_attempts
      database.prepare(`
        UPDATE publication_commands
        SET state_tag = ?, reason = ?,
          attempts = CASE WHEN ? THEN MAX(0, attempts - 1) ELSE attempts END,
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
      `).run(retry ? 'Pending' : 'Failed', writesDisabled ? null : input.reason, writesDisabled ? 1 : 0, input.at, input.commandId, input.workerId, input.fence, input.at)
      recordPublicationEvent(database, {
        commandId: input.commandId,
        from: 'Running',
        to: retry ? 'Pending' : 'Failed',
        reason: input.reason,
        fence: input.fence,
        at: input.at,
      })
      if (writesDisabled) {
        resolveTaskIncidents(database, row.task_id, input.at)
      }
      else if (!retry) {
        const task = database.prepare(`
          UPDATE tasks
          SET state_tag = 'Failed', reason = ?, command_id = NULL, updated_at = ?
          WHERE id = ? AND state_tag = 'Publishing' AND command_id = ?
        `).run(input.reason, input.at, row.task_id, input.commandId)
        if (task.changes === 1) {
          recordTransition(database, {
            taskId: row.task_id,
            from: 'Publishing',
            to: 'Failed',
            reason: input.reason,
            fence: row.task_fence,
            at: input.at,
          })
          recordTaskIncident(database, row.task_id, input.reason, input.at)
        }
      }
      database.exec('COMMIT')
      return retry ? 'Retrying' : 'Failed'
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const getAgentControl = (): StoredAgentControl => {
    const row = database.prepare('SELECT state_tag, updated_at FROM agent_control WHERE singleton = 1').get() as {
      state_tag: 'Running' | 'Paused'
      updated_at: string
    }
    return row.state_tag === 'Running'
      ? { _tag: 'Running' }
      : { _tag: 'Paused', pausedAt: row.updated_at }
  }

  const restartRequestFromRow = (row: RestartRequestRow): RestartRequest => {
    const operation: RestartOperation = row.operation_tag === 'Restart'
      ? { _tag: 'Restart' }
      : row.target_commit !== null
        ? { _tag: 'Update', targetCommit: row.target_commit, preparation: row.preparation_tag }
        : (() => { throw new Error('An Update request needs its target commit.') })()
    const base = {
      id: row.id,
      source: row.source_tag,
      operation,
      requestedAt: row.requested_at,
    }
    switch (row.state_tag) {
      case 'Requested':
        return { _tag: 'Requested', ...base }
      case 'Restarting':
        if (row.restarting_at === null)
          throw new Error('A Restarting request needs its restart time.')
        return { _tag: 'Restarting', ...base, restartingAt: row.restarting_at }
      case 'Completed':
        if (row.restarting_at === null || row.completed_at === null)
          throw new Error('A Completed Restart request needs restart and completion times.')
        return {
          _tag: 'Completed',
          ...base,
          restartingAt: row.restarting_at,
          completedAt: row.completed_at,
        }
      case 'ActionRequired':
        if (row.action_required_at === null || row.reason === null)
          throw new Error('An Action required Restart request needs its time and reason.')
        return {
          _tag: 'ActionRequired',
          ...base,
          actionRequiredAt: row.action_required_at,
          reason: row.reason,
        }
    }
  }

  const restartRequestById = (id: string): RestartRequest | null => {
    const row = database.prepare(`
      SELECT id, source_tag, operation_tag, target_commit, preparation_tag, state_tag, requested_at, restarting_at, completed_at, action_required_at, reason
      FROM restart_requests WHERE id = ?
    `).get(id) as RestartRequestRow | undefined
    return row === undefined
      ? null
      : restartRequestFromRow(row)
  }

  const getRestartRequest = (): RestartRequest | null => {
    const row = database.prepare(`
      SELECT id, source_tag, operation_tag, target_commit, preparation_tag, state_tag, requested_at, restarting_at, completed_at, action_required_at, reason
      FROM restart_requests ORDER BY rowid DESC LIMIT 1
    `).get() as RestartRequestRow | undefined
    return row === undefined
      ? null
      : restartRequestFromRow(row)
  }

  const activeRestartRequest = (): RestartRequest | null => {
    const row = database.prepare(`
      SELECT id, source_tag, operation_tag, target_commit, preparation_tag, state_tag, requested_at, restarting_at, completed_at, action_required_at, reason
      FROM restart_requests WHERE state_tag IN ('Requested', 'Restarting') LIMIT 1
    `).get() as RestartRequestRow | undefined
    return row === undefined
      ? null
      : restartRequestFromRow(row)
  }

  const requestRestart: JournalStore['requestRestart'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const active = activeRestartRequest()
      if (active !== null) {
        database.exec('COMMIT')
        return active
      }
      database.prepare(`
        INSERT INTO restart_requests (id, source_tag, operation_tag, target_commit, preparation_tag, state_tag, requested_at)
        VALUES (?, ?, ?, ?, ?, 'Requested', ?)
      `).run(
        input.id,
        input.source,
        input.operation._tag,
        input.operation._tag === 'Update'
          ? input.operation.targetCommit
          : null,
        input.operation._tag === 'Update'
          ? input.operation.preparation
          : 'Ready',
        input.at,
      )
      const created = restartRequestById(input.id)
      if (created === null)
        throw new Error('The Restart request was not stored.')
      database.exec('COMMIT')
      return created
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const finishUpdatePreparation: JournalStore['finishUpdatePreparation'] = (input) => {
    const result = input._tag === 'Ready'
      ? database.prepare(`UPDATE restart_requests SET preparation_tag = 'Ready'
          WHERE id = ? AND operation_tag = 'Update' AND preparation_tag = 'Pending' AND state_tag = 'Requested'`).run(input.id)
      : database.prepare(`UPDATE restart_requests SET state_tag = 'ActionRequired', action_required_at = ?, reason = ?
          WHERE id = ? AND operation_tag = 'Update' AND preparation_tag = 'Pending' AND state_tag = 'Requested'`).run(input.at, input.reason, input.id)
    const request = restartRequestById(input.id)
    if (result.changes !== 0)
      return request
    return input._tag === 'Ready' && request?.operation._tag === 'Update' && request.operation.preparation === 'Ready'
      && request._tag !== 'ActionRequired'
      ? request
      : null
  }

  /**
   * Begins only while the drain is complete.
   *
   * An Update prepares its checkout for minutes after the drain. A comment
   * Publication can start in that time, and stopping then cuts it off.
   */
  const beginRestart: JournalStore['beginRestart'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = isSafeToRestart(input.at)
        ? database.prepare(`
            UPDATE restart_requests
            SET state_tag = 'Restarting', restarting_at = ?, process_id = ?
            WHERE id = ? AND state_tag = 'Requested' AND (operation_tag = 'Restart' OR preparation_tag = 'Ready')
          `).run(input.at, input.processId, input.id)
        : { changes: 0 }
      database.exec('COMMIT')
      return result.changes === 0
        ? null
        : restartRequestById(input.id)
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const completeRestart: JournalStore['completeRestart'] = (at) => {
    const restarting = activeRestartRequest()
    if (restarting?._tag !== 'Restarting')
      return null
    database.prepare(`
      UPDATE restart_requests SET state_tag = 'Completed', completed_at = ?
      WHERE id = ? AND state_tag = 'Restarting'
    `).run(at, restarting.id)
    return restartRequestById(restarting.id)
  }

  const requireRestartAction: JournalStore['requireRestartAction'] = (input) => {
    const result = database.prepare(`
      UPDATE restart_requests
      SET state_tag = 'ActionRequired', action_required_at = ?, reason = ?
      WHERE id = ? AND state_tag = 'Requested'
    `).run(input.at, input.reason, input.id)
    return result.changes === 0
      ? null
      : restartRequestById(input.id)
  }

  /**
   * A Dismissal is a decision about the Item, not about one head commit.
   *
   * Cancelling live work is part of dismissing: leaving an agent running on an
   * Item that is never going to be acted on spends the budget it saves.
   */
  const dismissItem: JournalStore['dismissItem'] = (input) => {
    const row = database.prepare(`
      SELECT subjects.id AS subject_id
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ?
    `).get(input.repository, input.itemNumber) as { subject_id: number } | undefined
    if (row === undefined) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }

    database.exec('BEGIN IMMEDIATE')
    try {
      const inserted = database.prepare(`
        INSERT OR IGNORE INTO item_dismissals (subject_id, dismissed_at) VALUES (?, ?)
      `).run(row.subject_id, input.at)
      cancelSubjectTasks(database, row.subject_id, input.at, 'The item is dismissed.')
      database.exec('COMMIT')
      return {
        _tag: inserted.changes === 1
          ? 'Dismissed'
          : 'Duplicate',
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Restoring queues nothing by itself.
   *
   * The next observation replans the Item from its current state, which is the
   * one path that decides what it needs. Queueing here would guess.
   */
  const restoreItem: JournalStore['restoreItem'] = (input) => {
    const row = database.prepare(`
      SELECT subjects.id AS subject_id
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ?
    `).get(input.repository, input.itemNumber) as { subject_id: number } | undefined
    if (row === undefined) {
      return {
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }
    }
    const removed = database.prepare('DELETE FROM item_dismissals WHERE subject_id = ?').run(row.subject_id)
    return {
      _tag: removed.changes === 1
        ? 'Restored'
        : 'Duplicate',
    }
  }

  const getSelectionMode = (): SelectionMode => selectionMode(database)

  /**
   * Switching to Manual leaves running work alone. Queued reviews without
   * Approval are superseded on the next observation, as Pause does.
   */
  const setSelectionMode = (mode: SelectionMode): SelectionMode => {
    database.prepare('UPDATE agent_control SET selection_mode = ? WHERE singleton = 1').run(mode)
    return getSelectionMode()
  }

  const pauseAgents = (at: string): StoredAgentControl => {
    database.prepare(`
      UPDATE agent_control SET state_tag = 'Paused', updated_at = ?
      WHERE singleton = 1 AND state_tag = 'Running'
    `).run(at)
    return getAgentControl()
  }

  /**
   * Pausing one repository stops new claims for it. In-flight work finishes and
   * publishes, matching how the global pause behaves.
   */
  const setRepositoryPaused = (github: string, paused: boolean): boolean => {
    const result = database.prepare(`
      UPDATE repositories SET paused = ? WHERE github = ?
    `).run(paused ? 1 : 0, github)
    return result.changes > 0
  }

  /**
   * The last gate before any GitHub write leaves the process.
   *
   * A repository the controller has never been trusted to write to answers
   * false, whatever discovery, policy, or an agent believes. An unknown
   * repository answers false too, because a write to something the journal
   * cannot name is the case this exists to stop.
   */
  const mayWriteRepository = (github: string): boolean => {
    const row = database.prepare(`
      SELECT writes_enabled FROM repositories WHERE github = ?
    `).get(github) as { writes_enabled: number } | undefined
    return row?.writes_enabled === 1
  }

  const setRepositoryWritesEnabled = (github: string, writesEnabled: boolean): boolean => {
    const result = database.prepare(`
      UPDATE repositories SET writes_enabled = ? WHERE github = ?
    `).run(writesEnabled ? 1 : 0, github)
    return result.changes > 0
  }

  const listTrustedContributors = (): TrustedContributor[] => (database.prepare(`
    SELECT login, enabled, updated_at
    FROM trusted_contributors
    ORDER BY login COLLATE NOCASE
  `).all() as unknown as Array<{ login: string, enabled: number, updated_at: string }>).map(row => ({
    login: row.login,
    enabled: row.enabled === 1,
    updatedAt: row.updated_at,
  }))

  const isTrustedContributor = (login: string): boolean => isTrustedContributorRow(database, login)

  const openRepositoriesForAuthor = (login: string): string[] => (database.prepare(`
    SELECT DISTINCT repositories.github
    FROM subjects
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    WHERE repositories.enabled = 1
      AND repositories.ownership != 'external'
      AND json_extract(revisions.payload, '$.state') = 'open'
      AND lower(json_extract(revisions.payload, '$.author')) = lower(?)
    ORDER BY repositories.github
  `).all(login) as unknown as Array<{ github: string }>).map(row => row.github)

  const supersedeUnapprovedAuthorReviews = (login: string, at: string): void => {
    const queued = database.prepare(`
      SELECT worker_tasks.id, worker_tasks.fence, repositories.policy_json
      FROM worker_tasks
      JOIN subjects ON subjects.id = worker_tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = worker_tasks.revision_id
      WHERE worker_tasks.kind = 'adversarial_review'
        AND worker_tasks.state_tag = 'Queued'
        AND lower(json_extract(revisions.payload, '$.author')) = lower(?)
        AND NOT EXISTS (
          SELECT 1 FROM pull_request_approvals
          WHERE pull_request_approvals.subject_id = worker_tasks.subject_id
            AND pull_request_approvals.revision_id = worker_tasks.revision_id
            AND pull_request_approvals.kind = 'review'
        )
    `).all(login) as unknown as Array<{ id: string, fence: number, policy_json: string }>
    for (const row of queued) {
      const mapping = JSON.parse(row.policy_json) as RepositoryMapping
      if (isTrustedAuthor(mapping, login))
        continue
      const updated = database.prepare(`
        UPDATE worker_tasks
        SET state_tag = 'Superseded', reason = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Queued'
      `).run(REVIEW_NOT_READY_REASON, at, row.id)
      if (updated.changes === 1) {
        recordWorkerTransition(database, {
          taskId: row.id,
          from: 'Queued',
          to: 'Superseded',
          reason: REVIEW_NOT_READY_REASON,
          fence: row.fence,
          at,
        })
      }
    }
  }

  const setTrustedContributor: JournalStore['setTrustedContributor'] = (login, enabled, at) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      database.prepare(`
        INSERT INTO trusted_contributors (login, enabled, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(login) DO UPDATE SET
          login = excluded.login,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at
      `).run(login, enabled ? 1 : 0, at)
      if (!enabled)
        supersedeUnapprovedAuthorReviews(login, at)
      const affectedRepositories = openRepositoriesForAuthor(login)
      const contributors = listTrustedContributors()
      database.exec('COMMIT')
      return { contributors, affectedRepositories }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const removeTrustedContributor: JournalStore['removeTrustedContributor'] = (login, at) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      database.prepare('DELETE FROM trusted_contributors WHERE lower(login) = lower(?)').run(login)
      supersedeUnapprovedAuthorReviews(login, at)
      const affectedRepositories = openRepositoriesForAuthor(login)
      const contributors = listTrustedContributors()
      database.exec('COMMIT')
      return { contributors, affectedRepositories }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const resumeAgents = (at: string): StoredAgentControl => {
    database.prepare(`
      UPDATE agent_control SET state_tag = 'Running', updated_at = ?
      WHERE singleton = 1 AND state_tag = 'Paused'
    `).run(at)
    return getAgentControl()
  }

  /**
   * A Restart drains the terminal comments queued before it was requested.
   *
   * Gate refreshes keep queueing comments while CI results arrive. A wait for
   * an empty queue held one Update for 22 minutes. A comment queued later
   * stays Pending in the journal, and the next process publishes it.
   * `updated_at` moves on every return to Pending, so a requeued comment
   * counts as new too. A comment held by a GitHub rate limit waits only after
   * its retry time, because no process can publish it before then.
   */
  const isSafeToRestart: JournalStore['isSafeToRestart'] = (at = '') => {
    const queuedBefore = activeRestartRequest()?.requestedAt ?? null
    const row = database.prepare(`
      SELECT (
        EXISTS (
          SELECT 1 FROM tasks
          WHERE state_tag = 'Publishing'
            OR (state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?))
        )
        OR EXISTS (
          SELECT 1 FROM worker_tasks
          WHERE state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?)
        )
        OR EXISTS (
          SELECT 1 FROM routine_runs
          WHERE state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?)
        )
        OR EXISTS (
          SELECT 1 FROM publication_commands
          WHERE state_tag = 'Pending'
            OR (state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?))
        )
        OR EXISTS (
          SELECT 1 FROM review_status_commands
          WHERE (state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?))
            OR (state_tag = 'Pending' AND phase = 'terminal' AND (? IS NULL OR updated_at <= ?)
              AND (retry_at IS NULL OR retry_at <= ?))
        )
        OR EXISTS (
          SELECT 1 FROM issue_triage_comment_commands
          WHERE state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?)
        )
        OR EXISTS (
          SELECT 1 FROM candidate_issue_commands
          WHERE state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?)
        )
        OR EXISTS (
          SELECT 1 FROM routine_report_commands
          WHERE state_tag = 'Running' AND (lease_expires_at IS NULL OR lease_expires_at > ?)
        )
        OR EXISTS (
          SELECT 1 FROM package_release_notes
          WHERE json_extract(state, '$._tag') = 'Running' AND json_extract(state, '$.leaseExpiresAt') > ?
        )
      ) AS busy
    `).get(at, at, at, at, at, queuedBefore, queuedBefore, at, at, at, at, at) as { busy: number }
    return row.busy === 0
  }

  const prepareForRestart: JournalStore['prepareForRestart'] = (at) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const terminalRows = database.prepare(`
        SELECT id, fence FROM review_status_commands
        WHERE state_tag = 'Running' AND phase = 'terminal' AND lease_expires_at <= ?
      `).all(at) as unknown as Array<{ id: string, fence: number }>
      const progressRows = database.prepare(`
        SELECT id, fence FROM review_status_commands
        WHERE state_tag = 'Running' AND phase != 'terminal' AND lease_expires_at <= ?
      `).all(at) as unknown as Array<{ id: string, fence: number }>
      database.prepare(`
        UPDATE review_status_commands
        SET state_tag = 'Pending', outcome_unknown = 1,
          reason = 'The automated review did not finish before the Restart request.',
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE state_tag = 'Running' AND phase = 'terminal' AND lease_expires_at <= ?
      `).run(at, at)
      terminalRows.forEach(row => recordReviewStatusEvent(database, {
        commandId: row.id,
        event: 'LeaseRecovered',
        from: 'Running',
        to: 'Pending',
        reason: 'The automated review did not finish before the Restart request.',
        fence: row.fence,
        at,
      }))
      database.prepare(`
        UPDATE review_status_commands
        SET state_tag = 'Superseded',
          reason = 'The automated review did not finish before the Restart request.',
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE state_tag = 'Running' AND phase != 'terminal' AND lease_expires_at <= ?
      `).run(at, at)
      progressRows.forEach(row => recordReviewStatusEvent(database, {
        commandId: row.id,
        event: 'RestartSuperseded',
        from: 'Running',
        to: 'Superseded',
        reason: 'The automated review did not finish before the Restart request.',
        fence: row.fence,
        at,
      }))
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    return isSafeToRestart(at)
  }

  const listWorkflowEvents: JournalStore['listWorkflowEvents'] = (input = {}) => {
    const limit = Math.max(1, Math.min(1_000, input.limit ?? 200))
    const conditions: string[] = []
    const parameters: Array<string | number> = []
    if (input.stream !== undefined) {
      conditions.push('stream = ?')
      parameters.push(input.stream)
    }
    if (input.since !== undefined) {
      conditions.push('occurred_at >= ?')
      parameters.push(input.since)
    }
    if (input.failures === true)
      conditions.push(workflowFailureCondition)
    const where = conditions.length === 0
      ? ''
      : `WHERE ${conditions.join(' AND ')}`
    const rows = database.prepare(`
      SELECT * FROM workflow_events ${where}
      ORDER BY occurred_at DESC, id DESC LIMIT ?
    `).all(...parameters, limit)
    return (rows as unknown as Array<{
      id: number
      stream: WorkflowEventStream
      event: string
      entity_id: string
      repository: string | null
      item_number: number | null
      revision_id: string | null
      task_id: string | null
      from_state: string | null
      to_state: string
      reason: string | null
      attempt: number
      fence: number
      duration_ms: number | null
      usage: string | null
      occurred_at: string
    }>).map(row => ({
      id: row.id,
      stream: row.stream,
      event: row.event,
      entityId: row.entity_id,
      repository: row.repository,
      itemNumber: row.item_number,
      revisionId: row.revision_id,
      taskId: row.task_id,
      from: row.from_state,
      to: row.to_state,
      reason: row.reason,
      attempt: row.attempt,
      fence: row.fence,
      durationMilliseconds: row.duration_ms,
      usage: row.usage === null
        ? null
        : JSON.parse(row.usage) as AgentTokenUsage,
      occurredAt: row.occurred_at,
    }))
  }

  const groupWorkflowFailures: JournalStore['groupWorkflowFailures'] = ({ since }) => {
    const rows = database.prepare(`
      WITH failures AS (
        SELECT id, stream, event, to_state, substr(reason, 1, 80) AS reason_key, attempt,
          entity_id, repository, item_number, occurred_at
        FROM workflow_events WHERE occurred_at >= ? AND ${workflowFailureCondition}
      ), ranked AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY stream, event, to_state, reason_key ORDER BY occurred_at DESC, id DESC) AS position,
          COUNT(*) OVER (PARTITION BY stream, event, to_state, reason_key) AS count,
          SUM(CASE WHEN attempt > 1 THEN 1 ELSE 0 END) OVER (PARTITION BY stream, event, to_state, reason_key) AS retried,
          MAX(occurred_at) OVER (PARTITION BY stream, event, to_state, reason_key) AS newest
        FROM failures
      )
      SELECT * FROM ranked WHERE position <= 3
      ORDER BY count DESC, newest DESC, stream, event, to_state, reason_key, position
    `).all(since) as unknown as Array<{
      id: number
      stream: WorkflowEventStream
      event: string
      to_state: string
      reason_key: string | null
      entity_id: string
      repository: string | null
      item_number: number | null
      occurred_at: string
      position: number
      count: number
      retried: number
      newest: string
    }>
    const groups: WorkflowFailureGroup[] = []
    for (const row of rows) {
      const example = {
        id: row.id,
        entityId: row.entity_id,
        repository: row.repository,
        itemNumber: row.item_number,
        occurredAt: row.occurred_at,
      }
      if (row.position > 1) {
        groups.at(-1)?.examples.push(example)
        continue
      }
      groups.push({
        stream: row.stream,
        event: row.event,
        to: row.to_state,
        reason: row.reason_key,
        count: row.count,
        retried: row.retried,
        newestOccurredAt: row.newest,
        examples: [example],
      })
    }
    return groups
  }

  const providerFailureThreshold = 3
  const providerCircuitCooldownMilliseconds = 5 * 60_000

  const listProviderCircuits: JournalStore['listProviderCircuits'] = () =>
    (database.prepare(`
      SELECT * FROM provider_circuits
      WHERE provider IN ('codex', 'opencode')
      ORDER BY updated_at DESC, id
    `).all() as unknown as ProviderCircuitRow[]).map(providerCircuitFromRow)

  const providerCanStart: JournalStore['providerCanStart'] = (input) => {
    const modelClause = input.model === undefined
      ? ''
      : 'AND (model = ? OR (failure_class = \'usage_limit\' AND substr(model, 1, instr(model, \'/\')) = ?))'
    const parameters = input.model === undefined
      ? [input.provider, input.credential]
      : [
          input.provider,
          input.credential,
          input.model,
          input.model.slice(0, input.model.indexOf('/') + 1),
        ]
    const rows = database.prepare(`
      SELECT * FROM provider_circuits
      WHERE provider = ? AND credential = ? ${modelClause}
    `).all(...parameters) as unknown as ProviderCircuitRow[]
    return !rows.some(row =>
      (row.state_tag === 'Open' && Date.parse(row.retry_at ?? input.at) > Date.parse(input.at))
      || (row.state_tag === 'HalfOpen' && Date.parse(row.canary_lease_expires_at ?? input.at) > Date.parse(input.at)),
    )
  }

  const reserveProviderStart: JournalStore['reserveProviderStart'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const readRows = (): ProviderCircuitRow[] => database.prepare(`
        SELECT * FROM provider_circuits
        WHERE provider = ? AND credential = ?
          AND (model = ? OR (failure_class = 'usage_limit' AND substr(model, 1, instr(model, '/')) = ?))
        ORDER BY updated_at, id
      `).all(input.provider, input.credential, input.model, input.model.slice(0, input.model.indexOf('/') + 1)) as unknown as ProviderCircuitRow[]

      for (const row of readRows()) {
        if (row.state_tag !== 'HalfOpen' || Date.parse(row.canary_lease_expires_at ?? input.at) > Date.parse(input.at))
          continue
        const retryAt = input.at
        const changed = database.prepare(`
          UPDATE provider_circuits
          SET state_tag = 'Open', retry_at = ?, canary_worker_id = NULL,
            canary_lease_expires_at = NULL, updated_at = ?
          WHERE id = ? AND state_tag = 'HalfOpen' AND canary_fence = ?
            AND canary_lease_expires_at <= ?
        `).run(retryAt, input.at, row.id, row.canary_fence, input.at).changes === 1
        if (changed) {
          const recovered = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
            .get(row.id) as unknown as ProviderCircuitRow
          recordProviderCircuitEvent(database, recovered, 'CanaryLeaseRecovered', 'HalfOpen', 'Open', input.at, 'The provider canary lease expired.')
        }
      }

      const rows = readRows()
      const activeCanary = rows.find(row => row.state_tag === 'HalfOpen')
      if (activeCanary !== undefined) {
        database.exec('COMMIT')
        return {
          _tag: 'Paused',
          retryAt: activeCanary.canary_lease_expires_at ?? input.at,
          reason: 'Another Agent Task owns the provider health canary.',
        }
      }
      const blocked = rows
        .filter(row => row.state_tag === 'Open' && Date.parse(row.retry_at ?? input.at) > Date.parse(input.at))
        .sort((left, right) => (right.retry_at ?? '').localeCompare(left.retry_at ?? ''))[0]
      if (blocked !== undefined) {
        database.exec('COMMIT')
        return {
          _tag: 'Paused',
          retryAt: blocked.retry_at ?? input.at,
          reason: 'The Agent provider circuit is open.',
        }
      }
      const eligible = rows.find(row => row.state_tag === 'Open')
      if (eligible === undefined) {
        database.exec('COMMIT')
        return { _tag: 'Allowed', canary: null }
      }
      const fence = eligible.canary_fence + 1
      const leaseExpiresAt = new Date(Date.parse(input.at) + input.leaseMilliseconds).toISOString()
      const claimed = database.prepare(`
        UPDATE provider_circuits
        SET state_tag = 'HalfOpen', retry_at = NULL, canary_worker_id = ?,
          canary_fence = ?, canary_lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Open' AND retry_at <= ? AND canary_fence = ?
      `).run(input.workerId, fence, leaseExpiresAt, input.at, eligible.id, input.at, eligible.canary_fence).changes === 1
      if (!claimed)
        throw new Error(`Provider canary claim lost for ${eligible.id}.`)
      const claimedRow = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
        .get(eligible.id) as unknown as ProviderCircuitRow
      recordProviderCircuitEvent(database, claimedRow, 'CanaryClaimed', 'Open', 'HalfOpen', input.at)
      database.exec('COMMIT')
      return {
        _tag: 'Allowed',
        canary: { circuitId: eligible.id, workerId: input.workerId, fence },
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const renewProviderStart: JournalStore['renewProviderStart'] = (input) => {
    const leaseExpiresAt = new Date(Date.parse(input.at) + input.leaseMilliseconds).toISOString()
    return database.prepare(`
      UPDATE provider_circuits
      SET canary_lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'HalfOpen' AND canary_worker_id = ? AND canary_fence = ?
        AND canary_lease_expires_at > ?
    `).run(leaseExpiresAt, input.at, input.circuitId, input.workerId, input.fence, input.at).changes === 1
  }

  const releaseProviderStart: JournalStore['releaseProviderStart'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const changed = database.prepare(`
        UPDATE provider_circuits
        SET state_tag = 'Open', retry_at = ?, canary_worker_id = NULL,
          canary_lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'HalfOpen' AND canary_worker_id = ? AND canary_fence = ?
      `).run(input.at, input.at, input.circuitId, input.workerId, input.fence).changes === 1
      if (changed) {
        const released = database.prepare('SELECT * FROM provider_circuits WHERE id = ?').get(input.circuitId) as unknown as ProviderCircuitRow
        recordProviderCircuitEvent(database, released, 'CanaryReleased', 'HalfOpen', 'Open', input.at, 'The host interrupted the provider canary.')
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recordProviderFailure: JournalStore['recordProviderFailure'] = (input) => {
    // A rejected model variant fails identically on every attempt, so it says
    // nothing about provider health. It must not open a circuit, count a
    // failure, or keep the half-open canary it won: the release moves the
    // circuit back to an immediately claimable Open, so the probe stays
    // recoverable instead of pausing provider starts for another cooldown.
    if (input.failureClass === 'provider_config') {
      if (input.canaryCircuitId === undefined)
        return null
      database.exec('BEGIN IMMEDIATE')
      try {
        const released = database.prepare(`
          UPDATE provider_circuits
          SET state_tag = 'Open', retry_at = ?, canary_worker_id = NULL,
            canary_lease_expires_at = NULL, last_detail = ?, updated_at = ?
          WHERE id = ? AND state_tag = 'HalfOpen' AND canary_worker_id = ? AND canary_fence = ?
        `).run(input.at, input.detail, input.at, input.canaryCircuitId, input.workerId ?? null, input.canaryFence ?? null).changes === 1
        if (!released) {
          database.exec('COMMIT')
          return null
        }
        const row = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
          .get(input.canaryCircuitId) as unknown as ProviderCircuitRow
        recordProviderCircuitEvent(database, row, 'CanaryReleased', 'HalfOpen', 'Open', input.at, input.detail)
        database.exec('COMMIT')
        return providerCircuitFromRow(row)
      }
      catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
    }
    const id = input.canaryCircuitId ?? digest(`${input.provider}:${input.credential}:${input.model}:${input.failureClass}`)
    const usageLimit = input.failureClass === 'usage_limit'
    const detail = usageLimit
      ? 'The Agent provider reached its usage limit.'
      : `The Agent provider reported a ${input.failureClass.replace('_', ' ')} failure.`
    database.exec('BEGIN IMMEDIATE')
    try {
      const existing = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
        .get(id) as unknown as ProviderCircuitRow | undefined
      if (existing === undefined) {
        if (input.canaryCircuitId !== undefined)
          throw new Error(`Provider canary circuit ${input.canaryCircuitId} no longer exists.`)
        database.prepare(`
          INSERT INTO provider_circuits (
            id, provider, credential, model, failure_class, state_tag, failures,
            retry_at, canary_worker_id, canary_fence, canary_lease_expires_at,
            last_detail, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL, 0, NULL, ?, ?)
        `).run(id, input.provider, input.credential, input.model, input.failureClass, usageLimit ? 'Open' : 'Closed', usageLimit
          ? new Date(Date.parse(input.at) + 5 * 60 * 60_000).toISOString()
          : null, detail, input.at)
        const inserted = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
          .get(id) as unknown as ProviderCircuitRow
        recordProviderCircuitEvent(database, inserted, 'FailureObserved', null, usageLimit ? 'Open' : 'Closed', input.at, detail)
        database.exec('COMMIT')
        return providerCircuitFromRow(inserted)
      }

      const failures = existing.failures + 1
      const canaryFailed = existing.state_tag === 'HalfOpen'
        && existing.canary_worker_id === input.workerId
        && existing.canary_fence === input.canaryFence
      const shouldOpen = usageLimit || canaryFailed || (existing.state_tag === 'Closed' && failures >= providerFailureThreshold)
      const retryAt = shouldOpen
        ? new Date(Date.parse(input.at) + (usageLimit
            ? 5 * 60 * 60_000
            : providerCircuitCooldownMilliseconds)).toISOString()
        : existing.retry_at
      database.prepare(`
        UPDATE provider_circuits
        SET state_tag = ?, failures = ?, retry_at = ?,
          canary_worker_id = CASE WHEN ? = 'Open' THEN NULL ELSE canary_worker_id END,
          canary_lease_expires_at = CASE WHEN ? = 'Open' THEN NULL ELSE canary_lease_expires_at END,
          last_detail = ?, updated_at = ?
        WHERE id = ?
      `).run(
        shouldOpen ? 'Open' : existing.state_tag,
        failures,
        retryAt,
        shouldOpen ? 'Open' : existing.state_tag,
        shouldOpen ? 'Open' : existing.state_tag,
        detail,
        input.at,
        id,
      )
      const updated = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
        .get(id) as unknown as ProviderCircuitRow
      recordProviderCircuitEvent(
        database,
        updated,
        shouldOpen ? 'Opened' : 'FailureObserved',
        existing.state_tag,
        updated.state_tag,
        input.at,
        detail,
      )
      database.exec('COMMIT')
      return providerCircuitFromRow(updated)
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const closeStaleUsageLimitCircuits: JournalStore['closeStaleUsageLimitCircuits'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const rows = database.prepare(`
        SELECT * FROM provider_circuits
        WHERE provider = ? AND credential = ? AND failure_class = 'usage_limit'
          AND state_tag = 'Open' AND updated_at < ?
      `).all(input.provider, input.credential, input.readAt) as unknown as ProviderCircuitRow[]
      let changed = 0
      for (const row of rows) {
        const updated = database.prepare(`
          UPDATE provider_circuits
          SET state_tag = 'Closed', failures = 0, retry_at = NULL,
            canary_worker_id = NULL, canary_lease_expires_at = NULL, updated_at = ?
          WHERE id = ? AND state_tag = 'Open'
        `).run(input.at, row.id).changes === 1
        if (!updated)
          continue
        changed += 1
        const closed = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
          .get(row.id) as unknown as ProviderCircuitRow
        recordProviderCircuitEvent(database, closed, 'Closed', row.state_tag, 'Closed', input.at, 'The provider reported that usage is allowed.')
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recordProviderSuccess: JournalStore['recordProviderSuccess'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const rows = database.prepare(`
        SELECT * FROM provider_circuits
        WHERE provider = ? AND credential = ?
          AND (model = ? OR (failure_class = 'usage_limit' AND substr(model, 1, instr(model, '/')) = ?))
          ${input.canaryCircuitId === undefined
            ? ''
            : 'AND id = ?'}
      `).all(
        input.provider,
        input.credential,
        input.model,
        input.model.slice(0, input.model.indexOf('/') + 1),
        ...(input.canaryCircuitId === undefined
          ? []
          : [input.canaryCircuitId]),
      ) as unknown as ProviderCircuitRow[]
      const ownsCanary = rows.some(row => row.state_tag === 'HalfOpen'
        && row.canary_worker_id === input.workerId
        && row.canary_fence === input.canaryFence)
      let changed = 0
      for (const row of rows) {
        const mayClose = input.canaryCircuitId === undefined
          ? row.state_tag === 'Closed'
          : ownsCanary && row.id === input.canaryCircuitId
        if (!mayClose || (row.state_tag === 'Closed' && row.failures === 0))
          continue
        const updated = database.prepare(`
          UPDATE provider_circuits
          SET state_tag = 'Closed', failures = 0, retry_at = NULL,
            canary_worker_id = NULL, canary_lease_expires_at = NULL, updated_at = ?
          WHERE id = ?
        `).run(input.at, row.id).changes === 1
        if (!updated)
          continue
        changed += 1
        const closed = database.prepare('SELECT * FROM provider_circuits WHERE id = ?')
          .get(row.id) as unknown as ProviderCircuitRow
        recordProviderCircuitEvent(database, closed, 'Closed', row.state_tag, 'Closed', input.at)
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const getStats: JournalStore['getStats'] = (range, generatedAt) => {
    const from = Date.parse(range.from)
    const to = Date.parse(range.to)
    const queryFrom = new Date(from - (to - from)).toISOString()
    const facts: StatsFact[] = []

    const triageRows = database.prepare(`
      SELECT started_at, completed_at, outcome_tag, reason, repositories.github AS repository
      FROM pull_request_triage_runs
      JOIN subjects ON subjects.id = pull_request_triage_runs.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE completed_at >= ? AND completed_at < ?
    `).all(queryFrom, range.to) as unknown as Array<{
      repository: string
      started_at: string
      completed_at: string
      outcome_tag: 'ReviewRequired' | 'ReviewSkipped' | 'ReviewRequiredAfterFailure'
      reason: string
    }>
    facts.push(...triageRows.map(row => ({
      _tag: 'PullRequestTriage' as const,
      repository: row.repository,
      at: row.completed_at,
      startedAt: row.started_at,
      outcome: row.outcome_tag,
      decidedBy: triageDecider(row.reason)._tag === 'Rule'
        ? 'rule' as const
        : 'model' as const,
    })))

    const reviewRows = database.prepare(`
      SELECT review_runs.started_at, review_runs.completed_at,
        COALESCE(review_gate_projections.outcome_tag, review_runs.outcome_tag) AS outcome_tag,
        review_runs.findings, repositories.github AS repository
      FROM review_runs
      JOIN subjects ON subjects.id = review_runs.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      LEFT JOIN review_gate_projections ON review_gate_projections.review_run_id = review_runs.id
      WHERE completed_at >= ? AND completed_at < ?
        AND NOT EXISTS (
          SELECT 1 FROM review_runs AS settlement
          WHERE settlement.supersedes_review_run_id = review_runs.id
        )
    `).all(queryFrom, range.to) as unknown as Array<{
      repository: string
      started_at: string
      completed_at: string
      outcome_tag: 'Ready' | 'Pending' | 'Blocked'
      findings: string
    }>
    facts.push(...reviewRows.map((row) => {
      const findings = JSON.parse(row.findings) as ReviewFinding[]
      return {
        _tag: 'Review' as const,
        repository: row.repository,
        at: row.completed_at,
        startedAt: row.started_at,
        outcome: row.outcome_tag,
        findings: findings.filter(finding => finding._tag === 'Open').length,
      }
    }))

    const taskRows = database.prepare(`
      SELECT
        tasks.kind,
        repositories.github AS repository,
        terminal.to_tag,
        terminal.created_at,
        (
          SELECT MAX(started.created_at) FROM task_transitions AS started
          WHERE started.task_id = tasks.id AND started.to_tag = 'Running'
            AND started.created_at <= terminal.created_at
        ) AS started_at
      FROM task_transitions AS terminal
      JOIN tasks ON tasks.id = terminal.task_id
      JOIN subjects ON subjects.id = tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE terminal.to_tag IN ('Completed', 'ActionRequired', 'Failed', 'Superseded')
        AND terminal.created_at >= ? AND terminal.created_at < ?
      UNION ALL
      SELECT
        worker_tasks.kind,
        repositories.github AS repository,
        terminal.to_tag,
        terminal.created_at,
        (
          SELECT MAX(started.created_at) FROM worker_task_transitions AS started
          WHERE started.task_id = worker_tasks.id AND started.to_tag = 'Running'
            AND started.created_at <= terminal.created_at
        ) AS started_at
      FROM worker_task_transitions AS terminal
      JOIN worker_tasks ON worker_tasks.id = terminal.task_id
      JOIN subjects ON subjects.id = worker_tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE worker_tasks.kind = 'issue_triage'
        AND terminal.to_tag IN ('Completed', 'ActionRequired', 'Failed', 'Superseded')
        AND terminal.created_at >= ? AND terminal.created_at < ?
    `).all(queryFrom, range.to, queryFrom, range.to) as unknown as Array<{
      repository: string
      kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_triage' | 'issue_work'
      to_tag: 'Completed' | 'ActionRequired' | 'Failed' | 'Superseded'
      created_at: string
      started_at: string | null
    }>
    const taskWork = (kind: typeof taskRows[number]['kind']): StatsTaskKind => kind === 'resolve_conflict'
      ? 'conflict_resolution'
      : kind
    facts.push(...taskRows.map(row => ({
      _tag: 'Task' as const,
      repository: row.repository,
      at: row.created_at,
      startedAt: row.started_at,
      work: taskWork(row.kind),
      outcome: row.to_tag,
    })))

    const publicationRows = database.prepare(`
      SELECT
        tasks.kind,
        repositories.github AS repository,
        subjects.github_number,
        publication_commands.changed_files,
        publication_commands.published_at
      FROM publication_commands
      JOIN tasks ON tasks.id = publication_commands.task_id
      JOIN subjects ON subjects.id = tasks.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE publication_commands.state_tag = 'Published'
        AND publication_commands.published_at >= ? AND publication_commands.published_at < ?
    `).all(queryFrom, range.to) as unknown as Array<{
      kind: 'resolve_conflict' | 'review_fix' | 'baseline_repair' | 'issue_work'
      repository: string
      github_number: number
      changed_files: number
      published_at: string
    }>
    facts.push(...publicationRows.map(row => ({
      _tag: 'Publication' as const,
      at: row.published_at,
      repository: row.repository,
      itemNumber: row.github_number,
      work: row.kind === 'resolve_conflict'
        ? 'conflict_resolution' as const
        : row.kind,
      changedFiles: row.changed_files,
    })))

    const routineRows = database.prepare(`
      SELECT
        routines.repository,
        routine_runs.state_tag,
        routine_runs.updated_at,
        COUNT(candidates.id) AS candidates
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      LEFT JOIN candidates ON candidates.run_id = routine_runs.id
      WHERE routine_runs.state_tag IN ('Completed', 'ActionRequired', 'Failed', 'Skipped', 'Superseded')
        AND routine_runs.updated_at >= ? AND routine_runs.updated_at < ?
      GROUP BY routine_runs.id
    `).all(queryFrom, range.to) as unknown as Array<{
      repository: string
      state_tag: 'Completed' | 'ActionRequired' | 'Failed' | 'Skipped' | 'Superseded'
      updated_at: string
      candidates: number
    }>
    facts.push(...routineRows.map(row => ({
      _tag: 'Routine' as const,
      repository: row.repository,
      at: row.updated_at,
      startedAt: null,
      outcome: row.state_tag,
      candidates: row.candidates,
    })))

    const coverage = database.prepare(`
      SELECT started_at FROM stats_coverage WHERE kind = 'pull_request_triage'
    `).get() as { started_at: string }
    return buildStats({
      facts,
      generatedAt,
      range,
      triageCoverageStartedAt: coverage.started_at,
    })
  }

  const getDashboardSnapshot = (generatedAt: string): DashboardSnapshot => {
    const repositoryRows = database.prepare(`
      SELECT
        repositories.github,
        repositories.enabled,
        repositories.writes_enabled,
        repositories.ownership,
        repositories.last_attempt_at,
        repositories.last_success_at,
        repositories.last_error,
        repositories.paused,
        COUNT(subjects.id) FILTER (
          WHERE json_extract(revisions.payload, '$.state') = 'open'
        ) AS subject_count
      FROM repositories
      LEFT JOIN subjects ON subjects.repository_id = repositories.id
      LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.enabled = 1
      GROUP BY repositories.id
      ORDER BY repositories.github
    `).all() as unknown as RepositoryRow[]
    const subjectRows = database.prepare(`
      SELECT
        repositories.github AS repository,
        repositories.policy_json,
        subjects.github_number,
        subjects.kind,
        json_extract(revisions.payload, '$.state') AS state,
        json_extract(revisions.payload, '$.title') AS title,
        json_extract(revisions.payload, '$.author') AS author,
        json_extract(revisions.payload, '$.url') AS url,
        json_extract(revisions.payload, '$.createdAt') AS github_created_at,
        json_extract(revisions.payload, '$.updatedAt') AS github_updated_at,
        json_extract(revisions.payload, '$.contentDigest') AS content_digest,
        json_extract(revisions.payload, '$.draft') AS draft,
        json_extract(revisions.payload, '$.baseSha') AS base_sha,
        json_extract(revisions.payload, '$.headSha') AS head_sha,
        json_extract(revisions.payload, '$.headRepository') AS head_repository,
        json_extract(revisions.payload, '$.headRef') AS head_ref,
        json_extract(revisions.payload, '$.mergeState') AS merge_state,
        json_extract(revisions.payload, '$.mergedAt') AS merged_at,
        revisions.id AS revision_id,
        revisions.observed_at,
        (
          SELECT approved_at FROM pull_request_approvals
          WHERE subject_id = subjects.id AND revision_id = revisions.id AND kind = 'review'
        ) AS review_approved_at,
        (
          SELECT outcome_tag FROM pull_request_triage_runs
          WHERE subject_id = subjects.id AND revision_id = revisions.id
        ) AS triage_outcome,
        (
          SELECT reason FROM pull_request_triage_runs
          WHERE subject_id = subjects.id AND revision_id = revisions.id
        ) AS triage_reason,
        EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id) AS dismissed
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.enabled = 1 AND json_extract(revisions.payload, '$.state') = 'open'
      ORDER BY revisions.observed_at DESC
    `).all() as unknown as DashboardSubjectRow[]
    const repositories: RepositoryStatus[] = repositoryRows.map(row => ({
      github: row.github,
      enabled: row.enabled === 1,
      writesEnabled: row.writes_enabled === 1,
      ownership: row.ownership,
      lastAttemptAt: row.last_attempt_at,
      lastSuccessAt: row.last_success_at,
      lastError: row.last_error,
      paused: row.paused === 1,
      subjectCount: row.subject_count,
    }))
    const incidents = listIncidents()
    const status = repositories.some(repository => repository.lastError !== null) || incidents.length > 0
      ? 'degraded'
      : repositories.some(repository => repository.lastSuccessAt === null)
        ? 'starting'
        : 'ready'
    const items = subjectRows.map(row => subjectFromRow(database, row))
    const tasks = taskRows(database).map(taskFromRow)
    const routines = listRoutines()
    const latestRoutineRuns = (database.prepare(`
      SELECT routine_runs.*, routines.repository AS repository, routines.name AS name
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      WHERE routine_runs.id IN (
        SELECT id FROM routine_runs ORDER BY scheduled_for DESC LIMIT 50
      ) OR routine_runs.id = (
        SELECT latest.id FROM routine_runs AS latest
        WHERE latest.routine_id = routine_runs.routine_id
        ORDER BY latest.scheduled_for DESC LIMIT 1
      ) OR routine_runs.id = (
        SELECT settled.id FROM routine_runs AS settled
        WHERE settled.routine_id = routine_runs.routine_id
          AND settled.state_tag IN ('Completed', 'Failed')
        ORDER BY settled.scheduled_for DESC LIMIT 1
      )
      ORDER BY routine_runs.scheduled_for DESC
    `).all() as unknown as RoutineRunRow[]).map(readRoutineRun)
    const routineIds = [
      ...new Set([
        ...routines.map(routine => routine.id),
        ...latestRoutineRuns.map(run => run.routineId),
      ]),
    ]
    const candidatesByRoutine = new Map(routineIds.map(routineId => [
      routineId,
      listCandidates(routineId),
    ]))
    // One report command per run, so the dashboard can tell a published run
    // from one still waiting on GitHub writes.
    const reportStateRows = latestRoutineRuns.length === 0
      ? []
      : database.prepare(`
          SELECT run_id, state_tag, body, verdict_json FROM routine_report_commands
          WHERE run_id IN (${latestRoutineRuns.map(() => '?').join(', ')})
        `).all(...latestRoutineRuns.map(run => run.id)) as unknown as Array<{ run_id: string, state_tag: RoutineReportCommandState, body: string, verdict_json: string | null }>
    const reportStatesByRun = new Map(reportStateRows.map(row => [row.run_id, row.state_tag]))
    const routineRuns = latestRoutineRuns
      .map(run => ({
        ...run,
        candidates: (candidatesByRoutine.get(run.routineId) ?? []).filter(candidate => candidate.runId === run.id),
        activity: [],
        reportState: reportStatesByRun.get(run.id) ?? null,
        report: (() => {
          const report = reportStateRows.find(row => row.run_id === run.id)
          return report === undefined
            ? null
            : {
                body: report.body,
                verdict: report.verdict_json === null
                  ? null
                  : JSON.parse(report.verdict_json),
              }
        })(),
      }))
    const rejectedIssueWorkResults = new Map((database.prepare(`
      SELECT task_transitions.task_id, COUNT(*) AS occurrences
      FROM task_transitions
      JOIN tasks ON tasks.id = task_transitions.task_id
      WHERE tasks.kind = 'issue_work'
        AND (
          task_transitions.reason LIKE 'The agent returned pull request metadata that does not follow the PR skill%'
          OR task_transitions.reason LIKE 'The Agent returned invalid pull request text%'
        )
      GROUP BY task_transitions.task_id
      HAVING COUNT(*) > 1
    `).all() as unknown as Array<{ task_id: string, occurrences: number }>).map(row => [row.task_id, row.occurrences]))
    const reviewAgents = dashboardReviewAgents(database)
    const currentProvider = provider()
    const activeAgents = activeAgentRows(database, currentProvider).map(row => activeAgentFromRow(row, currentProvider))
    const agents: DashboardAgent[] = [
      ...activeAgents,
      ...reviewAgents,
    ]
    const mappings = new Map(subjectRows.map(row => [
      row.repository,
      JSON.parse(row.policy_json) as RepositoryMapping,
    ]))
    // Asks the Revision payload the same question the claim gate asks, so the
    // reason the dashboard shows for a held issue matches the reason the
    // scheduler acted on. The subject projection has no controller-owned
    // column, and a second rule here would drift from the gate.
    const openPullRequestsByRepository = new Map((database.prepare(`
      SELECT repositories.github AS repository, COUNT(*) AS total
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE subjects.kind = 'pull_request'
        AND json_extract(revisions.payload, '$.state') = 'open'
        AND json_extract(revisions.payload, '$.controllerOwned') = 1
      GROUP BY repositories.github
    `).all() as unknown as Array<{ repository: string, total: number }>)
      .map(row => [row.repository, row.total] as const))
    const currentSelectionMode = selectionMode(database)
    const stoppedReviews = new Set((database.prepare(`
      SELECT repositories.github AS repository, subjects.github_number, review_stops.head_sha
      FROM review_stops
      JOIN subjects ON subjects.id = review_stops.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE review_stops.head_sha = json_extract(revisions.payload, '$.headSha')
    `).all() as unknown as Array<{ repository: string, github_number: number, head_sha: string }>).map(row =>
      `${row.repository}:${row.github_number}:${row.head_sha}`))
    const reviewResolutionRows = database.prepare(`
      SELECT repositories.github AS repository, subjects.github_number, review_resolutions.revision_id,
        review_resolutions.resolution_tag, review_resolutions.review_run_id,
        review_resolutions.baseline_task_id, review_resolutions.github_url, review_resolutions.reason
      FROM review_resolutions
      JOIN subjects ON subjects.id = review_resolutions.subject_id
        AND subjects.current_revision_id = review_resolutions.revision_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE subjects.kind = 'pull_request'
    `).all() as unknown as Array<{
      repository: string
      github_number: number
      revision_id: string
      resolution_tag: ReviewResolution['_tag']
      review_run_id: string | null
      baseline_task_id: string | null
      github_url: string | null
      reason: string | null
    }>
    const reviewResolutions = new Map(reviewResolutionRows.map((row): [string, ReviewResolution] => {
      const key = `${row.repository}:${row.github_number}:${row.revision_id}`
      switch (row.resolution_tag) {
        case 'Reviewed': return [
          key,
          { _tag: 'Reviewed', reviewRunId: row.review_run_id ?? '' },
        ]
        case 'WaitingForBaselineRepair': return [
          key,
          { _tag: 'WaitingForBaselineRepair', taskId: row.baseline_task_id ?? '' },
        ]
        case 'ExistingReview': return [
          key,
          { _tag: 'ExistingReview', url: row.github_url ?? '' },
        ]
        case 'ReviewSkipped': return [
          key,
          { _tag: 'ReviewSkipped', reason: row.reason ?? 'Review skipped.' },
        ]
        case 'UnknownNeedsReconciliation': return [
          key,
          { _tag: 'UnknownNeedsReconciliation', reason: row.reason ?? 'Review result needs reconciliation.' },
        ]
      }
      throw new Error(`Unknown Review resolution: ${row.resolution_tag}`)
    }))
    const desiredReviewOutcomes = new Map((database.prepare(`
      SELECT repositories.github AS repository, subjects.github_number,
        review_status_commands.revision_id, review_status_commands.desired_outcome
      FROM review_status_commands
      JOIN worker_tasks ON review_status_commands.task_kind = 'adversarial_review'
        AND worker_tasks.id = review_status_commands.task_id
      JOIN subjects ON subjects.id = worker_tasks.subject_id
        AND subjects.current_revision_id = review_status_commands.revision_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE review_status_commands.phase = 'terminal'
        AND review_status_commands.state_tag IN ('Pending', 'Running', 'Published')
        AND review_status_commands.desired_outcome IS NOT NULL
        AND review_status_commands.id = (
          SELECT current.id FROM review_status_commands AS current
          WHERE current.task_kind = 'adversarial_review'
            AND current.task_id = review_status_commands.task_id
            AND current.phase = 'terminal'
            AND current.state_tag IN ('Pending', 'Running', 'Published')
          ORDER BY current.updated_at DESC, current.id DESC LIMIT 1
        )
    `).all() as unknown as Array<{
      repository: string
      github_number: number
      revision_id: string
      desired_outcome: ReviewDesiredOutcome
    }>).map(row => [`${row.repository}:${row.github_number}:${row.revision_id}`, row.desired_outcome]))

    const issueApprovals = new Set((database.prepare(`
      SELECT repositories.github AS repository, subjects.github_number, issue_approvals.revision_id
      FROM issue_approvals
      JOIN subjects ON subjects.id = issue_approvals.subject_id
        AND subjects.current_revision_id = issue_approvals.revision_id
      JOIN repositories ON repositories.id = subjects.repository_id
    `).all() as unknown as Array<{ repository: string, github_number: number, revision_id: string }>)
      .map(row => `${row.repository}:${row.github_number}:${row.revision_id}`))

    const storedAgentControl = getAgentControl()
    const agentControl = storedAgentControl._tag === 'Running'
      ? storedAgentControl
      : {
          ...storedAgentControl,
          safeToRestart: isSafeToRestart(),
        }
    const restartRequest = getRestartRequest()
    const triageDecisionRows = database.prepare(`
      SELECT outcome_tag, COUNT(*) AS count FROM pull_request_triage_runs
      WHERE completed_at >= ?
      GROUP BY outcome_tag
    `).all(new Date(Date.parse(generatedAt) - 24 * 60 * 60 * 1000).toISOString()) as unknown as Array<{ outcome_tag: string, count: number }>
    const triageDecisionCount = (tag: string) => triageDecisionRows.find(row => row.outcome_tag === tag)?.count ?? 0
    // A skip queues no Task and writes no Review run, so this is the only
    // record History can build a row from. Newest first, capped: History is a
    // list of what happened, not the whole journal.
    const triageSkipRows = database.prepare(`
      SELECT
        pull_request_triage_runs.revision_id,
        pull_request_triage_runs.reason,
        pull_request_triage_runs.completed_at,
        subjects.github_number,
        repositories.github AS repository,
        json_extract(revisions.payload, '$.title') AS title
      FROM pull_request_triage_runs
      JOIN subjects ON subjects.id = pull_request_triage_runs.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = pull_request_triage_runs.revision_id
        AND revisions.subject_id = subjects.id
      WHERE pull_request_triage_runs.outcome_tag = 'ReviewSkipped'
      ORDER BY pull_request_triage_runs.completed_at DESC
      LIMIT 100
    `).all() as unknown as Array<{
      revision_id: string
      reason: string
      completed_at: string
      github_number: number
      repository: string
      title: string | null
    }>
    const triageSkips: TriageSkip[] = triageSkipRows.map((row) => {
      const decider = triageDecider(row.reason)
      return {
        key: `triage-skip:${row.repository}#${row.github_number}@${row.revision_id}`,
        repository: row.repository,
        pullRequestNumber: row.github_number,
        title: row.title ?? '',
        url: `https://github.com/${row.repository}/pull/${row.github_number}`,
        decidedBy: decider._tag === 'Rule'
          ? 'rule' as const
          : 'model' as const,
        confidence: decider._tag === 'Rule'
          ? null
          : decider.confidence,
        reason: row.reason,
        decidedAt: row.completed_at,
      }
    })

    const trustedContributors = listTrustedContributors()
    const enabledTrustedContributors = new Set(
      trustedContributors.filter(contributor => contributor.enabled).map(contributor => contributor.login.toLowerCase()),
    )

    return {
      generatedAt,
      status,
      mutationsEnabled,
      agentControl,
      restartRequest,
      serviceUpdate: serviceUpdate(),
      selectionMode: currentSelectionMode,
      openPullRequests: countOpenPullRequests(),
      maxOpenPullRequests,
      triageDecisions: {
        reviewRequired: triageDecisionCount('ReviewRequired'),
        reviewSkipped: triageDecisionCount('ReviewSkipped'),
        couldNotDecide: triageDecisionCount('ReviewRequiredAfterFailure'),
      },
      triageSkips,
      agentProfile: resolveAgentProfile(activeSelection(), profile.maximumActiveAgents, roleReasoningEfforts),
      agentSelection: getAgentSelection(),
      agentStart: !mutationsEnabled
        ? { _tag: 'WritesDisabled' }
        : agentControl._tag === 'Paused'
          ? { _tag: 'Paused' }
          : restartRequest?._tag === 'Requested' || restartRequest?._tag === 'Restarting'
            ? { _tag: 'RestartRequested' }
            : { _tag: 'Available' },
      agentProviderOrder: AGENT_PROVIDER_NAMES,
      agentModels: AGENT_MODELS,
      reasoningEfforts: REASONING_EFFORTS,
      providerCapacities: [],
      githubRateLimits: [],
      providerCircuits: listProviderCircuits(),
      agents,
      incidents,
      queue: dashboardQueue(
        items.filter(item => !item.dismissed),
        tasks,
        reviewAgents,
        mappings,
        rejectedIssueWorkResults,
        openPullRequestsByRepository,
        currentSelectionMode,
        {
          count: countOpenPullRequests(),
          maximum: maxOpenPullRequests,
        },
        reviewResolutions,
        desiredReviewOutcomes,
        issueApprovals,
        batchStore.batchReservationReasons(),
        stoppedReviews,
        enabledTrustedContributors,
        new Set((database.prepare(`
          SELECT repositories.github AS repository, subjects.github_number
          FROM subjects
          JOIN repositories ON repositories.id = subjects.repository_id
          JOIN revisions ON revisions.id = subjects.current_revision_id
          WHERE subjects.kind = 'issue'
            AND json_extract(revisions.payload, '$.state') = 'open'
            AND (
              json_extract(revisions.payload, '$.routineTracking') = 1
              OR EXISTS (
                SELECT 1 FROM routines
                WHERE routines.repository = repositories.github
                  AND routines.tracking_issue_number = subjects.github_number
              )
              OR EXISTS (
                SELECT 1 FROM issue_triage_runs
                WHERE issue_triage_runs.subject_id = subjects.id
                  AND issue_triage_runs.revision_id = subjects.current_revision_id
                  AND issue_triage_runs.route_tag != 'AGENT_TRIAGE'
              )
            )
        `).all() as unknown as Array<{ repository: string, github_number: number }>)
          .map(row => `${row.repository}:${row.github_number}`)),
      ),
      repositories,
      items,
      tasks,
      completionTasks: takeOwnershipStore.listCompletionTasks(),
      routines,
      routineRuns,
      batches: batchStore.listBatches(10),
      trustedContributors,
    }
  }

  const listActiveTaskLeases: JournalStore['listActiveTaskLeases'] = () => database.prepare(`
    SELECT id AS taskId, fence FROM tasks WHERE state_tag NOT IN ('Completed', 'Failed', 'Superseded')
    UNION ALL
    SELECT id AS taskId, fence FROM worker_tasks WHERE state_tag NOT IN ('Completed', 'Failed', 'Superseded')
    UNION ALL
    SELECT id AS taskId, fence FROM routine_runs WHERE state_tag IN ('Queued', 'Running')
    UNION ALL
    SELECT id AS taskId, json_extract(state, '$.fence') AS fence FROM package_release_notes WHERE json_extract(state, '$._tag') = 'Running'
  `).all() as unknown as AgentWorktreeLease[]

  const listRunningTaskItems: JournalStore['listRunningTaskItems'] = () => database.prepare(`
    SELECT repositories.github AS repository, subjects.github_number AS itemNumber
    FROM tasks
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE tasks.state_tag IN ('Running', 'Publishing')
    UNION
    SELECT repositories.github AS repository, subjects.github_number AS itemNumber
    FROM worker_tasks
    JOIN subjects ON subjects.id = worker_tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE worker_tasks.state_tag = 'Running'
  `).all() as unknown as Array<{ repository: string, itemNumber: number }>

  const getReviewApprovalLabelIntent: JournalStore['getReviewApprovalLabelIntent'] = (repository, number) => (database.prepare(`
    SELECT intents.head_sha AS headSha, intents.base_ref AS baseRef
    FROM review_approval_label_intents AS intents
    JOIN subjects ON subjects.id = intents.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'pull_request'
  `).get(repository, number) as { headSha: string, baseRef: string } | undefined) ?? null

  const clearReviewApprovalLabelIntent: JournalStore['clearReviewApprovalLabelIntent'] = (repository, number, headSha, baseRef) => {
    database.prepare(`
      DELETE FROM review_approval_label_intents WHERE head_sha = ? AND base_ref = ? AND subject_id IN (
        SELECT subjects.id FROM subjects JOIN repositories ON repositories.id = subjects.repository_id
        WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = 'pull_request'
      )
    `).run(headSha, baseRef, repository, number)
  }

  const recordVerifiedPullRequestClosure: JournalStore['recordVerifiedPullRequestClosure'] = (input) => {
    const row = database.prepare(`
      SELECT subjects.id AS subject_id, revisions.payload, repositories.policy_json
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE repositories.github = ? AND subjects.kind = 'pull_request'
        AND subjects.github_number = ? AND subjects.current_revision_id = ?
    `).get(input.repository, input.pullRequestNumber, input.revisionId) as {
      subject_id: number
      payload: string
      policy_json: string
    } | undefined
    const pullRequest = row === undefined
      ? undefined
      : JSON.parse(row.payload) as GitHubItem
    if (
      row === undefined
      || pullRequest?.kind !== 'pull_request'
      || pullRequest.state !== 'closed'
      || pullRequest.headSha !== input.headSha
      || pullRequest.baseSha !== input.baseSha
      || (pullRequest.mergedAt === null
        ? 'Closed'
        : 'Merged') !== input.disposition._tag
    ) {
      return false
    }
    // Only a closure GitHub confirmed carries a signal. An inferred one may hide a merge.
    database.exec('BEGIN IMMEDIATE')
    try {
      database.prepare(`
        INSERT INTO pull_request_closure_verifications (
          subject_id, revision_id, head_sha, base_sha, disposition_tag, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (subject_id, revision_id) DO UPDATE SET verified_at = excluded.verified_at
      `).run(
        row.subject_id,
        input.revisionId,
        input.headSha,
        input.baseSha,
        input.disposition._tag,
        input.at,
      )
      if (input.disposition._tag === 'Closed')
        takeOwnershipStore.clearCompletionRegistration(row.subject_id)
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    return true
  }

  const listOpenAgentPullRequests: JournalStore['listOpenAgentPullRequests'] = repository => (database.prepare(`
    SELECT
      subjects.github_number AS pull_request_number,
      json_extract(revisions.payload, '$.headRef') AS head_ref,
      json_extract(revisions.payload, '$.headSha') AS head_sha,
      json_extract(revisions.payload, '$.baseRef') AS base_ref,
      tasks.kind AS task_kind
    FROM subjects
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = subjects.current_revision_id
    JOIN publication_commands ON publication_commands.head_ref = json_extract(revisions.payload, '$.headRef')
    JOIN tasks ON tasks.id = publication_commands.task_id
    JOIN subjects AS publication_subjects ON publication_subjects.id = tasks.subject_id
    WHERE repositories.github = ?
      AND publication_subjects.repository_id = repositories.id
      AND subjects.kind = 'pull_request'
      AND json_extract(revisions.payload, '$.state') = 'open'
      AND json_extract(revisions.payload, '$.draft') = 0
      AND lower(json_extract(revisions.payload, '$.headRepository')) = lower(repositories.github)
      AND json_extract(revisions.payload, '$.baseRef') IS NOT NULL
      AND publication_commands.state_tag = 'Published'
      AND tasks.kind IN ('baseline_repair', 'issue_work')
    GROUP BY subjects.id
    ORDER BY subjects.github_number DESC
  `).all(repository) as unknown as Array<{
    pull_request_number: number
    head_ref: string
    head_sha: string
    base_ref: string
    task_kind: 'baseline_repair' | 'issue_work'
  }>).map(row => ({
    pullRequestNumber: row.pull_request_number,
    headRef: row.head_ref,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    taskKind: row.task_kind,
  }))

  const getWorkerSession: JournalStore['getWorkerSession'] = (repository, itemNumber, role, scopeDigest) => {
    const publicationRole = role === 'conflict_resolution' || role === 'review_fix' || role === 'baseline_repair'
    const table = publicationRole ? 'worker_sessions' : 'subject_worker_sessions'
    const scoped = !publicationRole && scopeDigest !== undefined
    const scopeClause = scoped ? 'AND sessions.scope_digest = ?' : ''
    const parameters = scoped
      ? [
          repository,
          itemNumber,
          role,
          provider(),
          scopeDigest,
        ]
      : [
          repository,
          itemNumber,
          role,
          provider(),
        ]
    const row = database.prepare(`
      SELECT sessions.session_id
      FROM ${table} AS sessions
      JOIN subjects ON subjects.id = sessions.subject_id
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ?
        AND sessions.role = ? AND sessions.provider = ? ${scopeClause}
      ORDER BY sessions.updated_at DESC, sessions.id DESC
      LIMIT 1
    `).get(...parameters) as { session_id: string } | undefined
    return row?.session_id ?? null
  }

  const saveWorkerSession: JournalStore['saveWorkerSession'] = (repository, itemNumber, role, sessionId, at, scopeDigest) => {
    const subjectKind = role === 'issue_triage'
      ? 'issue'
      : 'pull_request'
    const subject = database.prepare(`
      SELECT subjects.id
      FROM subjects
      JOIN repositories ON repositories.id = subjects.repository_id
      WHERE repositories.github = ? AND subjects.github_number = ? AND subjects.kind = ?
    `).get(repository, itemNumber, subjectKind) as { id: number } | undefined
    if (subject === undefined) {
      throw new Error(`${subjectKind === 'issue'
        ? 'Issue'
        : 'Pull request'} is not stored: ${repository}#${itemNumber}.`)
    }

    const publicationRole = role === 'conflict_resolution' || role === 'review_fix' || role === 'baseline_repair'
    const table = publicationRole ? 'worker_sessions' : 'subject_worker_sessions'
    if (publicationRole) {
      database.prepare(`
        INSERT INTO ${table} (subject_id, role, provider, session_id, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (subject_id, role, provider) DO UPDATE SET
          session_id = excluded.session_id,
          updated_at = excluded.updated_at
      `).run(subject.id, role, provider(), sessionId, at)
      return
    }
    database.prepare(`
      INSERT INTO ${table} (subject_id, role, provider, scope_digest, session_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (subject_id, role, provider, scope_digest) DO UPDATE SET
        session_id = excluded.session_id,
        updated_at = excluded.updated_at
    `).run(subject.id, role, provider(), scopeDigest ?? '0'.repeat(64), sessionId, at)
  }

  const updateAgentProgress: JournalStore['updateAgentProgress'] = (input) => {
    if (!Number.isInteger(input.progress.percent) || input.progress.percent < 0 || input.progress.percent > 100)
      return false
    const table = input.taskKind === 'adversarial_review' || input.taskKind === 'issue_triage'
      ? 'worker_tasks'
      : 'tasks'
    return database.prepare(`
      UPDATE ${table}
      SET progress_percent = ?, progress_label = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
    `).run(input.progress.percent, input.progress.label, input.at, input.taskId, input.workerId, input.fence).changes === 1
  }

  interface RoutineRow {
    id: string
    repository: string
    name: string
    crons: string
    time_zone: string
    mode: string
    enabled: number
    run_when: string | null
    spec_sha: string
    last_run_at: string | null
    tracking_issue_number: number | null
    retired_at: string | null
    updated_at: string
  }

  const readRoutine = (row: RoutineRow): Routine => ({
    id: row.id,
    repository: row.repository,
    name: row.name as Routine['name'],
    crons: JSON.parse(row.crons) as string[],
    timeZone: row.time_zone,
    mode: row.mode as Routine['mode'],
    enabled: row.enabled === 1,
    ...(row.run_when === 'changed'
      ? { when: 'changed' as const }
      : {}),
    specSha: row.spec_sha,
    lastRunAt: row.last_run_at,
    trackingIssueNumber: row.tracking_issue_number,
    updatedAt: row.updated_at,
  })

  /**
   * Reconciles active definitions while preserving every historical Run.
   *
   * A schedule change or a re-enable moves `last_run_at` to now, so the new
   * schedule never fires for an instant that passed under the old one.
   * Retiring and reviving a Routine leaves `last_run_at` and `enabled` alone,
   * because a revival is not a re-enable and must not reset it. The spec moved
   * to `.github/routines.yml` one afternoon, every Routine was retired and
   * revived on the same pass, and the reset made that morning's run, which had
   * never opened, read as already answered. Nothing reported it. With the
   * instant kept, the planner records it as Skipped and the run log says so.
   */
  const syncRoutines: JournalStore['syncRoutines'] = (input) => {
    const upsert = database.prepare(`
      INSERT INTO routines (id, repository, name, crons, time_zone, mode, enabled, run_when, spec_sha, last_run_at, retired_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
      ON CONFLICT (repository, name) DO UPDATE SET
        last_run_at = CASE
          WHEN routines.crons != excluded.crons
            OR routines.time_zone != excluded.time_zone
            OR routines.enabled != excluded.enabled
          THEN excluded.updated_at
          ELSE routines.last_run_at
        END,
        crons = excluded.crons,
        time_zone = excluded.time_zone,
        mode = excluded.mode,
        enabled = excluded.enabled,
        run_when = excluded.run_when,
        spec_sha = excluded.spec_sha,
        retired_at = NULL,
        updated_at = excluded.updated_at
    `)
    database.exec('BEGIN IMMEDIATE')
    try {
      const declared = input.entries.map(entry => `${input.repository}:${entry.name}`)
      input.entries.forEach((entry) => {
        upsert.run(
          `${input.repository}:${entry.name}`,
          input.repository,
          entry.name,
          JSON.stringify(entry.crons),
          entry.timeZone,
          entry.mode,
          entry.enabled ? 1 : 0,
          entry.when ?? null,
          input.specSha,
          input.at,
        )
      })
      retireUndeclaredRoutines(input.repository, declared, input.at, 'The Routine definition is disabled or retired.')
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    return listRoutines(input.repository)
  }

  /**
   * Retires a repository's active Routines outside `declared`, then supersedes
   * every Queued run of a disabled or retired one. Runs inside the caller's
   * transaction.
   */
  function retireUndeclaredRoutines(repository: string, declared: readonly string[], at: string, reason: string): void {
    const placeholders = declared.map(() => '?').join(', ')
    database.prepare(`
      UPDATE routines
      SET retired_at = ?, updated_at = ?
      WHERE repository = ?
        ${declared.length === 0
          ? ''
          : `AND id NOT IN (${placeholders})`}
        AND retired_at IS NULL
    `).run(at, at, repository, ...declared)

    const superseded = database.prepare(`
      SELECT routine_runs.id, routine_runs.fence
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      WHERE routine_runs.state_tag = 'Queued'
        AND routines.repository = ?
        AND (routines.enabled = 0 OR routines.retired_at IS NOT NULL)
    `).all(repository) as unknown as Array<{ id: string, fence: number }>
    superseded.forEach((run) => {
      database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Superseded', reason = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Queued'
      `).run(reason, at, run.id)
      recordRoutineRunEvent(database, {
        runId: run.id,
        event: 'Superseded',
        from: 'Queued',
        to: 'Superseded',
        reason,
        fence: run.fence,
        at,
      })
    })
  }

  const retireRoutines: JournalStore['retireRoutines'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const names = listRoutines(input.repository).map(routine => routine.name)
      retireUndeclaredRoutines(input.repository, [], input.at, input.reason)
      database.exec('COMMIT')
      return names
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const listRoutines: JournalStore['listRoutines'] = (repository) => {
    const rows = repository === undefined
      ? database.prepare('SELECT * FROM routines WHERE retired_at IS NULL ORDER BY repository, name').all() as unknown as RoutineRow[]
      : database.prepare('SELECT * FROM routines WHERE repository = ? AND retired_at IS NULL ORDER BY name').all(repository) as unknown as RoutineRow[]
    return rows.filter(row => isRoutineName(row.name)).map(readRoutine)
  }

  interface RoutineRunRow {
    id: string
    routine_id: string
    repository: string
    name: string
    scheduled_for: string
    spec_sha: string
    mode: string
    agent_selection_json: string | null
    state_tag: string
    reason: string | null
    evidence: string | null
    worker_id: string | null
    lease_expires_at: string | null
    fence: number
    attempts: number
    progress_percent: number
    progress_label: string
    usage: string
    recovery_attempts: number
    created_at: string
    updated_at: string
  }

  const readRoutineRunState = (row: RoutineRunRow): RoutineRunState => {
    switch (row.state_tag) {
      case 'Running':
        return { _tag: 'Running', workerId: row.worker_id ?? '', leaseExpiresAt: row.lease_expires_at ?? '' }
      case 'Completed':
        return { _tag: 'Completed', evidence: row.evidence ?? '' }
      case 'Failed':
        return { _tag: 'Failed', reason: row.reason ?? '' }
      case 'Skipped':
        return { _tag: 'Skipped', reason: row.reason ?? '' }
      case 'ActionRequired':
        return { _tag: 'ActionRequired', reason: row.reason ?? '' }
      case 'Superseded':
        return { _tag: 'Superseded', reason: row.reason ?? '' }
      default:
        return { _tag: 'Queued' }
    }
  }

  const parseStoredPinnedSelection = (raw: string | null): PinnedAgentSelection | undefined => {
    if (raw === null)
      return undefined
    let value: unknown
    try {
      value = JSON.parse(raw)
    }
    catch {
      return undefined
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      return undefined
    const parsed = parseAgentSelection({ ...value as Record<string, unknown>, _tag: 'Pinned' })
    if (parsed._tag === 'Err' || parsed.value._tag !== 'Pinned')
      return undefined
    return {
      provider: parsed.value.provider,
      model: parsed.value.model,
      reasoningEffort: parsed.value.reasoningEffort,
    }
  }

  const readRoutineRun = (row: RoutineRunRow): RoutineRun => {
    const agentSelection = parseStoredPinnedSelection(row.agent_selection_json)
    return {
      id: row.id,
      routineId: row.routine_id,
      repository: row.repository,
      name: row.name as Routine['name'],
      scheduledFor: row.scheduled_for,
      specSha: row.spec_sha,
      mode: row.mode as RoutineRun['mode'],
      ...(agentSelection === undefined
        ? {}
        : { agentSelection }),
      state: readRoutineRunState(row),
      fence: row.fence,
      attempts: row.attempts,
      progress: { percent: row.progress_percent, label: row.progress_label },
      usage: JSON.parse(row.usage) as AgentTokenUsage,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  const readRunById = (id: string): RoutineRun | null => {
    const row = database.prepare(`
      SELECT routine_runs.*, routines.repository AS repository, routines.name AS name
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      WHERE routine_runs.id = ?
    `).get(id) as unknown as RoutineRunRow | undefined
    return row === undefined
      ? null
      : readRoutineRun(row)
  }

  /**
   * Opens one run for one exact cron instant.
   *
   * The unique constraint on `(routine_id, scheduled_for)` decides this, not a
   * read followed by a write. Two ticks racing the same instant produce one
   * run, and a machine waking after two days asleep produces one run and never
   * a backlog of them.
   */
  const insertRoutineRun = (input: {
    routineId: string
    scheduledFor: string
    specSha: string
    at: string
    state: 'Queued' | 'Skipped'
    reason: string | null
    agentSelection?: PinnedAgentSelection
  }): RoutineRun | null => {
    const id = `${input.routineId}:${input.scheduledFor}`
    database.exec('BEGIN IMMEDIATE')
    try {
      const authority = database.prepare(`
        SELECT spec_sha, mode FROM routines WHERE id = ? AND retired_at IS NULL
      `).get(input.routineId) as { spec_sha: string, mode: string } | undefined
      if (authority === undefined || authority.spec_sha !== input.specSha) {
        database.exec('COMMIT')
        return null
      }
      const inserted = database.prepare(`
        INSERT INTO routine_runs (id, routine_id, scheduled_for, spec_sha, mode, state_tag, reason, created_at, updated_at, agent_selection_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (routine_id, scheduled_for) DO NOTHING
      `).run(id, input.routineId, input.scheduledFor, authority.spec_sha, authority.mode, input.state, input.reason, input.at, input.at, input.agentSelection === undefined
        ? null
        : JSON.stringify(input.agentSelection)).changes === 1
      if (!inserted) {
        database.exec('COMMIT')
        return null
      }
      // The clock only moves forward, so the last run is the newest instant that
      // produced one. A skipped instant counts, or the next tick tries it again.
      database.prepare('UPDATE routines SET last_run_at = ?, updated_at = ? WHERE id = ?')
        .run(input.scheduledFor, input.at, input.routineId)
      recordRoutineRunEvent(database, {
        runId: id,
        event: input.state === 'Skipped'
          ? 'Skipped'
          : 'Opened',
        from: null,
        to: input.state,
        reason: input.reason,
        at: input.at,
      })
      database.exec('COMMIT')
      return readRunById(id)
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const openRoutineRun: JournalStore['openRoutineRun'] = input =>
    insertRoutineRun({ ...input, state: 'Queued', reason: null })

  const skipRoutineRun: JournalStore['skipRoutineRun'] = input =>
    insertRoutineRun({ ...input, state: 'Skipped', reason: input.reason })

  const listRoutineRuns: JournalStore['listRoutineRuns'] = (routineId, limit = 50) => {
    const rows = database.prepare(`
      SELECT routine_runs.*, routines.repository AS repository, routines.name AS name
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      WHERE routine_runs.routine_id = ?
      ORDER BY routine_runs.scheduled_for DESC
      LIMIT ?
    `).all(routineId, limit) as unknown as RoutineRunRow[]
    return rows.map(readRoutineRun)
  }

  interface CandidateRow {
    id: string
    routine_id: string
    run_id: string
    fingerprint: string
    title: string | null
    target: string
    claim: string
    verification: string
    estimated_changed_files: number
    result_tag: string
    reason: string | null
    pull_request: number | null
    created_at: string
    updated_at: string
  }

  const readCandidateResult = (row: CandidateRow): CandidateResult => {
    switch (row.result_tag) {
      case 'Merged':
        return { _tag: 'Merged', pullRequest: row.pull_request ?? 0 }
      case 'Rejected':
        return { _tag: 'Rejected', reason: row.reason ?? '' }
      case 'Superseded':
        return { _tag: 'Superseded', reason: row.reason ?? '' }
      default:
        return { _tag: 'Proposed', pullRequest: row.pull_request }
    }
  }

  const readCandidate = (row: CandidateRow): Candidate => ({
    id: row.id,
    routineId: row.routine_id,
    runId: row.run_id,
    fingerprint: row.fingerprint,
    // Rows written before the title column carry none, and a scan answer may
    // leave it blank. Either way the claim was their title, so it stays it.
    title: row.title || row.claim,
    target: row.target,
    claim: row.claim,
    verification: row.verification,
    estimatedChangedFiles: row.estimated_changed_files,
    result: readCandidateResult(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })

  /**
   * The Candidates one run reported, each with the issue the controller filed.
   *
   * A known Candidate keeps the row an earlier run recorded, because one
   * fingerprint holds one row per Routine. Its issue is that row's issue.
   */
  const listReportedCandidates = (routineId: string, fingerprints: readonly string[]): ReportedCandidate[] => {
    if (fingerprints.length === 0)
      return []
    const rows = database.prepare(`
      SELECT candidates.*, commands.state_tag AS issue_state, commands.github_issue_number AS issue_number
      FROM candidates
      LEFT JOIN candidate_issue_commands commands ON commands.candidate_id = candidates.id
      WHERE candidates.routine_id = ? AND candidates.fingerprint IN (SELECT value FROM json_each(?))
    `).all(routineId, JSON.stringify(fingerprints)) as unknown as Array<CandidateRow & { issue_state: string | null, issue_number: number | null }>
    const byFingerprint = new Map(rows.map(row => [row.fingerprint, row]))
    return fingerprints.flatMap((fingerprint) => {
      const row = byFingerprint.get(fingerprint)
      if (row === undefined)
        return []
      const issue: CandidateIssueState = row.issue_state === null
        ? { _tag: 'NotRequested' }
        : row.issue_state === 'Published' && row.issue_number !== null
          ? { _tag: 'Filed', number: row.issue_number }
          : row.issue_state === 'Failed'
            ? { _tag: 'Refused' }
            : { _tag: 'Requested' }
      // A blank title is stored as the claim by the scan parser, and as null by older rows.
      const title = row.title?.trim() ?? ''
      return [
        {
          title: title === '' || title === row.claim.trim()
            ? null
            : title,
          result: readCandidateResult(row),
          issue,
        },
      ]
    })
  }

  /**
   * Records the Candidates one run found, keeping only the ones never seen.
   *
   * The unique constraint on `(routine_id, fingerprint)` carries the rejection
   * memory. A Candidate Harlan rejected cannot be written again, so a Routine
   * cannot propose the same change every morning. Answering with only the
   * inserted rows tells the caller exactly what is new.
   */
  const recordCandidates: JournalStore['recordCandidates'] = (input) => {
    const statement = database.prepare(`
      INSERT INTO candidates (
        id, routine_id, run_id, fingerprint, title, target, claim, verification,
        estimated_changed_files, result_tag, pull_request, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Proposed', NULL, ?, ?)
      ON CONFLICT (routine_id, fingerprint) DO NOTHING
    `)
    const fresh: string[] = []
    database.exec('BEGIN IMMEDIATE')
    try {
      input.candidates.forEach((candidate) => {
        const id = `${input.runId}:${candidate.fingerprint}`
        const inserted = statement.run(
          id,
          input.routineId,
          input.runId,
          candidate.fingerprint,
          candidate.title,
          candidate.target,
          candidate.claim,
          candidate.verification,
          candidate.estimatedChangedFiles,
          input.at,
          input.at,
        ).changes === 1
        if (inserted)
          fresh.push(id)
      })
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    if (fresh.length === 0)
      return []
    const rows = database.prepare(
      `SELECT * FROM candidates WHERE id IN (${fresh.map(() => '?').join(', ')}) ORDER BY created_at`,
    ).all(...fresh) as unknown as CandidateRow[]
    return rows.map(readCandidate)
  }

  const listCandidates: JournalStore['listCandidates'] = routineId =>
    (database.prepare('SELECT * FROM candidates WHERE routine_id = ? ORDER BY created_at').all(routineId) as unknown as CandidateRow[])
      .map(readCandidate)

  const getRoutineIssueSource: JournalStore['getRoutineIssueSource'] = (repository, issueNumber) => {
    const row = database.prepare(`
      SELECT candidate_issue_commands.routine_name, candidates.target, candidates.fingerprint, candidates.claim
      FROM candidate_issue_commands
      JOIN candidates ON candidates.id = candidate_issue_commands.candidate_id
      WHERE candidate_issue_commands.repository = ?
        AND candidate_issue_commands.github_issue_number = ?
        AND candidate_issue_commands.state_tag = 'Published'
      LIMIT 1
    `).get(repository, issueNumber) as { routine_name: string, target: string, fingerprint: string, claim: string } | undefined
    if (row === undefined || !isRoutineName(row.routine_name))
      return null
    return {
      routineName: row.routine_name,
      target: row.target,
      fingerprint: row.fingerprint,
      claim: row.claim,
    }
  }

  const hasRetiredVitalsProofRequirement: JournalStore['hasRetiredVitalsProofRequirement'] = (repository, issueNumber) => {
    const row = database.prepare(`
      SELECT candidates.fingerprint, candidates.claim
      FROM candidate_issue_commands
      JOIN candidates ON candidates.id = candidate_issue_commands.candidate_id
      WHERE candidate_issue_commands.repository = ?
        AND candidate_issue_commands.github_issue_number = ?
        AND candidate_issue_commands.state_tag = 'Published'
        AND candidate_issue_commands.routine_name = 'vitals-review'
      LIMIT 1
    `).get(repository, issueNumber) as { fingerprint: string, claim: string } | undefined
    if (row === undefined)
      return false
    const field = /^vitals-field#(\/[^#]*)#(lcp|inp|cls)#.+$/.exec(row.fingerprint)
    const fieldOnly = /(?:^|\n\n)Skip lab verification: lab CLS is (unmeasured|\d+(?:\.\d+)?) while field CLS is poor, so the shift happens only during real interaction\. Confirm from field data after deploy\.$/.exec(row.claim)
    const fieldOnlyCls = fieldOnly !== null && (fieldOnly[1] === 'unmeasured' || Number(fieldOnly[1]) < 0.1)
    return !(field !== null && (field[2] === 'inp' || (field[2] === 'cls' && fieldOnlyCls)))
  }

  /** Rebuild outcomes from controller publication provenance and current GitHub Observations. */
  const reconcileRoutineCandidates: JournalStore['reconcileRoutineCandidates'] = (at, repository) => {
    const rows = database.prepare(`
      SELECT candidates.id, candidates.result_tag, candidates.pull_request, candidates.reason,
        commands.repository, commands.github_issue_number, revisions.payload AS issue_payload
      FROM candidates
      JOIN candidate_issue_commands commands ON commands.candidate_id = candidates.id AND commands.state_tag = 'Published'
      JOIN repositories ON repositories.github = commands.repository
      LEFT JOIN subjects ON subjects.repository_id = repositories.id
        AND subjects.kind = 'issue' AND subjects.github_number = commands.github_issue_number
      LEFT JOIN revisions ON revisions.id = subjects.current_revision_id
      WHERE candidates.result_tag != 'Merged' ${repository === undefined
        ? ''
        : 'AND commands.repository = ?'}
    `).all(...(repository === undefined
      ? []
      : [repository])) as unknown as Array<{ id: string, result_tag: string, pull_request: number | null, reason: string | null, repository: string, github_issue_number: number, issue_payload: string | null }>
    let changed = 0
    for (const row of rows) {
      const publications = database.prepare(`
        SELECT DISTINCT COALESCE(publication_commands.pull_request_number, pr.github_number) AS pull_request_number, revisions.payload
        FROM tasks
        JOIN subjects issue ON issue.id = tasks.subject_id AND issue.kind = 'issue'
        JOIN repositories ON repositories.id = issue.repository_id
        JOIN publication_commands ON publication_commands.task_id = tasks.id
          OR publication_commands.id IN (SELECT command_id FROM combined_issue_publications WHERE task_id = tasks.id)
        LEFT JOIN subjects pr ON pr.repository_id = issue.repository_id AND pr.kind = 'pull_request'
        LEFT JOIN revisions ON revisions.id = pr.current_revision_id
        WHERE repositories.github = ? AND issue.github_number = ?
          AND publication_commands.state_tag = 'Published'
          AND (pr.github_number = publication_commands.pull_request_number
            OR (publication_commands.pull_request_number IS NULL AND json_extract(revisions.payload, '$.headRef') = publication_commands.head_ref
              AND json_extract(revisions.payload, '$.headRepository') = repositories.github))
        ORDER BY publication_commands.published_at DESC
      `).all(row.repository, row.github_issue_number) as unknown as Array<{ pull_request_number: number, payload: string | null }>
      const merged = publications.find(publication => publication.payload !== null
        && (JSON.parse(publication.payload) as GitHubPullRequestItem).mergedAt !== null)
      const issue = row.issue_payload === null
        ? null
        : JSON.parse(row.issue_payload) as GitHubIssueItem
      const result: CandidateResult = merged !== undefined
        ? { _tag: 'Merged', pullRequest: merged.pull_request_number }
        : issue?.state === 'closed'
          ? issue.closureReason === 'not_planned'
            ? { _tag: 'Rejected', reason: issue.closureDetail ?? 'GitHub closed the proposal as not planned.' }
            : { _tag: 'Superseded', reason: issue.closureDetail ?? 'GitHub closed the proposal. No merged controller fix proves its resolution.' }
          : { _tag: 'Proposed', pullRequest: publications[0]?.pull_request_number ?? null }
      const reason = 'reason' in result
        ? result.reason
        : null
      const pullRequest = 'pullRequest' in result
        ? result.pullRequest
        : null
      if (row.result_tag === result._tag && row.reason === reason && row.pull_request === pullRequest)
        continue
      changed += Number(database.prepare('UPDATE candidates SET result_tag = ?, reason = ?, pull_request = ?, updated_at = ? WHERE id = ?')
        .run(result._tag, reason, pullRequest, at, row.id).changes)
    }
    return changed
  }

  /**
   * Returns a Running Routine run whose lease expired to the queue.
   *
   * A crash leaves a run Running with nobody holding it. Without this the run
   * would sit leased to a dead process until its instant passed for good, and
   * the unique constraint on the instant means no replacement could open.
   */
  const recoverExpiredRoutineRuns = (now: string): void => {
    const expired = database.prepare(`
      SELECT id, fence FROM routine_runs
      WHERE state_tag = 'Running' AND lease_expires_at <= ?
    `).all(now) as unknown as Array<{ id: string, fence: number }>
    expired.forEach((run) => {
      const changed = database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Queued', worker_id = NULL, lease_expires_at = NULL,
          fence = fence + 1, progress_percent = 0, progress_label = 'Starting', updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND fence = ? AND lease_expires_at <= ?
      `).run(now, run.id, run.fence, now).changes === 1
      if (changed) {
        recordRoutineRunEvent(database, {
          runId: run.id,
          event: 'LeaseRecovered',
          from: 'Running',
          to: 'Queued',
          reason: 'Routine lease expired.',
          fence: run.fence + 1,
          at: now,
        })
      }
    })
  }

  const claimNextRoutineRun: JournalStore['claimNextRoutineRun'] = (workerId, now, leaseMilliseconds, canStart) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      recoverExpiredRoutineRuns(now)
      retireRemovedRoutineDefinitions(database, now)
      const activePlaceholders = ROUTINE_NAMES.map(() => '?').join(', ')
      const rows = database.prepare(`
        SELECT
          routine_runs.id,
          routine_runs.routine_id,
          routine_runs.scheduled_for,
          routine_runs.spec_sha,
          routine_runs.mode,
          routine_runs.agent_selection_json,
          routine_runs.fence,
          routine_runs.attempts,
          routines.repository,
          routines.name,
          repositories.policy_json
        FROM routine_runs
        JOIN routines ON routines.id = routine_runs.routine_id
        JOIN repositories ON repositories.github = routines.repository
        WHERE routine_runs.state_tag = 'Queued'
          AND routines.enabled = 1
          AND routines.retired_at IS NULL
          AND routines.name IN (${activePlaceholders})
          AND repositories.enabled = 1
        ORDER BY routine_runs.agent_selection_json IS NULL, routine_runs.scheduled_for
      `).all(...ROUTINE_NAMES) as unknown as Array<{
        id: string
        routine_id: string
        scheduled_for: string
        spec_sha: string
        fence: number
        attempts: number
        repository: string
        name: string
        mode: string
        agent_selection_json: string | null
        policy_json: string
      }>
      const row = rows.find(candidate => canStart?.(parseStoredPinnedSelection(candidate.agent_selection_json), candidate.name as ClaimedRoutineRun['name']) !== false)
      if (row === undefined) {
        database.exec('COMMIT')
        return null
      }

      const fence = row.fence + 1
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMilliseconds).toISOString()
      const claimed = database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Running', worker_id = ?, lease_expires_at = ?, fence = ?,
          attempts = attempts + 1, progress_percent = 10, progress_label = 'Routine loaded', updated_at = ?
        WHERE id = ? AND state_tag = 'Queued' AND fence = ?
      `).run(workerId, leaseExpiresAt, fence, now, row.id, row.fence).changes === 1
      if (!claimed) {
        database.exec('COMMIT')
        return null
      }
      recordRoutineRunEvent(database, {
        runId: row.id,
        event: 'Claimed',
        from: 'Queued',
        to: 'Running',
        fence,
        at: now,
      })
      database.exec('COMMIT')
      const agentSelection = parseStoredPinnedSelection(row.agent_selection_json)
      return {
        id: row.id,
        routineId: row.routine_id,
        repository: row.repository,
        repositoryMapping: JSON.parse(row.policy_json) as RepositoryMapping,
        name: row.name as ClaimedRoutineRun['name'],
        mode: row.mode as ClaimedRoutineRun['mode'],
        ...(agentSelection === undefined
          ? {}
          : { agentSelection }),
        scheduledFor: row.scheduled_for,
        specSha: row.spec_sha,
        attempts: row.attempts + 1,
        state: {
          _tag: 'Running',
          fence,
          workerId,
          leaseExpiresAt,
        },
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const heartbeatRoutineRun: JournalStore['heartbeatRoutineRun'] = (input) => {
    const leaseExpiresAt = new Date(new Date(input.at).getTime() + input.leaseMilliseconds).toISOString()
    return database.prepare(`
      UPDATE routine_runs SET lease_expires_at = ?
      WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
        AND lease_expires_at > ?
    `).run(leaseExpiresAt, input.taskId, input.workerId, input.fence, input.at).changes === 1
  }

  const updateRoutineRunProgress: JournalStore['updateRoutineRunProgress'] = (input) => {
    if (!Number.isInteger(input.progress.percent) || input.progress.percent < 0 || input.progress.percent > 100)
      return false
    return database.prepare(`
      UPDATE routine_runs
      SET progress_percent = ?, progress_label = ?, updated_at = ?
      WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
    `).run(input.progress.percent, input.progress.label, input.at, input.taskId, input.workerId, input.fence).changes === 1
  }

  const completeRoutineRun: JournalStore['completeRoutineRun'] = (input) => {
    const usage = input.usage ?? { _tag: 'Unavailable' as const }
    database.exec('BEGIN IMMEDIATE')
    try {
      const changed = database.prepare(`
        UPDATE routine_runs
        SET state_tag = 'Completed', evidence = ?, reason = NULL, worker_id = NULL,
          lease_expires_at = NULL, usage = ?, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
          AND lease_expires_at > ?
      `).run(input.evidence, JSON.stringify(usage), input.at, input.taskId, input.workerId, input.fence, input.at).changes === 1
      if (changed) {
        recordRoutineRunEvent(database, {
          runId: input.taskId,
          event: 'Completed',
          from: 'Running',
          to: 'Completed',
          fence: input.fence,
          usage,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Stages the failure report a daily check-in owes its dated issue.
   *
   * A failed run is exactly when the heartbeat matters most: without a report,
   * a broken morning reads like a quiet one. The insert rides the settle
   * transaction, so a crash cannot lose the report once the run is gone, and a
   * run that staged its own report keeps it. A retrying run stages nothing,
   * because a later attempt may still report Completed.
   */
  const stageRoutineRunFailureReport = (taskId: string, reason: string, at: string): void => {
    const run = database.prepare(`
      SELECT routine_runs.scheduled_for, routines.id AS routine_id, routines.repository AS repository, routines.name AS name
      FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      WHERE routine_runs.id = ?
    `).get(taskId) as unknown as { scheduled_for: string, routine_id: string, repository: string, name: string } | undefined
    if (run === undefined || !isRoutineName(run.name))
      return
    const command = routineReportCommand({
      repository: run.repository,
      routineId: run.routine_id,
      routineName: run.name,
      run: { id: taskId, scheduledFor: run.scheduled_for },
      report: { _tag: 'Failed', reason },
    })
    insertRoutineReportCommand(command, at)
    database.prepare('UPDATE routine_report_commands SET body = ?, verdict_json = NULL, entry_json = ?, updated_at = ? WHERE id = ? AND state_tag = \'Pending\'')
      .run(command.body, JSON.stringify(command.entry), at, command.id)
  }

  /**
   * Records one failed Routine run. Invalid provider configuration never retries.
   *
   * A retry returns the run to the queue at the same instant. The unique
   * constraint on that instant still holds, so retrying can never fan one
   * missed morning out into several runs.
   */
  const failRoutineRun: JournalStore['failRoutineRun'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare('SELECT attempts, max_attempts FROM routine_runs WHERE id = ?')
        .get(input.taskId) as unknown as { attempts: number, max_attempts: number } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return 'Rejected'
      }
      const failure = classifyFailure({ message: input.reason })
      const rejectedConfiguration = failure._tag === 'Permanent' && failure.kind === 'provider_config'
      const retrying = !rejectedConfiguration && row.attempts < row.max_attempts
      const to = retrying ? 'Queued' : 'Failed'
      const changed = database.prepare(`
        UPDATE routine_runs
        SET state_tag = ?, reason = ?, worker_id = NULL, lease_expires_at = NULL,
          progress_percent = CASE WHEN ? = 'Queued' THEN 0 ELSE progress_percent END,
          progress_label = CASE WHEN ? = 'Queued' THEN 'Starting' ELSE progress_label END,
          updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(to, input.reason, to, to, input.at, input.taskId, input.workerId, input.fence).changes === 1
      if (changed) {
        recordRoutineRunEvent(database, {
          runId: input.taskId,
          event: retrying ? 'Retrying' : 'Failed',
          from: 'Running',
          to,
          reason: input.reason,
          fence: input.fence,
          at: input.at,
        })
        if (!retrying)
          stageRoutineRunFailureReport(input.taskId, input.reason, input.at)
      }
      database.exec('COMMIT')
      if (!changed)
        return 'Rejected'
      return retrying ? 'Retrying' : 'Failed'
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Requests one issue per Candidate.
   *
   * A command that GitHub refused for good stays Failed, but only for a day. A
   * repository with Issues switched off refused seven proposals, and switching
   * Issues on filed none of them, because nothing ever asked again. One try a
   * day keeps a broken repository quiet and lets a repaired one catch up on its
   * own. Each retry still reports its refusal as an Incident.
   */
  const stageCandidateIssues: JournalStore['stageCandidateIssues'] = (input) => {
    const revive = database.prepare(`
      UPDATE candidate_issue_commands
      SET state_tag = 'Pending', reason = NULL, attempts = 0, updated_at = ?
      WHERE candidate_id = ? AND state_tag = 'Failed' AND updated_at <= ?
    `)
    const statement = database.prepare(`
      INSERT INTO candidate_issue_commands (
        id, candidate_id, repository, routine_name, title, body, state_tag, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?)
      ON CONFLICT (candidate_id) DO NOTHING
    `)
    const revivableBefore = new Date(Date.parse(input.at) - CANDIDATE_ISSUE_RETRY_MILLISECONDS).toISOString()
    let staged = 0
    database.exec('BEGIN IMMEDIATE')
    try {
      input.commands.forEach((command) => {
        if (!isRoutineName(command.routineName))
          return
        if (revive.run(input.at, command.candidateId, revivableBefore).changes === 1) {
          staged += 1
          recordDurableCommandEvent(database, {
            stream: 'candidate_issue',
            commandId: command.id,
            event: 'Revived',
            from: 'Failed',
            to: 'Pending',
            reason: 'A day passed since GitHub refused this proposal, so it is asked again.',
            at: input.at,
          })
          return
        }
        const inserted = statement.run(
          command.id,
          command.candidateId,
          command.repository,
          command.routineName,
          command.title,
          command.body,
          input.at,
          input.at,
        ).changes === 1
        staged += Number(inserted)
        if (inserted) {
          recordDurableCommandEvent(database, {
            stream: 'candidate_issue',
            commandId: command.id,
            event: 'Staged',
            from: null,
            to: 'Pending',
            at: input.at,
          })
        }
      })
      database.exec('COMMIT')
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    return staged
  }

  const claimNextCandidateIssue: JournalStore['claimNextCandidateIssue'] = (workerId, now, leaseMilliseconds) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const expired = database.prepare(`
        SELECT id, fence FROM candidate_issue_commands
        WHERE state_tag = 'Running' AND lease_expires_at <= ?
      `).all(now) as unknown as Array<{ id: string, fence: number }>
      expired.forEach((command) => {
        const recovered = database.prepare(`
          UPDATE candidate_issue_commands
          SET state_tag = 'Pending', worker_id = NULL, lease_expires_at = NULL,
            fence = fence + 1, updated_at = ?
          WHERE id = ? AND state_tag = 'Running' AND fence = ? AND lease_expires_at <= ?
        `).run(now, command.id, command.fence, now).changes === 1
        if (recovered) {
          recordDurableCommandEvent(database, {
            stream: 'candidate_issue',
            commandId: command.id,
            event: 'LeaseRecovered',
            from: 'Running',
            to: 'Pending',
            reason: 'Candidate issue lease expired.',
            fence: command.fence + 1,
            at: now,
          })
        }
      })
      /* Legacy bulk recovery is kept empty by the fenced loop above. */
      database.prepare(`
        UPDATE candidate_issue_commands
        SET state_tag = 'Pending', worker_id = NULL, lease_expires_at = NULL,
          fence = fence + 1, updated_at = ?
        WHERE state_tag = 'Running' AND lease_expires_at <= ?
      `).run(now, now)
      retireRemovedRoutineDefinitions(database, now)

      const activePlaceholders = ROUTINE_NAMES.map(() => '?').join(', ')
      const row = database.prepare(`
        SELECT
          candidate_issue_commands.id,
          candidate_issue_commands.candidate_id,
          candidate_issue_commands.repository,
          candidate_issue_commands.routine_name,
          candidate_issue_commands.title,
          candidate_issue_commands.body,
          candidate_issue_commands.reason,
          candidates.fingerprint,
          candidate_issue_commands.fence,
          repositories.policy_json
        FROM candidate_issue_commands
        JOIN candidates ON candidates.id = candidate_issue_commands.candidate_id
        JOIN repositories ON repositories.github = candidate_issue_commands.repository
        WHERE candidate_issue_commands.state_tag = 'Pending'
          AND candidate_issue_commands.routine_name IN (${activePlaceholders})
          AND repositories.enabled = 1
          AND repositories.writes_enabled = 1
        ORDER BY candidate_issue_commands.updated_at, candidate_issue_commands.id
        LIMIT 1
      `).get(...ROUTINE_NAMES) as unknown as {
            id: string
            candidate_id: string
            repository: string
            routine_name: string
            title: string
            body: string
            reason: string | null
            fingerprint: string
            fence: number
            policy_json: string
          } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return null
      }

      const fence = row.fence + 1
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMilliseconds).toISOString()
      const claimed = database.prepare(`
        UPDATE candidate_issue_commands
        SET state_tag = 'Running', worker_id = ?, lease_expires_at = ?, fence = ?,
          attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND state_tag = 'Pending' AND fence = ?
      `).run(workerId, leaseExpiresAt, fence, now, row.id, row.fence).changes === 1
      if (claimed) {
        recordDurableCommandEvent(database, {
          stream: 'candidate_issue',
          commandId: row.id,
          event: 'Claimed',
          from: 'Pending',
          to: 'Running',
          fence,
          at: now,
        })
      }
      database.exec('COMMIT')
      if (!claimed)
        return null
      return {
        id: row.id,
        candidateId: row.candidate_id,
        repository: row.repository,
        routineName: row.routine_name as ClaimedCandidateIssueCommand['routineName'],
        repositoryMapping: JSON.parse(row.policy_json) as RepositoryMapping,
        title: row.title,
        body: row.body,
        fingerprint: row.fingerprint,
        reason: row.reason,
        fence,
        workerId,
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /** Records the filed issue, and points the Candidate at it. */
  const completeCandidateIssue: JournalStore['completeCandidateIssue'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const changed = database.prepare(`
        UPDATE candidate_issue_commands
        SET state_tag = 'Published', github_issue_number = ?, github_url = ?, reason = NULL,
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(input.issueNumber, input.url, input.at, input.commandId, input.workerId, input.fence).changes === 1
      if (changed) {
        recordDurableCommandEvent(database, {
          stream: 'candidate_issue',
          commandId: input.commandId,
          event: 'Published',
          from: 'Running',
          to: 'Published',
          fence: input.fence,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Records one refused filing, and leaves the command recoverable.
   *
   * A refusal is GitHub answering, not the proposal dying. Every attempt is
   * one create whose answer may change, so the command returns to Pending
   * with its reason kept, and the next pass tries again. Failed stays
   * reserved for dead letters a person has to act on.
   */
  const failCandidateIssue: JournalStore['failCandidateIssue'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare(`
        SELECT attempts, max_attempts FROM candidate_issue_commands
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).get(input.commandId, input.workerId, input.fence) as { attempts: number, max_attempts: number } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return 'Unchanged'
      }
      // This command returned to Pending whatever GitHub answered, and nothing
      // read the attempts the claim had already counted. A repository with
      // issues switched off was asked to file the same proposal 282 times. A
      // refusal no retry can change stops here, and so does a spent budget.
      const terminal = !mayRetryFailure({ message: input.reason, status: input.status })
        || row.attempts >= row.max_attempts
      const state = terminal ? 'Failed' : 'Pending'
      database.prepare(`
        UPDATE candidate_issue_commands
        SET state_tag = ?, reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(state, input.reason, input.at, input.commandId, input.workerId, input.fence)
      recordDurableCommandEvent(database, {
        stream: 'candidate_issue',
        commandId: input.commandId,
        event: terminal ? 'Failed' : 'Deferred',
        from: 'Running',
        to: state,
        reason: input.reason,
        fence: input.fence,
        at: input.at,
      })
      database.exec('COMMIT')
      return terminal ? 'Failed' : 'Deferred'
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Keeps one report command per run. A retry replaces pending content.
   * Publication owns Running and Completed reports, so restaging leaves those alone.
   */
  const insertRoutineReportCommand = (command: RoutineReportCommand, at: string): boolean => {
    const inserted = database.prepare(`
      INSERT INTO routine_report_commands (
        id, routine_id, run_id, repository, routine_name, body, verdict_json, entry_json, state_tag, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)
      ON CONFLICT (run_id) DO UPDATE SET body = excluded.body, verdict_json = excluded.verdict_json,
        entry_json = excluded.entry_json, updated_at = excluded.updated_at
      WHERE routine_report_commands.state_tag = 'Pending'
        AND (routine_report_commands.body <> excluded.body
          OR routine_report_commands.verdict_json IS NOT excluded.verdict_json
          OR routine_report_commands.entry_json IS NOT excluded.entry_json)
    `).run(
      command.id,
      command.routineId,
      command.runId,
      command.repository,
      command.routineName,
      command.body,
      command.verdict === null
        ? null
        : JSON.stringify(command.verdict),
      JSON.stringify(command.entry),
      at,
      at,
    ).changes === 1
    if (inserted) {
      recordDurableCommandEvent(database, {
        stream: 'routine_report',
        commandId: command.id,
        event: 'Staged',
        from: null,
        to: 'Pending',
        at,
      })
    }
    return inserted
  }

  const stageRoutineReport: JournalStore['stageRoutineReport'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const inserted = insertRoutineReportCommand(input.command, input.at)
      database.exec('COMMIT')
      return inserted
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const claimNextRoutineReport: JournalStore['claimNextRoutineReport'] = (workerId, now, leaseMilliseconds, excludedCommandIds = []) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const expired = database.prepare(`
        SELECT id, fence FROM routine_report_commands
        WHERE state_tag = 'Running' AND lease_expires_at <= ?
      `).all(now) as unknown as Array<{ id: string, fence: number }>
      expired.forEach((command) => {
        const recovered = database.prepare(`
          UPDATE routine_report_commands
          SET state_tag = 'Pending', worker_id = NULL, lease_expires_at = NULL,
            fence = fence + 1, updated_at = ?
          WHERE id = ? AND state_tag = 'Running' AND fence = ? AND lease_expires_at <= ?
        `).run(now, command.id, command.fence, now).changes === 1
        if (recovered) {
          recordDurableCommandEvent(database, {
            stream: 'routine_report',
            commandId: command.id,
            event: 'LeaseRecovered',
            from: 'Running',
            to: 'Pending',
            reason: 'Routine report lease expired.',
            fence: command.fence + 1,
            at: now,
          })
        }
      })

      retireRemovedRoutineDefinitions(database, now)
      const activePlaceholders = ROUTINE_NAMES.map(() => '?').join(', ')
      const exclusion = excludedCommandIds.length === 0
        ? ''
        : `AND routine_report_commands.id NOT IN (${excludedCommandIds.map(() => '?').join(', ')})`
      const row = database.prepare(`
        SELECT
          routine_report_commands.id,
          routine_report_commands.routine_id,
          routine_report_commands.run_id,
          routine_report_commands.repository,
          routine_report_commands.routine_name,
          routine_report_commands.body,
          routine_report_commands.verdict_json,
          routine_report_commands.entry_json,
          routine_report_commands.fence,
          routine_runs.scheduled_for,
          routines.tracking_issue_number,
          repositories.policy_json
        FROM routine_report_commands
        JOIN routines ON routines.id = routine_report_commands.routine_id
        JOIN routine_runs ON routine_runs.id = routine_report_commands.run_id
        JOIN repositories ON repositories.github = routine_report_commands.repository
        WHERE routine_report_commands.state_tag = 'Pending'
          AND routine_report_commands.routine_name IN (${activePlaceholders})
          AND routine_runs.state_tag NOT IN ('Queued', 'Running')
          AND NOT EXISTS (SELECT 1 FROM routine_report_commands active
            WHERE active.routine_id = routine_report_commands.routine_id AND active.state_tag = 'Running')
          AND repositories.enabled = 1
          AND repositories.writes_enabled = 1
          ${exclusion}
        ORDER BY routine_report_commands.created_at, routine_report_commands.id
        LIMIT 1
      `).get(...ROUTINE_NAMES, ...excludedCommandIds) as unknown as {
            id: string
            routine_id: string
            run_id: string
            repository: string
            routine_name: string
            verdict_json: string | null
            entry_json: string | null
            body: string
            fence: number
            scheduled_for: string
            tracking_issue_number: number | null
            policy_json: string
          } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return null
      }

      const fence = row.fence + 1
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMilliseconds).toISOString()
      const claimed = database.prepare(`
        UPDATE routine_report_commands
        SET state_tag = 'Running', worker_id = ?, lease_expires_at = ?, fence = ?,
          attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND state_tag = 'Pending' AND fence = ?
      `).run(workerId, leaseExpiresAt, fence, now, row.id, row.fence).changes === 1
      if (claimed) {
        recordDurableCommandEvent(database, {
          stream: 'routine_report',
          commandId: row.id,
          event: 'Claimed',
          from: 'Pending',
          to: 'Running',
          fence,
          at: now,
        })
      }
      // A late retry updates the shared issue with the latest settled report.
      // Each command retains its original archive and publication receipt.
      const content = row.routine_name === 'daily-checkin'
        ? database.prepare(`SELECT report.run_id, report.body, report.verdict_json
            FROM routine_report_commands report JOIN routine_runs run ON run.id = report.run_id
            WHERE report.routine_id = ? AND run.state_tag NOT IN ('Queued', 'Running')
            ORDER BY run.scheduled_for DESC LIMIT 1`).get(row.routine_id) as unknown as { run_id: string, body: string, verdict_json: string | null }
        : row
      const candidates = (database.prepare('SELECT * FROM candidates WHERE run_id = ? ORDER BY created_at').all(content.run_id) as unknown as CandidateRow[])
        .map(readCandidate)
      // The report only claims once its run has settled, so a crash between
      // staging and settling cannot publish a morning the retry is about to
      // rewrite. The retry records its Candidates and settles first; the fold
      // below then carries them into the heading, the issue title derived
      // from it, and the proposal block the comment lists.
      const body = foldCandidatesIntoDailyHeading(content.body, candidates)
      // Issues filed after staging are read here, so the run log names the
      // issue that now owns each Candidate, new or known.
      const entry = parseRunLogEntry(row.entry_json)
      const reported = entry?._tag === 'Scanned'
        ? listReportedCandidates(row.routine_id, entry.fingerprints)
        : []
      database.exec('COMMIT')
      if (!claimed)
        return null
      return {
        id: row.id,
        routineId: row.routine_id,
        runId: row.run_id,
        repository: row.repository,
        routineName: row.routine_name as ClaimedRoutineReportCommand['routineName'],
        verdict: content.verdict_json === null
          ? null
          : JSON.parse(content.verdict_json),
        repositoryMapping: JSON.parse(row.policy_json) as RepositoryMapping,
        body,
        scheduledFor: row.scheduled_for,
        entry,
        trackingIssueNumber: row.tracking_issue_number,
        candidates,
        reported,
        fence,
        workerId,
      }
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Records the published report, and the issue every later run reports to.
   *
   * The issue number is written here rather than when the issue is created, so
   * a run that opened the issue and then failed to comment leaves no Routine
   * pointing at an issue with nothing in it.
   */
  const completeRoutineReport: JournalStore['completeRoutineReport'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const changed = database.prepare(`
        UPDATE routine_report_commands
        SET state_tag = 'Published', github_comment_id = ?, reason = NULL,
          worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(input.commentId, input.at, input.commandId, input.workerId, input.fence).changes === 1
      if (changed) {
        database.prepare(`
          UPDATE routines SET tracking_issue_number = ?, updated_at = ?
          WHERE id = (SELECT routine_id FROM routine_report_commands WHERE id = ?)
        `).run(input.trackingIssueNumber, input.at, input.commandId)
        recordDurableCommandEvent(database, {
          stream: 'routine_report',
          commandId: input.commandId,
          event: 'Published',
          from: 'Running',
          to: 'Published',
          fence: input.fence,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const recordRoutineReportReceipt: JournalStore['recordRoutineReportReceipt'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const changed = database.prepare(`
        UPDATE routine_report_commands SET updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(input.at, input.commandId, input.workerId, input.fence).changes === 1
      if (changed) {
        recordDurableCommandEvent(database, {
          stream: 'routine_report',
          commandId: input.commandId,
          event: input.sink === 'tracking_issue'
            ? 'TrackingIssueConfirmed'
            : 'RunCommentConfirmed',
          from: 'Running',
          to: 'Running',
          fence: input.fence,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  const failRoutineReport: JournalStore['failRoutineReport'] = (input) => {
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare('SELECT attempts, max_attempts FROM routine_report_commands WHERE id = ?')
        .get(input.commandId) as unknown as { attempts: number, max_attempts: number } | undefined
      if (row === undefined) {
        database.exec('COMMIT')
        return false
      }
      const retrying = row.attempts < row.max_attempts
      const to = retrying ? 'Pending' : 'Failed'
      const changed = database.prepare(`
        UPDATE routine_report_commands
        SET state_tag = ?, reason = ?, worker_id = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND state_tag = 'Running' AND worker_id = ? AND fence = ?
      `).run(to, input.reason, input.at, input.commandId, input.workerId, input.fence).changes === 1
      if (changed) {
        recordDurableCommandEvent(database, {
          stream: 'routine_report',
          commandId: input.commandId,
          event: retrying ? 'Deferred' : 'Failed',
          from: 'Running',
          to,
          reason: input.reason,
          fence: input.fence,
          at: input.at,
        })
      }
      database.exec('COMMIT')
      return changed
    }
    catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  return {
    ...agentRetroStore,
    ...takeOwnershipStore,
    ...agentTurnStore,
    ...paybackStore,
    ...trialStore,
    ...routineYieldStore,
    ...timelineStore,
    approveIssue,
    syncRoutines,
    listRoutines,
    openRoutineRun,
    skipRoutineRun,
    getRoutineRun: readRunById,
    getRoutineIssueSource,
    hasRetiredVitalsProofRequirement,
    listRoutineRuns,
    retireRoutines,
    recordCandidates,
    listCandidates,
    reconcileRoutineCandidates,
    stageCandidateIssues,
    claimNextCandidateIssue,
    completeCandidateIssue,
    failCandidateIssue,
    stageRoutineReport,
    claimNextRoutineReport,
    completeRoutineReport,
    recordRoutineReportReceipt,
    failRoutineReport,
    claimNextRoutineRun,
    hasOverdueRoutineRun: now => database.prepare(`
      SELECT 1 FROM routine_runs
      JOIN routines ON routines.id = routine_runs.routine_id
      JOIN repositories ON repositories.github = routines.repository
      WHERE routine_runs.state_tag = 'Queued'
        AND routine_runs.created_at <= ?
        AND routine_runs.scheduled_for <= ?
        AND routines.enabled = 1
        AND routines.retired_at IS NULL
        AND repositories.enabled = 1
      LIMIT 1
    `).get(new Date(Date.parse(now) - 30 * 60 * 1_000).toISOString(), now) !== undefined,
    heartbeatRoutineRun,
    updateRoutineRunProgress,
    completeRoutineRun,
    failRoutineRun,
    isIssueApprovalPending,
    isItemDismissed,
    isRoutineTrackingIssue,
    listOpenIssueNumbers,
    listOpenPullRequestNumbers,
    listUnverifiedClosedPullRequestNumbers,
    recordVerifiedPullRequestClosure,
    ...batchStore,
    ...packageReleaseStore,
    listOpenAgentPullRequests,
    listActiveTaskLeases,
    listRunningTaskItems,
    getReviewApprovalLabelIntent,
    clearReviewApprovalLabelIntent,
    approvePullRequest,
    authorizePublication,
    cancelTask,
    hasPriorityAgentTask: now => hasHigherPriorityTask(0, now, 'adversarial_review'),
    claimNextBaselineRepairTask,
    claimNextConflictTask,
    claimNextIssueWorkTask,
    recordBaselineRepairBlocker,
    findBaselineRepairBlocker,
    listBaselineRepairRetirementCandidates,
    listBaselineRepairTriggers,
    retireBaselineRepairCandidate,
    settleEndedBaselineRepairs,
    queueBaselineRepairForGate,
    claimNextPublication,
    close: () => database.close(),
    closeMissingItems,
    completeTask,
    supersedeTask,
    completePublication,
    deferPublication,
    failPublication,
    failTask,
    getAgentControl,
    getAgentSelection,
    getAgentSlots,
    setAgentSlots,
    getDashboardSnapshot,
    ...reservationObservationStore,
    ...handoffStore,
    getStats,
    listWorkflowEvents,
    groupWorkflowFailures,
    summarizeWorkflowEvents: ({ since }) => (database.prepare(`
      SELECT stream, event, to_state AS "to", COUNT(*) AS count,
        SUM(CASE WHEN reason IS NOT NULL AND NOT ${trialEvent} THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN attempt > 1 THEN 1 ELSE 0 END) AS retried
      FROM workflow_events WHERE occurred_at >= ?
      GROUP BY stream, event, to_state ORDER BY count DESC
    `).all(since) as unknown as WorkflowEventSummary[]).map(row => ({ ...row })),
    providerCanStart,
    reserveProviderStart,
    releaseProviderStart,
    renewProviderStart,
    recordProviderFailure,
    recordProviderSuccess,
    closeStaleUsageLimitCircuits,
    listProviderCircuits,
    getWorkerSession,
    heartbeatPublication,
    hasPullRequestApproval,
    heartbeatTask,
    countOpenPullRequests,
    getIssueTriageEvidence,
    listReviewRuns,
    storedReviewForHead,
    needsAttentionTask,
    requestRestart,
    finishUpdatePreparation,
    getRestartRequest,
    beginRestart,
    completeRestart,
    requireRestartAction,
    prepareForRestart,
    isSafeToRestart,
    dismissItem,
    getOpenPullRequestStatus,
    getOpenPullRequest,
    getTask,
    listTasks,
    getOpenIssueStatus,
    getPullRequestWatchState,
    restoreItem,
    getSelectionMode,
    setSelectionMode,
    pauseAgents,
    setRepositoryPaused,
    mayWriteRepository,
    isRepositoryPaused: github => database.prepare('SELECT 1 FROM repositories WHERE github = ? AND paused = 1').get(github) !== undefined,
    setRepositoryWritesEnabled,
    listTrustedContributors,
    isTrustedContributor,
    setTrustedContributor,
    removeTrustedContributor,
    recordObservation,
    recordPollObservation,
    recordIncident,
    retainPrivateDetails: (details) => {
      const insert = database.prepare('INSERT OR IGNORE INTO private_details (kind, entry) VALUES (?, ?)')
      for (const path of details.paths)
        insert.run('Path', path)
      for (const host of details.hosts)
        insert.run('Link', host)
      const rows = database.prepare('SELECT kind, entry FROM private_details ORDER BY entry').all() as Array<{ kind: 'Path' | 'Link', entry: string }>
      return {
        paths: rows.filter(row => row.kind === 'Path').map(row => row.entry),
        hosts: rows.filter(row => row.kind === 'Link').map(row => row.entry),
      }
    },
    resolveIncident,
    resolveIncidents,
    resolveRunnerLostIncident,
    listIncidents,
    listRunnerLostIncidents,
    recordPollAttempt,
    recordPollFailure,
    recordPollSuccess,
    resumeAgents,
    selectAgent,
    recoverInterruptedAgentTasks,
    retryRecoverableWorkerFailures,
    restoreOutageRecoveryBudget,
    resolveStaleTaskIncidents,
    saveWorkerSession,
    stagePublication,
    supersedePublication,
    syncRepositories,
    updateAgentProgress,
  }
}
