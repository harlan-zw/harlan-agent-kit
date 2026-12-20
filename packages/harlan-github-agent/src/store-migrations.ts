import type { DatabaseSync } from 'node:sqlite'
import { agentTurnSchema } from './agent-turn-store.ts'
import { reservationObservationSchema } from './merge-reservation-store.ts'
import { repositoryHandoffSchema } from './repository-handoff-store.ts'
import { deliverySchema, timelineSchema } from './timeline-store.ts'

const initialMigration = `
  CREATE TABLE repositories (
    id INTEGER PRIMARY KEY,
    github TEXT NOT NULL UNIQUE,
    policy_json TEXT NOT NULL,
    policy_digest TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    ownership TEXT NOT NULL CHECK (ownership IN ('owned', 'maintained', 'external')),
    last_attempt_at TEXT,
    last_success_at TEXT,
    last_error TEXT
  );

  CREATE TABLE subjects (
    id INTEGER PRIMARY KEY,
    repository_id INTEGER NOT NULL REFERENCES repositories(id),
    github_number INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull_request')),
    current_revision_id TEXT,
    UNIQUE (repository_id, github_number, kind)
  );

  CREATE TABLE revisions (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('poll', 'webhook')),
    payload TEXT NOT NULL
  );

  CREATE TABLE observations (
    id INTEGER PRIMARY KEY,
    external_id TEXT NOT NULL UNIQUE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    observed_at TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('poll', 'webhook'))
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    kind TEXT NOT NULL CHECK (kind IN ('resolve_conflict')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  CREATE TABLE task_transitions (
    id INTEGER PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    from_tag TEXT,
    to_tag TEXT NOT NULL,
    reason TEXT,
    fence INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE worker_sessions (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('conflict_resolution')),
    provider TEXT NOT NULL CHECK (provider IN ('codex')),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider)
  );

  CREATE INDEX subjects_repository_id ON subjects(repository_id);
  CREATE INDEX revisions_subject_id ON revisions(subject_id);
  CREATE INDEX tasks_state_tag ON tasks(state_tag);
  CREATE UNIQUE INDEX one_active_conflict_task
    ON tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running');

  PRAGMA user_version = 1;
`

const reviewJournalMigration = `
  CREATE UNIQUE INDEX revision_subject ON revisions(id, subject_id);

  CREATE TABLE attempts (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'adversarial_review'),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'claude')),
    session_id TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_version TEXT NOT NULL,
    skill_digest TEXT NOT NULL CHECK (length(skill_digest) = 64),
    head_sha TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    gates TEXT NOT NULL CHECK (json_valid(gates)),
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('Ready', 'Waiting', 'Blocked')),
    confidence INTEGER,
    findings TEXT NOT NULL CHECK (json_valid(findings)),
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (completed_at >= started_at),
    CHECK (
      (outcome_tag = 'Ready' AND confidence BETWEEN 0 AND 100)
      OR (outcome_tag != 'Ready' AND confidence IS NULL)
    )
  );

  CREATE TABLE review_publications (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    created_at TEXT NOT NULL,
    result_tag TEXT NOT NULL CHECK (result_tag IN ('Published', 'Failed')),
    github_comment_id INTEGER,
    github_url TEXT,
    reason TEXT,
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    CHECK (
      (result_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL AND reason IS NULL)
      OR (result_tag = 'Failed' AND github_comment_id IS NULL AND github_url IS NULL AND reason IS NOT NULL)
    )
  );

  CREATE INDEX attempts_subject_completed ON attempts(subject_id, completed_at DESC);
  CREATE INDEX review_publications_attempt_created ON review_publications(attempt_id, created_at);

  PRAGMA user_version = 2;
`

const publicationJournalMigration = `
  DROP INDEX IF EXISTS publication_events_command_created;
  DROP TABLE IF EXISTS publication_events;
  DROP INDEX IF EXISTS publication_commands_state_tag;
  DROP TABLE IF EXISTS publication_commands;
  ALTER TABLE task_transitions RENAME TO task_transitions_v2;
  ALTER TABLE tasks RENAME TO tasks_v2;

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    kind TEXT NOT NULL CHECK (kind IN ('resolve_conflict')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    command_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL AND command_id IS NULL)
      OR (state_tag = 'Publishing' AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NOT NULL)
      OR (state_tag NOT IN ('Running', 'Publishing') AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  INSERT INTO tasks (
    id, subject_id, revision_id, kind, state_tag, reason, worker_id, evidence,
    fence, attempts, max_attempts, lease_expires_at, updated_at
  )
  SELECT
    id, subject_id, revision_id, kind, state_tag, reason, worker_id, evidence,
    fence, attempts, max_attempts, lease_expires_at, updated_at
  FROM tasks_v2;

  CREATE TABLE task_transitions (
    id INTEGER PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    from_tag TEXT,
    to_tag TEXT NOT NULL,
    reason TEXT,
    fence INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  INSERT INTO task_transitions SELECT * FROM task_transitions_v2;
  DROP TABLE task_transitions_v2;
  DROP TABLE tasks_v2;

  CREATE TABLE publication_commands (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed', 'Superseded')),
    commit_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    expected_head_sha TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    patch_digest TEXT NOT NULL,
    changed_files INTEGER NOT NULL CHECK (changed_files > 0),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag NOT IN ('Failed', 'Superseded') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR published_at IS NOT NULL)
  );

  CREATE TABLE publication_events (
    id INTEGER PRIMARY KEY,
    command_id TEXT NOT NULL REFERENCES publication_commands(id),
    from_tag TEXT,
    to_tag TEXT NOT NULL,
    reason TEXT,
    fence INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX tasks_state_tag ON tasks(state_tag);
  CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag);
  CREATE INDEX publication_events_command_created ON publication_events(command_id, created_at);
  CREATE UNIQUE INDEX one_active_conflict_task
    ON tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing');

  PRAGMA user_version = 4;
`

const issueApprovalMigration = `
  CREATE TABLE IF NOT EXISTS issue_approvals (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
  );

  CREATE INDEX IF NOT EXISTS issue_approvals_revision ON issue_approvals(revision_id);

  -- Issue work only ever started after an Approval or for a trusted author, so
  -- every past work Task proves one. A trusted author's row is harmless.
  INSERT OR IGNORE INTO issue_approvals (subject_id, revision_id, approved_at)
  SELECT subject_id, revision_id, MIN(updated_at)
  FROM tasks
  WHERE kind = 'issue_work'
  GROUP BY subject_id, revision_id;

  PRAGMA user_version = 71;
`

const pullRequestApprovalMigration = `
  CREATE TABLE pull_request_approvals (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('review', 'fixes')),
    approved_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id, kind),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
  );

  CREATE INDEX pull_request_approvals_revision ON pull_request_approvals(revision_id);

  UPDATE revisions
  SET payload = json_set(payload, '$.createdAt', json_extract(payload, '$.updatedAt'))
  WHERE json_extract(payload, '$.createdAt') IS NULL;

  PRAGMA user_version = 5;
`

const workerTaskMigration = `
  CREATE TABLE worker_tasks (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('adversarial_review', 'issue_triage')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  CREATE TABLE worker_task_transitions (
    id INTEGER PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    from_tag TEXT,
    to_tag TEXT NOT NULL,
    reason TEXT,
    fence INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE subject_worker_sessions (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('adversarial_review', 'issue_triage')),
    provider TEXT NOT NULL CHECK (provider = 'codex'),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider)
  );

  CREATE INDEX worker_tasks_state_tag ON worker_tasks(state_tag);
  CREATE UNIQUE INDEX one_active_worker_task
    ON worker_tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running');

  PRAGMA user_version = 6;
`

const reviewStatusMigration = `
  ALTER TABLE subject_worker_sessions RENAME TO subject_worker_sessions_v6;

  CREATE TABLE subject_worker_sessions (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('adversarial_review', 'issue_triage')),
    provider TEXT NOT NULL CHECK (provider = 'codex'),
    scope_digest TEXT NOT NULL CHECK (length(scope_digest) = 64),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider, scope_digest)
  );

  INSERT INTO subject_worker_sessions (
    id, subject_id, role, provider, scope_digest, session_id, updated_at
  )
  SELECT id, subject_id, role, provider,
    '0000000000000000000000000000000000000000000000000000000000000000',
    session_id, updated_at
  FROM subject_worker_sessions_v6;
  DROP TABLE subject_worker_sessions_v6;

  CREATE TABLE review_status_commands (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL,
    expected_head_sha TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('snapshot', 'review', 'terminal')),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (revision_id) REFERENCES revisions(id),
    UNIQUE (task_id, task_fence, phase, body_sha256),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );

  CREATE INDEX review_status_commands_state ON review_status_commands(state_tag, updated_at);
  PRAGMA user_version = 7;
`

const agentProgressMigration = `
  ALTER TABLE tasks ADD COLUMN progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100);
  ALTER TABLE tasks ADD COLUMN progress_label TEXT NOT NULL DEFAULT 'Starting';
  ALTER TABLE worker_tasks ADD COLUMN progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100);
  ALTER TABLE worker_tasks ADD COLUMN progress_label TEXT NOT NULL DEFAULT 'Starting';
  PRAGMA user_version = 8;
`

const automatedReviewMigration = `
  UPDATE revisions
  SET payload = json_set(payload, '$.priorAutomatedReview', json('{"_tag":"None"}'))
  WHERE json_extract(payload, '$.kind') = 'pull_request'
    AND json_type(payload, '$.priorAutomatedReview') IS NULL;
  PRAGMA user_version = 9;
`

const contentEquivalentPublicationMigration = `
  CREATE TABLE publication_commands_v10 (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed', 'Superseded')),
    commit_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    expected_head_sha TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    patch_digest TEXT NOT NULL,
    changed_files INTEGER NOT NULL CHECK (changed_files >= 0),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag NOT IN ('Failed', 'Superseded') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR published_at IS NOT NULL)
  );

  INSERT INTO publication_commands_v10 SELECT * FROM publication_commands;
  DROP TABLE publication_commands;
  ALTER TABLE publication_commands_v10 RENAME TO publication_commands;
  CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag);
  PRAGMA user_version = 10;
`

const taskCancellationMigration = `
  CREATE TABLE task_cancellations (
    task_id TEXT PRIMARY KEY,
    cancelled_at TEXT NOT NULL,
    reason TEXT NOT NULL
  );
  PRAGMA user_version = 11;
`

const reviewRerunMigration = `
  CREATE TABLE review_rerun_requests (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    source TEXT NOT NULL CHECK (source IN ('dashboard', 'github_comment', 'repair_dispute')),
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL
  );
  CREATE INDEX review_rerun_requests_task ON review_rerun_requests(task_id, requested_at);
  PRAGMA user_version = 12;
`

const reviewFixMigration = `
  CREATE TABLE tasks_v13 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    kind TEXT NOT NULL CHECK (kind IN ('resolve_conflict', 'review_fix')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    command_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
    progress_label TEXT NOT NULL DEFAULT 'Starting',
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL AND command_id IS NULL)
      OR (state_tag = 'Publishing' AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NOT NULL)
      OR (state_tag NOT IN ('Running', 'Publishing') AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  INSERT INTO tasks_v13 SELECT * FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_v13 RENAME TO tasks;

  CREATE TABLE worker_sessions_v13 (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('conflict_resolution', 'review_fix')),
    provider TEXT NOT NULL CHECK (provider IN ('codex')),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider)
  );

  INSERT INTO worker_sessions_v13 SELECT * FROM worker_sessions;
  DROP TABLE worker_sessions;
  ALTER TABLE worker_sessions_v13 RENAME TO worker_sessions;

  CREATE INDEX tasks_state_tag ON tasks(state_tag);
  CREATE UNIQUE INDEX one_active_mutation_task
    ON tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing');

  PRAGMA user_version = 13;
`

const issueWorkMigration = `
  DROP INDEX IF EXISTS tasks_state_tag;
  DROP INDEX IF EXISTS one_active_mutation_task;

  CREATE TABLE tasks_v14 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    kind TEXT NOT NULL CHECK (kind IN ('resolve_conflict', 'review_fix', 'issue_work')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    command_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
    progress_label TEXT NOT NULL DEFAULT 'Starting',
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL AND command_id IS NULL)
      OR (state_tag = 'Publishing' AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NOT NULL)
      OR (state_tag NOT IN ('Running', 'Publishing') AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  INSERT INTO tasks_v14 SELECT * FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_v14 RENAME TO tasks;

  ALTER TABLE publication_commands ADD COLUMN pull_request_title TEXT;
  ALTER TABLE publication_commands ADD COLUMN pull_request_body TEXT;

  CREATE INDEX tasks_state_tag ON tasks(state_tag);
  CREATE UNIQUE INDEX one_active_mutation_task
    ON tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing');

  PRAGMA user_version = 14;
`

const issueTriageCommentMigration = `
  CREATE TABLE issue_triage_comment_commands (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    expected_updated_at TEXT NOT NULL,
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (task_id, task_fence, body_sha256),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );

  CREATE INDEX issue_triage_comment_commands_state
    ON issue_triage_comment_commands(state_tag, updated_at);
  PRAGMA user_version = 15;
`

const agentControlMigration = `
  CREATE TABLE agent_control (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Running', 'Paused')),
    updated_at TEXT NOT NULL
  );
  INSERT INTO agent_control (singleton, state_tag, updated_at)
  VALUES (1, 'Running', '1970-01-01T00:00:00.000Z');
  PRAGMA user_version = 16;
`

const selectionModeMigration = `
  ALTER TABLE agent_control ADD COLUMN selection_mode TEXT NOT NULL DEFAULT 'auto'
    CHECK (selection_mode IN ('auto', 'manual'));
  PRAGMA user_version = 28;
`

/**
 * One durable decision to never act on an Item.
 *
 * Keyed by subject, not by revision, so a new head commit does not undo it.
 * The cascade clears the row if the Item itself is ever removed.
 */
const itemDismissalMigration = `
  CREATE TABLE item_dismissals (
    subject_id INTEGER PRIMARY KEY REFERENCES subjects(id) ON DELETE CASCADE,
    dismissed_at TEXT NOT NULL
  );
  PRAGMA user_version = 29;
`

/**
 * Quarantines a repository the controller has never been trusted to write to.
 *
 * Discovery decides what the controller can see. Nothing decided what it could
 * write to, so widening `allowed_owners` by one organization put four new
 * repositories in reach and ninety eight automated comments went out under
 * Harlan's own account before anyone saw a dashboard.
 *
 * Repositories already enabled when this ran keep their writes, because they
 * were already acting. Every repository discovered afterwards has to be turned
 * on once, by a person.
 */
const repositoryWriteQuarantineMigration = `
  ALTER TABLE repositories ADD COLUMN writes_enabled INTEGER NOT NULL DEFAULT 0 CHECK (writes_enabled IN (0, 1));
  UPDATE repositories SET writes_enabled = 1 WHERE enabled = 1;
  PRAGMA user_version = 30;
`

const repositoryPauseMigration = `
  ALTER TABLE repositories ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));
  PRAGMA user_version = 17;
`

/**
 * One durable Agent selection, so a switch survives a restart.
 *
 * No row means the service follows the Agent provider its configuration names.
 */
const agentSelectionMigration = `
  CREATE TABLE agent_selection (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode')),
    model TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL
  );
  PRAGMA user_version = 25;
`

