import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { collectAgentRetroEvidence } from '../src/agent-retro.ts'
import { openJournalStore } from '../src/store.ts'
import { repositoryMapping } from './fixtures.ts'

let directory = ''
afterEach(() => {
  if (directory !== '') {
    rmSync(directory, { recursive: true, force: true })
    directory = ''
  }
})

const now = new Date('2026-11-17T00:00:00.000Z')
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString()
const daysAgo = (days: number) => hoursAgo(days * 24)
const digest64 = 'a'.repeat(64)

function seedDatabase(seed: (database: DatabaseSync) => void) {
  directory = mkdtempSync(join(tmpdir(), 'harlan-agent-retro-metrics-'))
  const path = join(directory, 'state.sqlite')
  const store = openJournalStore(path)
  store.syncRepositories([
    repositoryMapping({ github: 'harlan-zw/nuxtseo.com' }),
    repositoryMapping({ github: 'harlan-zw/harlan-agent-kit' }),
  ], daysAgo(45))
  store.close()

  const database = new DatabaseSync(path)
  database.exec('BEGIN')
  seed(database)
  database.exec('COMMIT')
  database.close()
  return openJournalStore(path)
}

function insertPullRequest(
  database: DatabaseSync,
  input: {
    repository: string
    number: number
    createdAt: string
    mergedAt: string | null
    autoMerge?: boolean
  },
): { subjectId: number, revisionId: string } {
  const repository = database.prepare('SELECT id FROM repositories WHERE github = ?').get(input.repository) as { id: number }
  const revisionId = `rev-${input.repository}-${input.number}`
  const subject = database.prepare(`
    INSERT INTO subjects (repository_id, github_number, kind, current_revision_id)
    VALUES (?, ?, 'pull_request', ?)
    RETURNING id
  `).get(repository.id, input.number, revisionId) as { id: number }
  database.prepare(`
    INSERT INTO revisions (id, subject_id, observed_at, source, payload)
    VALUES (?, ?, ?, 'poll', ?)
  `).run(
    revisionId,
    subject.id,
    input.mergedAt ?? input.createdAt,
    JSON.stringify({
      kind: 'pull_request',
      repository: input.repository,
      number: input.number,
      state: 'closed',
      title: `PR #${input.number}`,
      author: 'harlan-zw',
      url: `https://github.com/${input.repository}/pull/${input.number}`,
      createdAt: input.createdAt,
      updatedAt: input.mergedAt ?? input.createdAt,
      approvalLabels: [],
      autoMerge: input.autoMerge ?? false,
      mergedAt: input.mergedAt,
      draft: false,
      baseSha: '1'.repeat(40),
      baseRef: 'main',
      headSha: '2'.repeat(40),
      headRepository: input.repository,
      headRef: `feat/${input.number}`,
      mergeState: 'clean',
      purpose: { _tag: 'Other' },
    }),
  )
  return { subjectId: subject.id, revisionId }
}

function insertReviewRun(
  database: DatabaseSync,
  input: {
    id: string
    subjectId: number
    revisionId: string
    startedAt: string
    completedAt: string
    supersedesReviewRunId?: string | null
  },
): void {
  database.prepare(`
    INSERT INTO review_runs (
      id, subject_id, revision_id, kind, provider, session_id, model, agent_version,
      skill_digest, head_sha, started_at, completed_at, gates, outcome_tag,
      confidence, findings, content_digest, supersedes_review_run_id
    ) VALUES (?, ?, ?, 'adversarial_review', 'codex', 'ses-1', 'gpt-5', '1.0', ?, ?, ?, ?, '{}', 'Ready', 95, '[]', ?, ?)
  `).run(
    input.id,
    input.subjectId,
    input.revisionId,
    digest64,
    '2'.repeat(40),
    input.startedAt,
    input.completedAt,
    digest64,
    input.supersedesReviewRunId ?? null,
  )
}

