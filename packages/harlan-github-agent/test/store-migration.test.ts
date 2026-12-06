import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { repositoryQuarantineReason } from '../src/github-write-gate.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'harlan-agent-store-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

it('requires a fresh conflict label application after upgrading an unbound label', () => {
  const path = join(directory, 'state.sqlite')
  const at = '2026-12-04T00:00:00.000Z'
  const mapping = repositoryMapping({ pullRequestReview: false })
  const subject = pullRequestItem({
    author: 'contributor',
    headRepository: 'contributor/example',
    approvalLabels: ['review'],
  })
  const before = openJournalStore(path)
  before.syncRepositories([mapping], at)
  before.recordPollObservation({ subject, observedAt: at })
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('DROP TABLE conflict_approval_labels; PRAGMA user_version = 117;')
  legacy.close()
  const migrated = openJournalStore(path)
  try {
    const observed = migrated.recordPollObservation({ subject, observedAt: at })
    if (observed._tag !== 'Duplicate')
      throw new Error('Expected the existing fork Revision.')
    const request = {
      repository: mapping.github,
      pullRequestNumber: subject.number,
      revisionId: observed.revisionId,
      kind: 'review' as const,
      source: 'label' as const,
      at,
    }
    expect(migrated.approvePullRequest(request)).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'RevisionMismatch' },
    })
    expect(migrated.claimNextConflictTask('worker', at, 60_000)).toBeNull()
    migrated.recordPollObservation({
      subject: { ...subject, approvalLabels: [] },
      observedAt: at,
    })
    migrated.recordPollObservation({ subject, observedAt: at })
    expect(migrated.approvePullRequest(request)).toMatchObject({ _tag: 'Approved' })
    expect(migrated.claimNextConflictTask('worker', at, 60_000)?.revisionId).toBe(observed.revisionId)
    expect(migrated.claimNextAdversarialReviewTask('reviewer', at, 60_000)).toBeNull()
  }
  finally {
    migrated.close()
  }
})

it('upgrades version 114 tables so agy selections, turns, circuits, and sessions persist', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec(`PRAGMA foreign_keys = OFF;
    CREATE TABLE agent_selection_legacy (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      tag TEXT NOT NULL CHECK (tag IN ('FollowsConfiguration', 'Pinned', 'Automatic')),
      provider TEXT CHECK (provider IN ('codex', 'opencode')),
      model TEXT,
      reasoning_effort TEXT,
      provider_order TEXT CHECK (provider_order IS NULL OR json_valid(provider_order)),
      updated_at TEXT NOT NULL,
      CHECK ((tag = 'Pinned') = (provider IS NOT NULL)),
      CHECK ((tag = 'Automatic') = (provider_order IS NOT NULL))
    );
    INSERT INTO agent_selection_legacy SELECT * FROM agent_selection;
    DROP TABLE agent_selection;
    ALTER TABLE agent_selection_legacy RENAME TO agent_selection;
    PRAGMA user_version = 114;`)
  legacy.close()
  const migrated = openJournalStore(path)
  try {
    migrated.selectAgent({
      _tag: 'Pinned',
      provider: 'agy',
      model: 'gemini-3.8-flash-medium',
      reasoningEffort: null,
    }, '2026-11-25T01:00:00.000Z')
    expect(migrated.getAgentSelection()).toEqual({
      _tag: 'Pinned',
      provider: 'agy',
      model: 'gemini-3.8-flash-medium',
      reasoningEffort: null,
    })
    migrated.recordProviderFailure({
      provider: 'agy',
      credential: 'google-account',
      model: 'gemini-3.8-flash-medium',
      failureClass: 'usage_limit',
      detail: '429 RESOURCE_EXHAUSTED',
      at: '2026-11-25T01:00:00.000Z',
    })
    expect(migrated.providerCanStart({
      provider: 'agy',
      credential: 'google-account',
      model: 'gemini-3.8-flash-medium',
      at: '2026-11-25T01:00:00.000Z',
    })).toBe(false)
  }
  finally {
    migrated.close()
  }
})

it('upgrades version 96 Routines so a spec can set when', () => {
  const path = join(directory, 'state.sqlite')
  const at = '2026-11-17T01:00:00.000Z'
  const entry = {
    name: 'daily-checkin' as const,
    crons: ['40 8 * * *'],
    timeZone: 'UTC',
    mode: 'propose' as const,
    enabled: true,
  }
  const before = openJournalStore(path)
  before.syncRoutines({
    repository: 'harlan-zw/example',
    specSha: 'head',
    entries: [entry],
    at,
  })
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('ALTER TABLE routines DROP COLUMN run_when; PRAGMA user_version = 96;')
  legacy.close()
  const migrated = openJournalStore(path)
  try {
    expect(migrated.listRoutines('harlan-zw/example')).toMatchObject([
      { name: 'daily-checkin', specSha: 'head' },
    ])
    expect(migrated.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'head',
      entries: [
        { ...entry, when: 'changed' },
      ],
      at,
    }))
      .toMatchObject([
        { name: 'daily-checkin', when: 'changed' },
      ])
  }
  finally {
    migrated.close()
  }
})

it('upgrades version 90 without blocking an accepted Update', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  const at = '2026-10-12T01:00:00.000Z'
  before.requestRestart({
    id: 'legacy-update',
    source: 'helper',
    operation: {
      _tag: 'Update',
      targetCommit: 'a'.repeat(40),
      preparation: 'Ready',
    },
    at,
  })
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('ALTER TABLE restart_requests DROP COLUMN preparation_tag; PRAGMA user_version = 90;')
  legacy.close()
  const migrated = openJournalStore(path)
  try {
    expect(migrated.getRestartRequest()).toMatchObject({
      id: 'legacy-update',
      operation: { preparation: 'Ready' },
    })
    expect(migrated.beginRestart({ id: 'legacy-update', processId: 'next-process', at })).toMatchObject({ _tag: 'Restarting' })
  }
  finally {
    migrated.close()
  }
})

it('upgrades version 89 provider circuits without losing observed failures', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  const input = {
    provider: 'opencode' as const,
    credential: 'opencode-go',
    model: 'zai-coding-plan/glm-5.3-flash',
    at: '2026-10-12T01:00:00.000Z',
  }
  before.recordProviderFailure({ ...input, failureClass: 'network', detail: 'Network failed.' })
  before.close()
  const legacy = new DatabaseSync(path)
  const schema = legacy.prepare('SELECT sql FROM sqlite_master WHERE name = \'provider_circuits\'').get() as { sql: string }
  legacy.exec(`PRAGMA foreign_keys = OFF;
    ${schema.sql.replace(/^CREATE TABLE[^(]+/, 'CREATE TABLE legacy_circuits ').replace(', \'usage_limit\'', '')};
    INSERT INTO legacy_circuits SELECT * FROM provider_circuits;
    DROP TABLE provider_circuits;
    ALTER TABLE legacy_circuits RENAME TO provider_circuits;
    PRAGMA user_version = 89;`)
  legacy.close()
  const migrated = openJournalStore(path)
  try {
    expect(migrated.listProviderCircuits()).toContainEqual(expect.objectContaining({ failureClass: 'network', failures: 1 }))
    migrated.recordProviderFailure({ ...input, failureClass: 'usage_limit', detail: 'Weekly limit exhausted.' })
    expect(migrated.providerCanStart(input)).toBe(false)
  }
  finally {
    migrated.close()
  }
})