const reviewFixStatusMigration = `
  CREATE TABLE review_status_commands_v18 (
    id TEXT PRIMARY KEY,
    task_kind TEXT NOT NULL CHECK (task_kind IN ('adversarial_review', 'review_fix')),
    task_id TEXT NOT NULL,
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    expected_head_sha TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('snapshot', 'review', 'repair', 'terminal')),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (task_kind, task_id, task_fence, phase, body_sha256),
    CHECK (
      (task_kind = 'adversarial_review' AND phase IN ('snapshot', 'review', 'terminal'))
      OR (task_kind = 'review_fix' AND phase = 'repair')
    ),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );

  INSERT INTO review_status_commands_v18 (
    id, task_kind, task_id, task_fence, revision_id, expected_head_sha, phase,
    body, body_sha256, state_tag, outcome_unknown, reason, github_comment_id,
    github_url, worker_id, fence, lease_expires_at, created_at, updated_at
  )
  SELECT
    id, 'adversarial_review', task_id, task_fence, revision_id, expected_head_sha,
    phase, body, body_sha256, state_tag, outcome_unknown, reason,
    github_comment_id, github_url, worker_id, fence, lease_expires_at,
    created_at, updated_at
  FROM review_status_commands;

  DROP TABLE review_status_commands;
  ALTER TABLE review_status_commands_v18 RENAME TO review_status_commands;
  CREATE INDEX review_status_commands_state ON review_status_commands(state_tag, updated_at);
  PRAGMA user_version = 18;
`

const baselineRepairMigration = `
  DROP INDEX IF EXISTS tasks_state_tag;
  DROP INDEX IF EXISTS one_active_mutation_task;

  CREATE TABLE tasks_v19 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    kind TEXT NOT NULL CHECK (kind IN ('resolve_conflict', 'review_fix', 'baseline_repair', 'issue_work')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing', 'Completed', 'Failed', 'Superseded')),
    reason TEXT,
    worker_id TEXT,
    evidence TEXT,
    command_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    updated_at TEXT NOT NULL,
    progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
    progress_label TEXT NOT NULL DEFAULT 'Starting',
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL AND command_id IS NULL)
      OR (state_tag = 'Publishing' AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NOT NULL)
      OR (state_tag NOT IN ('Running', 'Publishing') AND worker_id IS NULL AND lease_expires_at IS NULL AND command_id IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('NeedsAttention', 'Failed', 'Superseded') OR reason IS NOT NULL)
  );

  INSERT INTO tasks_v19 SELECT * FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_v19 RENAME TO tasks;

  CREATE TABLE worker_sessions_v19 (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('conflict_resolution', 'review_fix', 'baseline_repair')),
    provider TEXT NOT NULL CHECK (provider IN ('codex')),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider)
  );

  INSERT INTO worker_sessions_v19 SELECT * FROM worker_sessions;
  DROP TABLE worker_sessions;
  ALTER TABLE worker_sessions_v19 RENAME TO worker_sessions;

  INSERT OR IGNORE INTO review_rerun_requests (id, task_id, source, requested_by, requested_at)
  SELECT tasks.id || ':combined-review', worker_tasks.id, 'dashboard', 'controller-migration', tasks.updated_at
  FROM tasks
  JOIN worker_tasks ON worker_tasks.subject_id = tasks.subject_id
    AND worker_tasks.revision_id = tasks.revision_id
    AND worker_tasks.kind = 'adversarial_review'
  WHERE tasks.kind = 'review_fix'
    AND tasks.state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed')
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id)
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = worker_tasks.id);

  INSERT INTO worker_task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
  SELECT DISTINCT worker_tasks.id, worker_tasks.state_tag, 'Queued',
    'Review and repair now run in one agent turn.', worker_tasks.fence, tasks.updated_at
  FROM tasks
  JOIN worker_tasks ON worker_tasks.subject_id = tasks.subject_id
    AND worker_tasks.revision_id = tasks.revision_id
    AND worker_tasks.kind = 'adversarial_review'
  WHERE tasks.kind = 'review_fix'
    AND tasks.state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed')
    AND worker_tasks.state_tag != 'Queued'
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id)
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = worker_tasks.id);

  UPDATE worker_tasks
  SET state_tag = 'Queued', reason = NULL, worker_id = NULL, evidence = NULL,
    lease_expires_at = NULL, attempts = 0, updated_at = (
      SELECT MAX(tasks.updated_at) FROM tasks
      WHERE tasks.subject_id = worker_tasks.subject_id
        AND tasks.revision_id = worker_tasks.revision_id
        AND tasks.kind = 'review_fix'
    )
  WHERE kind = 'adversarial_review'
    AND EXISTS (
      SELECT 1 FROM tasks
      WHERE tasks.subject_id = worker_tasks.subject_id
        AND tasks.revision_id = worker_tasks.revision_id
        AND tasks.kind = 'review_fix'
        AND tasks.state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed')
        AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id)
    )
    AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = worker_tasks.id);

  UPDATE review_status_commands
  SET state_tag = 'Superseded', reason = 'Review and repair now run in one agent turn.',
    worker_id = NULL, lease_expires_at = NULL, updated_at = (
      SELECT tasks.updated_at FROM tasks WHERE tasks.id = review_status_commands.task_id
    )
  WHERE task_kind = 'review_fix'
    AND state_tag IN ('Pending', 'Running')
    AND EXISTS (
      SELECT 1 FROM tasks
      WHERE tasks.id = review_status_commands.task_id
        AND tasks.state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed')
    );

  INSERT INTO task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
  SELECT id, state_tag, 'Superseded', 'Review and repair now run in one agent turn.', fence, updated_at
  FROM tasks
  WHERE kind = 'review_fix' AND state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed');

  UPDATE tasks
  SET state_tag = 'Superseded', reason = 'Review and repair now run in one agent turn.',
    worker_id = NULL, command_id = NULL, lease_expires_at = NULL
  WHERE kind = 'review_fix' AND state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Failed');

  CREATE INDEX tasks_state_tag ON tasks(state_tag);
  CREATE UNIQUE INDEX one_active_mutation_task
    ON tasks(subject_id, kind)
    WHERE state_tag IN ('Queued', 'NeedsAttention', 'Running', 'Publishing');

  PRAGMA user_version = 19;
`

const repeatablePublicationMigration = `
  DROP INDEX IF EXISTS publication_commands_state_tag;

  CREATE TABLE publication_commands_v20 (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed', 'Superseded')),
    commit_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    expected_head_sha TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    patch_digest TEXT NOT NULL,
    changed_files INTEGER NOT NULL CHECK (changed_files >= 0),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL,
    pull_request_title TEXT,
    pull_request_body TEXT,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag NOT IN ('Failed', 'Superseded') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR published_at IS NOT NULL)
  );

  INSERT INTO publication_commands_v20 SELECT * FROM publication_commands;
  DROP TABLE publication_commands;
  ALTER TABLE publication_commands_v20 RENAME TO publication_commands;
  CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag);
  CREATE UNIQUE INDEX one_live_publication_command_per_task
    ON publication_commands(task_id)
    WHERE state_tag IN ('Pending', 'Running', 'Published');
  PRAGMA user_version = 20;
`

const agentProviderMigration = `
  CREATE TABLE worker_sessions_v21 (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('conflict_resolution', 'review_fix', 'baseline_repair')),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode')),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider)
  );

  INSERT INTO worker_sessions_v21 SELECT * FROM worker_sessions;
  DROP TABLE worker_sessions;
  ALTER TABLE worker_sessions_v21 RENAME TO worker_sessions;

  CREATE TABLE subject_worker_sessions_v21 (
    id INTEGER PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    role TEXT NOT NULL CHECK (role IN ('adversarial_review', 'issue_triage')),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode')),
    scope_digest TEXT NOT NULL CHECK (length(scope_digest) = 64),
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, role, provider, scope_digest)
  );

  INSERT INTO subject_worker_sessions_v21 SELECT * FROM subject_worker_sessions;
  DROP TABLE subject_worker_sessions;
  ALTER TABLE subject_worker_sessions_v21 RENAME TO subject_worker_sessions;

  DROP INDEX IF EXISTS attempts_subject_completed;

  CREATE TABLE attempts_v21 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'adversarial_review'),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode', 'claude')),
    session_id TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_version TEXT NOT NULL,
    skill_digest TEXT NOT NULL CHECK (length(skill_digest) = 64),
    head_sha TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    gates TEXT NOT NULL CHECK (json_valid(gates)),
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('Ready', 'Waiting', 'Blocked')),
    confidence INTEGER,
    findings TEXT NOT NULL CHECK (json_valid(findings)),
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (completed_at >= started_at),
    CHECK (
      (outcome_tag = 'Ready' AND confidence BETWEEN 0 AND 100)
      OR (outcome_tag != 'Ready' AND confidence IS NULL)
    )
  );

  INSERT INTO attempts_v21 SELECT * FROM attempts;
  DROP TABLE attempts;
  ALTER TABLE attempts_v21 RENAME TO attempts;
  CREATE INDEX attempts_subject_completed ON attempts(subject_id, completed_at DESC);

  PRAGMA user_version = 21;
`

/**
 * Adds the Incident log and Task recovery budget.
 *
 * `recovery_attempts` counts how often the controller has requeued a Task that
 * already reached Failed. `attempts` cannot carry that count because recovery
 * resets it, so without a separate column a repository GitHub keeps rejecting
 * would requeue its Task forever.
 *
 * The Ready-needs-confidence CHECK is dropped in the same step. A review whose
 * every gate passed is a complete result, and refusing to store it because the
 * agent left one optional integer out threw the whole turn away.
 */
const incidentMigration = `
  CREATE TABLE incidents (
    id TEXT PRIMARY KEY,
    scope_tag TEXT NOT NULL CHECK (scope_tag IN ('Service', 'Repository', 'Task')),
    repository TEXT,
    task_id TEXT,
    subject_number INTEGER,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('warning', 'error')),
    operation TEXT NOT NULL,
    message TEXT NOT NULL,
    recovery TEXT NOT NULL CHECK (json_valid(recovery)),
    occurrences INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    resolved_at TEXT,
    CHECK (scope_tag != 'Repository' OR repository IS NOT NULL),
    CHECK (scope_tag != 'Task' OR (task_id IS NOT NULL AND repository IS NOT NULL))
  );

  CREATE INDEX incidents_open ON incidents(resolved_at, last_seen_at DESC);
  CREATE INDEX incidents_scope ON incidents(scope_tag, repository, task_id);

  ALTER TABLE worker_tasks ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0;

  DROP INDEX IF EXISTS attempts_subject_completed;

  CREATE TABLE attempts_v22 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'adversarial_review'),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode', 'claude')),
    session_id TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_version TEXT NOT NULL,
    skill_digest TEXT NOT NULL CHECK (length(skill_digest) = 64),
    head_sha TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    gates TEXT NOT NULL CHECK (json_valid(gates)),
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('Ready', 'Waiting', 'Blocked')),
    confidence INTEGER,
    findings TEXT NOT NULL CHECK (json_valid(findings)),
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (completed_at >= started_at),
    CHECK (confidence IS NULL OR (outcome_tag = 'Ready' AND confidence BETWEEN 0 AND 100))
  );

  INSERT INTO attempts_v22 SELECT * FROM attempts;
  DROP TABLE attempts;
  ALTER TABLE attempts_v22 RENAME TO attempts;
  CREATE INDEX attempts_subject_completed ON attempts(subject_id, completed_at DESC);

  PRAGMA user_version = 22;
`

/**
 * Adopts GitHub's words for two stored states.
 *
 * `Waiting` becomes `Pending`, which is what GitHub calls a check that has not
 * concluded and a review that has not been submitted. `NeedsAttention` becomes
 * `ActionRequired`, which is GitHub's own check conclusion for work that cannot
 * continue without a person.
 *
 * Stored gate evidence carries the tag inside its JSON, so the text is rewritten
 * with it. A rewritten row's `content_digest` no longer matches a recomputation
 * of its gates, which only affects duplicate detection for an identical Review
 * run ID, and every Review run ID is unique.
 */
/**
 * Rebuilds one table with a stored word replaced everywhere it appears.
 *
 * The replacement has to reach the CHECK constraint as well as the rows, and
 * SQLite cannot alter a constraint in place. Copying the live `sqlite_master`
 * definition and editing that keeps every other constraint exactly as it was,
 * which hand-writing the new definition does not.
 */
function renameStoredValue(
  database: DatabaseSync,
  table: string,
  columns: string[],
  from: string,
  to: string,
): void {
  const definition = database.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
  ).get(table) as { sql: string } | undefined
  if (definition === undefined)
    throw new Error(`Cannot rebuild missing table: ${table}.`)
  const indexes = (database.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL`,
  ).all(table) as unknown as Array<{ sql: string }>).map(row => row.sql)

  const temporary = `${table}_rename`
  const rebuilt = definition.sql
    .replace(new RegExp(`CREATE TABLE\\s+"?${table}"?`), `CREATE TABLE ${temporary}`)
    .replaceAll(`'${from}'`, `'${to}'`)
  database.exec(rebuilt)

  // The new CHECK already rejects the old word, so the copy has to translate as
  // it goes. Copying first and updating afterwards fails on the very first row.
  const renamed = new Set(columns)
  const names = (database.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>)
    .map(column => column.name)
  const selected = names
    .map(name => renamed.has(name)
      ? `CASE ${name} WHEN '${from}' THEN '${to}' ELSE ${name} END`
      : name)
    .join(', ')
  database.exec(`INSERT INTO ${temporary} (${names.join(', ')}) SELECT ${selected} FROM ${table}`)
  database.exec(`DROP TABLE ${table}`)
  database.exec(`ALTER TABLE ${temporary} RENAME TO ${table}`)
  indexes.forEach(sql => database.exec(sql))
}

/**
 * Adopts GitHub's words for two stored states.
 *
 * `Waiting` becomes `Pending`, which is what GitHub calls a check that has not
 * concluded and a review that has not been submitted. `NeedsAttention` becomes
 * `ActionRequired`, GitHub's own check conclusion for work that cannot continue
 * without a person.
 *
 * Stored gate evidence carries the tag inside its JSON, so that text is
 * rewritten too. A rewritten row's `content_digest` no longer matches a
 * recomputation of its gates, which only affects duplicate detection for one
 * identical Review run ID, and every Review run ID is unique.
 */
function applyGitHubStateVocabularyMigration(database: DatabaseSync): void {
  database.exec('PRAGMA foreign_keys = OFF')
  database.exec('BEGIN IMMEDIATE')
  try {
    renameStoredValue(database, 'attempts', ['outcome_tag'], 'Waiting', 'Pending')
    database.exec(`UPDATE attempts SET gates = replace(gates, '"_tag":"Waiting"', '"_tag":"Pending"')`)
    // These literals name what version 22 stored. A rename sweep must never
    // rewrite them, or the migration quietly becomes a no-op.
    const storedBefore = 'NeedsAttention'
    renameStoredValue(database, 'tasks', ['state_tag'], storedBefore, 'ActionRequired')
    renameStoredValue(database, 'worker_tasks', ['state_tag'], storedBefore, 'ActionRequired')
    for (const table of ['task_transitions', 'worker_task_transitions']) {
      for (const column of ['from_tag', 'to_tag'])
        database.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run('ActionRequired', storedBefore)
    }
    database.exec('PRAGMA user_version = 23')
    database.exec('COMMIT')
  }
  catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
  finally {
    database.exec('PRAGMA foreign_keys = ON')
  }
}

/**
 * Renames the review Attempt table to Review run.
 *
 * `attempts` named two different things: this table, and the retry counter
 * column on every Task. One word on two axes made `attempts.attempts` a
 * readable expression and a nonsense one. Review run is also GitHub's shape,
 * after `check run`.
 */
const reviewRunMigration = `
  ALTER TABLE attempts RENAME TO review_runs;
  ALTER TABLE review_publications RENAME COLUMN attempt_id TO review_run_id;
  DROP INDEX IF EXISTS attempts_subject_completed;
  DROP INDEX IF EXISTS review_publications_attempt_created;
  CREATE INDEX review_runs_subject_completed ON review_runs(subject_id, completed_at DESC);
  CREATE INDEX review_publications_run_created ON review_publications(review_run_id, created_at);

  PRAGMA user_version = 24;
`

/**
 * Records the base branch on every Publication.
 *
 * A new pull request used to be opened against the repository default branch,
 * which was the only base the controller could express. A stacked pull request
 * names another pull request's head branch instead, so the base has to travel
 * with the Publication. Every existing row targeted the default branch, so they
 * are backfilled from their repository.
 */
const stackedPullRequestMigration = `
  DROP INDEX IF EXISTS publication_commands_state_tag;
  DROP INDEX IF EXISTS one_live_publication_command_per_task;

  CREATE TABLE publication_commands_v26 (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed', 'Superseded')),
    commit_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    base_ref TEXT NOT NULL CHECK (base_ref != ''),
    expected_head_sha TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    patch_digest TEXT NOT NULL,
    changed_files INTEGER NOT NULL CHECK (changed_files >= 0),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL,
    pull_request_title TEXT,
    pull_request_body TEXT,
    -- A pull request cannot merge into itself, so a stack can never name its own head.
    CHECK (base_ref != head_ref),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag NOT IN ('Failed', 'Superseded') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR published_at IS NOT NULL)
  );

  INSERT INTO publication_commands_v26 (
    id, task_id, state_tag, commit_sha, base_sha, base_ref, expected_head_sha, head_ref,
    artifact_ref, patch_digest, changed_files, outcome_unknown, reason, worker_id, fence,
    attempts, max_attempts, lease_expires_at, published_at, updated_at,
    pull_request_title, pull_request_body
  )
  SELECT
    publication_commands.id, publication_commands.task_id, publication_commands.state_tag,
    publication_commands.commit_sha, publication_commands.base_sha,
    COALESCE(json_extract(repositories.policy_json, '$.defaultBranch'), 'main'),
    publication_commands.expected_head_sha, publication_commands.head_ref,
    publication_commands.artifact_ref, publication_commands.patch_digest,
    publication_commands.changed_files, publication_commands.outcome_unknown,
    publication_commands.reason, publication_commands.worker_id, publication_commands.fence,
    publication_commands.attempts, publication_commands.max_attempts,
    publication_commands.lease_expires_at, publication_commands.published_at,
    publication_commands.updated_at, publication_commands.pull_request_title,
    publication_commands.pull_request_body
  FROM publication_commands
  JOIN tasks ON tasks.id = publication_commands.task_id
  JOIN subjects ON subjects.id = tasks.subject_id
  JOIN repositories ON repositories.id = subjects.repository_id;

  DROP TABLE publication_commands;
  ALTER TABLE publication_commands_v26 RENAME TO publication_commands;
  CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag);
  CREATE UNIQUE INDEX one_live_publication_command_per_task
    ON publication_commands(task_id)
    WHERE state_tag IN ('Pending', 'Running', 'Published');

  PRAGMA user_version = 26;
