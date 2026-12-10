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
    const verify = new DatabaseSync(path)
    try {
      expect(verify.prepare(`SELECT count(*) AS total FROM worker_tasks WHERE kind = 'adversarial_review'`).get())
        .toEqual({ total: 0 })
    }
    finally {
      verify.close()
    }
  }
  finally {
    migrated.close()
  }
})

it('recreates conflict_retry_requests when upgrading a version 98 journal', () => {
  const path = join(directory, 'v98.sqlite')
  const before = openJournalStore(path)
  before.close()
  const legacy = new DatabaseSync(path)
  legacy.exec('DROP TABLE conflict_retry_requests; PRAGMA user_version = 98;')
  legacy.close()
  const migrated = openJournalStore(path)
  migrated.close()
  const verify = new DatabaseSync(path)
  try {
    expect(verify.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conflict_retry_requests'`).get())
      .toEqual({ name: 'conflict_retry_requests' })
  }
  finally {
    verify.close()
  }
})

it('upgrades version 114 tables and keeps historical agy rows readable without crashing', () => {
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
  migrated.close()

  // Seed legacy SQLite rows from when agy was an active provider.
  const raw = new DatabaseSync(path)
  raw.exec(`
    INSERT INTO agent_selection (singleton, tag, provider, model, reasoning_effort, provider_order, updated_at)
    VALUES (1, 'Pinned', 'agy', 'gemini-3.8-flash-medium', NULL, NULL, '2026-11-25T01:00:00.000Z');
    INSERT INTO provider_circuits (id, provider, credential, model, failure_class, state_tag, failures, retry_at, last_detail, updated_at)
    VALUES ('legacy-agy-circuit', 'agy', 'google-account', 'gemini-3.8-flash-medium', 'usage_limit', 'Open', 1, '2026-11-25T01:05:00.000Z', '429 RESOURCE_EXHAUSTED', '2026-11-25T01:00:00.000Z');
    INSERT INTO agent_turns (id, task_id, role, repository, item_number, provider, model, reasoning_effort, session_id, started_at, completed_at, outcome_tag, usage, session_total)
    VALUES ('legacy-agy-turn', 'task-agy', 'issue_work', 'harlan-zw/example', 1, 'agy', 'gemini-3.8-flash-medium', NULL, NULL, '2026-11-25T01:00:00.000Z', '2026-11-25T01:01:00.000Z', 'Answered', '{"_tag":"Unavailable"}', NULL);
  `)
  raw.close()

  const reopened = openJournalStore(path)
  try {
    // A pinned retired agy selection falls back cleanly to configuration.
    expect(reopened.getAgentSelection()).toEqual({ _tag: 'FollowsConfiguration' })
    // Retired provider circuits are excluded from active circuit snapshots.
    expect(reopened.listProviderCircuits()).toEqual([])
    // Historical agent_turns rows remain readable without throwing.
    expect(reopened.listAgentTurns({
      from: '2026-11-25T00:00:00.000Z',
      to: '2026-11-26T00:00:00.000Z',
    })).toMatchObject([
      { id: 'legacy-agy-turn', provider: 'agy' },
    ])

    // A queued routine run with a persisted agy selection drops the retired override instead of crashing.
    reopened.syncRepositories([
      repositoryMapping(),
    ], '2026-11-25T02:00:00.000Z')
    reopened.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc',
      entries: [
        {
          name: 'agent-retro',
          crons: ['0 7 * * *'],
          timeZone: 'UTC',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-11-25T02:00:00.000Z',
    })
    const opened = reopened.openRoutineRun({
      routineId: 'harlan-zw/example:agent-retro',
      scheduledFor: '2026-11-25T07:00:00.000Z',
      specSha: 'abc',
      at: '2026-11-25T07:00:00.000Z',
    })
    expect(opened).not.toBeNull()
  }
  finally {
    reopened.close()
  }

  // Test persisted Automatic order with agy and routine_runs.agent_selection_json with agy.
  const rawAutomatic = new DatabaseSync(path)
  rawAutomatic.exec(`
    UPDATE agent_selection
    SET tag = 'Automatic', provider = NULL, model = NULL, provider_order = '["opencode","codex","agy"]'
    WHERE singleton = 1;
    UPDATE routine_runs
    SET agent_selection_json = '{"provider":"agy","model":"gemini-3.8-flash-medium","reasoningEffort":null}'
    WHERE routine_id = 'harlan-zw/example:agent-retro';
  `)
  rawAutomatic.close()

  const afterAutomatic = openJournalStore(path)
  try {
    expect(afterAutomatic.getAgentSelection()).toEqual({
      _tag: 'Automatic',
      order: ['opencode', 'codex'],
    })
    const claimed = afterAutomatic.claimNextRoutineRun('worker-1', '2026-11-25T07:05:00.000Z', 60_000)
    expect(claimed).not.toBeNull()
    expect(claimed?.agentSelection).toBeUndefined()
  }
  finally {
    afterAutomatic.close()
  }

  // Automatic order containing only retired agy falls back to FollowsConfiguration.
  const rawOnlyAgy = new DatabaseSync(path)
  rawOnlyAgy.exec(`
    UPDATE agent_selection
    SET tag = 'Automatic', provider = NULL, model = NULL, provider_order = '["agy"]'
    WHERE singleton = 1;
  `)
  rawOnlyAgy.close()

  const afterOnlyAgy = openJournalStore(path)
  try {
    expect(afterOnlyAgy.getAgentSelection()).toEqual({ _tag: 'FollowsConfiguration' })
  }
  finally {
    afterOnlyAgy.close()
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
        name: 'agent-retro',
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
    externalId: 'legacy-issue',
    observedAt: '2026-08-18T00:00:00.000Z',
    source: 'poll',
    subject: issueItem({ author: 'harlan-zw' }),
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

  database.prepare(`UPDATE tasks SET state_tag = 'NeedsAttention', reason = 'Legacy state.'`).run()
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
    externalId: 'migrated-issue',
    observedAt: '2026-08-18T00:00:00.000Z',
    source: 'poll',
    subject: issueItem({ author: 'harlan-zw' }),
  })
  const work = store.claimNextIssueWorkTask('issue-agent', '2026-08-18T00:03:00.000Z', 600_000)
  if (work === null)
    throw new Error('Expected the Issue work Task.')
  const staged = store.stagePublication({
    taskId: work.id,
    workerId: work.state.workerId,
    fence: work.state.fence,
    at: '2026-08-18T00:04:00.000Z',
    publication: {
      _tag: 'OpenPullRequest',
      taskKind: 'issue_work',
      issueNumber: work.issueNumber,
      pullRequestTitle: 'fix: resolve issue',
      pullRequestBody: 'Fixes #41.',
      diagram: null,
      commitSha: 'issue-commit',
      baseSha: 'base123',
      baseRef: 'main',
      expectedHeadSha: 'base123',
      headRef: 'fix/issue-41',
      artifactRef: 'refs/harlan-github-agent/publications/issue-41',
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

    expect(claimed).toEqual(expect.objectContaining({ baseRef: 'main', headRef: 'fix/issue-41' }))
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
        const task = store.claimNextIssueWorkTask(`worker-${recovery}-${attempt}`, at(), 60_000)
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
      expect(migrated.claimNextIssueWorkTask('fresh-worker', at(), 60_000)?.state.fence).toBeGreaterThan(1)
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
  migrated.close()
  const verified = new DatabaseSync(path)
  try {
    expect(verified.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'issue_triage_runs'`).get()).toEqual({ name: 'issue_triage_runs' })
  }
  finally {
    verified.close()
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
  })
  before.close()
  if (kept._tag !== 'Inserted')
    throw new Error('Expected one inserted Revision.')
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
  migrated.close()
  const verified = new DatabaseSync(path)
  try {
    const widened = verified.prepare(`SELECT sql FROM sqlite_master WHERE name = 'issue_triage_runs'`).get() as { sql: string }
    expect(widened.sql).toContain('\'DISCUSSION\'')
  }
  finally {
    verified.close()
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
    subject: pullRequestItem({ mergeState: 'conflicting' }),
  })
  if (before.claimNextConflictTask('worker', at, 10000) === null)
    throw new Error('Expected Conflict Task with workflow history.')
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