it('upgrades version 88 Routine runs for manual Agent selection', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path, true, CODEX_AGENT_PROFILE)
  const at = '2026-10-12T01:00:00.000Z'
  before.syncRepositories([
    repositoryMapping(),
  ], at)
  const [routine] = before.syncRoutines({
    repository: 'harlan-zw/example',
    specSha: 'head',
    entries: [
      {
        name: 'ci-review',
        crons: ['0 1 * * *'],
        timeZone: 'UTC',
        mode: 'report',
        enabled: true,
      },
    ],
    at,
  })
  if (routine === undefined)
    throw new Error('Expected a Routine.')
  const existing = before.openRoutineRun({
    routineId: routine.id,
    scheduledFor: at,
    specSha: 'head',
    at,
  })
  if (existing === null)
    throw new Error('Expected an existing Routine run.')
  before.close()

  const version88 = new DatabaseSync(path)
  version88.exec('ALTER TABLE routine_runs DROP COLUMN agent_selection_json; PRAGMA user_version = 88;')
  version88.close()

  const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
  try {
    expect(migrated.getRoutineRun(existing.id)).toMatchObject({
      id: existing.id,
      state: { _tag: 'Queued' },
    })
    const selected = migrated.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-10-12T01:01:00.000Z',
      specSha: 'head',
      agentSelection: { provider: 'codex', model: 'gpt-6.1-sol', reasoningEffort: 'medium' },
      at,
    })
    if (selected === null)
      throw new Error('Expected a selected Routine run.')
    expect(migrated.claimNextRoutineRun('worker', '2026-10-12T01:02:00.000Z', 60_000))
      .toMatchObject({
        id: selected.id,
        agentSelection: { provider: 'codex', model: 'gpt-6.1-sol', reasoningEffort: 'medium' },
      })
  }
  finally {
    migrated.close()
  }
})

it('preserves current and cancelled Review authority when upgrading Task lookups', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  for (const number of [24, 25]) {
    const subject = pullRequestItem({ number, mergeState: 'clean' })
    const observed = before.recordObservation({
      externalId: `review-${number}`,
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a Review Revision.')
    const task = before.claimNextAdversarialReviewTask('reviewer', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected a Review Task.')
    const reviewRunId = `run-${number}`
    before.recordReviewRun({
      id: reviewRunId,
      repository: subject.repository,
      pullRequestNumber: number,
      revisionId: observed.revisionId,
      headSha: subject.headSha,
      provider: 'codex',
      sessionId: 'session',
      model: 'model',
      agentVersion: '1',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      confidence: 95,
      findings: [],
    })
    before.recordReviewPublication({
      id: `publication-${number}`,
      reviewRunId,
      body: '### READY',
      at: '2026-08-13T01:03:00.000Z',
      result: { _tag: 'Published', githubCommentId: number, url: `${subject.url}#comment-${number}` },
    })
    if (number === 24) {
      before.completeWorkerTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: '2026-08-13T01:03:01.000Z',
        evidence: reviewRunId,
      })
    }
    else {
      before.cancelTask({ taskId: task.id, at: '2026-08-13T01:03:01.000Z' })
    }
  }
  const eligible = before.listReviewGateRefreshes()
  expect(eligible.map(review => review.pullRequestNumber)).toEqual([24])
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('DROP INDEX IF EXISTS worker_tasks_subject_kind; DROP INDEX IF EXISTS tasks_subject_kind; PRAGMA user_version = 83;')
  legacy.close()

  for (let reopen = 0; reopen < 2; reopen += 1) {
    const migrated = openJournalStore(path)
    try {
      expect(migrated.listReviewGateRefreshes()).toEqual(eligible)
    }
    finally { migrated.close() }
  }
})

it('backfills an issue Approval from every issue work Task an older journal queued', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  const observed = before.recordObservation({
    externalId: 'approved-before-the-table-existed',
    observedAt: '2026-08-13T01:00:00.000Z',
    source: 'poll',
    subject: issueItem({ author: 'contributor' }),
  })
  if (observed._tag !== 'Inserted')
    throw new Error('Expected a new issue Revision.')
  expect(before.approveIssue({
    repository: 'harlan-zw/example',
    issueNumber: 12,
    revisionId: observed.revisionId,
    at: '2026-08-13T01:00:01.000Z',
  })._tag).toBe('Approved')
  const triage = before.claimNextIssueTriageTask('triage', '2026-08-13T01:00:02.000Z', 60_000)
  if (triage === null)
    throw new Error('Expected Issue triage.')
  before.completeWorkerTask({
    taskId: triage.id,
    workerId: triage.state.workerId,
    fence: triage.state.fence,
    at: '2026-08-13T01:00:03.000Z',
    evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
  })
  before.close()
  // An older journal proved the Approval only through the work Task it queued.
  const legacy = new DatabaseSync(path)
  legacy.exec('DROP TABLE issue_approvals; PRAGMA user_version = 70;')
  legacy.close()

  const migrated = openJournalStore(path)
  try {
    expect(migrated.isIssueApprovalPending('harlan-zw/example', 12, observed.revisionId)).toBe(false)
    expect(migrated.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T02:00:00.000Z',
    }))
      .toEqual({
        _tag: 'Duplicate',
        work: 'issue_work',
        taskId: expect.any(String),
      })
    expect(migrated.getDashboardSnapshot('2026-08-13T02:00:00.000Z').queue)
      .toContainEqual(expect.objectContaining({
        number: 12,
        state: { _tag: 'Queued', work: 'issue_work' },
      }))
  }
  finally {
    migrated.close()
  }
})

it('retires legacy Service Review refresh incidents when repository ownership starts', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  const at = '2026-08-18T00:00:00.000Z'
  const incident = {
    kind: 'unknown' as const,
    severity: 'error' as const,
    message: 'GitHub could not read the Review gates.',
    recovery: { _tag: 'ActionRequired' as const },
    at,
  }
  const legacyRefresh = before.recordIncident({
    ...incident,
    scope: { _tag: 'Service' },
    operation: 'review_gate_refresh',
  })
  const unrelatedService = before.recordIncident({
    ...incident,
    scope: { _tag: 'Service' },
    operation: 'review_status_publication',
  })
  const repositoryRefresh = before.recordIncident({
    ...incident,
    scope: { _tag: 'Repository', repository: 'harlan-zw/example' },
    operation: 'review_gate_refresh',
  })
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('ALTER TABLE review_gate_projections DROP COLUMN command_id; PRAGMA user_version = 69;')
  legacy.close()

  const migrated = openJournalStore(path)
  try {
    const incidents = migrated.listIncidents()
    expect(incidents).not.toContainEqual(expect.objectContaining({ id: legacyRefresh.id }))
    expect(incidents).toEqual(expect.arrayContaining([unrelatedService, repositoryRefresh]))
  }
  finally {
    migrated.close()
  }
})