`

/** Historical SQLite schema preserved for databases migrating through versions 82-112. */
const loggedFindingSchema = `
  CREATE TABLE IF NOT EXISTS logged_finding_requests (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    head_sha TEXT NOT NULL,
    base_ref TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    finding_json TEXT NOT NULL CHECK (json_valid(finding_json)),
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    task_id TEXT UNIQUE REFERENCES tasks(id),
    UNIQUE (subject_id, head_sha, fingerprint)
  );
  CREATE TABLE IF NOT EXISTS logged_finding_comments (
    subject_id INTEGER PRIMARY KEY REFERENCES subjects(id),
    source_body TEXT NOT NULL,
    published_body TEXT NOT NULL,
    desired_body TEXT NOT NULL,
    comment_id INTEGER NOT NULL,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT
  );
`

const followUpIssueSchema = `
  CREATE TABLE IF NOT EXISTS follow_up_issues (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    kind TEXT NOT NULL CHECK (kind IN ('Finding', 'Merged')),
    dedupe_key TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    fingerprints TEXT NOT NULL CHECK (json_valid(fingerprints)),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    marker TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    state_tag TEXT NOT NULL DEFAULT 'Pending' CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    github_issue_number INTEGER,
    github_url TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (subject_id, kind, dedupe_key)
  );
`

const findingThreadSyncSchema = `
  CREATE TABLE IF NOT EXISTS finding_thread_syncs (
    review_run_id TEXT PRIMARY KEY REFERENCES review_runs(id) ON DELETE CASCADE,
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Written', 'Superseded')),
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT NOT NULL,
    CHECK ((state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL))
  );
  CREATE INDEX IF NOT EXISTS finding_thread_syncs_due ON finding_thread_syncs(state_tag, next_attempt_at);
`

function implicitSignalTable(name: string): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    kind TEXT NOT NULL CHECK (kind IN ('HumanCommit', 'ClosedUnmerged', 'MergedUntouched', 'LoggedFindingPickedUp', 'Reverted')),
    head_sha TEXT NOT NULL,
    fingerprint TEXT,
    review_run_id TEXT REFERENCES review_runs(id),
    opened_by TEXT CHECK (opened_by IS NULL OR opened_by IN ('issue_work', 'baseline_repair', 'review_fix', 'conflict_resolution')),
    reverted_by INTEGER,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    CHECK ((kind = 'LoggedFindingPickedUp') = (fingerprint IS NOT NULL)),
    CHECK ((kind = 'Reverted') = (reverted_by IS NOT NULL)),
    CHECK (kind != 'HumanCommit' OR review_run_id IS NOT NULL)
  );`
}

const implicitSignalIndexes = `
  CREATE INDEX IF NOT EXISTS implicit_signals_kind_occurred ON implicit_signals(kind, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS implicit_signals_occurred ON implicit_signals(occurred_at);
`

const implicitSignalSchema = `
  ${implicitSignalTable('implicit_signals')}
  ${implicitSignalIndexes}
  CREATE INDEX IF NOT EXISTS publication_commands_commit_sha ON publication_commands(commit_sha);
  CREATE INDEX IF NOT EXISTS publication_commands_pull_request ON publication_commands(pull_request_number);
`

/**
 * Stores whether the Agent selection is pinned or follows the configuration.
 *
 * Version 25 required a provider, so a pinned selection could never go back to
 * the configuration file. The tag makes both states storable, and the CHECK
 * keeps a provider and the tag from disagreeing.
 */
const followsConfigurationSelectionMigration = `
  CREATE TABLE agent_selection_v27 (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    tag TEXT NOT NULL CHECK (tag IN ('FollowsConfiguration', 'Pinned')),
    provider TEXT CHECK (provider IN ('codex', 'opencode')),
    model TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL,
    CHECK ((tag = 'Pinned') = (provider IS NOT NULL))
  );

  INSERT INTO agent_selection_v27 (singleton, tag, provider, model, reasoning_effort, updated_at)
  SELECT singleton, 'Pinned', provider, model, reasoning_effort, updated_at FROM agent_selection;

  DROP TABLE agent_selection;
  ALTER TABLE agent_selection_v27 RENAME TO agent_selection;
  PRAGMA user_version = 27;
`

const reviewUsageMigration = `
  ALTER TABLE review_runs ADD COLUMN usage TEXT NOT NULL DEFAULT '{"_tag":"Unavailable"}' CHECK (json_valid(usage));

  DROP INDEX IF EXISTS review_status_commands_state;
  CREATE TABLE review_status_commands_v31 (
    id TEXT PRIMARY KEY,
    task_kind TEXT NOT NULL CHECK (task_kind IN ('adversarial_review', 'review_fix')),
    task_id TEXT NOT NULL,
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    expected_head_sha TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('snapshot', 'review', 'repair', 'terminal')),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (task_kind, task_id, task_fence, phase, body_sha256),
    CHECK (
      (task_kind = 'adversarial_review' AND phase IN ('snapshot', 'review', 'terminal'))
      OR (task_kind = 'review_fix' AND phase IN ('repair', 'terminal'))
    ),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );
  INSERT INTO review_status_commands_v31 SELECT * FROM review_status_commands;
  DROP TABLE review_status_commands;
  ALTER TABLE review_status_commands_v31 RENAME TO review_status_commands;
  CREATE INDEX review_status_commands_state ON review_status_commands(state_tag, updated_at);
  PRAGMA user_version = 31;
`

/**
 * Adds the queued phase to the canonical review comment.
 *
 * A Task can wait hours behind other Tasks. The comment it already owns went on
 * claiming a review was under way the whole time, so a person read progress
 * where there was none. The comment now states the Queue position instead, and
 * that publication needs a phase of its own to be recorded under.
 *
 * The Approval prompt is recorded for the same reason. It asks a person to add
 * a label, and it went on asking after they added it, because no Task existed
 * yet to own that comment and nothing else ever came back to correct it.
 */
const queuedReviewStatusMigration = `
  DROP INDEX IF EXISTS review_status_commands_state;
  CREATE TABLE review_status_commands_v32 (
    id TEXT PRIMARY KEY,
    task_kind TEXT NOT NULL CHECK (task_kind IN ('adversarial_review', 'review_fix')),
    task_id TEXT NOT NULL,
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    expected_head_sha TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('snapshot', 'review', 'repair', 'terminal', 'queued')),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (task_kind, task_id, task_fence, phase, body_sha256),
    CHECK (
      (task_kind = 'adversarial_review' AND phase IN ('snapshot', 'review', 'terminal', 'queued'))
      OR (task_kind = 'review_fix' AND phase IN ('repair', 'terminal', 'queued'))
    ),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );
  INSERT INTO review_status_commands_v32 SELECT * FROM review_status_commands;
  DROP TABLE review_status_commands;
  ALTER TABLE review_status_commands_v32 RENAME TO review_status_commands;
  CREATE INDEX review_status_commands_state ON review_status_commands(state_tag, updated_at);

  DROP TABLE IF EXISTS approval_prompt_comments;
  CREATE TABLE approval_prompt_comments (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    github_comment_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id)
  );
  PRAGMA user_version = 32;
`

/**
 * Gives mutation Tasks one fresh recovery after removing the unconditional
 * Workflow permission from ordinary branch writes.
 *
 * The old token request exhausted these Tasks before an Agent could inspect
 * their patch. A real missing permission can still spend this one new bounded
 * recovery and return to Action required.
 */
const narrowPublicationPermissionMigration = `
  UPDATE incidents
  SET resolved_at = last_seen_at
  WHERE resolved_at IS NULL
    AND scope_tag = 'Task'
    AND task_id IN (
      SELECT id FROM tasks
      WHERE state_tag = 'Failed'
        AND reason LIKE '%permissions requested are not granted to this installation%'
    );

  UPDATE tasks
  SET recovery_attempts = 0
  WHERE state_tag = 'Failed'
    AND reason LIKE '%permissions requested are not granted to this installation%';

  PRAGMA user_version = 33;
`

const repairDisputeRerunMigration = `
  ALTER TABLE review_rerun_requests RENAME TO review_rerun_requests_v33;
  CREATE TABLE review_rerun_requests (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    source TEXT NOT NULL CHECK (source IN ('dashboard', 'github_comment', 'repair_dispute')),
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL
  );
  INSERT INTO review_rerun_requests (id, task_id, source, requested_by, requested_at)
    SELECT id, task_id, source, requested_by, requested_at FROM review_rerun_requests_v33;
  DROP TABLE review_rerun_requests_v33;
  CREATE INDEX review_rerun_requests_task ON review_rerun_requests(task_id, requested_at);
  PRAGMA user_version = 34;
`

/** Lets a Re-run click on the Review check run request a fresh Review. */
const checkRunRerunMigration = `
  ALTER TABLE review_rerun_requests RENAME TO review_rerun_requests_v100;
  CREATE TABLE review_rerun_requests (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES worker_tasks(id),
    source TEXT NOT NULL CHECK (source IN ('dashboard', 'github_comment', 'github_check_run', 'repair_dispute')),
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL
  );
  INSERT INTO review_rerun_requests (id, task_id, source, requested_by, requested_at)
    SELECT id, task_id, source, requested_by, requested_at FROM review_rerun_requests_v100;
  DROP TABLE review_rerun_requests_v100;
  CREATE INDEX review_rerun_requests_task ON review_rerun_requests(task_id, requested_at);
  PRAGMA user_version = 101;
`

/**
 * Gives Tasks exhausted by one poisoned provider session a fresh recovery.
 *
 * Retries now start a fresh Agent session after the first claim. These old
 * Tasks exhausted their recovery budget before that boundary existed.
 */
const freshProviderSessionMigration = `
  UPDATE incidents
  SET resolved_at = last_seen_at
  WHERE resolved_at IS NULL
    AND ((scope_tag = 'Task' AND task_id IN (
        SELECT id FROM worker_tasks
        WHERE state_tag = 'Failed'
          AND reason = 'The opencode session stopped sending output.'
        UNION ALL
        SELECT id FROM tasks
        WHERE state_tag = 'Failed'
          AND reason = 'The opencode session stopped sending output.'
      ))
      OR (scope_tag = 'Service'
        AND kind = 'agent_provider'
        AND message = 'The opencode session stopped sending output.'));

  UPDATE worker_tasks
  SET recovery_attempts = 0
  WHERE state_tag = 'Failed'
    AND reason = 'The opencode session stopped sending output.';

  UPDATE tasks
  SET recovery_attempts = 0
  WHERE state_tag = 'Failed'
    AND reason = 'The opencode session stopped sending output.';

  PRAGMA user_version = 35;
`

/** Adds the GitHub-derived purpose to pull request Revisions. */
const pullRequestPurposeMigration = `
  UPDATE revisions
  SET payload = json_set(payload, '$.purpose', json('{"_tag":"Change"}'))
  WHERE json_extract(payload, '$.kind') = 'pull_request'
    AND json_type(payload, '$.purpose') IS NULL;

  PRAGMA user_version = 36;
`

/**
 * Adds automatic Agent selection and the provider preference order it walks.
 *
 * Version 27 stored a pinned provider or nothing. Automatic selection stores
 * neither: it stores the order to walk, and reads capacity at every turn. The
 * two CHECKs keep a tag and its own column from disagreeing, so no row can say
 * automatic while naming a single pinned provider.
 */
const automaticAgentSelectionMigration = `
  CREATE TABLE agent_selection_v37 (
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

  INSERT INTO agent_selection_v37 (singleton, tag, provider, model, reasoning_effort, provider_order, updated_at)
  SELECT singleton, tag, provider, model, reasoning_effort, NULL, updated_at FROM agent_selection;

  DROP TABLE agent_selection;
  ALTER TABLE agent_selection_v37 RENAME TO agent_selection;
  PRAGMA user_version = 37;
`

/**
 * Adds the Agent slot count Harlan sets for each host.
 *
 * `agent.maximum_active_agents` is a ceiling, and host memory is advice. The
 * count in force is a control, so it belongs beside the other durable controls
 * rather than in the configuration file.
 *
 * A NULL column means the host follows its default. Storing the default instead
 * would freeze today's memory reading into the Journal.
 */
const agentSlotsMigration = `
  CREATE TABLE IF NOT EXISTS agent_slots (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    hogwild INTEGER CHECK (hogwild IS NULL OR hogwild >= 0),
    desktop INTEGER CHECK (desktop IS NULL OR desktop >= 0),
    updated_at TEXT NOT NULL
  );
  PRAGMA user_version = 73;
`