describe('collectAgentRetroEvidence empirical review metrics', () => {
  it('computes 7d and 30d outcome health, circuit breaker, auto-merge hold blockers, and DX funnel from SQLite', () => {
    const store = seedDatabase((database) => {
      // PR #1: merged 2 days ago (in 7d & 30d), auto-merged, 2 actual review rounds + 1 superseded gate refresh.
      const pr1 = insertPullRequest(database, {
        repository: 'harlan-zw/nuxtseo.com',
        number: 1,
        createdAt: hoursAgo(54),
        mergedAt: hoursAgo(48), // 6h open-to-merge
        autoMerge: true,
      })
      insertReviewRun(database, {
        id: 'rr-1a',
        subjectId: pr1.subjectId,
        revisionId: pr1.revisionId,
        startedAt: hoursAgo(52), // 4h first-review-to-merge
        completedAt: hoursAgo(51),
      })
      insertReviewRun(database, {
        id: 'rr-1a-settled',
        subjectId: pr1.subjectId,
        revisionId: pr1.revisionId,
        startedAt: hoursAgo(52),
        completedAt: hoursAgo(50),
        supersedesReviewRunId: 'rr-1a',
      })
      insertReviewRun(database, {
        id: 'rr-1b',
        subjectId: pr1.subjectId,
        revisionId: pr1.revisionId,
        startedAt: hoursAgo(49),
        completedAt: hoursAgo(48.5),
      })

      // PR #2: merged 3 days ago (in 7d & 30d), 1 review round.
      const pr2 = insertPullRequest(database, {
        repository: 'harlan-zw/harlan-agent-kit',
        number: 2,
        createdAt: hoursAgo(74),
        mergedAt: hoursAgo(72), // 2h open-to-merge
      })
      insertReviewRun(database, {
        id: 'rr-2a',
        subjectId: pr2.subjectId,
        revisionId: pr2.revisionId,
        startedAt: hoursAgo(73), // 1h first-review-to-merge
        completedAt: hoursAgo(72.5),
      })

      // PR #3: merged 15 days ago (only in 30d), 4 review rounds.
      const pr3 = insertPullRequest(database, {
        repository: 'harlan-zw/harlan-agent-kit',
        number: 3,
        createdAt: hoursAgo(15 * 24 + 10),
        mergedAt: daysAgo(15), // 10h open-to-merge
      })
      for (let round = 0; round < 4; round += 1) {
        insertReviewRun(database, {
          id: `rr-3-${round}`,
          subjectId: pr3.subjectId,
          revisionId: pr3.revisionId,
          startedAt: hoursAgo(15 * 24 + 8 - round),
          completedAt: hoursAgo(15 * 24 + 7.5 - round),
        })
      }

      // PR #4: merged 40 days ago (outside both 7d and 30d windows).
      insertPullRequest(database, {
        repository: 'harlan-zw/nuxtseo.com',
        number: 4,
        createdAt: daysAgo(41),
        mergedAt: daysAgo(40),
      })

      // Implicit signals:
      // - Auto-merged PR #1 reverted 1 day ago (trips circuit breaker in 7d & 30d)
      // - HumanCommit on PR #2 2 days ago
      // - ClosedUnmerged on PR #3 12 days ago (30d only)
      database.prepare(`
        INSERT INTO implicit_signals (id, subject_id, kind, head_sha, review_run_id, reverted_by, occurred_at, recorded_at)
        VALUES
          ('sig-revert', ?, 'Reverted', '2', 'rr-1b', 99, ?, ?),
          ('sig-human', ?, 'HumanCommit', '2', 'rr-2a', NULL, ?, ?),
          ('sig-closed', ?, 'ClosedUnmerged', '2', NULL, NULL, ?, ?)
      `).run(
        pr1.subjectId,
        daysAgo(1),
        daysAgo(1),
        pr2.subjectId,
        daysAgo(2),
        daysAgo(2),
        pr3.subjectId,
        daysAgo(12),
        daysAgo(12),
      )

      // Auto-merge hold workflow events (within 7d + one outside 7d).
      database.prepare(`
        INSERT INTO workflow_events (stream, event, entity_id, repository, item_number, to_state, reason, attempt, fence, occurred_at)
        VALUES
          ('review_run', 'auto_merge_hold', 'hold-1', 'harlan-zw/nuxtseo.com', 10, 'ProtectedPath', '{"headSha":"aaa","heldOnlyByLabel":false}', 0, 0, ?),
          ('review_run', 'auto_merge_hold', 'hold-2', 'harlan-zw/nuxtseo.com', 11, 'ProtectedPath', '{"headSha":"bbb","heldOnlyByLabel":false}', 0, 0, ?),
          ('review_run', 'auto_merge_hold', 'hold-3', 'harlan-zw/harlan-agent-kit', 12, 'NoLabel', '{"headSha":"ccc","heldOnlyByLabel":true}', 0, 0, ?),
          ('review_run', 'auto_merge_hold', 'hold-old', 'harlan-zw/nuxtseo.com', 13, 'ProtectedPath', '{"headSha":"ddd","heldOnlyByLabel":false}', 0, 0, ?)
      `).run(hoursAgo(12), hoursAgo(6), hoursAgo(4), daysAgo(10))
    })

    const evidence = collectAgentRetroEvidence(store, now)
    store.close()

    expect(evidence.outcomeHealth.circuitBreaker._tag).toBe('Tripped')
    expect(evidence.outcomeHealth.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      humanCommitCount: 1,
      closedUnmergedCount: 0,
      revertRatePerThousand: 500,
      humanCommitEscapeRate: 0.5,
      circuitBreaker: { _tag: 'Tripped' },
    })
    expect(evidence.outcomeHealth.last30Days).toMatchObject({
      mergedCount: 3,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      humanCommitCount: 1,
      closedUnmergedCount: 1,
      revertRatePerThousand: 333.33,
      circuitBreaker: { _tag: 'Tripped' },
    })

    expect(evidence.autoMergeHoldBlockers).toEqual({
      totalHolds: 3,
      byCause: [
        {
          cause: 'ProtectedPath',
          count: 2,
          pullRequests: 2,
          heldOnlyByLabel: 0,
          repositories: ['harlan-zw/nuxtseo.com'],
        },
        {
          cause: 'NoLabel',
          count: 1,
          pullRequests: 1,
          heldOnlyByLabel: 1,
          repositories: ['harlan-zw/harlan-agent-kit'],
        },
      ],
      byCauseAndRepository: [
        {
          cause: 'ProtectedPath',
          repository: 'harlan-zw/nuxtseo.com',
          count: 2,
          pullRequests: 2,
          heldOnlyByLabel: 0,
          newestOccurredAt: hoursAgo(6),
        },
        {
          cause: 'NoLabel',
          repository: 'harlan-zw/harlan-agent-kit',
          count: 1,
          pullRequests: 1,
          heldOnlyByLabel: 1,
          newestOccurredAt: hoursAgo(4),
        },
      ],
      omittedCauses: 0,
      omittedPairs: 0,
    })
    // Auto-merge holds remain measurements and never pollute failureGroups.
    expect(evidence.failureGroups.rows).toEqual([])

    // Superseded review_run rr-1a-settled is excluded so PR #1 counts as 2 rounds, not 3.
    expect(evidence.dxFunnel.last7Days).toEqual({
      mergedPullRequests: 2,
      reviewedPullRequests: 2,
      reviewRoundsP50: 1.5,
      reviewRoundsP95: 1.95,
      medianHoursOpenToMerge: 4,
      medianHoursFirstReviewToMerge: 2.5,
    })
    expect(evidence.dxFunnel.last30Days).toEqual({
      mergedPullRequests: 3,
      reviewedPullRequests: 3,
      reviewRoundsP50: 2,
      reviewRoundsP95: 3.8,
      medianHoursOpenToMerge: 6,
      medianHoursFirstReviewToMerge: 4,
    })
    expect(evidence.coverage).toMatchObject({
      outcomeHealth: 'incomplete',
      autoMergeHolds: 'incomplete',
      dxFunnel: 'incomplete',
      pulldTelemetry: 'unavailable',
    })
  })

  it('marks circuit breaker Unavailable and retro telemetry incomplete on a fresh journal with no Pulld review records', () => {
    const store = seedDatabase(() => {})
    const evidence = collectAgentRetroEvidence(store, now)
    store.close()

    expect(evidence.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
    expect(evidence.outcomeHealth.last7Days.circuitBreaker._tag).toBe('Unavailable')
    expect(evidence.outcomeHealth.last30Days.circuitBreaker._tag).toBe('Unavailable')
    expect(evidence.coverage).toMatchObject({
      outcomeHealth: 'incomplete',
      autoMergeHolds: 'incomplete',
      dxFunnel: 'incomplete',
      pulldTelemetry: 'unavailable',
    })
  })

  it('preserves local Journal Elevated human-commit warning even when live Pulld telemetry has higher merge volume', () => {
    const store = seedDatabase((database) => {
      for (let number = 1; number <= 6; number += 1) {
        const pr = insertPullRequest(database, {
          repository: 'harlan-zw/harlan-agent-kit',
          number,
          createdAt: hoursAgo(24 + number * 2),
          mergedAt: hoursAgo(20 + number * 2),
        })
        if (number <= 2) {
          insertReviewRun(database, {
            id: `rr-hc-${number}`,
            subjectId: pr.subjectId,
            revisionId: pr.revisionId,
            startedAt: hoursAgo(23 + number * 2),
            completedAt: hoursAgo(22 + number * 2),
          })
          database.prepare(`
            INSERT INTO implicit_signals (id, subject_id, kind, head_sha, review_run_id, reverted_by, occurred_at, recorded_at)
            VALUES (?, ?, 'HumanCommit', '2', ?, NULL, ?, ?)
          `).run(`sig-hc-${number}`, pr.subjectId, `rr-hc-${number}`, hoursAgo(18 + number), hoursAgo(18 + number))
        }
      }
    })
    const evidence = collectAgentRetroEvidence(store, now, {
      status: 'complete',
      records: Array.from({ length: 40 }, (_, index) => ({
        repo: 'owner/project',
        prNumber: index + 1,
        mergedAt: daysAgo(1),
        headSha: digest64,
        reviewVerdict: 'Unknown',
        mergeRisk: 'Unknown',
        outcome: 'clean',
        autoMerged: false,
      })),
    })
    store.close()
    expect(evidence.outcomeHealth.circuitBreaker._tag).toBe('Elevated')
    expect(evidence.outcomeHealth.last7Days).toMatchObject({
      mergedCount: 40,
      journalMergedCount: 6,
      humanCommitCount: 2,
      humanCommitEscapeRate: 0.33,
    })
    expect(evidence.outcomeHealth.last7Days.circuitBreaker._tag).toBe('Elevated')
  })
})