function dropReviewResolutionAdditions(database: DatabaseSync): void {
  dropRestartOperationAdditions(database)
  database.exec('DROP TABLE IF EXISTS review_gate_projections')
  database.exec('DROP INDEX IF EXISTS routines_active')
  const routineRunColumns = database.prepare('PRAGMA table_info(routine_runs)').all() as unknown as Array<{ name: string }>
  if (routineRunColumns.some(column => column.name === 'mode'))
    database.exec('ALTER TABLE routine_runs DROP COLUMN mode')
  const routineColumns = database.prepare('PRAGMA table_info(routines)').all() as unknown as Array<{ name: string }>
  if (routineColumns.some(column => column.name === 'retired_at'))
    database.exec('ALTER TABLE routines DROP COLUMN retired_at')
  database.exec('DROP TABLE IF EXISTS review_evidence_scopes')
  database.exec('DROP TABLE IF EXISTS review_resolutions')
  const reviewStatusColumns = database.prepare('PRAGMA table_info(review_status_commands)').all() as unknown as Array<{ name: string }>
  if (reviewStatusColumns.some(column => column.name === 'retry_at'))
    database.exec('ALTER TABLE review_status_commands DROP COLUMN retry_at')
  if (reviewStatusColumns.some(column => column.name === 'desired_outcome'))
    database.exec('ALTER TABLE review_status_commands DROP COLUMN desired_outcome')
  if (reviewStatusColumns.some(column => column.name === 'review_run_id'))
    database.exec('ALTER TABLE review_status_commands DROP COLUMN review_run_id')
}

/** Rewinds past the Repair report table, which every version below 60 predates. */
function dropRepairReports(database: DatabaseSync): void {
  database.exec('DROP TABLE IF EXISTS repair_reports')
}

function dropRestartOperationAdditions(database: DatabaseSync): void {
  dropRepairReports(database)
  const columns = database.prepare('PRAGMA table_info(restart_requests)').all() as unknown as Array<{ name: string }>
  if (columns.some(column => column.name === 'target_commit'))
    database.exec('ALTER TABLE restart_requests DROP COLUMN target_commit')
  if (columns.some(column => column.name === 'operation_tag'))
    database.exec('ALTER TABLE restart_requests DROP COLUMN operation_tag')
}

/** Rewinds past the Routine tables, which every version below 38 predates. */
function dropRoutines(database: DatabaseSync): void {
  dropReviewResolutionAdditions(database)
  database.exec('DROP TABLE IF EXISTS provider_circuits')
  database.exec('DROP TABLE IF EXISTS workflow_events')
  database.exec('DROP TABLE IF EXISTS pull_request_closure_verifications')
  database.exec('DROP TABLE IF EXISTS review_closure_resolutions')
  database.exec('DROP TABLE IF EXISTS restart_requests')
  database.exec('DROP TABLE IF EXISTS agent_feedback')
  database.exec('DROP TABLE IF EXISTS routine_report_commands')
  database.exec('DROP TABLE IF EXISTS candidate_issue_commands')
  database.exec('DROP TABLE IF EXISTS candidates')
  database.exec('DROP TABLE IF EXISTS routine_runs')
  database.exec('DROP TABLE IF EXISTS routines')
}

/** Every rewind here predates the newest schema, so its additions have to go too. */
function dropSelectionMode(database: DatabaseSync): void {
  database.exec('ALTER TABLE agent_control DROP COLUMN selection_mode')
  database.exec('DROP TABLE item_dismissals')
  database.exec('ALTER TABLE repositories DROP COLUMN writes_enabled')
  dropRoutines(database)
  restoreExpectedUpdatedAt(database)
}

/** Rewinds the triage comment table to version 49, which still stored the expected updated at. */
function restoreExpectedUpdatedAt(database: DatabaseSync): void {
  database.exec(`ALTER TABLE issue_triage_comment_commands ADD COLUMN expected_updated_at TEXT NOT NULL DEFAULT ''`)
}

/**
 * Builds a journal that still speaks the pre-GitHub vocabulary.
 *
 * Opening it at the current version has to carry the old rows across, which is
 * the part a fresh in-memory database can never exercise: a new journal has no
 * `Waiting` or `NeedsAttention` row to migrate.
 */
function journalAtVersion22(path: string): void {
  const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-18T00:00:00.000Z')
  store.setRepositoryWritesEnabled('harlan-zw/example', true)
  store.recordObservation({
    externalId: 'legacy-pr',
    observedAt: '2026-08-18T00:00:00.000Z',
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean' }),
  })
  store.close()

  const database = new DatabaseSync(path)
  database.exec('PRAGMA foreign_keys = OFF')
  // Rewind the vocabulary and the schema version to what version 22 stored.
  for (const table of ['tasks', 'worker_tasks']) {
    const definition = (database.prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
    ).get(table) as { sql: string }).sql
    // `ALTER TABLE ... RENAME` rewrites sqlite_master with the name quoted.
    database.exec(definition
      .replace(new RegExp(`CREATE TABLE\\s+"?${table}"?`), `CREATE TABLE ${table}_v22`)
      .replaceAll(`'ActionRequired'`, `'NeedsAttention'`))
    database.exec(`INSERT INTO ${table}_v22 SELECT * FROM ${table}`)
    database.exec(`DROP TABLE ${table}`)
    database.exec(`ALTER TABLE ${table}_v22 RENAME TO ${table}`)
  }
  database.exec('ALTER TABLE review_runs DROP COLUMN usage')
  database.exec(`ALTER TABLE review_runs RENAME TO attempts`)
  database.exec(`ALTER TABLE review_publications RENAME COLUMN review_run_id TO attempt_id`)
  const attempts = (database.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attempts'`,
  ).get() as { sql: string }).sql
  database.exec(attempts
    .replace(/CREATE TABLE\s+"?attempts"?/, 'CREATE TABLE attempts_v22')
    .replaceAll(`'Pending'`, `'Waiting'`))
  database.exec('INSERT INTO attempts_v22 SELECT * FROM attempts')
  database.exec('DROP TABLE attempts')
  database.exec('ALTER TABLE attempts_v22 RENAME TO attempts')

  // Version 22 also named its indexes after the old table.
  database.exec('DROP INDEX IF EXISTS review_runs_subject_completed')
  database.exec('DROP INDEX IF EXISTS review_publications_run_created')
  database.exec('CREATE INDEX attempts_subject_completed ON attempts(subject_id, completed_at DESC)')
  database.exec('CREATE INDEX review_publications_attempt_created ON review_publications(attempt_id, created_at)')

  database.prepare(`UPDATE worker_tasks SET state_tag = 'NeedsAttention', reason = 'Legacy state.'`).run()
  // Version 22 stored no Agent selection.
  database.exec('DROP TABLE IF EXISTS agent_selection')
  dropSelectionMode(database)
  database.exec('PRAGMA user_version = 22')
  database.close()
}