/**
 * Adds Routines, their runs, and the Candidate ledger.
 *
 * A Routine answers a clock, so it has no Item and no Revision. `worker_tasks`
 * requires both, which is why these are their own tables rather than another
 * Task kind hung off a synthetic Item.
 *
 * Two unique constraints carry the design:
 *
 * `routine_runs (routine_id, scheduled_for)` makes a backlog unrepresentable.
 * A machine asleep for two days can only ever insert one run per cron instant,
 * so waking up runs a Routine once instead of ninety-six times.
 *
 * `candidates (routine_id, fingerprint)` makes a repeated proposal
 * unrepresentable. A Candidate Harlan rejected cannot be inserted a second
 * time, so the rejection memory is a constraint and not a query someone has to
 * remember to write.
 */
const routineMigration = `
  CREATE TABLE routines (
    id TEXT PRIMARY KEY,
    repository TEXT NOT NULL,
    name TEXT NOT NULL,
    crons TEXT NOT NULL CHECK (json_valid(crons)),
    time_zone TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('report', 'propose')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    spec_sha TEXT NOT NULL,
    last_run_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (repository, name)
  );

  CREATE TABLE routine_runs (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    scheduled_for TEXT NOT NULL,
    spec_sha TEXT NOT NULL,
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'Running', 'Completed', 'Failed', 'Skipped', 'ActionRequired', 'Superseded')),
    reason TEXT,
    evidence TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (routine_id, scheduled_for),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Completed' OR evidence IS NOT NULL),
    CHECK (state_tag NOT IN ('Failed', 'Skipped', 'ActionRequired', 'Superseded') OR reason IS NOT NULL)
  );

  CREATE INDEX routine_runs_state ON routine_runs(state_tag, updated_at);

  CREATE TABLE candidates (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES routine_runs(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    target TEXT NOT NULL,
    claim TEXT NOT NULL,
    verification TEXT NOT NULL,
    estimated_changed_files INTEGER NOT NULL,
    result_tag TEXT NOT NULL CHECK (result_tag IN ('Proposed', 'Merged', 'Rejected', 'Superseded')),
    reason TEXT,
    pull_request INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (routine_id, fingerprint),
    CHECK (result_tag NOT IN ('Rejected', 'Superseded') OR reason IS NOT NULL),
    CHECK (result_tag != 'Merged' OR pull_request IS NOT NULL)
  );

  CREATE INDEX candidates_routine ON candidates(routine_id, result_tag);

  PRAGMA user_version = 38;
`

/**
 * Lets a Publication command belong to a Routine run as well as a Task.
 *
 * Publication was bound to `tasks(id)`, and `tasks.subject_id` is NOT NULL, so
 * a Routine run could never own one. A Routine answers a clock and has no
 * Item, which is the third place that assumption has surfaced after agent
 * sessions and progress.
 *
 * Both owners keep a real foreign key rather than sharing one column behind a
 * discriminator string. The CHECK then makes "exactly one owner" a constraint,
 * so a command owned by both or by neither cannot be written at all.
 */
const polymorphicPublicationMigration = `
  DROP INDEX IF EXISTS publication_commands_state_tag;
  DROP INDEX IF EXISTS one_live_publication_command_per_task;

  CREATE TABLE publication_commands_v39 (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id),
    routine_run_id TEXT REFERENCES routine_runs(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed', 'Superseded')),
    commit_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    base_ref TEXT NOT NULL CHECK (base_ref != ''),
    expected_head_sha TEXT NOT NULL,
    head_ref TEXT NOT NULL,
    artifact_ref TEXT NOT NULL,
    patch_digest TEXT NOT NULL,
    changed_files INTEGER NOT NULL CHECK (changed_files >= 0),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    published_at TEXT,
    updated_at TEXT NOT NULL,
    pull_request_title TEXT,
    pull_request_body TEXT,
    -- Exactly one owner. Never both, never neither.
    CHECK ((task_id IS NULL) != (routine_run_id IS NULL)),
    -- A pull request cannot merge into itself, so a stack can never name its own head.
    CHECK (base_ref != head_ref),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag NOT IN ('Failed', 'Superseded') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR published_at IS NOT NULL)
  );

  INSERT INTO publication_commands_v39 (
    id, task_id, routine_run_id, state_tag, commit_sha, base_sha, base_ref, expected_head_sha,
    head_ref, artifact_ref, patch_digest, changed_files, outcome_unknown, reason, worker_id,
    fence, attempts, max_attempts, lease_expires_at, published_at, updated_at,
    pull_request_title, pull_request_body
  )
  SELECT
    id, task_id, NULL, state_tag, commit_sha, base_sha, base_ref, expected_head_sha,
    head_ref, artifact_ref, patch_digest, changed_files, outcome_unknown, reason, worker_id,
    fence, attempts, max_attempts, lease_expires_at, published_at, updated_at,
    pull_request_title, pull_request_body
  FROM publication_commands;

  DROP TABLE publication_commands;
  ALTER TABLE publication_commands_v39 RENAME TO publication_commands;

  CREATE INDEX publication_commands_state_tag ON publication_commands(state_tag);
  CREATE UNIQUE INDEX one_live_publication_command_per_task
    ON publication_commands(task_id)
    WHERE task_id IS NOT NULL AND state_tag IN ('Pending', 'Running', 'Published');
  CREATE UNIQUE INDEX one_live_publication_command_per_routine_run
    ON publication_commands(routine_run_id)
    WHERE routine_run_id IS NOT NULL AND state_tag IN ('Pending', 'Running', 'Published');

  PRAGMA user_version = 39;
`

/**
 * Adds the command that files one issue for one Candidate.
 *
 * A Routine proposes work by opening an issue, so the pipeline that already
 * turns an issue into a reviewed pull request does the rest. That is why this
 * is a small command table and not a second publication stack.
 *
 * One command per Candidate, enforced by the unique key. A Candidate is already
 * unique per Routine, so a retry can never file the same proposal twice.
 */
const candidateIssueMigration = `
  CREATE TABLE candidate_issue_commands (
    id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
    repository TEXT NOT NULL,
    routine_name TEXT NOT NULL,
    title TEXT NOT NULL CHECK (title != ''),
    body TEXT NOT NULL CHECK (body != ''),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed')),
    reason TEXT,
    github_issue_number INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (candidate_id),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Failed' OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR (github_issue_number IS NOT NULL AND github_url IS NOT NULL))
  );

  CREATE INDEX candidate_issue_commands_state ON candidate_issue_commands(state_tag, updated_at);

  PRAGMA user_version = 40;
`

/**
 * Lets a Review run keep the agent's confidence score whatever the gates say.
 *
 * The score answers how sure the agent was about the change it read. The
 * outcome answers whether every gate passed. Storing one only when the other
 * said Ready threw the score away for a Review that waited on CI, and the CI
 * re-gate then had nothing to publish once the base branch turned green.
 */
const reviewConfidenceMigration = `
  DROP INDEX IF EXISTS review_runs_subject_completed;

  CREATE TABLE review_runs_v41 (
    id TEXT PRIMARY KEY,
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'adversarial_review'),
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode', 'claude')),
    session_id TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_version TEXT NOT NULL,
    skill_digest TEXT NOT NULL CHECK (length(skill_digest) = 64),
    head_sha TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    gates TEXT NOT NULL CHECK (json_valid(gates)),
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('Ready', 'Pending', 'Blocked')),
    confidence INTEGER,
    findings TEXT NOT NULL CHECK (json_valid(findings)),
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    usage TEXT NOT NULL DEFAULT '{"_tag":"Unavailable"}' CHECK (json_valid(usage)),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (completed_at >= started_at),
    CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100)
  );

  -- Named columns only: a later rewind replays this migration against a
  -- journal that already carries columns version 41 never saw.
  INSERT INTO review_runs_v41 (
    id, subject_id, revision_id, kind, provider, session_id, model, agent_version,
    skill_digest, head_sha, started_at, completed_at, gates, outcome_tag,
    confidence, findings, content_digest, usage
  ) SELECT
    id, subject_id, revision_id, kind, provider, session_id, model, agent_version,
    skill_digest, head_sha, started_at, completed_at, gates, outcome_tag,
    confidence, findings, content_digest, usage
  FROM review_runs;
  DROP TABLE review_runs;
  ALTER TABLE review_runs_v41 RENAME TO review_runs;
  CREATE INDEX review_runs_subject_completed ON review_runs(subject_id, completed_at DESC);

  PRAGMA user_version = 41;
`

/**
 * Names the run one controller-gate refresh restates.
 *
 * The sweep used to insert its settled answer as an unrelated row, which
 * counted one agent turn twice on the dashboard and in usage. Linking the
 * settlement to the run it supersedes keeps every later read counting once.
 */
const reviewSettlementMigration = `
  ALTER TABLE review_runs ADD COLUMN supersedes_review_run_id TEXT NULL REFERENCES review_runs(id);

  PRAGMA user_version = 42;
`

/**
 * Adds the run log: one tracking issue per Routine, one comment per run.
 *
 * A Routine that found nothing, or that was skipped, writes no Candidate and so
 * left no trace at all. A quiet morning read exactly like a broken one. The
 * tracking issue is where every run says what it did, including the runs that
 * did nothing.
 *
 * The issue number lives on the Routine because the issue outlives every run.
 */
const routineRunLogMigration = `
  ALTER TABLE routines ADD COLUMN tracking_issue_number INTEGER;

  CREATE TABLE routine_report_commands (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES routine_runs(id) ON DELETE CASCADE,
    repository TEXT NOT NULL,
    routine_name TEXT NOT NULL,
    body TEXT NOT NULL CHECK (body != ''),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Failed')),
    reason TEXT,
    github_comment_id INTEGER,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- One report per run. A retry can never say the same morning twice.
    UNIQUE (run_id),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Failed' OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR github_comment_id IS NOT NULL)
  );

  CREATE INDEX routine_report_commands_state ON routine_report_commands(state_tag, updated_at);

  PRAGMA user_version = 43;
`

/** Gives Routine runs the same durable phase record as every Item-bound Agent task. */
const routineProgressMigration = `
  ALTER TABLE routine_runs ADD COLUMN progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100);
  ALTER TABLE routine_runs ADD COLUMN progress_label TEXT NOT NULL DEFAULT 'Starting';

  PRAGMA user_version = 44;
`

/** Stores the one Pull request triage decision that was previously ephemeral. */
const statsMigration = `
  CREATE TABLE IF NOT EXISTS pull_request_triage_runs (
    task_id TEXT REFERENCES worker_tasks(id),
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('ReviewRequired', 'ReviewSkipped', 'ReviewRequiredAfterFailure')),
    reason TEXT NOT NULL CHECK (reason != ''),
    content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
    UNIQUE (subject_id, revision_id),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (completed_at >= started_at)
  );

  CREATE INDEX IF NOT EXISTS pull_request_triage_runs_completed ON pull_request_triage_runs(completed_at);
  CREATE TABLE IF NOT EXISTS stats_coverage (
    kind TEXT PRIMARY KEY CHECK (kind = 'pull_request_triage'),
    started_at TEXT NOT NULL
  );
  INSERT OR IGNORE INTO stats_coverage (kind, started_at)
  VALUES ('pull_request_triage', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

  CREATE INDEX IF NOT EXISTS review_runs_completed ON review_runs(completed_at);
  CREATE INDEX IF NOT EXISTS publication_commands_published ON publication_commands(published_at) WHERE state_tag = 'Published';
  CREATE INDEX IF NOT EXISTS task_transitions_created ON task_transitions(created_at);
  CREATE INDEX IF NOT EXISTS worker_task_transitions_created ON worker_task_transitions(created_at);
  CREATE INDEX IF NOT EXISTS routine_runs_updated ON routine_runs(updated_at);

  PRAGMA user_version = 45;
`

/** Stores one replaceable human judgment for one immutable Review run. */
const agentFeedbackMigration = `
  CREATE TABLE agent_feedback (
    review_run_id TEXT PRIMARY KEY REFERENCES review_runs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('Useful', 'Noisy', 'Wrong')),
    reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (kind = 'Useful' OR (reason IS NOT NULL AND trim(reason) != ''))
  );

  CREATE INDEX agent_feedback_updated ON agent_feedback(updated_at DESC);
  PRAGMA user_version = 46;
`

/** Stores a restart independently from manual Pause, so the service owns completion. */
const restartRequestMigration = `
  CREATE TABLE restart_requests (
    id TEXT PRIMARY KEY,
    source_tag TEXT NOT NULL CHECK (source_tag IN ('dashboard', 'tray', 'helper')),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Requested', 'Restarting', 'Completed', 'ActionRequired')),
    requested_at TEXT NOT NULL,
    restarting_at TEXT,
    completed_at TEXT,
    action_required_at TEXT,
    reason TEXT,
    process_id TEXT,
    CHECK (
      (state_tag = 'Requested'
        AND restarting_at IS NULL AND completed_at IS NULL
        AND action_required_at IS NULL AND reason IS NULL AND process_id IS NULL)
      OR (state_tag = 'Restarting'
        AND restarting_at IS NOT NULL AND completed_at IS NULL
        AND action_required_at IS NULL AND reason IS NULL AND process_id IS NOT NULL)
      OR (state_tag = 'Completed'
        AND restarting_at IS NOT NULL AND completed_at IS NOT NULL
        AND action_required_at IS NULL AND reason IS NULL AND process_id IS NOT NULL)
      OR (state_tag = 'ActionRequired'
        AND restarting_at IS NULL AND completed_at IS NULL
        AND action_required_at IS NOT NULL AND reason IS NOT NULL AND process_id IS NULL)
    )
  );

  CREATE UNIQUE INDEX restart_requests_active
  ON restart_requests ((1))
  WHERE state_tag IN ('Requested', 'Restarting');

  PRAGMA user_version = 47;
`

/** Separates final pull request cleanup from the Task that last owned its comment. */
const reviewClosureMigration = `
  CREATE TABLE review_closure_resolutions (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    disposition_tag TEXT NOT NULL CHECK (disposition_tag IN ('Merged', 'Closed')),
    result_tag TEXT NOT NULL CHECK (result_tag IN ('Published', 'CommentGone', 'Superseded')),
    body TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK (
      (result_tag = 'Published' AND body IS NOT NULL AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR (result_tag != 'Published' AND body IS NULL AND github_comment_id IS NULL AND github_url IS NULL)
    )
  );

  CREATE INDEX review_closure_resolutions_created ON review_closure_resolutions(created_at);
  PRAGMA user_version = 48;
`

/** Proves GitHub, rather than an omitted open-list row, supplied a closure. */
const verifiedPullRequestClosureMigration = `
  CREATE TABLE pull_request_closure_verifications (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    disposition_tag TEXT NOT NULL CHECK (disposition_tag IN ('Merged', 'Closed')),
    verified_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
  );

  CREATE INDEX pull_request_closure_verifications_verified
    ON pull_request_closure_verifications(verified_at);
  PRAGMA user_version = 49;
`

/**
 * Drops the expected updated at column from issue triage comments.
 *
 * The column compared GitHub's `updatedAt` at publish time, but the Running
 * label the service itself writes bumps `updatedAt` on every claim. A comment
 * staged under one label state could never publish under the next, so it
 * waited forever. The Revision identity already answers whether the issue
 * changed, and it excludes `updatedAt` on purpose.
 */
const issueTriageCommentContentMigration = `
  ALTER TABLE issue_triage_comment_commands DROP COLUMN expected_updated_at;
  PRAGMA user_version = 50;
`