/**
 * Builds a journal with one Published Publication, then removes the base branch
 * column so the stack migration has a real row to backfill.
 */
function journalAtVersion25(path: string): void {
  const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-18T00:00:00.000Z')
  store.setRepositoryWritesEnabled('harlan-zw/example', true)
  store.recordObservation({
    externalId: 'migrated-pr',
    observedAt: '2026-08-18T00:00:00.000Z',
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean' }),
  })
  const review = store.claimNextAdversarialReviewTask('review-agent', '2026-08-18T00:01:00.000Z', 600_000)
  if (review === null)
    throw new Error('Expected the review Task.')
  const queued = store.queueBaselineRepairForReview({
    taskId: review.id,
    workerId: review.state.workerId,
    fence: review.state.fence,
    baseSha: review.pullRequest.baseSha,
    at: '2026-08-18T00:02:00.000Z',
  })
  if (queued._tag === 'Rejected' || queued._tag === 'NotAuthorized')
    throw new Error(queued.reason)
  const repair = store.claimNextBaselineRepairTask('baseline-agent', '2026-08-18T00:03:00.000Z', 600_000)
  if (repair === null)
    throw new Error('Expected the Baseline repair Task.')
  const staged = store.stagePublication({
    taskId: repair.id,
    workerId: repair.state.workerId,
    fence: repair.state.fence,
    at: '2026-08-18T00:04:00.000Z',
    publication: {
      _tag: 'OpenPullRequest',
      taskKind: 'baseline_repair',
      pullRequestNumber: repair.pullRequestNumber,
      pullRequestTitle: 'fix(ci): repair the default branch',
      pullRequestBody: 'Repairs default branch CI.',
      commitSha: 'baseline-commit',
      baseSha: repair.pullRequest.baseSha,
      baseRef: 'main',
      expectedHeadSha: repair.pullRequest.baseSha,
      headRef: 'fix/baseline-ci-abcdef012345',
      artifactRef: 'refs/harlan-github-agent/publications/baseline',
      patchDigest: 'patch',
      changedFiles: 1,
    },
  })
  if (staged._tag !== 'Staged')
    throw new Error('Expected a staged publication.')
  store.close()

  const database = new DatabaseSync(path)
  database.exec('PRAGMA foreign_keys = OFF')
  const definition = (database.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'publication_commands'`,
  ).get() as { sql: string }).sql
  const columns = (database.prepare('PRAGMA table_info(publication_commands)').all() as unknown as Array<{ name: string }>)
    .map(column => column.name)
    .filter(name => name !== 'base_ref')
  database.exec(definition
    .replace(/CREATE TABLE\s+"?publication_commands"?/, 'CREATE TABLE publication_commands_v25')
    .replace(/\s*base_ref TEXT NOT NULL CHECK \(base_ref != ''\),/, '')
    .replace(/\s*-- [^\n]*\n\s*CHECK \(base_ref != head_ref\),/, ''))
  database.exec(`INSERT INTO publication_commands_v25 (${columns.join(', ')}) SELECT ${columns.join(', ')} FROM publication_commands`)
  database.exec('DROP TABLE publication_commands')
  database.exec('ALTER TABLE publication_commands_v25 RENAME TO publication_commands')
  database.exec('CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag)')
  database.exec(`CREATE UNIQUE INDEX one_live_publication_command_per_task
    ON publication_commands(task_id) WHERE state_tag IN ('Pending', 'Running', 'Published')`)
  const rebuilt = database.prepare('PRAGMA table_info(publication_commands)').all() as unknown as Array<{ name: string }>
  if (rebuilt.some(column => column.name === 'base_ref'))
    throw new Error('Version 25 stored no base branch, so the rewind must remove that column.')
  database.exec('ALTER TABLE review_runs DROP COLUMN usage')
  dropSelectionMode(database)
  database.exec('PRAGMA user_version = 25')
  database.close()
}

function journalAtVersion30(path: string): void {
  const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-18T00:00:00.000Z')
  store.setRepositoryWritesEnabled('harlan-zw/example', true)
  const observed = store.recordObservation({
    externalId: 'review-usage-migration',
    observedAt: '2026-08-18T00:00:00.000Z',
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean' }),
  })
  store.close()
  if (observed._tag !== 'Inserted')
    throw new Error('Expected the Review migration pull request.')

  const database = new DatabaseSync(path)
  database.exec('ALTER TABLE review_runs DROP COLUMN usage')
  const subject = database.prepare(`SELECT id FROM subjects WHERE github_number = 24`).get() as { id: number }
  database.prepare(`
    INSERT INTO review_runs (
      id, subject_id, revision_id, kind, provider, session_id, model, agent_version,
      skill_digest, head_sha, started_at, completed_at, gates, outcome_tag,
      confidence, findings, content_digest
    ) VALUES (?, ?, ?, 'adversarial_review', 'codex', 'session-legacy', 'gpt-5.6-sol',
      '1.0.0', ?, 'abc123', ?, ?, ?, 'Ready', 95, '[]', ?)
  `).run(
    'legacy-review-run',
    subject.id,
    observed.revisionId,
    'f'.repeat(64),
    '2026-08-18T00:01:00.000Z',
    '2026-08-18T00:02:00.000Z',
    JSON.stringify({
      head: { _tag: 'Passed', evidence: [] },
      merge: { _tag: 'Passed', evidence: [] },
      metadata: { _tag: 'Passed', evidence: [] },
      review: { _tag: 'Passed', evidence: [] },
      verification: { _tag: 'Passed', evidence: [] },
      ci: { _tag: 'Passed', evidence: [] },
    }),
    'a'.repeat(64),
  )
  dropRoutines(database)
  restoreExpectedUpdatedAt(database)
  database.exec('PRAGMA user_version = 30')
  database.close()
}

describe('stacked pull request migration', () => {
  it('gives every existing Publication the default branch as its base', () => {
    const path = join(directory, 'state.sqlite')
    journalAtVersion25(path)

    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    const claimed = store.claimNextPublication('publisher', '2026-08-18T00:05:00.000Z', 60_000)
    store.close()

    expect(claimed).toEqual(expect.objectContaining({ baseRef: 'main', headRef: 'fix/baseline-ci-abcdef012345' }))
  })
})

describe('review usage migration', () => {
  it('marks older Review runs as unavailable', () => {
    const path = join(directory, 'state.sqlite')
    journalAtVersion30(path)

    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(store.listReviewRuns('harlan-zw/example', 24)[0]?.usage).toEqual({ _tag: 'Unavailable' })
    }
    finally {
      store.close()
    }
  })
})

describe('pull request closure verification migration', () => {
  it('rechecks closure resolutions written before exact verification existed', () => {
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    const repository = repositoryMapping()
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    store.syncRepositories([repository], '2026-08-18T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    const observed = store.recordObservation({
      externalId: 'review-before-legacy-closure',
      observedAt: '2026-08-18T00:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the open pull request Revision.')
    const review = store.claimNextAdversarialReviewTask('review-agent', '2026-08-18T00:01:00.000Z', 600_000)
    if (review === null)
      throw new Error('Expected the Review Task.')
    const staged = store.stageReviewStatus({
      taskKind: 'adversarial_review',
      phase: 'terminal',
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-18T00:02:00.000Z',
      revisionId: review.revisionId,
      expectedHeadSha: pullRequest.headSha,
      body: '### 🤖 READY',
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimReviewStatus(staged.commandId, 'status-agent', '2026-08-18T00:02:01.000Z', 60_000)
    if (command === null)
      throw new Error('Expected the Review status command.')
    store.completeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-18T00:02:02.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
    })
    store.completeWorkerTask({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-18T00:02:03.000Z',
      evidence: 'Review finished.',
    })
    const merged = store.recordObservation({
      externalId: 'legacy-closure-resolution',
      observedAt: '2026-08-18T00:03:00.000Z',
      source: 'poll',
      subject: {
        ...pullRequest,
        state: 'closed',
        mergedAt: '2026-08-18T00:03:00.000Z',
        updatedAt: '2026-08-18T00:03:00.000Z',
      },
    })
    if (merged._tag !== 'Inserted')
      throw new Error('Expected the merged pull request Revision.')
    expect(store.recordVerifiedPullRequestClosure({
      repository: repository.github,
      pullRequestNumber: pullRequest.number,
      revisionId: merged.revisionId,
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      disposition: { _tag: 'Merged' },
      at: '2026-08-18T00:03:00.000Z',
    })).toBe(true)
    expect(store.recordReviewClosure({
      repository: repository.github,
      pullRequestNumber: pullRequest.number,
      revisionId: merged.revisionId,
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      disposition: { _tag: 'Merged' },
      result: { _tag: 'Superseded' },
      at: '2026-08-18T00:04:00.000Z',
    })).toBe(true)
    store.close()

    const oldJournal = new DatabaseSync(path)
    dropReviewResolutionAdditions(oldJournal)
    oldJournal.exec(`
      DROP TABLE provider_circuits;
      DROP TABLE workflow_events;
      ALTER TABLE routine_runs DROP COLUMN usage;
      DROP TABLE pull_request_closure_verifications;
      PRAGMA user_version = 48;
    `)
    restoreExpectedUpdatedAt(oldJournal)
    oldJournal.close()

    const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(migrated.listUnverifiedClosedPullRequestNumbers(repository.github)).toEqual([pullRequest.number])
    }
    finally {
      migrated.close()
    }
  })
})

describe('installation permission recovery migration', () => {
  it('gives Tasks blocked by the old Workflow permission request one bounded recovery', () => {
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-18T00:00:00.000Z')
    store.setRepositoryWritesEnabled('harlan-zw/example', true)
    store.recordObservation({
      externalId: 'old-workflow-permission',
      observedAt: '2026-08-18T00:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const reason = 'The level of access for permissions requested are not granted to this installation.'
    let elapsedMilliseconds = 0
    const at = (advance = 1_000) => {
      elapsedMilliseconds += advance
      return new Date(Date.parse('2026-08-18T00:00:00.000Z') + elapsedMilliseconds).toISOString()
    }
    for (let recovery = 0; recovery <= 5; recovery += 1) {
      for (const attempt of [1, 2, 3]) {
        const task = store.claimNextConflictTask(`worker-${recovery}-${attempt}`, at(), 60_000)
        if (task === null)
          throw new Error(`Expected attempt ${attempt} of recovery ${recovery}.`)
        store.failTask({
          taskId: task.id,
          workerId: task.state.workerId,
          fence: task.state.fence,
          at: at(),
          reason,
        })
      }
      if (recovery < 5)
        expect(store.retryRecoverableWorkerFailures(at(3_600_000))).toBe(1)
    }
    expect(store.listIncidents()[0]?.recovery).toEqual({ _tag: 'Exhausted' })
    store.close()

    const oldJournal = new DatabaseSync(path)
    dropRoutines(oldJournal)
    restoreExpectedUpdatedAt(oldJournal)
    oldJournal.exec('PRAGMA user_version = 32')
    oldJournal.close()

    const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(migrated.listIncidents()).toEqual([])
      expect(migrated.retryRecoverableWorkerFailures(at())).toBe(1)
      expect(migrated.claimNextConflictTask('recovered-worker', at(), 60_000)).not.toBeNull()
    }
    finally {
      migrated.close()
    }
  })
})

describe('provider session recovery migration', () => {
  it('gives exhausted provider stalls one fresh Agent recovery', () => {
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-18T00:00:00.000Z')
    store.setRepositoryWritesEnabled('harlan-zw/example', true)
    store.recordObservation({
      externalId: 'stalled-issue',
      observedAt: '2026-08-18T00:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const reason = 'The opencode session stopped sending output.'
    let elapsedMilliseconds = 0
    const at = (advance = 1_000) => {
      elapsedMilliseconds += advance
      return new Date(Date.parse('2026-08-18T00:00:00.000Z') + elapsedMilliseconds).toISOString()
    }
    for (let recovery = 0; recovery <= 5; recovery += 1) {
      for (const attempt of [1, 2, 3]) {
        const task = store.claimNextIssueTriageTask(`worker-${recovery}-${attempt}`, at(), 60_000)
        if (task === null)
          throw new Error(`Expected attempt ${attempt} of recovery ${recovery}.`)
        store.failWorkerTask({
          taskId: task.id,
          workerId: task.state.workerId,
          fence: task.state.fence,
          at: at(),
          reason,
        })
      }
      if (recovery < 5)
        expect(store.retryRecoverableWorkerFailures(at(3_600_000))).toBe(1)
    }
    expect(store.listIncidents()[0]?.recovery).toEqual(expect.objectContaining({ _tag: 'Retrying' }))
    store.close()

    const oldJournal = new DatabaseSync(path)
    dropRoutines(oldJournal)
    restoreExpectedUpdatedAt(oldJournal)
    oldJournal.exec('PRAGMA user_version = 34')
    oldJournal.close()

    const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(migrated.listIncidents()).toEqual([])
      expect(migrated.retryRecoverableWorkerFailures(at())).toBe(1)
      expect(migrated.claimNextIssueTriageTask('fresh-worker', at(), 60_000)?.state.fence).toBeGreaterThan(1)
    }
    finally {
      migrated.close()
    }
  })
})

describe('review status Incident recovery migration', () => {
  it('clears only Service Incidents that predate repository-scoped Publication recovery', () => {
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    store.recordIncident({
      scope: { _tag: 'Service' },
      kind: 'unknown',
      severity: 'error',
      operation: 'review_status_publication',
      message: 'GitHub did not stamp the harlan-agent-ready label.',
      recovery: { _tag: 'ActionRequired' },
      at: '2026-08-31T14:18:11.426Z',
    })
    store.recordIncident({
      scope: { _tag: 'Service' },
      kind: 'network',
      severity: 'warning',
      operation: 'review_rerun',
      message: 'GitHub timed out.',
      recovery: { _tag: 'Retrying', attempt: 1, nextAttemptAt: '2026-08-31T14:19:11.426Z' },
      at: '2026-08-31T14:18:11.426Z',
    })
    store.close()

    const oldJournal = new DatabaseSync(path)
    dropRestartOperationAdditions(oldJournal)
    oldJournal.exec('ALTER TABLE review_status_commands DROP COLUMN retry_at; PRAGMA user_version = 56;')
    oldJournal.close()

    const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(migrated.listIncidents()).toMatchObject([
        {
          operation: 'review_rerun',
          message: 'GitHub timed out.',
        },
      ])
    }
    finally {
      migrated.close()
    }
  })
})

describe('write quarantine Incident recovery migration', () => {
  it('clears every legacy quarantine scope and preserves genuine policy Incidents', () => {
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    const repository = 'harlan-zw/example'
    const message = repositoryQuarantineReason(repository)
    store.recordIncident({
      scope: { _tag: 'Repository', repository },
      kind: 'policy',
      severity: 'warning',
      operation: 'write',
      message,
      recovery: { _tag: 'ActionRequired' },
      at: '2026-09-02T00:00:00.000Z',
    })
    store.recordIncident({
      scope: {
        _tag: 'Task',
        taskId: 'legacy-task',
        repository,
        itemNumber: 24,
      },
      kind: 'policy',
      severity: 'error',
      operation: 'adversarial_review',
      message,
      recovery: { _tag: 'ActionRequired' },
      at: '2026-09-02T00:00:01.000Z',
    })
    store.recordIncident({
      scope: { _tag: 'Service' },
      kind: 'policy',
      severity: 'warning',
      operation: 'running_label',
      message: `${repository}: ${message}`,
      recovery: { _tag: 'ActionRequired' },
      at: '2026-09-02T00:00:02.000Z',
    })
    store.recordIncident({
      scope: { _tag: 'Repository', repository },
      kind: 'policy',
      severity: 'error',
      operation: 'configuration',
      message: 'The repository mapping is invalid.',
      recovery: { _tag: 'ActionRequired' },
      at: '2026-09-02T00:00:03.000Z',
    })
    store.close()

    const oldJournal = new DatabaseSync(path)
    dropRepairReports(oldJournal)
    oldJournal.exec('ALTER TABLE review_status_commands DROP COLUMN retry_at; PRAGMA user_version = 58;')
    oldJournal.close()

    const migrated = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      expect(migrated.listIncidents()).toMatchObject([
        {
          operation: 'configuration',
          message: 'The repository mapping is invalid.',
        },
      ])
    }
    finally {
      migrated.close()
    }
  })
})

describe('gitHub vocabulary migration', () => {
  it('carries a version 22 journal across without losing a row', () => {
    const path = join(directory, 'state.sqlite')
    journalAtVersion22(path)

    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      const snapshot = store.getDashboardSnapshot('2026-08-18T01:00:00.000Z')
      expect(snapshot.items).toHaveLength(1)
      expect(snapshot.tasks.some(task => task.state._tag === 'ActionRequired')).toBe(true)
    }
    finally {
      store.close()
    }

    const database = new DatabaseSync(path)
    try {
      // The old words must be gone from the rows and from the constraints.
      expect(database.prepare(`SELECT count(*) AS total FROM worker_tasks WHERE state_tag = 'NeedsAttention'`).get())
        .toEqual({ total: 0 })
      expect(database.prepare(`SELECT count(*) AS total FROM sqlite_master WHERE sql LIKE '%NeedsAttention%'`).get())
        .toEqual({ total: 0 })
      expect(database.prepare(`SELECT count(*) AS total FROM sqlite_master WHERE type = 'table' AND name = 'review_runs'`).get())
        .toEqual({ total: 1 })
    }
    finally {
      database.close()
    }
  })

  it('keeps every constraint the rebuilt table had', () => {
    const path = join(directory, 'state.sqlite')
    journalAtVersion22(path)
    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    store.close()

    const database = new DatabaseSync(path)
    try {
      const definition = (database.prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'worker_tasks'`,
      ).get() as { sql: string }).sql
      expect(definition).toContain(`'ActionRequired'`)
      expect(definition).toContain('max_attempts')
      expect(definition).toContain('recovery_attempts')
      expect(definition).toContain('lease_expires_at')
    }
    finally {
      database.close()
    }
  })
})

/** Rewinds the Agent selection to version 26, which could only store a pin. */
function pinnedSelectionAtVersion26(path: string): void {
  const store = openJournalStore(path, false, CODEX_AGENT_PROFILE)
  store.close()

  const database = new DatabaseSync(path)
  database.exec('ALTER TABLE review_runs DROP COLUMN usage')
  dropSelectionMode(database)
  database.exec('DROP TABLE agent_selection')
  database.exec(`
    CREATE TABLE agent_selection (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode')),
      model TEXT,
      reasoning_effort TEXT,
      updated_at TEXT NOT NULL
    );
    INSERT INTO agent_selection VALUES (1, 'opencode', 'opencode-go/deepseek-v4-pro', 'low', '2026-08-18T00:00:00.000Z');
    PRAGMA user_version = 26;
  `)
  database.close()
}

describe('agent selection migration', () => {
  it('keeps a version 26 pin, and lets it go back to the configuration', () => {
    const path = join(directory, 'state.sqlite')
    pinnedSelectionAtVersion26(path)

    const store = openJournalStore(path, false, CODEX_AGENT_PROFILE)
    try {
      expect(store.getAgentSelection())
        .toEqual({
          _tag: 'Pinned',
          provider: 'opencode',
          model: 'opencode-go/deepseek-v4-pro',
          reasoningEffort: 'low',
        })

      store.selectAgent({ _tag: 'FollowsConfiguration' }, '2026-08-18T01:00:00.000Z')

      expect(store.getAgentSelection()).toEqual({ _tag: 'FollowsConfiguration' })
      expect(store.getDashboardSnapshot('2026-08-18T01:00:01.000Z').agentProfile.provider).toBe('codex')
    }
    finally {
      store.close()
    }
  })
})