/** Adds one queryable event stream and keeps Routine Agent usage. */
const workflowTelemetryMigration = `
  ALTER TABLE routine_runs
    ADD COLUMN usage TEXT NOT NULL DEFAULT '{"_tag":"Unavailable"}' CHECK (json_valid(usage));

  CREATE TABLE workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stream TEXT NOT NULL CHECK (stream IN (
      'task', 'worker_task', 'publication', 'review_run', 'review_status',
      'routine_run', 'candidate_issue', 'routine_report', 'provider_circuit'
    )),
    event TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    repository TEXT,
    item_number INTEGER,
    revision_id TEXT,
    task_id TEXT,
    from_state TEXT,
    to_state TEXT NOT NULL,
    reason TEXT,
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    fence INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
    occurred_at TEXT NOT NULL
  );

  CREATE INDEX workflow_events_stream_time
    ON workflow_events(stream, occurred_at DESC, id DESC);
  CREATE INDEX workflow_events_entity
    ON workflow_events(stream, entity_id, occurred_at, id);

  PRAGMA user_version = 51;
`

/** Persists Agent provider health independently from Task retry budgets. */
const providerCircuitMigration = `
  CREATE TABLE provider_circuits (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK (provider IN ('codex', 'opencode')),
    credential TEXT NOT NULL,
    model TEXT NOT NULL,
    failure_class TEXT NOT NULL CHECK (failure_class IN (
      'network', 'overloaded', 'stalled', 'process_exit', 'authentication', 'unknown'
    )),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Closed', 'Open', 'HalfOpen')),
    failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
    retry_at TEXT,
    canary_worker_id TEXT,
    canary_fence INTEGER NOT NULL DEFAULT 0 CHECK (canary_fence >= 0),
    canary_lease_expires_at TEXT,
    last_detail TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (provider, credential, model, failure_class),
    CHECK (
      (state_tag = 'Open' AND retry_at IS NOT NULL
        AND canary_worker_id IS NULL AND canary_lease_expires_at IS NULL)
      OR (state_tag = 'HalfOpen' AND retry_at IS NULL
        AND canary_worker_id IS NOT NULL AND canary_lease_expires_at IS NOT NULL)
      OR (state_tag = 'Closed' AND retry_at IS NULL
        AND canary_worker_id IS NULL AND canary_lease_expires_at IS NULL)
    )
  );

  CREATE INDEX provider_circuits_availability
    ON provider_circuits(provider, credential, state_tag, retry_at);

  PRAGMA user_version = 52;
`

/** Makes successful Review completion explicit and detaches its terminal Publication. */
const reviewResolutionMigration = `
  ALTER TABLE review_status_commands ADD COLUMN review_run_id TEXT REFERENCES review_runs(id);
  ALTER TABLE review_status_commands ADD COLUMN desired_outcome TEXT
    CHECK (desired_outcome IN ('READY', 'PENDING', 'BLOCKED', 'WAITING', 'EXISTING', 'SKIPPED'));

  UPDATE review_status_commands
  SET desired_outcome = CASE
    WHEN body LIKE '%### 🤖 READY%' THEN 'READY'
    WHEN body LIKE '%### 🤖 BLOCKED%' THEN 'BLOCKED'
    WHEN body LIKE '%### 🤖 WAITING%' THEN 'WAITING'
    WHEN body LIKE '%### 🤖 REVIEW SKIPPED%' THEN 'SKIPPED'
    WHEN body LIKE '%### 🤖 PENDING%' THEN 'PENDING'
    ELSE NULL
  END
  WHERE phase = 'terminal';

  CREATE TABLE review_resolutions (
    subject_id INTEGER NOT NULL REFERENCES subjects(id),
    revision_id TEXT NOT NULL,
    task_id TEXT REFERENCES worker_tasks(id),
    task_fence INTEGER NOT NULL CHECK (task_fence >= 0),
    resolution_tag TEXT NOT NULL CHECK (resolution_tag IN (
      'Reviewed', 'ReviewSkipped', 'WaitingForBaselineRepair',
      'ExistingReview', 'UnknownNeedsReconciliation'
    )),
    review_run_id TEXT REFERENCES review_runs(id),
    baseline_task_id TEXT REFERENCES tasks(id),
    github_url TEXT,
    reason TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (subject_id, revision_id),
    FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
    CHECK ((task_id IS NULL AND task_fence = 0) OR (task_id IS NOT NULL AND task_fence > 0)),
    CHECK (
      (resolution_tag = 'Reviewed' AND review_run_id IS NOT NULL
        AND baseline_task_id IS NULL AND github_url IS NULL AND reason IS NULL)
      OR (resolution_tag = 'WaitingForBaselineRepair' AND review_run_id IS NULL
        AND baseline_task_id IS NOT NULL AND github_url IS NULL AND reason IS NULL)
      OR (resolution_tag = 'ExistingReview' AND review_run_id IS NULL
        AND baseline_task_id IS NULL AND github_url IS NOT NULL AND reason IS NULL)
      OR (resolution_tag IN ('ReviewSkipped', 'UnknownNeedsReconciliation') AND review_run_id IS NULL
        AND baseline_task_id IS NULL AND github_url IS NULL AND reason IS NOT NULL)
    )
  );

  INSERT INTO review_resolutions (
    subject_id, revision_id, task_id, task_fence, resolution_tag,
    review_run_id, baseline_task_id, github_url, reason, created_at
  )
  SELECT worker_tasks.subject_id, worker_tasks.revision_id, worker_tasks.id, worker_tasks.fence,
    CASE WHEN review_runs.id IS NOT NULL THEN 'Reviewed' ELSE 'UnknownNeedsReconciliation' END,
    review_runs.id, NULL, NULL,
    CASE WHEN review_runs.id IS NULL THEN 'Legacy Review evidence needs reconciliation.' ELSE NULL END,
    worker_tasks.updated_at
  FROM worker_tasks
  LEFT JOIN review_runs ON review_runs.id = worker_tasks.evidence
  WHERE worker_tasks.kind = 'adversarial_review' AND worker_tasks.state_tag = 'Completed';

  ALTER TABLE workflow_events RENAME TO workflow_events_v52;
  CREATE TABLE workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stream TEXT NOT NULL CHECK (stream IN (
      'task', 'worker_task', 'publication', 'review_run', 'review_resolution', 'review_status',
      'routine_run', 'candidate_issue', 'routine_report', 'provider_circuit'
    )),
    event TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    repository TEXT,
    item_number INTEGER,
    revision_id TEXT,
    task_id TEXT,
    from_state TEXT,
    to_state TEXT NOT NULL,
    reason TEXT,
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    fence INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
    occurred_at TEXT NOT NULL
  );
  INSERT INTO workflow_events SELECT * FROM workflow_events_v52;
  DROP TABLE workflow_events_v52;
  CREATE INDEX workflow_events_stream_time
    ON workflow_events(stream, occurred_at DESC, id DESC);
  CREATE INDEX workflow_events_entity
    ON workflow_events(stream, entity_id, occurred_at, id);

  PRAGMA user_version = 53;
`

/** Binds Review reuse to the trusted repository policy that produced it. */
const reviewEvidenceScopeMigration = `
  CREATE TABLE review_evidence_scopes (
    review_run_id TEXT PRIMARY KEY REFERENCES review_runs(id) ON DELETE CASCADE,
    policy_digest TEXT NOT NULL CHECK (length(policy_digest) = 64),
    created_at TEXT NOT NULL
  );
  INSERT INTO review_evidence_scopes (review_run_id, policy_digest, created_at)
  SELECT id, '0000000000000000000000000000000000000000000000000000000000000000', completed_at
  FROM review_runs;
  PRAGMA user_version = 54;
`

/** Pins Routine authority to each Run and retires definitions without deleting history. */
const routineAuthorityMigration = `
  ALTER TABLE routines ADD COLUMN retired_at TEXT;
  ALTER TABLE routine_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'report' CHECK (mode IN ('report', 'propose'));
  CREATE INDEX routines_active ON routines(repository, retired_at, enabled);
  PRAGMA user_version = 55;
`

/** Keeps moving controller gates separate from immutable Agent time and usage. */
const reviewGateProjectionMigration = `
  CREATE TABLE review_gate_projections (
    review_run_id TEXT PRIMARY KEY REFERENCES review_runs(id) ON DELETE CASCADE,
    gates TEXT NOT NULL CHECK (json_valid(gates)),
    outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('Ready', 'Pending', 'Blocked')),
    confidence INTEGER CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),
    updated_at TEXT NOT NULL
  );
  INSERT INTO review_gate_projections (review_run_id, gates, outcome_tag, confidence, updated_at)
  SELECT id, gates, outcome_tag, confidence, completed_at FROM review_runs;

  ALTER TABLE workflow_events RENAME TO workflow_events_v55;
  CREATE TABLE workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stream TEXT NOT NULL CHECK (stream IN (
      'task', 'worker_task', 'publication', 'review_run', 'review_gate',
      'review_resolution', 'review_status', 'issue_triage_status', 'routine_run',
      'candidate_issue', 'routine_report', 'provider_circuit'
    )),
    event TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    repository TEXT,
    item_number INTEGER,
    revision_id TEXT,
    task_id TEXT,
    from_state TEXT,
    to_state TEXT NOT NULL,
    reason TEXT,
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    fence INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
    occurred_at TEXT NOT NULL
  );
  INSERT INTO workflow_events SELECT * FROM workflow_events_v55;
  DROP TABLE workflow_events_v55;
  CREATE INDEX workflow_events_stream_time
    ON workflow_events(stream, occurred_at DESC, id DESC);
  CREATE INDEX workflow_events_entity
    ON workflow_events(stream, entity_id, occurred_at, id);

  PRAGMA user_version = 56;
`

/** Clears Publication Incidents that existed before they belonged to a repository. */
const repositoryScopedReviewStatusIncidentMigration = `
  UPDATE incidents
  SET resolved_at = last_seen_at
  WHERE resolved_at IS NULL
    AND scope_tag = 'Service'
    AND operation = 'review_status_publication';

  PRAGMA user_version = 57;
`

/** Distinguishes a plain restart from one that prepares a pinned service commit. */
const restartOperationMigration = `
  ALTER TABLE restart_requests
  ADD COLUMN operation_tag TEXT NOT NULL DEFAULT 'Restart'
    CHECK (operation_tag IN ('Restart', 'Update'));

  ALTER TABLE restart_requests
  ADD COLUMN target_commit TEXT
    CHECK (target_commit IS NULL OR (length(target_commit) = 40 AND target_commit NOT GLOB '*[^0-9a-f]*'));

  PRAGMA user_version = 58;
`

/** Clears Incidents created when write quarantine was treated as a failure. */
const writeQuarantineIncidentMigration = `
  UPDATE incidents
  SET resolved_at = last_seen_at
  WHERE resolved_at IS NULL
    AND kind = 'policy'
    AND message LIKE '%The controller has never been trusted to write to %. Enable writes for it first.';

  PRAGMA user_version = 59;
`

/**
 * Gives Routine runs the same recovery budget Tasks have.
 *
 * Six of seven check-ins failed one morning because the Agent provider was
 * unreachable for half an hour. Each spent its three attempts inside that
 * window and stayed Failed for the day. Recovery requeues them at capped
 * backoff until the provider answers or the next instant supersedes them.
 */
const routineRecoveryMigration = `
  ALTER TABLE routine_runs ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0;

  PRAGMA user_version = 60;
`

/** Stores what each Repair Agent reported, so a later Repair round can read it. */
const repairReportMigration = `
  CREATE TABLE repair_reports (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id),
    summary TEXT NOT NULL,
    checks TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  );

  PRAGMA user_version = 61;
`

/**
 * Batches: one planned group of Ready issues per repository.
 *
 * `batch_tasks` is the reservation. A Task in it belongs to its Batch and the
 * plain Issue work claim skips it. `batch_units` is the plan, one row per pull
 * request the Batch produces. A Batch owns no Item, like a Routine, so its
 * lease lives on its own row.
 *
 * `publication_commands.pull_request_number` lets a unit that stacks read the
 * pull request its dependency opened without waiting for the next GitHub poll.
 */
/**
 * Gives a Candidate its own issue title.
 *
 * The title was built as `<routine name>: <claim>`, and the claim is a whole
 * sentence. Issue lists read as truncated prose, and the routine name repeated
 * the `routine:<name>` label the same code already applies. The Agent now
 * writes a short title, and this column keeps it.
 */
const candidateTitleMigration = `
  ALTER TABLE candidates ADD COLUMN title TEXT;

  PRAGMA user_version = 63;
`

/** The drawn pull request diagram an Issue work Publication carries, as JSON. */
const publicationDiagramMigration = `
  ALTER TABLE publication_commands ADD COLUMN diagram_json TEXT;

  PRAGMA user_version = 65;
`

/**
 * Reuses saved fork merges rejected by the App's workflow permission boundary.
 * This runs once. The normal publisher rechecks Approval, remote branches,
 * artifact integrity, and write authority before retrying any saved commit.
 */
const forkWorkflowPublicationMigration = `
  CREATE TEMP TABLE fork_workflow_publications AS
    SELECT publication_commands.id AS command_id, tasks.id AS task_id,
      tasks.fence AS task_fence, publication_commands.fence AS publication_fence
    FROM publication_commands
    JOIN tasks ON tasks.id = publication_commands.task_id
    JOIN subjects ON subjects.id = tasks.subject_id
    JOIN repositories ON repositories.id = subjects.repository_id
    JOIN revisions ON revisions.id = tasks.revision_id
    WHERE publication_commands.state_tag = 'Failed' AND tasks.state_tag = 'Failed'
      AND tasks.reason = publication_commands.reason
      AND tasks.kind = 'resolve_conflict'
      AND tasks.revision_id = subjects.current_revision_id
      AND json_extract(revisions.payload, '$.state') = 'open'
      AND json_extract(revisions.payload, '$.maintainerCanModify') = 1
      AND lower(json_extract(revisions.payload, '$.headRepository')) != lower(repositories.github)
      AND publication_commands.reason LIKE '%refusing to allow a GitHub App to create or update workflow%'
      AND publication_commands.id = (
        SELECT latest.id FROM publication_commands latest
        WHERE latest.task_id = tasks.id ORDER BY latest.updated_at DESC, latest.id DESC LIMIT 1
      )
      AND NOT EXISTS (SELECT 1 FROM task_cancellations WHERE task_id = tasks.id)
      AND NOT EXISTS (SELECT 1 FROM item_dismissals WHERE subject_id = subjects.id)
      AND EXISTS (
        SELECT 1 FROM pull_request_approvals
        WHERE subject_id = subjects.id AND revision_id = tasks.revision_id AND kind = 'review'
      );

  INSERT INTO task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
    SELECT task_id, 'Failed', 'Publishing', 'Retry the saved conflict merge with maintainer authentication.',
      task_fence, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM fork_workflow_publications;
  INSERT INTO publication_events (command_id, from_tag, to_tag, reason, fence, created_at)
    SELECT command_id, 'Failed', 'Pending', 'Retry the saved conflict merge with maintainer authentication.',
      publication_fence, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM fork_workflow_publications;

  UPDATE tasks SET state_tag = 'Publishing', reason = NULL,
    command_id = (SELECT command_id FROM fork_workflow_publications WHERE task_id = tasks.id),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id IN (SELECT task_id FROM fork_workflow_publications);
  UPDATE publication_commands SET state_tag = 'Pending', reason = NULL, attempts = 0,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id IN (SELECT command_id FROM fork_workflow_publications);
  DROP TABLE fork_workflow_publications;
  PRAGMA user_version = 66;
`