describe('candidate title migration', () => {
  it('reads the claim as the title for a Candidate recorded before titles existed', () => {
    const path = join(directory, 'state.sqlite')
    const seeded = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    seeded.syncRepositories([
      repositoryMapping(),
    ], '2026-09-05T00:00:00.000Z')
    seeded.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'daily-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'UTC',
          mode: 'propose',
          enabled: true,
        },
      ],
      at: '2026-09-05T00:00:00.000Z',
    })
    seeded.openRoutineRun({
      routineId: 'harlan-zw/example:daily-checkin',
      scheduledFor: '2026-09-05T07:00:00.000Z',
      specSha: 'abc123',
      at: '2026-09-05T07:00:05.000Z',
    })
    seeded.recordCandidates({
      routineId: 'harlan-zw/example:daily-checkin',
      runId: 'harlan-zw/example:daily-checkin:2026-09-05T07:00:00.000Z',
      candidates: [
        {
          fingerprint: 'server/utils/cache.ts#cached',
          title: 'Written after the column existed',
          target: 'server/utils/cache.ts',
          claim: 'The deploy gate cannot run the published binary.',
          verification: 'pnpm test',
          estimatedChangedFiles: 1,
        },
      ],
      at: '2026-09-05T07:05:00.000Z',
    })
    seeded.close()

    // Rewind the journal to the shape a service running version 62 wrote.
    const database = new DatabaseSync(path)
    database.exec('ALTER TABLE review_status_commands DROP COLUMN retry_at')
    database.exec('ALTER TABLE candidates DROP COLUMN title')
    database.exec('PRAGMA user_version = 62')
    database.close()

    const store = openJournalStore(path, true, CODEX_AGENT_PROFILE)
    try {
      const [candidate] = store.listCandidates('harlan-zw/example:daily-checkin')
      expect(candidate?.title).toBe('The deploy gate cannot run the published binary.')
    }
    finally {
      store.close()
    }
  })
})