const batchMigration = `
  CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    repository_id INTEGER NOT NULL REFERENCES repositories(id),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Queued', 'Running', 'Completed', 'Failed')),
    reason TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    lease_expires_at TEXT,
    plan TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (state_tag != 'Failed' OR reason IS NOT NULL)
  );

  CREATE INDEX IF NOT EXISTS batches_repository_state ON batches(repository_id, state_tag);

  CREATE TABLE IF NOT EXISTS batch_units (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    primary_task_id TEXT NOT NULL REFERENCES tasks(id),
    issue_numbers TEXT NOT NULL CHECK (json_valid(issue_numbers)),
    depends_on_unit_id TEXT REFERENCES batch_units(id),
    rationale TEXT NOT NULL,
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Waiting', 'Running', 'Published', 'ActionRequired', 'Failed')),
    reason TEXT,
    pull_request_number INTEGER,
    head_ref TEXT,
    head_sha TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (batch_id, position),
    CHECK (state_tag NOT IN ('ActionRequired', 'Failed') OR reason IS NOT NULL),
    CHECK (state_tag != 'Published' OR (pull_request_number IS NOT NULL AND head_ref IS NOT NULL AND head_sha IS NOT NULL))
  );

  CREATE INDEX IF NOT EXISTS batch_units_batch ON batch_units(batch_id, position);

  CREATE TABLE IF NOT EXISTS batch_tasks (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id),
    batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    unit_id TEXT REFERENCES batch_units(id)
  );

  CREATE INDEX IF NOT EXISTS batch_tasks_batch ON batch_tasks(batch_id);

  PRAGMA user_version = 62;
`

/**
 * The snapshot's Review agent query asks, for every Review run, whether a
 * later run supersedes it. Without this index that is a full scan per row,
 * about one second per snapshot on a journal with 1400 runs, and the event
 * stream runs it every two seconds per client. That starved the controller
 * and the poller on Hogwild on 7 September 2026.
 */
const reviewRunSupersedesIndexMigration = `
  CREATE INDEX IF NOT EXISTS review_runs_supersedes ON review_runs(supersedes_review_run_id);

  PRAGMA user_version = 64;
`