it('converges a sibling journal that skipped the settled column', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping(),
  ], '2026-09-18T00:00:00.000Z')
  const subject = pullRequestItem({ mergeState: 'clean' })
  const observed = before.recordObservation({
    externalId: 'sibling-settled',
    observedAt: '2026-09-18T00:01:00.000Z',
    source: 'poll',
    subject,
    pullRequestTriage: { _tag: 'Skipped', reason: 'model: classification chose skip with confidence 0.93.', source: 'model' },
  })
  if (observed._tag !== 'Inserted')
    throw new Error('Expected a pull request Revision.')
  before.close()
  // A stacked sibling branch carried this journal past the settled column's
  // own step, so its version number outruns its schema.
  const sibling = new DatabaseSync(path)
  sibling.exec('ALTER TABLE pull_request_triage_runs DROP COLUMN settled_at; PRAGMA user_version = 76;')
  sibling.close()

  const migrated = openJournalStore(path)
  try {
    expect(migrated.getLatestPullRequestTriageRun('harlan-zw/example', subject.number, subject.headSha)).toMatchObject({ outcome: 'ReviewSkipped' })
    expect(migrated.markPullRequestTriageSettled('harlan-zw/example', subject.number, subject.headSha, '2026-09-18T00:02:00.000Z')).toBe(true)
  }
  finally {
    migrated.close()
  }
})

it('converges a sibling journal that carries no issue triage runs', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping({ issueWork: true }),
  ], '2026-09-18T00:00:00.000Z')
  before.close()
  // A stacked sibling branch carried this journal past the issue triage
  // table's own step, so its version number outruns its schema.
  const sibling = new DatabaseSync(path)
  sibling.exec('DROP TABLE issue_triage_runs; PRAGMA user_version = 77;')
  sibling.close()

  const migrated = openJournalStore(path)
  try {
    const issue = issueItem({ author: 'harlan-zw' })
    const observed = migrated.recordObservation({
      externalId: 'sibling-converged-route',
      observedAt: '2026-09-18T00:01:00.000Z',
      source: 'poll',
      subject: issue,
      issueTriage: {
        _tag: 'Routed',
        confidence: 0.95,
        title: 'Button does nothing',
        body: 'Steps: open the app.',
        result: {
          _tag: 'NEEDS_INFO',
          difficulty: 2,
          impact: 3,
          hasReproduction: true,
          needsCodebaseReview: false,
          summary: 'The classification service routed this from the report alone: information is missing before work can start.',
          nextAction: 'Add what is missing. The next comment after an edit re-runs triage.',
          relatedIssues: [],
          duplicateIssue: null,
          relatedPullRequests: [],
          ask: [],
        },
      },
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected one inserted Revision.')
    expect(migrated.getLatestIssueTriageRun(issue.repository, issue.number, observed.revisionId)).toMatchObject({ _tag: 'Routed', confidence: 0.95 })
  }
  finally {
    migrated.close()
  }
})

it('widens a stored issue triage journal to hold the Discussion route', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping({ issueWork: true }),
  ], '2026-09-18T00:00:00.000Z')
  const issue = issueItem({ author: 'harlan-zw' })
  const kept = before.recordObservation({
    externalId: 'pre-discussion-route',
    observedAt: '2026-09-18T00:01:00.000Z',
    source: 'poll',
    subject: issue,
    issueTriage: { _tag: 'AgentTriage', reason: 'The classification left the route to the Agent turn.' },
  })
  before.close()
  // The journal as version 95 left it: three routes and nothing else.
  const previous = new DatabaseSync(path)
  const shape = previous.prepare(`SELECT sql FROM sqlite_master WHERE name = 'issue_triage_runs'`).get() as { sql: string }
  previous.exec(`PRAGMA foreign_keys = OFF;
    ${shape.sql.replace(/^CREATE TABLE[^(]+/, 'CREATE TABLE issue_triage_runs_v95 ').replace(`, 'DISCUSSION'`, '')};
    INSERT INTO issue_triage_runs_v95 SELECT * FROM issue_triage_runs;
    DROP TABLE issue_triage_runs;
    ALTER TABLE issue_triage_runs_v95 RENAME TO issue_triage_runs;
    PRAGMA user_version = 95;`)
  previous.close()

  const migrated = openJournalStore(path)
  try {
    if (kept._tag !== 'Inserted')
      throw new Error('Expected one inserted Revision.')
    expect(migrated.getLatestIssueTriageRun(issue.repository, issue.number, kept.revisionId)).toMatchObject({ _tag: 'AgentTriage' })
    const later = issueItem({ author: 'harlan-zw', number: issue.number + 1 })
    const observed = migrated.recordObservation({
      externalId: 'post-discussion-route',
      observedAt: '2026-09-18T00:02:00.000Z',
      source: 'poll',
      subject: later,
      issueTriage: {
        _tag: 'Discussion',
        reading: {
          mode: 'Live',
          band: 0.9,
          route: 'DISCUSSION',
          confidence: 0.95,
          needsCodebaseReview: 0.1,
          skipsTriage: true,
        },
        title: 'Ideas for v6',
        body: 'What should the next major focus on?',
      },
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected one inserted Revision.')
    expect(migrated.getLatestIssueTriageRun(later.repository, later.number, observed.revisionId)).toMatchObject({ _tag: 'Discussion', confidence: 0.95 })
  }
  finally {
    migrated.close()
  }
})

it('preserves incident resolution evidence and receipts across reopen and schema upgrade', () => {
  const path = join(directory, 'state.sqlite')
  const before = openJournalStore(path, true)
  const at = '2026-10-12T00:00:00.000Z'
  before.syncRepositories([
    repositoryMapping(),
  ], at)
  before.setRepositoryWritesEnabled('harlan-zw/example', true)
  before.recordObservation({
    externalId: 'resolution-migration',
    observedAt: at,
    source: 'poll',
    subject: pullRequestItem({ mergeState: 'clean' }),
  })
  if (before.claimNextAdversarialReviewTask('worker', at, 10000) === null)
    throw new Error('Expected Review Task with workflow history.')
  const existingEvents = before.listWorkflowEvents()
  const incident = before.recordIncident({
    scope: { _tag: 'Service' },
    kind: 'unknown',
    severity: 'warning',
    operation: 'probe',
    message: 'Resolved warning',
    recovery: { _tag: 'ActionRequired' },
    at,
  })
  const request = {
    incidentId: incident.id,
    lastSeenAt: at,
    evidence: 'Merged fix verified.',
    at: '2026-10-12T01:00:00.000Z',
  }
  expect(before.resolveIncident(request)).toEqual({
    _tag: 'Ok',
    value: { _tag: 'Resolved' },
  })
  before.close()
  // Replaying an older schema version must retain every durable event and receipt.
  const journal = new DatabaseSync(path)
  journal.exec('PRAGMA user_version = 87')
  journal.close()
  const after = openJournalStore(path)
  expect(after.resolveIncident(request)).toEqual({
    _tag: 'Ok',
    value: { _tag: 'AlreadyResolved' },
  })
  expect(after.listIncidents()).toEqual([])
  expect(after.listWorkflowEvents().filter(event => event.stream !== 'incident')).toEqual(existingEvents)
  expect(after.listWorkflowEvents({ stream: 'incident' }).map(event => event.reason)).toEqual([request.evidence])
  after.close()
})

it('upgrades version 111 Implicit signals so a merged revert records one', () => {
  const path = join(directory, 'state.sqlite')
  const at = (minute: number) => new Date(Date.parse('2026-11-24T00:00:00.000Z') + minute * 60_000).toISOString()
  const passed = { _tag: 'Passed' as const, evidence: [] }
  const kinds = {
    kinds: [
      'HumanCommit',
      'ClosedUnmerged',
      'MergedUntouched',
      'LoggedFindingPickedUp',
      'Reverted',
    ] as const,
    limitPerKind: 10,
    origin: 'Any' as const,
  }
  type Store = ReturnType<typeof openJournalStore>
  const observe = (store: Store, minute: number, overrides: Parameters<typeof pullRequestItem>[0]) => {
    const subject = pullRequestItem({
      mergeState: 'clean',
      updatedAt: at(minute),
      ...overrides,
    })
    const write = store.recordPollObservation({
      observedAt: at(minute),
      subject,
    })
    if (write._tag !== 'Inserted' && write._tag !== 'Duplicate')
      throw new Error(`Expected a recorded pull request: ${JSON.stringify(write)}`)
    return { revisionId: write.revisionId, subject }
  }
  const review = (store: Store, minute: number, observed: ReturnType<typeof observe>) => {
    store.recordReviewRun({
      id: `review-${observed.subject.number}-${minute}`,
      repository: observed.subject.repository,
      pullRequestNumber: observed.subject.number,
      revisionId: observed.revisionId,
      headSha: observed.subject.headSha,
      provider: 'codex',
      sessionId: `session-${minute}`,
      model: 'gpt-6.1-sol',
      agentVersion: '1',
      skillDigest: 'f'.repeat(64),
      startedAt: at(minute),
      completedAt: at(minute),
      gates: { merge: passed, review: passed, ci: passed },
      findings: [],
    })
  }
  const close = (store: Store, minute: number, overrides: Parameters<typeof pullRequestItem>[0]) => {
    const observed = observe(store, minute, { state: 'closed', ...overrides })
    return store.recordVerifiedPullRequestClosure({
      repository: observed.subject.repository,
      pullRequestNumber: observed.subject.number,
      revisionId: observed.revisionId,
      headSha: observed.subject.headSha,
      baseSha: observed.subject.baseSha,
      disposition: observed.subject.mergedAt === null
        ? { _tag: 'Closed' }
        : { _tag: 'Merged' },
      at: at(minute),
    })
  }

  const before = openJournalStore(path)
  before.syncRepositories([
    repositoryMapping(),
  ], at(0))
  review(before, 1, observe(before, 1, { number: 24, headSha: 'head-24' }))
  close(before, 2, {
    number: 24,
    headSha: 'head-24',
    mergedAt: at(2),
  })
  review(before, 3, observe(before, 3, { number: 25, headSha: 'head-25' }))
  observe(before, 4, { number: 25, headSha: 'next-25' })
  review(before, 5, observe(before, 5, { number: 26, headSha: 'head-26' }))
  close(before, 6, { number: 26, headSha: 'head-26' })
  const kept = before.listImplicitSignals(kinds)
  before.close()
  expect(kept.map(signal => signal._tag).sort()).toEqual(['ClosedUnmerged', 'HumanCommit', 'MergedUntouched'])

  // The journal as version 111 left it: four kinds and no reverted_by column.
  const legacy = new DatabaseSync(path)
  legacy.exec(`PRAGMA foreign_keys = OFF;
    CREATE TABLE implicit_signals_v111 (
      id TEXT PRIMARY KEY,
      subject_id INTEGER NOT NULL REFERENCES subjects(id),
      kind TEXT NOT NULL CHECK (kind IN ('HumanCommit', 'ClosedUnmerged', 'MergedUntouched', 'LoggedFindingPickedUp')),
      head_sha TEXT NOT NULL,
      fingerprint TEXT,
      review_run_id TEXT REFERENCES review_runs(id),
      opened_by TEXT CHECK (opened_by IS NULL OR opened_by IN ('issue_work', 'baseline_repair', 'review_fix', 'conflict_resolution')),
      occurred_at TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      CHECK ((kind = 'LoggedFindingPickedUp') = (fingerprint IS NOT NULL)),
      CHECK (kind != 'HumanCommit' OR review_run_id IS NOT NULL)
    );
    INSERT INTO implicit_signals_v111 SELECT id, subject_id, kind, head_sha, fingerprint, review_run_id, opened_by, occurred_at, recorded_at FROM implicit_signals;
    DROP TABLE implicit_signals;
    ALTER TABLE implicit_signals_v111 RENAME TO implicit_signals;
    PRAGMA user_version = 111;`)
  legacy.close()

  const migrated = openJournalStore(path)
  try {
    expect(migrated.listImplicitSignals(kinds)).toEqual(kept)
    observe(migrated, 7, {
      number: 30,
      headSha: 'head-30',
      title: 'Revert "Fix the broken thing"',
      body: 'Reverts harlan-zw/example#24',
    })
    expect(close(migrated, 8, {
      number: 30,
      headSha: 'head-30',
      title: 'Revert "Fix the broken thing"',
      body: 'Reverts harlan-zw/example#24',
      mergedAt: at(8),
    })).toBe(true)
    expect(migrated.listImplicitSignals({
      ...kinds,
      kinds: ['Reverted'],
    })).toEqual([
      expect.objectContaining({ pullRequestNumber: 24, revertedBy: 30 }),
    ])
  }
  finally {
    migrated.close()
  }
})