function applyMigration(database: DatabaseSync, migration: string): void {
  database.exec('BEGIN IMMEDIATE')
  try {
    database.exec(migration)
    database.exec('COMMIT')
  }
  catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function applyForeignKeyMigration(database: DatabaseSync, migration: string): void {
  database.exec('PRAGMA foreign_keys = OFF')
  try {
    applyMigration(database, migration)
  }
  finally {
    database.exec('PRAGMA foreign_keys = ON')
  }
}

const combinedIssuePublicationMigration = `
  CREATE TABLE IF NOT EXISTS combined_issue_publications (
    command_id TEXT NOT NULL REFERENCES publication_commands(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    PRIMARY KEY (command_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS combined_issue_publications_task ON combined_issue_publications(task_id);

  -- Old Batch Agents declared completion before the primary publication succeeded.
  -- Match both the recorded Batch and its exact completion sentence before repairing it.
  INSERT OR IGNORE INTO combined_issue_publications (command_id, task_id)
    SELECT commands.id, companion.id
    FROM batch_units AS units
    JOIN tasks AS primary_task ON primary_task.id = units.primary_task_id
    JOIN subjects AS primary_issue ON primary_issue.id = primary_task.subject_id
    JOIN publication_commands AS commands ON commands.task_id = primary_task.id
    JOIN subjects AS companion_issue ON companion_issue.repository_id = primary_issue.repository_id
      AND companion_issue.kind = 'issue' AND companion_issue.github_number IN (SELECT value FROM json_each(units.issue_numbers))
    JOIN tasks AS companion ON companion.subject_id = companion_issue.id AND companion.kind = 'issue_work'
      AND companion.revision_id = companion_issue.current_revision_id
    WHERE companion.id != primary_task.id AND companion.state_tag = 'Completed'
      AND companion.evidence = 'Closed by the pull request for issue #' || primary_issue.github_number || ' in the same Batch.';

  INSERT INTO task_transitions (task_id, from_tag, to_tag, reason, fence, created_at)
    SELECT tasks.id, 'Completed', 'Queued', 'The combined pull request was not published.', tasks.fence, tasks.updated_at
    FROM tasks
    WHERE tasks.state_tag = 'Completed'
      AND EXISTS (SELECT 1 FROM combined_issue_publications WHERE task_id = tasks.id)
      AND NOT EXISTS (
        SELECT 1 FROM combined_issue_publications AS combined
        JOIN publication_commands AS commands ON commands.id = combined.command_id
        WHERE combined.task_id = tasks.id AND commands.state_tag = 'Published'
      );
  UPDATE tasks SET state_tag = 'Queued', evidence = NULL, progress_percent = 0, progress_label = 'Starting'
    WHERE state_tag = 'Completed'
      AND EXISTS (SELECT 1 FROM combined_issue_publications WHERE task_id = tasks.id)
      AND NOT EXISTS (
        SELECT 1 FROM combined_issue_publications AS combined
        JOIN publication_commands AS commands ON commands.id = combined.command_id
        WHERE combined.task_id = tasks.id AND commands.state_tag = 'Published'
      );
  PRAGMA user_version = 67;
`

/** Publishes labels for trusted reviews without creating an Agent Task. */
const existingReviewLabelMigration = `
  DROP INDEX review_status_commands_state;
  CREATE TABLE review_status_commands_v68 (
    id TEXT PRIMARY KEY,
    task_kind TEXT NOT NULL CHECK (task_kind IN ('adversarial_review', 'review_fix', 'existing_review')),
    task_id TEXT NOT NULL,
    task_fence INTEGER NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    expected_head_sha TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('snapshot', 'review', 'repair', 'terminal', 'queued')),
    body TEXT NOT NULL,
    body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
    state_tag TEXT NOT NULL CHECK (state_tag IN ('Pending', 'Running', 'Published', 'Superseded')),
    outcome_unknown INTEGER NOT NULL DEFAULT 0 CHECK (outcome_unknown IN (0, 1)),
    reason TEXT,
    github_comment_id INTEGER,
    github_url TEXT,
    worker_id TEXT,
    fence INTEGER NOT NULL DEFAULT 0,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    review_run_id TEXT REFERENCES review_runs(id),
    desired_outcome TEXT CHECK (desired_outcome IN ('READY', 'PENDING', 'BLOCKED', 'WAITING', 'EXISTING', 'SKIPPED')),
    UNIQUE (task_kind, task_id, task_fence, phase, body_sha256),
    CHECK (
      (task_kind = 'adversarial_review' AND phase IN ('snapshot', 'review', 'terminal', 'queued'))
      OR (task_kind = 'review_fix' AND phase IN ('repair', 'terminal', 'queued'))
      OR (task_kind = 'existing_review' AND phase = 'terminal')
    ),
    CHECK (
      (state_tag = 'Running' AND worker_id IS NOT NULL AND lease_expires_at IS NOT NULL)
      OR (state_tag != 'Running' AND worker_id IS NULL AND lease_expires_at IS NULL)
    ),
    CHECK (
      (state_tag = 'Published' AND github_comment_id IS NOT NULL AND github_url IS NOT NULL)
      OR state_tag != 'Published'
    )
  );
  INSERT INTO review_status_commands_v68 SELECT * FROM review_status_commands;
  DROP TABLE review_status_commands;
  ALTER TABLE review_status_commands_v68 RENAME TO review_status_commands;
  CREATE INDEX review_status_commands_state ON review_status_commands(state_tag, updated_at);
  PRAGMA user_version = 68;
`

export function installSchema(database: DatabaseSync): void {
  database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
  let version = (database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  const existing = database.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `).get() as { count: number }
  if (version === 0) {
    if (existing.count > 0)
      throw new Error('Unsupported database schema version: 0.')
    applyMigration(database, initialMigration)
    version = 1
  }
  if (version === 1) {
    applyMigration(database, reviewJournalMigration)
    version = 2
  }
  if (version === 2) {
    applyForeignKeyMigration(database, publicationJournalMigration)
    version = 4
  }
  if (version === 4) {
    applyMigration(database, pullRequestApprovalMigration)
    version = 5
  }
  if (version === 5) {
    applyMigration(database, workerTaskMigration)
    version = 6
  }
  if (version === 6) {
    applyMigration(database, reviewStatusMigration)
    version = 7
  }
  if (version === 7) {
    applyMigration(database, agentProgressMigration)
    version = 8
  }
  if (version === 8) {
    applyMigration(database, automatedReviewMigration)
    version = 9
  }
  if (version === 9) {
    applyForeignKeyMigration(database, contentEquivalentPublicationMigration)
    version = 10
  }
  if (version === 10) {
    applyMigration(database, taskCancellationMigration)
    version = 11
  }
  if (version === 11) {
    applyMigration(database, reviewRerunMigration)
    version = 12
  }
  if (version === 12) {
    applyForeignKeyMigration(database, reviewFixMigration)
    version = 13
  }
  if (version === 13) {
    applyForeignKeyMigration(database, issueWorkMigration)
    version = 14
  }
  if (version === 14) {
    applyMigration(database, issueTriageCommentMigration)
    version = 15
  }
  if (version === 15) {
    applyMigration(database, agentControlMigration)
    version = 16
  }
  if (version === 16) {
    applyMigration(database, repositoryPauseMigration)
    version = 17
  }
  if (version === 17) {
    applyForeignKeyMigration(database, reviewFixStatusMigration)
    version = 18
  }
  if (version === 18) {
    applyForeignKeyMigration(database, baselineRepairMigration)
    version = 19
  }
  if (version === 19) {
    applyForeignKeyMigration(database, repeatablePublicationMigration)
    version = 20
  }
  if (version === 20) {
    applyForeignKeyMigration(database, agentProviderMigration)
    version = 21
  }
  if (version === 21) {
    applyForeignKeyMigration(database, incidentMigration)
    version = 22
  }
  if (version === 22) {
    applyGitHubStateVocabularyMigration(database)
    version = 23
  }
  if (version === 23) {
    applyForeignKeyMigration(database, reviewRunMigration)
    version = 24
  }
  if (version === 24) {
    applyMigration(database, agentSelectionMigration)
    version = 25
  }
  if (version === 25) {
    applyForeignKeyMigration(database, stackedPullRequestMigration)
    version = 26
  }
  if (version === 26) {
    applyMigration(database, followsConfigurationSelectionMigration)
    version = 27
  }
  if (version === 27) {
    applyMigration(database, selectionModeMigration)
    version = 28
  }
  if (version === 28) {
    applyMigration(database, itemDismissalMigration)
    version = 29
  }
  if (version === 29) {
    applyMigration(database, repositoryWriteQuarantineMigration)
    version = 30
  }
  if (version === 30) {
    applyForeignKeyMigration(database, reviewUsageMigration)
    version = 31
  }
  if (version === 31) {
    applyForeignKeyMigration(database, queuedReviewStatusMigration)
    version = 32
  }
  if (version === 32) {
    applyMigration(database, narrowPublicationPermissionMigration)
    version = 33
  }
  if (version === 33) {
    applyMigration(database, repairDisputeRerunMigration)
    version = 34
  }
  if (version === 34) {
    applyMigration(database, freshProviderSessionMigration)
    version = 35
  }
  if (version === 35) {
    applyMigration(database, pullRequestPurposeMigration)
    version = 36
  }
  if (version === 36) {
    applyMigration(database, automaticAgentSelectionMigration)
    version = 37
  }
  if (version === 37) {
    applyMigration(database, routineMigration)
    version = 38
  }
  if (version === 38) {
    applyForeignKeyMigration(database, polymorphicPublicationMigration)
    version = 39
  }
  if (version === 39) {
    applyMigration(database, candidateIssueMigration)
    version = 40
  }
  if (version === 40) {
    applyForeignKeyMigration(database, reviewConfidenceMigration)
    version = 41
  }
  if (version === 41) {
    applyMigration(database, reviewSettlementMigration)
    version = 42
  }
  if (version === 42) {
    applyMigration(database, routineRunLogMigration)
    version = 43
  }
  if (version === 43) {
    applyMigration(database, routineProgressMigration)
    version = 44
  }
  if (version === 44) {
    applyMigration(database, statsMigration)
    version = 45
  }
  if (version === 45) {
    applyMigration(database, agentFeedbackMigration)
    version = 46
  }
  if (version === 46) {
    applyMigration(database, restartRequestMigration)
    version = 47
  }
  if (version === 47) {
    applyMigration(database, reviewClosureMigration)
    version = 48
  }
  if (version === 48) {
    applyMigration(database, verifiedPullRequestClosureMigration)
    version = 49
  }
  if (version === 49) {
    applyMigration(database, issueTriageCommentContentMigration)
    version = 50
  }
  if (version === 50) {
    applyMigration(database, workflowTelemetryMigration)
    version = 51
  }
  if (version === 51) {
    applyMigration(database, providerCircuitMigration)
    version = 52
  }
  if (version === 52) {
    applyForeignKeyMigration(database, reviewResolutionMigration)
    version = 53
  }
  if (version === 53) {
    applyMigration(database, reviewEvidenceScopeMigration)
    version = 54
  }
  if (version === 54) {
    applyMigration(database, routineAuthorityMigration)
    version = 55
  }
  if (version === 55) {
    applyForeignKeyMigration(database, reviewGateProjectionMigration)
    version = 56
  }
  if (version === 56) {
    applyMigration(database, repositoryScopedReviewStatusIncidentMigration)
    version = 57
  }
  if (version === 57) {
    applyMigration(database, restartOperationMigration)
    version = 58
  }
  if (version === 58) {
    applyMigration(database, writeQuarantineIncidentMigration)
    version = 59
  }
  if (version === 59) {
    // A journal rewound for replay already carries the column, and SQLite has
    // no ADD COLUMN IF NOT EXISTS.
    const columns = (database.prepare('PRAGMA table_info(routine_runs)').all() as unknown as Array<{ name: string }>)
      .map(column => column.name)
    applyMigration(database, columns.includes('recovery_attempts')
      ? 'PRAGMA user_version = 60;'
      : routineRecoveryMigration)
    version = 60
  }
  if (version === 60) {
    applyMigration(database, repairReportMigration)
    version = 61
  }
  if (version === 61) {
    // A journal rewound for replay already carries the column and the tables,
    // and SQLite has no ADD COLUMN IF NOT EXISTS.
    const columns = (database.prepare('PRAGMA table_info(publication_commands)').all() as unknown as Array<{ name: string }>)
      .map(column => column.name)
    applyMigration(database, columns.includes('pull_request_number')
      ? batchMigration
      : `ALTER TABLE publication_commands ADD COLUMN pull_request_number INTEGER;\n${batchMigration}`)
    version = 62
  }
  if (version === 62) {
    // A journal rewound for replay already carries the column, and SQLite has
    // no ADD COLUMN IF NOT EXISTS.
    const columns = (database.prepare('PRAGMA table_info(candidates)').all() as unknown as Array<{ name: string }>)
      .map(column => column.name)
    applyMigration(database, columns.includes('title')
      ? 'PRAGMA user_version = 63;'
      : candidateTitleMigration)
    version = 63
  }
  if (version === 63) {
    applyMigration(database, reviewRunSupersedesIndexMigration)
    version = 64
  }
  if (version === 64) {
    // A journal rewound for replay already carries the column, and SQLite has
    // no ADD COLUMN IF NOT EXISTS.
    const columns = (database.prepare('PRAGMA table_info(publication_commands)').all() as unknown as Array<{ name: string }>)
      .map(column => column.name)
    applyMigration(database, columns.includes('diagram_json')
      ? 'PRAGMA user_version = 65;'
      : publicationDiagramMigration)
    version = 65
  }
  if (version === 65) {
    applyMigration(database, forkWorkflowPublicationMigration)
    version = 66
  }
  if (version === 66) {
    applyMigration(database, combinedIssuePublicationMigration)
    version = 67
  }
  if (version === 67) {
    applyMigration(database, existingReviewLabelMigration)
    version = 68
  }
  if (version === 68) {
    // Old Revisions could move across target branches. They cannot prove a Review target.
    // Replayed journals may already contain the column. Legacy values stay unknown.
    const columns = (database.prepare('PRAGMA table_info(review_runs)').all() as unknown as Array<{ name: string }>)
      .map(column => column.name)
    applyMigration(database, columns.includes('base_ref')
      ? 'PRAGMA user_version = 69;'
      : 'ALTER TABLE review_runs ADD COLUMN base_ref TEXT; PRAGMA user_version = 69;')
    version = 69
  }
  if (version === 69) {
    const columns = (database.prepare('PRAGMA table_info(review_gate_projections)').all() as unknown as Array<{ name: string }>).map(column => column.name)
    // Repository refresh now owns these failures. The retired Service sweep cannot resolve its old Incidents.
    applyMigration(database, `
      ${columns.includes('command_id')
        ? ''
        : 'ALTER TABLE review_gate_projections ADD COLUMN command_id TEXT REFERENCES review_status_commands(id);'}
      UPDATE incidents SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE resolved_at IS NULL AND scope_tag = 'Service' AND operation = 'review_gate_refresh';
      PRAGMA user_version = 70;
    `)
    version = 70
  }
  if (version === 70) {
    applyMigration(database, issueApprovalMigration)
    version = 71
  }
  if (version === 71) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS review_cancel_requests (
        id TEXT PRIMARY KEY,
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL
      );
      PRAGMA user_version = 72;
    `)
    version = 72
  }
  if (version === 72) {
    applyMigration(database, agentSlotsMigration)
    version = 73
  }
  if (version === 73) {
    // A rewind replays this against a journal that already carries the column,
    // and SQLite has no ADD COLUMN IF NOT EXISTS, so ask before adding.
    const present = database.prepare(`SELECT 1 AS found FROM pragma_table_info('review_runs') WHERE name = 'merge_risk'`).get() !== undefined
    const addColumn = present
      ? ''
      : `ALTER TABLE review_runs ADD COLUMN merge_risk TEXT NULL
        CHECK (merge_risk IS NULL OR json_valid(merge_risk));`
    applyMigration(database, `
      ${addColumn}
      PRAGMA user_version = 74;
    `)
    version = 74
  }
  if (version === 74) {
    // Pull request triage moved from the claimed Review Task to observation
    // time, so its rows no longer reference one. A rewind replays this against
    // a journal already carrying the new shape.
    const taskKeyed = database.prepare(`SELECT 1 AS found FROM pragma_table_info('pull_request_triage_runs') WHERE name = 'task_id' AND pk = 1`).get() !== undefined
    applyMigration(database, taskKeyed
      ? `
      CREATE TABLE pull_request_triage_runs_v75 (
        task_id TEXT REFERENCES worker_tasks(id),
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        revision_id TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        outcome_tag TEXT NOT NULL CHECK (outcome_tag IN ('ReviewRequired', 'ReviewSkipped', 'ReviewRequiredAfterFailure')),
        reason TEXT NOT NULL CHECK (reason != ''),
        content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
        UNIQUE (subject_id, revision_id),
        FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id),
        CHECK (completed_at >= started_at)
      );
      INSERT INTO pull_request_triage_runs_v75 SELECT * FROM pull_request_triage_runs;
      DROP TABLE pull_request_triage_runs;
      ALTER TABLE pull_request_triage_runs_v75 RENAME TO pull_request_triage_runs;
      CREATE INDEX IF NOT EXISTS pull_request_triage_runs_completed ON pull_request_triage_runs(completed_at);
      PRAGMA user_version = 75;
    `
      : 'PRAGMA user_version = 75;')
    version = 75
  }
  if (version >= 75) {
    // Stacked sibling branches ship their own v75+ migrations, so the
    // journal's version number cannot name which schema it carries. This
    // step is content-addressed: it adds exactly what is missing, whatever
    // route the journal took here, and never lowers the recorded version.
    const target = Math.max(version, 79)
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS conflict_dispatch_windows (
        subject_id INTEGER PRIMARY KEY REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        base_ref TEXT,
        first_movement_at TEXT NOT NULL,
        dispatch_at TEXT NOT NULL
      );
      PRAGMA user_version = ${target};
    `)
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS revision_files (
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        revision_id TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        files_json TEXT NOT NULL CHECK (json_valid(files_json)),
        fetched_at TEXT NOT NULL,
        UNIQUE (subject_id, revision_id),
        FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
      );
      PRAGMA user_version = ${target};
    `)
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS issue_triage_runs (
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        revision_id TEXT NOT NULL,
        route_tag TEXT NOT NULL CHECK (route_tag IN ('NEEDS_INFO', 'WAIT_TO_IMPLEMENT', 'AGENT_TRIAGE')),
        confidence REAL NOT NULL,
        difficulty INTEGER NOT NULL,
        impact INTEGER NOT NULL,
        has_reproduction INTEGER NOT NULL,
        state_title TEXT NOT NULL,
        state_body TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (reason != ''),
        decided_at TEXT NOT NULL,
        UNIQUE (subject_id, revision_id),
        FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
      );
      PRAGMA user_version = ${target};
    `)
    // A journal from this branch's own earlier ladder carries the table
    // without the AGENT_TRIAGE route, so it still needs the rebuild.
    const triageShape = database.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'issue_triage_runs'`).get() as { sql: string } | undefined
    if (triageShape !== undefined && !triageShape.sql.includes('AGENT_TRIAGE')) {
      applyMigration(database, `
        CREATE TABLE issue_triage_runs_${target} (
          subject_id INTEGER NOT NULL REFERENCES subjects(id),
          revision_id TEXT NOT NULL,
          route_tag TEXT NOT NULL CHECK (route_tag IN ('NEEDS_INFO', 'WAIT_TO_IMPLEMENT', 'AGENT_TRIAGE')),
          confidence REAL NOT NULL,
          difficulty INTEGER NOT NULL,
          impact INTEGER NOT NULL,
          has_reproduction INTEGER NOT NULL,
          state_title TEXT NOT NULL,
          state_body TEXT NOT NULL,
          reason TEXT NOT NULL CHECK (reason != ''),
          decided_at TEXT NOT NULL,
          UNIQUE (subject_id, revision_id),
          FOREIGN KEY (revision_id, subject_id) REFERENCES revisions(id, subject_id)
        );
        INSERT INTO issue_triage_runs_${target} SELECT * FROM issue_triage_runs;
        DROP TABLE issue_triage_runs;
        ALTER TABLE issue_triage_runs_${target} RENAME TO issue_triage_runs;
        PRAGMA user_version = ${target};
      `)
    }
    const settledColumn = database.prepare(`SELECT 1 AS found FROM pragma_table_info('pull_request_triage_runs') WHERE name = 'settled_at'`).get() !== undefined
    applyMigration(database, settledColumn
      ? `PRAGMA user_version = ${target};`
      : `ALTER TABLE pull_request_triage_runs ADD COLUMN settled_at TEXT; PRAGMA user_version = ${target};`)
    version = target
  }
  if (version === 79) {
    const target = 80
    // A rewind replays this against a journal that already carries the column,
    // and SQLite has no ADD COLUMN IF NOT EXISTS, so ask before adding.
    const present = database.prepare(`SELECT 1 AS found FROM pragma_table_info('review_runs') WHERE name = 'reasoning_effort'`).get() !== undefined
    applyMigration(database, present
      ? `PRAGMA user_version = ${target};`
      : `ALTER TABLE review_runs ADD COLUMN reasoning_effort TEXT NULL;
        PRAGMA user_version = ${target};`)
    version = target
  }
  if (version === 80) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS review_stops (
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        stopped_at TEXT NOT NULL,
        PRIMARY KEY (subject_id, head_sha)
      );
      PRAGMA user_version = 81;
    `)
    version = 81
  }
  if (version === 81) {
    applyMigration(database, `${loggedFindingSchema} PRAGMA user_version = 82;`)
    version = 82
  }
  if (version === 82) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS review_approval_label_intents (
        subject_id INTEGER PRIMARY KEY REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        base_ref TEXT NOT NULL
      );
      PRAGMA user_version = 83;
    `)
    version = 83
  }
  if (version === 83) {
    // Review refresh checks cancellation and Repair history for each subject.
    // These lookups must not scan every historical Task for each Review.
    applyMigration(database, `
      CREATE INDEX IF NOT EXISTS worker_tasks_subject_kind ON worker_tasks(subject_id, kind);
      CREATE INDEX IF NOT EXISTS tasks_subject_kind ON tasks(subject_id, kind);
      PRAGMA user_version = 84;
    `)
    version = 84
  }
  if (version === 84) {
    applyMigration(database, `
      CREATE INDEX IF NOT EXISTS review_status_commands_revision_state ON review_status_commands(revision_id, state_tag);
      PRAGMA user_version = 85;
    `)
    version = 85
  }
  if (version === 85) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS pull_request_change_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
        instruction TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL
      );
      PRAGMA user_version = 86;
    `)
    version = 86
  }
  if (version === 86) {
    const columns = database.prepare('PRAGMA table_info(routine_report_commands)').all() as Array<{ name: string }>
    applyMigration(database, `${columns.some(column => column.name === 'verdict_json')
      ? ''
      : 'ALTER TABLE routine_report_commands ADD COLUMN verdict_json TEXT CHECK (verdict_json IS NULL OR json_valid(verdict_json));'}
      UPDATE routine_report_commands SET verdict_json = CASE
        WHEN body LIKE '%# [BLOCKED] Daily check-in:%' THEN '{"severity":"AMBER","coverage":"incomplete"}'
        WHEN body LIKE '%# [ACTION NEEDED] Daily check-in:%' THEN '{"severity":"AMBER","coverage":"complete"}'
        WHEN body LIKE '%# [CLEAR] Daily check-in:%' THEN '{"severity":"GREEN","coverage":"complete"}'
        ELSE NULL END WHERE verdict_json IS NULL AND routine_name = 'daily-checkin';
      PRAGMA user_version = 87;`)
    version = 87
  }
  if (version === 87) {
    const columns = database.prepare('PRAGMA table_info(routine_runs)').all() as Array<{ name: string }>
    applyMigration(database, `
      ${columns.some(column => column.name === 'agent_selection_json')
        ? ''
        : 'ALTER TABLE routine_runs ADD COLUMN agent_selection_json TEXT CHECK (agent_selection_json IS NULL OR json_valid(agent_selection_json));'}
      ALTER TABLE workflow_events RENAME TO workflow_events_v88;
      CREATE TABLE workflow_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stream TEXT NOT NULL CHECK (stream IN (
          'task', 'worker_task', 'publication', 'review_run', 'review_gate',
          'review_resolution', 'review_status', 'issue_triage_status', 'routine_run',
          'candidate_issue', 'routine_report', 'provider_circuit', 'incident'
        )),
        event TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        repository TEXT,
        item_number INTEGER,
        revision_id TEXT,
        task_id TEXT,
        from_state TEXT,
        to_state TEXT NOT NULL,
        reason TEXT,
        attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
        fence INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
        duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
        usage TEXT CHECK (usage IS NULL OR json_valid(usage)),
        occurred_at TEXT NOT NULL
      );
      INSERT INTO workflow_events SELECT * FROM workflow_events_v88;
      DROP TABLE workflow_events_v88;
      CREATE INDEX workflow_events_stream_time
        ON workflow_events(stream, occurred_at DESC, id DESC);
      CREATE INDEX workflow_events_entity
        ON workflow_events(stream, entity_id, occurred_at, id);
      CREATE TABLE IF NOT EXISTS incident_resolutions (
        incident_id TEXT NOT NULL REFERENCES incidents(id),
        last_seen_at TEXT NOT NULL,
        evidence_digest TEXT NOT NULL,
        resolved_at TEXT NOT NULL,
        PRIMARY KEY (incident_id, last_seen_at)
      );
      PRAGMA user_version = 88;
    `)
    version = 88
  }
  if (version === 88) {
    const columns = database.prepare('PRAGMA table_info(routine_runs)').all() as Array<{ name: string }>
    applyMigration(database, `${columns.some(column => column.name === 'agent_selection_json')
      ? ''
      : 'ALTER TABLE routine_runs ADD COLUMN agent_selection_json TEXT CHECK (agent_selection_json IS NULL OR json_valid(agent_selection_json));'}
      PRAGMA user_version = 89;`)
    version = 89
  }
  if (version === 89) {
    const schema = database.prepare('SELECT sql FROM sqlite_master WHERE name = \'provider_circuits\'').get() as { sql: string }
    if (!schema.sql.includes('\'usage_limit\'')) {
      const expanded = schema.sql.replace(/^CREATE TABLE[^(]+/, 'CREATE TABLE provider_circuits_v90 ').replace('\'unknown\'', '\'unknown\', \'usage_limit\'')
      applyForeignKeyMigration(database, `${expanded};
        INSERT INTO provider_circuits_v90 SELECT * FROM provider_circuits;
        DROP TABLE provider_circuits;
        ALTER TABLE provider_circuits_v90 RENAME TO provider_circuits;
        CREATE INDEX provider_circuits_availability ON provider_circuits(provider, credential, state_tag, retry_at);
        PRAGMA user_version = 90;`)
    }
    else {
      applyMigration(database, 'PRAGMA user_version = 90;')
    }
    version = 90
  }
  if (version === 90) {
    const columns = database.prepare('PRAGMA table_info(restart_requests)').all() as Array<{ name: string }>
    applyMigration(database, `${columns.some(column => column.name === 'preparation_tag')
      ? ''
      : 'ALTER TABLE restart_requests ADD COLUMN preparation_tag TEXT NOT NULL DEFAULT \'Ready\' CHECK (preparation_tag IN (\'Pending\', \'Ready\'));'}
      PRAGMA user_version = 91;`)
    version = 91
  }
  if (version === 91) {
    applyMigration(database, `${findingThreadSyncSchema} PRAGMA user_version = 92;`)
    version = 92
  }
  if (version === 92) {
    // A scheduled Update records its own source. SQLite cannot widen a CHECK in
    // place, so the table is rebuilt from its stored definition.
    const schema = database.prepare('SELECT sql FROM sqlite_master WHERE name = \'restart_requests\'').get() as { sql: string }
    const expanded = schema.sql
      .replace(/^CREATE TABLE[^(]+/, 'CREATE TABLE restart_requests_v93 ')
      .replace('\'tray\', \'helper\')', '\'tray\', \'helper\', \'schedule\')')
    if (!expanded.includes('\'schedule\''))
      throw new Error('The restart_requests source constraint could not be widened.')
    applyForeignKeyMigration(database, `${expanded};
      INSERT INTO restart_requests_v93 SELECT * FROM restart_requests;
      DROP TABLE restart_requests;
      ALTER TABLE restart_requests_v93 RENAME TO restart_requests;
      CREATE UNIQUE INDEX restart_requests_active ON restart_requests ((1)) WHERE state_tag IN ('Requested', 'Restarting');
      PRAGMA user_version = 93;`)
    version = 93
  }
  if (version === 93) {
    const columns = database.prepare('PRAGMA table_info(review_status_commands)').all() as Array<{ name: string }>
    applyMigration(database, `${columns.some(column => column.name === 'retry_at')
      ? ''
      : 'ALTER TABLE review_status_commands ADD COLUMN retry_at TEXT;'}
      PRAGMA user_version = 94;`)
    version = 94
  }
  if (version === 94) {
    applyMigration(database, `${agentTurnSchema} PRAGMA user_version = 95;`)
    version = 95
  }
  if (version === 95) {
    // The live Discussion route stores its decision like the other routes.
    // SQLite cannot widen a CHECK in place, so the table is rebuilt from its
    // stored definition.
    const schema = database.prepare('SELECT sql FROM sqlite_master WHERE name = \'issue_triage_runs\'').get() as { sql: string }
    const expanded = schema.sql
      .replace(/^CREATE TABLE[^(]+/, 'CREATE TABLE issue_triage_runs_v96 ')
      .replace('\'WAIT_TO_IMPLEMENT\', \'AGENT_TRIAGE\')', '\'WAIT_TO_IMPLEMENT\', \'DISCUSSION\', \'AGENT_TRIAGE\')')
    if (!expanded.includes('\'DISCUSSION\''))
      throw new Error('The issue_triage_runs route constraint could not be widened.')
    applyForeignKeyMigration(database, `${expanded};
      INSERT INTO issue_triage_runs_v96 SELECT * FROM issue_triage_runs;
      DROP TABLE issue_triage_runs;
      ALTER TABLE issue_triage_runs_v96 RENAME TO issue_triage_runs;
      PRAGMA user_version = 96;`)
    version = 96
  }
  if (version === 96) {
    // A Routine may run only when the site changed. NULL runs every due instant.
    const columns = database.prepare('PRAGMA table_info(routines)').all() as Array<{ name: string }>
    applyMigration(database, `${columns.some(column => column.name === 'run_when')
      ? ''
      : 'ALTER TABLE routines ADD COLUMN run_when TEXT CHECK (run_when IS NULL OR run_when = \'changed\');'}
      PRAGMA user_version = 97;`)
    version = 97
  }
  if (version === 97) {
    // A Task ends with its default branch commit. This row outlives it, so
    // the next red commit does not spend an Agent turn on the same blocker.
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS baseline_repair_blockers (
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        failure TEXT NOT NULL CHECK (json_valid(failure)),
        task_id TEXT NOT NULL REFERENCES tasks(id),
        base_sha TEXT NOT NULL,
        reason TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        PRIMARY KEY (subject_id, head_sha, failure)
      );
      PRAGMA user_version = 98;`)
    version = 98
  }
  if (version === 98) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS conflict_retry_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id),
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL
      );
      PRAGMA user_version = 99;`)
    version = 99
  }
  if (version === 99) {
    applyMigration(database, `${implicitSignalSchema} PRAGMA user_version = 100;`)
    version = 100
  }
  if (version === 100) {
    applyMigration(database, checkRunRerunMigration)
    version = 101
  }
  if (version === 101) {
    const requestColumns = (database.prepare('PRAGMA table_info(logged_finding_requests)').all() as Array<{ name: string }>).map(column => column.name)
    const syncColumns = (database.prepare('PRAGMA table_info(finding_thread_syncs)').all() as Array<{ name: string }>).map(column => column.name)
    applyMigration(database, `
      ${requestColumns.includes('on_head')
        ? ''
        : 'ALTER TABLE logged_finding_requests ADD COLUMN on_head INTEGER NOT NULL DEFAULT 0 CHECK (on_head IN (0, 1));'}
      ${requestColumns.includes('dismissed')
        ? ''
        : 'ALTER TABLE logged_finding_requests ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1));'}
      ALTER TABLE logged_finding_requests RENAME TO logged_finding_requests_v82;
      CREATE TABLE logged_finding_requests (
        id TEXT PRIMARY KEY,
        subject_id INTEGER NOT NULL REFERENCES subjects(id),
        head_sha TEXT NOT NULL,
        base_ref TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        finding_json TEXT NOT NULL CHECK (json_valid(finding_json)),
        requested_by TEXT NOT NULL,
        requested_at TEXT NOT NULL,
        task_id TEXT UNIQUE REFERENCES tasks(id),
        on_head INTEGER NOT NULL DEFAULT 0 CHECK (on_head IN (0, 1)),
        dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
        UNIQUE (subject_id, head_sha, base_ref, fingerprint)
      );
      INSERT INTO logged_finding_requests
        (id, subject_id, head_sha, base_ref, fingerprint, finding_json, requested_by, requested_at, task_id, on_head, dismissed)
      SELECT id, subject_id, head_sha, base_ref, fingerprint, finding_json, requested_by, requested_at, task_id, on_head, dismissed
      FROM logged_finding_requests_v82;
      DROP TABLE logged_finding_requests_v82;
      ${syncColumns.includes('inline_findings')
        ? ''
        : 'ALTER TABLE finding_thread_syncs ADD COLUMN inline_findings TEXT NOT NULL DEFAULT \'[]\' CHECK (json_valid(inline_findings));'}
      UPDATE finding_thread_syncs SET state_tag = 'Pending'
      WHERE state_tag = 'Written' AND review_run_id IN (
        SELECT review_runs.id FROM review_runs JOIN subjects ON subjects.id = review_runs.subject_id
        JOIN revisions ON revisions.id = subjects.current_revision_id
        WHERE review_runs.head_sha = json_extract(revisions.payload, '$.headSha')
          AND json_extract(revisions.payload, '$.state') = 'open'
          AND EXISTS (SELECT 1 FROM json_each(review_runs.findings) WHERE json_extract(value, '$._tag') = 'Logged')
      );
      PRAGMA user_version = 102;`)
    version = 102
  }
  if (version < 103) {
    applyMigration(database, `ALTER TABLE logged_finding_requests ADD COLUMN inline_comment_id INTEGER;
      UPDATE logged_finding_requests SET inline_comment_id = (
        SELECT json_extract(receipt.value, '$.commentId') FROM finding_thread_syncs AS sync
        JOIN review_runs ON review_runs.id = sync.review_run_id, json_each(sync.inline_findings) AS receipt
        WHERE review_runs.subject_id = logged_finding_requests.subject_id
          AND review_runs.head_sha = logged_finding_requests.head_sha AND review_runs.base_ref = logged_finding_requests.base_ref
          AND json_extract(receipt.value, '$.fingerprint') = logged_finding_requests.fingerprint
        ORDER BY review_runs.completed_at DESC LIMIT 1
      ) WHERE on_head = 1;
      PRAGMA user_version = 103;`)
    version = 103
  }
  if (version === 103) {
    applyMigration(database, `CREATE TABLE IF NOT EXISTS logged_finding_control_receipts (
      review_run_id TEXT NOT NULL REFERENCES review_runs(id),
      comment_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (review_run_id, comment_id, body)
    );
    PRAGMA user_version = 104;`)
    version = 104
  }
  if (version === 104) {
    applyMigration(database, `${timelineSchema} PRAGMA user_version = 105;`)
    version = 105
  }
  if (version === 105) {
    applyMigration(database, `${deliverySchema} PRAGMA user_version = 106;`)
    version = 106
  }
  if (version === 106) {
    const syncColumns = database.prepare('PRAGMA table_info(finding_thread_syncs)').all()
    const addRepairStatus = syncColumns.some(column => column.name === 'repair_status')
      ? ''
      : `ALTER TABLE finding_thread_syncs ADD COLUMN repair_status TEXT NOT NULL DEFAULT 'Idle'
        CHECK (repair_status IN ('Idle', 'Active', 'Stopped'));`
    applyMigration(database, `${addRepairStatus} PRAGMA user_version = 107;`)
    version = 107
  }
  if (version === 107) {
    // A report staged before this column keeps a null entry and publishes its archive body.
    const reportColumns = database.prepare('PRAGMA table_info(routine_report_commands)').all() as Array<{ name: string }>
    const addEntry = reportColumns.some(column => column.name === 'entry_json')
      ? ''
      : 'ALTER TABLE routine_report_commands ADD COLUMN entry_json TEXT CHECK (entry_json IS NULL OR json_valid(entry_json));'
    applyMigration(database, `${addEntry} PRAGMA user_version = 108;`)
    version = 108
  }
  if (version === 108) {
    applyMigration(database, `CREATE TABLE IF NOT EXISTS private_details (
      kind TEXT NOT NULL CHECK (kind IN ('Path', 'Link')),
      entry TEXT NOT NULL,
      PRIMARY KEY (kind, entry)
    ); PRAGMA user_version = 109;`)
    version = 109
  }
  if (version === 109) {
    const target = 110
    // A rewind replays this against a journal that already carries the
    // columns, and SQLite has no ADD COLUMN IF NOT EXISTS, so ask before adding.
    const columns = database.prepare('PRAGMA table_info(review_runs)').all() as Array<{ name: string }>
    const addChecked = columns.some(column => column.name === 'checked')
      ? ''
      : 'ALTER TABLE review_runs ADD COLUMN checked TEXT NULL;'
    const addNotChecked = columns.some(column => column.name === 'not_checked')
      ? ''
      : 'ALTER TABLE review_runs ADD COLUMN not_checked TEXT NULL;'
    applyMigration(database, `${addChecked} ${addNotChecked} PRAGMA user_version = ${target};`)
    version = target
  }
  if (version === 110) {
    // The table is created only if missing, so a rewind or a renumbered replay is safe.
    // A thread posted before Finding scope offers a Repair control its finding no
    // longer routes to, so each open head with a follow-up syncs its threads once.
    applyMigration(database, `${followUpIssueSchema}
      UPDATE finding_thread_syncs SET state_tag = 'Pending'
      WHERE state_tag = 'Written' AND review_run_id IN (
        SELECT review_runs.id FROM review_runs JOIN subjects ON subjects.id = review_runs.subject_id
        JOIN revisions ON revisions.id = subjects.current_revision_id
        WHERE review_runs.head_sha = json_extract(revisions.payload, '$.headSha')
          AND json_extract(revisions.payload, '$.state') = 'open'
          AND EXISTS (SELECT 1 FROM json_each(review_runs.findings) WHERE json_extract(value, '$._tag') = 'Logged')
      );
      PRAGMA user_version = 111;`)
    version = 111
  }
  if (version === 111) {
    // A revert is a fifth Implicit signal kind, and it names the reverting pull
    // request. SQLite cannot widen a CHECK in place, so the table is rebuilt. A
    // fresh journal already created it in the new shape at version 100.
    const columns = (database.prepare('PRAGMA table_info(implicit_signals)').all() as Array<{ name: string }>).map(column => column.name)
    if (columns.includes('reverted_by')) {
      applyMigration(database, 'PRAGMA user_version = 112;')
    }
    else {
      applyForeignKeyMigration(database, `${implicitSignalTable('implicit_signals_v112')}
        INSERT INTO implicit_signals_v112 (id, subject_id, kind, head_sha, fingerprint, review_run_id, opened_by, occurred_at, recorded_at)
          SELECT id, subject_id, kind, head_sha, fingerprint, review_run_id, opened_by, occurred_at, recorded_at FROM implicit_signals;
        DROP TABLE implicit_signals;
        ALTER TABLE implicit_signals_v112 RENAME TO implicit_signals;
        ${implicitSignalIndexes}
        PRAGMA user_version = 112;`)
    }
    version = 112
  }
  if (version === 112) {
    applyMigration(database, `${reservationObservationSchema} PRAGMA user_version = 113;`)
    version = 113
  }
  if (version === 113) {
    applyMigration(database, `${repositoryHandoffSchema} PRAGMA user_version = 114;`)
    version = 114
  }
  if (version === 114) {
    const statements = [
      'worker_sessions',
      'subject_worker_sessions',
      'review_runs',
      'agent_selection',
      'provider_circuits',
      'agent_turns',
    ].flatMap((table) => {
      const schema = database.prepare('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = ?').get(table) as { sql: string } | undefined
      if (schema === undefined || schema.sql.includes('\'agy\''))
        return []
      const widened = schema.sql
        .replace(/^CREATE TABLE[^(]+/, `CREATE TABLE ${table}_v115 `)
        .replace('\'codex\', \'opencode\'', '\'codex\', \'opencode\', \'agy\'')
      if (!widened.includes('\'agy\''))
        throw new Error(`The ${table} provider constraint could not be widened.`)
      const indexes = (database.prepare('SELECT sql FROM sqlite_master WHERE type = \'index\' AND tbl_name = ? AND sql IS NOT NULL').all(table) as Array<{ sql: string }>).map(row => `${row.sql};`).join('\n')
      return [`
        ${widened};
        INSERT INTO ${table}_v115 SELECT * FROM ${table};
        DROP TABLE ${table};
        ALTER TABLE ${table}_v115 RENAME TO ${table};
        ${indexes}
      `]
    })
    applyForeignKeyMigration(database, `${statements.join('\n')}\nPRAGMA user_version = 115;`)
    version = 115
  }
  if (version === 115) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS trusted_contributors (
        login TEXT PRIMARY KEY COLLATE NOCASE,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        updated_at TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version = 116;
    `)
    version = 116
  }
  if (version === 116) {
    const columns = database.prepare('PRAGMA table_info(review_runs)').all() as Array<{ name: string }>
    const addDirection = columns.some(column => column.name === 'direction_json')
      ? ''
      : 'ALTER TABLE review_runs ADD COLUMN direction_json TEXT NULL;'
    const addDirectionMode = columns.some(column => column.name === 'direction_mode')
      ? ''
      : 'ALTER TABLE review_runs ADD COLUMN direction_mode TEXT NULL;'
    const addPlan = columns.some(column => column.name === 'plan_json')
      ? ''
      : 'ALTER TABLE review_runs ADD COLUMN plan_json TEXT NULL;'
    const feedbackSchema = database.prepare('SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = \'agent_feedback\'').get() as { sql: string } | undefined
    const widenFeedback = feedbackSchema !== undefined && !feedbackSchema.sql.includes('\'WrongDirection\'')
      ? `
        CREATE TABLE agent_feedback_v117 (
          review_run_id TEXT PRIMARY KEY REFERENCES review_runs(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('Useful', 'Noisy', 'Wrong', 'WrongDirection')),
          reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK (kind = 'Useful' OR (reason IS NOT NULL AND trim(reason) != ''))
        );
        INSERT INTO agent_feedback_v117 SELECT * FROM agent_feedback;
        DROP TABLE agent_feedback;
        ALTER TABLE agent_feedback_v117 RENAME TO agent_feedback;
        CREATE INDEX agent_feedback_updated ON agent_feedback(updated_at DESC);
      `
      : ''
    applyForeignKeyMigration(database, `
      ${addDirection}
      ${addDirectionMode}
      ${addPlan}
      ${widenFeedback}
      PRAGMA user_version = 117;
    `)
    version = 117
  }
  if (version === 117) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS conflict_approval_labels (
        subject_id INTEGER PRIMARY KEY REFERENCES subjects(id),
        revision_id TEXT REFERENCES revisions(id)
      );
      -- Old payloads omit labels. Require an absent observation before binding existing pull requests.
      INSERT OR IGNORE INTO conflict_approval_labels (subject_id, revision_id)
        SELECT subjects.id, NULL FROM subjects
        WHERE subjects.kind = 'pull_request' AND subjects.current_revision_id IS NOT NULL;
      PRAGMA user_version = 118;
    `)
    version = 118
  }
  if (version === 118) {
    applyMigration(database, `
      CREATE TABLE IF NOT EXISTS pulld_scores (
        revision_id TEXT PRIMARY KEY REFERENCES revisions(id) ON DELETE CASCADE,
        score TEXT NOT NULL
      );
      PRAGMA user_version = 119;
    `)
    version = 119
  }
  if (version === 119)
    return
  throw new Error(`Unsupported database schema version: ${version}.`)
}
