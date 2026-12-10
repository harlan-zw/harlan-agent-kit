import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { collectAgentRetroEvidence } from '../src/agent-retro.ts'
import { aggregatePulldOutcomeTelemetry, collectPulldOutcomeTelemetryFromGitHub, isPullRequestAutoMerged } from '../src/pulld-outcome-telemetry.ts'
import { err, ok } from '../src/result.ts'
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

  it('reports Ok circuit breaker and complete coverage when complete Pulld telemetry is clean', () => {
    const store = seedDatabase(() => {})
    const evidence = collectAgentRetroEvidence(store, now, {
      status: 'complete',
      last7Days: {
        mergedCount: 8,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 1,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 25,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 2,
        fixForwardCount: 0,
      },
      funnelRecords: [
        {
          openedAt: hoursAgo(26),
          mergedAt: hoursAgo(24),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(25),
        },
        {
          openedAt: hoursAgo(54),
          mergedAt: hoursAgo(48),
          reviewRounds: 2,
          firstReviewStartedAt: hoursAgo(50),
        },
      ],
    })
    store.close()

    expect(evidence.outcomeHealth.circuitBreaker).toEqual({ _tag: 'Ok', reasons: [] })
    expect(evidence.outcomeHealth.last7Days.circuitBreaker._tag).toBe('Ok')
    expect(evidence.outcomeHealth.last30Days.circuitBreaker._tag).toBe('Ok')
    expect(evidence.outcomeHealth.last7Days.mergedCount).toBe(8)
    expect(evidence.outcomeHealth.last30Days.mergedCount).toBe(25)
    expect(evidence.dxFunnel.last7Days).toEqual({
      mergedPullRequests: 2,
      reviewedPullRequests: 2,
      reviewRoundsP50: 1.5,
      reviewRoundsP95: 1.95,
      medianHoursOpenToMerge: 4,
      medianHoursFirstReviewToMerge: 1.5,
    })
    expect(evidence.coverage).toMatchObject({
      pulldTelemetry: 'complete',
      outcomeHealth: 'complete',
      dxFunnel: 'complete',
      autoMergeHolds: 'incomplete',
    })
  })

  it('reports Elevated and Tripped states when complete Pulld telemetry crosses thresholds', () => {
    const store = seedDatabase(() => {})
    const elevated = collectAgentRetroEvidence(store, now, {
      status: 'complete',
      last7Days: {
        mergedCount: 10,
        revertCount: 1,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 40,
        revertCount: 1,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [],
    })
    const tripped = collectAgentRetroEvidence(store, now, {
      status: 'complete',
      last7Days: {
        mergedCount: 10,
        revertCount: 1,
        revertedAutoMergedCount: 1,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 40,
        revertCount: 1,
        revertedAutoMergedCount: 1,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [],
    })
    store.close()

    expect(elevated.outcomeHealth.circuitBreaker._tag).toBe('Elevated')
    expect(elevated.coverage.pulldTelemetry).toBe('complete')
    expect(tripped.outcomeHealth.circuitBreaker._tag).toBe('Tripped')
    expect(tripped.coverage.pulldTelemetry).toBe('complete')
  })

  it('never reports false Ok when Pulld telemetry is incomplete, while still tripping on known escapes', () => {
    const store = seedDatabase(() => {})
    const cleanIncomplete = collectAgentRetroEvidence(store, now, {
      status: 'incomplete',
      last7Days: {
        mergedCount: 10,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 30,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [
        {
          openedAt: hoursAgo(26),
          mergedAt: hoursAgo(24),
          reviewRounds: 1,
          firstReviewStartedAt: null,
        },
      ],
      reason: 'Repository harlan-zw/nuxtseo.com returned 403.',
    })
    const trippedIncomplete = collectAgentRetroEvidence(store, now, {
      status: 'incomplete',
      last7Days: {
        mergedCount: 5,
        revertCount: 1,
        revertedAutoMergedCount: 1,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 12,
        revertCount: 1,
        revertedAutoMergedCount: 1,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [],
      reason: 'Partial repository fetch.',
    })
    store.close()

    expect(cleanIncomplete.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
    expect(cleanIncomplete.coverage).toMatchObject({
      pulldTelemetry: 'incomplete',
      outcomeHealth: 'incomplete',
      dxFunnel: 'incomplete',
    })
    expect(trippedIncomplete.outcomeHealth.circuitBreaker._tag).toBe('Tripped')
    expect(trippedIncomplete.coverage.pulldTelemetry).toBe('incomplete')
  })

  it('aggregates live pull requests into reverts, fix-forwards, auto-merge reverts, and open-to-merge funnel records', () => {
    const telemetry = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      pullRequests: [
        // PR #10: auto-merged 3 days ago (4h open-to-merge), later reverted by #11.
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 10,
          title: 'feat(github-agent): tighten scheduler lease',
          body: 'Updates lease check.',
          createdAt: hoursAgo(76),
          closedAt: hoursAgo(72),
          mergedAt: hoursAgo(72),
          mergeCommitSha: 'abcdef1234567890',
          labels: ['harlan-agent-auto-merge'],
          githubAutoMerge: true,
        },
        // PR #11: reverts PR #10 2 days ago (1h open-to-merge).
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 11,
          title: 'Revert "feat(github-agent): tighten scheduler lease (#10)"',
          body: 'Reverts harlan-zw/harlan-agent-kit#10',
          createdAt: hoursAgo(49),
          closedAt: hoursAgo(48),
          mergedAt: hoursAgo(48),
        },
        // PR #12: fix-forward referencing #10, merged 1 day ago (2h open-to-merge).
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 12,
          title: 'fix(github-agent): repair lease timer',
          body: 'Fixes regression from #10.',
          createdAt: hoursAgo(26),
          closedAt: hoursAgo(24),
          mergedAt: hoursAgo(24),
        },
        // PR #9: merged 15 days ago (linked target for #13 fix-forward).
        {
          repository: 'harlan-zw/nuxtseo.com',
          number: 9,
          title: 'feat: canonical header',
          body: '',
          createdAt: hoursAgo(15 * 24 + 4),
          closedAt: daysAgo(15),
          mergedAt: daysAgo(15),
        },
        // PR #13: follow-up fix-forward merged 12 days ago (30d only, 6h open-to-merge).
        {
          repository: 'harlan-zw/nuxtseo.com',
          number: 13,
          title: 'fix: adjust canonical header',
          body: 'Follow-up to #9 after deploy check.',
          createdAt: hoursAgo(12 * 24 + 6),
          closedAt: daysAgo(12),
          mergedAt: daysAgo(12),
          pulldOverviewBody: '<!-- pulld:overview:pr-13 -->\n🟢 **Ready** · auto-merge',
        },
        // PR #14: closed unmerged 2 days ago.
        {
          repository: 'harlan-zw/nuxtseo.com',
          number: 14,
          title: 'chore: abandoned draft',
          body: '',
          createdAt: hoursAgo(60),
          closedAt: hoursAgo(48),
          mergedAt: null,
        },
        // PR #15: merged 40 days ago (outside 30d window).
        {
          repository: 'harlan-zw/nuxtseo.com',
          number: 15,
          title: 'feat: older change',
          body: '',
          createdAt: daysAgo(41),
          closedAt: daysAgo(40),
          mergedAt: daysAgo(40),
        },
      ],
    })

    expect(telemetry.status).toBe('incomplete')
    expect(telemetry.signalCoverage).toEqual({
      mergeCoverage: 'complete',
      humanCommits: 'incomplete',
      reviewHistory: 'incomplete',
    })
    expect(telemetry.last7Days).toEqual({
      mergedCount: 3,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      humanCommitCount: 0,
      closedUnmergedCount: 1,
      fixForwardCount: 1,
    })
    expect(telemetry.last30Days).toEqual({
      mergedCount: 5,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      humanCommitCount: 0,
      closedUnmergedCount: 1,
      fixForwardCount: 2,
    })
    expect(telemetry.funnelRecords).toHaveLength(5)
    expect(telemetry.funnelRecords.every(record => record.reviewRounds === null)).toBe(true)

    const store = seedDatabase(() => {})
    const evidence = collectAgentRetroEvidence(store, now, telemetry)
    store.close()
    expect(evidence.outcomeHealth.circuitBreaker._tag).toBe('Tripped')
    expect(evidence.dxFunnel.last7Days.medianHoursOpenToMerge).toBe(2)
    expect(evidence.dxFunnel.last30Days.medianHoursOpenToMerge).toBe(4)
    expect(evidence.dxFunnel.last30Days.reviewRoundsP50).toBeNull()
    expect(evidence.coverage.pulldTelemetry).toBe('incomplete')
    expect(evidence.coverage.dxFunnel).toBe('incomplete')
  })

  it('collects bounded closed pull requests from GitHub and degrades cleanly on partial or total errors', async () => {
    const requestedPaths: string[] = []
    const completeTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        requestedPaths.push(path)
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 20,
              title: 'feat(github-agent): add telemetry',
              body: 'Adds telemetry.',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              merge_commit_sha: '1111111111111111',
              auto_merge: null,
              labels: [],
            },
            {
              number: 19,
              title: 'Revert "feat(github-agent): prior change (#18)"',
              body: 'Reverts #18',
              created_at: hoursAgo(30),
              updated_at: hoursAgo(28),
              closed_at: hoursAgo(28),
              merged_at: hoursAgo(28),
              merge_commit_sha: '2222222222222222',
              auto_merge: null,
              labels: [],
            },
            {
              number: 18,
              title: 'feat(github-agent): prior change',
              body: 'Prior change.',
              created_at: hoursAgo(40),
              updated_at: hoursAgo(36),
              closed_at: hoursAgo(36),
              merged_at: hoursAgo(36),
              merge_commit_sha: '3333333333333333',
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/18') {
          return ok({
            number: 18,
            title: 'feat(github-agent): prior change',
            body: 'Prior change.',
            created_at: hoursAgo(40),
            updated_at: hoursAgo(36),
            closed_at: hoursAgo(36),
            merged_at: hoursAgo(36),
            merge_commit_sha: '3333333333333333',
            auto_merge: null,
            merged_by: null,
            labels: [],
          })
        }
        if (path.includes('/issues/18/comments')) {
          return ok([
            {
              user: { login: 'github-actions[bot]' },
              created_at: hoursAgo(38),
              body: '<!-- pulld:overview:pr-18 -->\n<!-- pulld:reviewed-sha:3333333 -->\n🟢 **Ready** · auto-merge',
            },
          ])
        }
        if (path.includes('/pulls/18/commits')) {
          return ok([
            {
              sha: '3333333',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(39),
                },
              },
            },
          ])
        }
        if (path.includes('/commits/3333333/check-runs?')) {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(38),
                completed_at: hoursAgo(37.5),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        return ok([])
      },
    })

    expect(requestedPaths[0]).toContain('/repos/harlan-zw/harlan-agent-kit/pulls?state=closed')
    expect(completeTelemetry.status).toBe('complete')
    expect(completeTelemetry.signalCoverage).toEqual({
      mergeCoverage: 'complete',
      humanCommits: 'complete',
      reviewHistory: 'complete',
    })
    expect(completeTelemetry.last7Days).toMatchObject({
      mergedCount: 3,
      revertCount: 1,
      revertedAutoMergedCount: 1,
    })

    const partialTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit', 'harlan-zw/nuxtseo.com'],
      now: () => now,
      read: async (path) => {
        if (path.includes('nuxtseo.com'))
          return err('Forbidden: Bearer secret_token_1234567890')
        return ok([
          {
            number: 21,
            title: 'docs: clarify glossary',
            body: '',
            created_at: hoursAgo(5),
            updated_at: hoursAgo(4),
            closed_at: hoursAgo(4),
            merged_at: hoursAgo(4),
            auto_merge: null,
            labels: [],
          },
        ])
      },
    })
    expect(partialTelemetry.status).toBe('incomplete')
    expect(partialTelemetry.last7Days.mergedCount).toBe(1)
    expect(partialTelemetry.reason).not.toContain('secret_token_1234567890')

    const failedTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async () => err('GitHub outage'),
    })
    expect(failedTelemetry.status).toBe('unavailable')
  })

  it('collects live review rounds, first-review timestamps, and post-READY human commits to report complete Ok health, and degrades on cap or error', async () => {
    const cleanTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 50,
              title: 'feat(github-agent): clean merge',
              body: 'Clean change.',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              merge_commit_sha: 'aaaa1111bbbb2222',
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/50/reviews?per_page=100') {
          return ok([
            {
              state: 'COMMENTED',
              submitted_at: hoursAgo(9.5),
              user: { login: 'harlan-zw', type: 'User' },
            },
            {
              state: 'APPROVED',
              submitted_at: hoursAgo(8.5),
              user: { login: 'harlan-zw', type: 'User' },
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/50/comments?per_page=100') {
          return ok([
            {
              user: { login: 'harlan-github-agent[bot]' },
              created_at: hoursAgo(9),
              updated_at: hoursAgo(8.5),
              body: '<!-- pulld:overview:pr-50 -->\n<!-- pulld:reviewed-sha:aaaa050 -->\n🟢 **Ready** · V80',
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/50/commits?per_page=100') {
          return ok([
            {
              sha: 'aaaa050',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                author: {
                  date: hoursAgo(9.8),
                },
                committer: {
                  date: hoursAgo(9.8),
                },
              },
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/aaaa050/check-runs?check_name=pulld%20%2F%20review&per_page=100') {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(9),
                completed_at: hoursAgo(8.5),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        return err(`Unexpected path: ${path}`)
      },
    })

    expect(cleanTelemetry.status).toBe('complete')
    expect(cleanTelemetry.signalCoverage).toEqual({
      mergeCoverage: 'complete',
      humanCommits: 'complete',
      reviewHistory: 'complete',
    })
    expect(cleanTelemetry.last7Days.humanCommitCount).toBe(0)
    expect(cleanTelemetry.funnelRecords).toEqual([
      {
        openedAt: hoursAgo(10),
        mergedAt: hoursAgo(8),
        reviewRounds: 3,
        firstReviewStartedAt: hoursAgo(9.5),
      },
    ])

    const store = seedDatabase(() => {})
    const evidence = collectAgentRetroEvidence(store, now, cleanTelemetry)
    store.close()
    expect(evidence.outcomeHealth.circuitBreaker).toEqual({ _tag: 'Ok', reasons: [] })
    expect(evidence.coverage).toMatchObject({
      pulldTelemetry: 'complete',
      outcomeHealth: 'complete',
      dxFunnel: 'complete',
    })

    // Post-READY human commit after Pulld Ready review must be counted, while bot commits are ignored.
    const withHumanFollowUp = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 51,
              title: 'feat(github-agent): follow-up edit',
              body: '',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
            {
              number: 52,
              title: 'feat(github-agent): bot follow-up only',
              body: '',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100'))
          return ok([])
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/51/comments?per_page=100') {
          return ok([
            {
              user: { login: 'harlan-github-agent[bot]' },
              created_at: hoursAgo(9),
              updated_at: hoursAgo(8),
              body: '<!-- pulld:overview:pr-51 -->\n<!-- pulld:reviewed-sha:aaaa51a -->\n🟢 **Ready**',
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/51/commits?per_page=100') {
          return ok([
            {
              sha: 'aaaa51a',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(9.5),
                },
              },
            },
            {
              sha: 'aaaa51b',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(7),
                },
              },
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/52/comments?per_page=100') {
          return ok([
            {
              user: { login: 'harlan-github-agent[bot]' },
              created_at: hoursAgo(9),
              updated_at: hoursAgo(8),
              body: '<!-- pulld:overview:pr-52 -->\n<!-- pulld:reviewed-sha:aaaa52a -->\n🟢 **Ready**',
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/52/commits?per_page=100') {
          return ok([
            {
              sha: 'aaaa52a',
              author: { login: 'harlan-github-agent[bot]', type: 'Bot' },
              commit: {
                committer: {
                  date: hoursAgo(9.5),
                },
              },
            },
            {
              sha: 'aaaa52b',
              author: { login: 'harlan-github-agent[bot]', type: 'Bot' },
              commit: {
                committer: {
                  date: hoursAgo(7),
                },
              },
            },
          ])
        }
        if (path.includes('/commits/aaaa51a/check-runs?') || path.includes('/commits/aaaa52a/check-runs?')) {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(9),
                completed_at: hoursAgo(8),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        if (path.includes('/commits/aaaa51b/check-runs?') || path.includes('/commits/aaaa52b/check-runs?'))
          return ok({ total_count: 0, check_runs: [] })
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(withHumanFollowUp.status).toBe('complete')
    expect(withHumanFollowUp.last7Days.humanCommitCount).toBe(1)

    // Cap overflow or failed per-PR detail read degrades truthfully to incomplete and Unavailable.
    const cappedTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      maxDetailedPullRequests: 1,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 53,
              title: 'feat: first',
              body: '',
              created_at: hoursAgo(5),
              updated_at: hoursAgo(4),
              closed_at: hoursAgo(4),
              merged_at: hoursAgo(4),
              auto_merge: null,
              labels: [],
            },
            {
              number: 54,
              title: 'feat: second',
              body: '',
              created_at: hoursAgo(7),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        return ok([])
      },
    })
    expect(cappedTelemetry.status).toBe('incomplete')
    expect(cappedTelemetry.signalCoverage).toEqual({
      mergeCoverage: 'complete',
      humanCommits: 'incomplete',
      reviewHistory: 'incomplete',
    })

    const reviewErrorTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 55,
              title: 'feat: review error',
              body: '',
              created_at: hoursAgo(5),
              updated_at: hoursAgo(4),
              closed_at: hoursAgo(4),
              merged_at: hoursAgo(4),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100'))
          return err('Rate limited')
        return ok([])
      },
    })
    expect(reviewErrorTelemetry.status).toBe('incomplete')
    const cappedStore = seedDatabase(() => {})
    const degradedEvidence = collectAgentRetroEvidence(cappedStore, now, reviewErrorTelemetry)
    cappedStore.close()
    expect(degradedEvidence.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
    expect(degradedEvidence.coverage).toMatchObject({
      pulldTelemetry: 'incomplete',
      outcomeHealth: 'incomplete',
      dxFunnel: 'incomplete',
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
      last7Days: {
        mergedCount: 40,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 80,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [],
    })
    store.close()
    expect(evidence.outcomeHealth.circuitBreaker._tag).toBe('Elevated')
    expect(evidence.outcomeHealth.last7Days.circuitBreaker._tag).toBe('Elevated')
  })

  it('reads historical per-commit pulld / review check runs so overview edits never erase earlier Ready commits, and marks missing history incomplete', async () => {
    // Commit A got Ready; human pushed Commit B; Pulld re-reviewed Commit B and edited the overview
    // comment in-place to Commit B. Historical check runs must still count 2 Pulld rounds and 1 post-Ready human commit.
    const historicalTelemetry = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 80,
              title: 'feat(github-agent): updated after Ready',
              body: '',
              created_at: hoursAgo(12),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/80/reviews?per_page=100')
          return ok([])
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/80/comments?per_page=100') {
          return ok([
            {
              user: { login: 'harlan-github-agent[bot]' },
              created_at: hoursAgo(10),
              updated_at: hoursAgo(6.5),
              body: '<!-- pulld:overview:pr-80 -->\n<!-- pulld:reviewed-sha:aaaa80b1 -->\n🟢 **Ready** · V80',
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/80/commits?per_page=100') {
          return ok([
            {
              sha: 'aaaa80a1',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(11),
                },
              },
            },
            {
              sha: 'aaaa80b1',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(8),
                },
              },
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/aaaa80a1/check-runs?check_name=pulld%20%2F%20review&per_page=100') {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(10.5),
                completed_at: hoursAgo(10),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/aaaa80b1/check-runs?check_name=pulld%20%2F%20review&per_page=100') {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(7.5),
                completed_at: hoursAgo(7),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        return err(`Unexpected path: ${path}`)
      },
    })

    expect(historicalTelemetry.status).toBe('complete')
    expect(historicalTelemetry.last7Days.humanCommitCount).toBe(1)
    expect(historicalTelemetry.funnelRecords).toEqual([
      {
        openedAt: hoursAgo(12),
        mergedAt: hoursAgo(6),
        reviewRounds: 2,
        firstReviewStartedAt: hoursAgo(10.5),
      },
    ])

    // Multi-commit PR with an overview comment but missing historical check runs must mark coverage incomplete.
    const missingHistory = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 81,
              title: 'feat(github-agent): missing check runs',
              body: '',
              created_at: hoursAgo(12),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100'))
          return ok([])
        if (path.endsWith('/comments?per_page=100')) {
          return ok([
            {
              user: { login: 'harlan-github-agent[bot]' },
              created_at: hoursAgo(10),
              updated_at: hoursAgo(6.5),
              body: '<!-- pulld:overview:pr-81 -->\n<!-- pulld:reviewed-sha:aaaa81b1 -->\n🟢 **Ready**',
            },
          ])
        }
        if (path.endsWith('/commits?per_page=100')) {
          return ok([
            {
              sha: 'aaaa81a1',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(11),
                },
              },
            },
            {
              sha: 'aaaa81b1',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(8),
                },
              },
            },
          ])
        }
        if (path.includes('/check-runs?'))
          return ok({ total_count: 0, check_runs: [] })
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(missingHistory.status).toBe('incomplete')
    expect(missingHistory.signalCoverage).toMatchObject({
      humanCommits: 'incomplete',
      reviewHistory: 'incomplete',
    })
  })

  it('rejects authorless Pulld overview comments, excludes unmeasured review rounds from percentiles, gates fleet rate thresholds on complete merge coverage, and requires linked merges for fix-forwards', async () => {
    // 1. Authorless overview comment must NOT be trusted for auto-merge or review rounds.
    const authorlessOverview = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 90,
              title: 'Revert "feat: target (#89)"',
              body: 'Reverts #89',
              created_at: hoursAgo(5),
              updated_at: hoursAgo(4),
              closed_at: hoursAgo(4),
              merged_at: hoursAgo(4),
              auto_merge: null,
              labels: [],
            },
            {
              number: 89,
              title: 'feat: target',
              body: '',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/89/comments?per_page=100') {
          return ok([
            {
              user: null,
              body: '<!-- pulld:overview:pr-89 -->\n🟢 **Ready** · auto-merge',
            },
          ])
        }
        if (path.includes('/check-runs?'))
          return ok({ total_count: 0, check_runs: [] })
        return ok([])
      },
    })
    expect(authorlessOverview.last7Days.revertedAutoMergedCount).toBe(0)

    // 2. Unmeasured reviewRounds (null) are excluded from review-round percentiles while retaining open-to-merge timing,
    // and fix-forwards only count when linked to an earlier tracked merge.
    const partial = aggregatePulldOutcomeTelemetry({
      now,
      status: 'incomplete',
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 91,
          title: 'feat: base feature',
          body: '',
          createdAt: hoursAgo(20),
          mergedAt: hoursAgo(16), // 4h
          reviewRounds: 2,
          firstReviewStartedAt: hoursAgo(18),
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 92,
          title: 'fix: regression from #91',
          body: 'Fixes regression from #91',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8), // 2h, reviewRounds unmeasured!
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 93,
          title: 'fix: regression test cleanup',
          body: 'Fixes regression from #999', // #999 not in tracked merges -> must NOT count as fix-forward
          createdAt: hoursAgo(8),
          mergedAt: hoursAgo(6), // 2h
        },
      ],
    })
    expect(partial.last7Days.fixForwardCount).toBe(1)
    expect(partial.funnelRecords.find(record => record.mergedAt === hoursAgo(8))?.reviewRounds).toBeNull()

    const funnelStore = seedDatabase(() => {})
    const funnelEvidence = collectAgentRetroEvidence(funnelStore, now, partial)
    funnelStore.close()
    expect(funnelEvidence.dxFunnel.last7Days.mergedPullRequests).toBe(3)
    expect(funnelEvidence.dxFunnel.last7Days.medianHoursOpenToMerge).toBe(2)
    expect(funnelEvidence.dxFunnel.last7Days.reviewRoundsP50).toBe(2)
    expect(funnelEvidence.dxFunnel.last7Days.reviewRoundsP95).toBe(2)

    // 3. Incomplete fleet merge coverage must not trip rate-based circuit breaker thresholds on a shrunk denominator.
    const partialFleetStore = seedDatabase(() => {})
    const partialFleetEvidence = collectAgentRetroEvidence(partialFleetStore, now, {
      status: 'incomplete',
      signalCoverage: {
        mergeCoverage: 'incomplete',
        humanCommits: 'incomplete',
        reviewHistory: 'incomplete',
      },
      last7Days: {
        mergedCount: 4,
        revertCount: 2,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 10,
        revertCount: 2,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [],
      reason: 'Repository harlan-zw/other failed with 503.',
    })
    partialFleetStore.close()
    expect(partialFleetEvidence.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
  })

  it('resolves out-of-window, SHA-only, and qualified revert targets and marks unresolved attribution incomplete', async () => {
    const requestedPaths: string[] = []
    const resolvedOutOfWindow = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        requestedPaths.push(path)
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 60,
              title: 'Revert "feat: old auto-merged change (#5)"',
              body: 'Reverts #5',
              created_at: hoursAgo(12),
              updated_at: hoursAgo(10),
              closed_at: hoursAgo(10),
              merged_at: hoursAgo(10),
              auto_merge: null,
              labels: [],
            },
            {
              number: 61,
              title: 'Revert "fix: commit-only revert"',
              body: 'This reverts commit deadbeef1234567.',
              created_at: hoursAgo(8),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/5') {
          return ok({
            number: 5,
            title: 'feat: old auto-merged change',
            body: '',
            created_at: daysAgo(46),
            updated_at: daysAgo(45),
            closed_at: daysAgo(45),
            merged_at: daysAgo(45),
            auto_merge: {
              enabled_by: { login: 'harlan-zw' },
            },
            labels: [],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/deadbeef1234567/pulls?per_page=10') {
          return ok([
            {
              number: 6,
              title: 'fix: commit-only revert target',
              body: '',
              created_at: daysAgo(42),
              updated_at: daysAgo(41),
              closed_at: daysAgo(41),
              merged_at: daysAgo(41),
              merge_commit_sha: 'deadbeef1234567890abcdef',
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/6') {
          return ok({
            number: 6,
            title: 'fix: commit-only revert target',
            body: '',
            created_at: daysAgo(42),
            updated_at: daysAgo(41),
            closed_at: daysAgo(41),
            merged_at: daysAgo(41),
            merge_commit_sha: 'deadbeef1234567890abcdef',
            auto_merge: null,
            merged_by: null,
            labels: [],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/6/comments?per_page=100') {
          return ok([
            {
              user: { login: 'github-actions[bot]' },
              body: '<!-- pulld:overview:pr-6 -->\n🟢 **Ready** · auto-merge',
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })

    expect(requestedPaths).toContain('/repos/harlan-zw/harlan-agent-kit/pulls/5')
    expect(requestedPaths).toContain('/repos/harlan-zw/harlan-agent-kit/commits/deadbeef1234567/pulls?per_page=10')
    expect(resolvedOutOfWindow.status).toBe('complete')
    expect(resolvedOutOfWindow.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 2,
      revertedAutoMergedCount: 2,
    })

    // Unresolved revert target or failed comment lookup must never allow complete / Ok.
    const unresolvedComment = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?')) {
          return ok([
            {
              number: 70,
              title: 'Revert "feat: change (#69)"',
              body: 'Reverts #69',
              created_at: hoursAgo(6),
              updated_at: hoursAgo(5),
              closed_at: hoursAgo(5),
              merged_at: hoursAgo(5),
              auto_merge: null,
              labels: [],
            },
            {
              number: 69,
              title: 'feat: change',
              body: '',
              created_at: hoursAgo(20),
              updated_at: hoursAgo(18),
              closed_at: hoursAgo(18),
              merged_at: hoursAgo(18),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/69') {
          return ok({
            number: 69,
            title: 'feat: change',
            body: '',
            created_at: hoursAgo(20),
            updated_at: hoursAgo(18),
            closed_at: hoursAgo(18),
            merged_at: hoursAgo(18),
            auto_merge: null,
            merged_by: null,
            labels: [],
          })
        }
        if (path.includes('/issues/69/comments'))
          return err('Forbidden reading comments')
        return ok([])
      },
    })
    expect(unresolvedComment.status).toBe('incomplete')
    expect(unresolvedComment.reason).toContain('69')

    // Qualified cross-repo revert must not match a same-numbered PR in the reverting repo,
    // and unresolved target attribution downgrades even an otherwise complete aggregation to incomplete.
    const crossRepo = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 10,
          title: 'feat: unrelated local PR #10',
          body: '',
          createdAt: hoursAgo(50),
          mergedAt: hoursAgo(48),
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(49),
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 11,
          title: 'Revert "feat: external change"',
          body: 'Reverts harlan-zw/other-repo#10',
          createdAt: hoursAgo(12),
          mergedAt: hoursAgo(10),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(11),
        },
      ],
    })
    expect(crossRepo.last7Days.revertedAutoMergedCount).toBe(0)
    expect(crossRepo.status).toBe('incomplete')
    expect(crossRepo.reason).toContain('harlan-zw/harlan-agent-kit#11')

    const partialSignalStore = seedDatabase(() => {})
    const partialSignalEvidence = collectAgentRetroEvidence(partialSignalStore, now, {
      status: 'complete',
      signalCoverage: {
        humanCommits: 'incomplete',
        reviewHistory: 'complete',
      },
      last7Days: {
        mergedCount: 10,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      last30Days: {
        mergedCount: 25,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
      funnelRecords: [
        {
          openedAt: hoursAgo(26),
          mergedAt: hoursAgo(24),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(25),
        },
      ],
    })
    partialSignalStore.close()
    expect(partialSignalEvidence.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')
    expect(partialSignalEvidence.coverage).toMatchObject({
      pulldTelemetry: 'incomplete',
      outcomeHealth: 'incomplete',
      dxFunnel: 'complete',
    })
  })

  it('requires automated merge proof instead of opt-in auto-merge labels', async () => {
    expect(isPullRequestAutoMerged({
      labels: ['harlan-agent-auto-merge'],
      githubAutoMerge: false,
    })).toBe(false)
    expect(isPullRequestAutoMerged({
      labels: ['harlan-agent-auto-merge'],
      githubAutoMerge: false,
      mergedBy: 'harlan-zw',
      pulldOverviewBody: '<!-- pulld:overview:pr-1 -->\n🟢 **Ready** · auto-merge',
    })).toBe(false)
    expect(isPullRequestAutoMerged({
      githubAutoMerge: true,
      mergedBy: 'harlan-zw',
    })).toBe(true)
    expect(isPullRequestAutoMerged({
      githubAutoMerge: false,
      mergedBy: 'harlan-github-agent[bot]',
    })).toBe(true)
    expect(isPullRequestAutoMerged({
      githubAutoMerge: false,
      mergedBy: 'unknown-bot[bot]',
    })).toBe(false)

    const labeledHumanMerge = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 201,
          title: 'feat: labeled but manually merged',
          body: '',
          createdAt: hoursAgo(20),
          mergedAt: hoursAgo(18),
          labels: ['harlan-agent-auto-merge'],
          githubAutoMerge: false,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(19),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 202,
          title: 'Revert "feat: labeled but manually merged (#201)"',
          body: 'Reverts #201',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(labeledHumanMerge.status).toBe('complete')
    expect(labeledHumanMerge.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 1,
      revertedAutoMergedCount: 0,
    })

    const liveMergedBy = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 210,
              title: 'Revert "feat: human merged labeled PR (#5)"',
              body: 'Reverts #5',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(9),
              closed_at: hoursAgo(9),
              merged_at: hoursAgo(9),
              auto_merge: null,
              labels: [],
            },
            {
              number: 211,
              title: 'Revert "feat: bot merged PR (#6)"',
              body: 'Reverts #6',
              created_at: hoursAgo(8),
              updated_at: hoursAgo(7),
              closed_at: hoursAgo(7),
              merged_at: hoursAgo(7),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/5') {
          return ok({
            number: 5,
            title: 'feat: human merged labeled PR',
            body: '',
            created_at: daysAgo(45),
            updated_at: daysAgo(44),
            closed_at: daysAgo(44),
            merged_at: daysAgo(44),
            auto_merge: null,
            merged_by: { login: 'harlan-zw', type: 'User' },
            labels: [
              { name: 'harlan-agent-auto-merge' },
            ],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/6') {
          return ok({
            number: 6,
            title: 'feat: bot merged PR',
            body: '',
            created_at: daysAgo(42),
            updated_at: daysAgo(41),
            closed_at: daysAgo(41),
            merged_at: daysAgo(41),
            auto_merge: null,
            merged_by: { login: 'harlan-github-agent[bot]', type: 'Bot' },
            labels: [],
          })
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(liveMergedBy.status).toBe('complete')
    expect(liveMergedBy.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 2,
      revertedAutoMergedCount: 1,
    })
  })

  it('requires revert targets to have merged strictly earlier before attributing reverts', async () => {
    const invalidTiming = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        // Merged AFTER revert #301.
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 300,
          title: 'feat: later merge',
          body: '',
          createdAt: hoursAgo(20),
          mergedAt: hoursAgo(6),
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(19),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 301,
          title: 'Revert "feat: later merge (#300)"',
          body: 'Reverts #300',
          createdAt: hoursAgo(12),
          mergedAt: hoursAgo(10),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(11),
          humanCommitAfterReady: false,
        },
        // Merged at the EXACT SAME timestamp as revert #303.
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 302,
          title: 'feat: same timestamp merge',
          body: '',
          createdAt: hoursAgo(16),
          mergedAt: hoursAgo(8),
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(15),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 303,
          title: 'Revert "feat: same timestamp merge (#302)"',
          body: 'Reverts #302',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
        // Unmerged target.
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 304,
          title: 'feat: closed unmerged',
          body: '',
          createdAt: hoursAgo(24),
          closedAt: hoursAgo(22),
          mergedAt: null,
          githubAutoMerge: true,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 305,
          title: 'Revert "feat: closed unmerged (#304)"',
          body: 'Reverts #304',
          createdAt: hoursAgo(6),
          mergedAt: hoursAgo(4),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(5),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(invalidTiming.status).toBe('incomplete')
    expect(invalidTiming.last7Days).toMatchObject({
      mergedCount: 5,
      revertCount: 0,
      revertedAutoMergedCount: 0,
    })
    expect(invalidTiming.reason).toContain('harlan-zw/harlan-agent-kit#301')
    expect(invalidTiming.reason).toContain('harlan-zw/harlan-agent-kit#303')
    expect(invalidTiming.reason).toContain('harlan-zw/harlan-agent-kit#305')

    const liveLaterTarget = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 310,
              title: 'feat: merged after revert',
              body: '',
              created_at: hoursAgo(12),
              updated_at: hoursAgo(4),
              closed_at: hoursAgo(4),
              merged_at: hoursAgo(4),
              auto_merge: {
                enabled_by: { login: 'harlan-zw' },
              },
              labels: [],
            },
            {
              number: 311,
              title: 'Revert "feat: merged after revert (#310)"',
              body: 'Reverts #310',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(liveLaterTarget.status).toBe('incomplete')
    expect(liveLaterTarget.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 0,
      revertedAutoMergedCount: 0,
    })
  })

  it('indexes both mergeCommitSha and headSha for SHA-only targets and resolves or flags out-of-window fix-forwards', async () => {
    // 1. SHA-only revert and SHA-only fix-forward resolve via headSha as well as mergeCommitSha.
    const shaIndexed = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 400,
          title: 'feat: base via headSha',
          body: '',
          createdAt: hoursAgo(30),
          mergedAt: hoursAgo(28),
          mergeCommitSha: '111122223333444455556666',
          headSha: 'feedface1234567890abcdef',
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(29),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 401,
          title: 'Revert "feat: base via headSha"',
          body: 'This reverts commit feedface1234.',
          createdAt: hoursAgo(20),
          mergedAt: hoursAgo(18),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(19),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 402,
          title: 'feat: base for fix-forward',
          body: '',
          createdAt: hoursAgo(16),
          mergedAt: hoursAgo(14),
          mergeCommitSha: 'aaaa0000bbbb1111cccc2222',
          headSha: 'cafebabe1234567890abcdef',
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(15),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 403,
          title: 'fix: follow up via headSha',
          body: 'Fixes regression from commit cafebabe1234.',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(shaIndexed.status).toBe('complete')
    expect(shaIndexed.last7Days).toMatchObject({
      mergedCount: 4,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      fixForwardCount: 1,
    })

    // 2. Fix-forward referencing a target outside the scanned window marks attribution incomplete instead of claiming complete.
    const unresolvedFixForward = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 410,
          title: 'fix: repair old regression',
          body: 'Fixes regression from #12.',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(unresolvedFixForward.status).toBe('incomplete')
    expect(unresolvedFixForward.last7Days.fixForwardCount).toBe(0)
    expect(unresolvedFixForward.reason).toContain('harlan-zw/harlan-agent-kit#410')

    // 3. Live collector indexes head.sha and resolves out-of-window PR and SHA fix-forwards with bounded lookups.
    const requestedPaths: string[] = []
    const liveFixForward = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        requestedPaths.push(path)
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 420,
              title: 'feat: recent with head sha',
              body: '',
              created_at: hoursAgo(20),
              updated_at: hoursAgo(18),
              closed_at: hoursAgo(18),
              merged_at: hoursAgo(18),
              merge_commit_sha: '999900001111222233334444',
              head: { sha: 'abcd1234ef567890abcd1234' },
              auto_merge: null,
              labels: [],
            },
            {
              number: 421,
              title: 'fix: regression via in-window head sha',
              body: 'Fixes regression from commit abcd1234ef56.',
              created_at: hoursAgo(12),
              updated_at: hoursAgo(10),
              closed_at: hoursAgo(10),
              merged_at: hoursAgo(10),
              auto_merge: null,
              labels: [],
            },
            {
              number: 422,
              title: 'fix: regression from out-of-window PR',
              body: 'Fixes regression from #4.',
              created_at: hoursAgo(8),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
            {
              number: 423,
              title: 'fix: regression from out-of-window commit',
              body: 'Fixes regression from commit deadbeef9999.',
              created_at: hoursAgo(6),
              updated_at: hoursAgo(4),
              closed_at: hoursAgo(4),
              merged_at: hoursAgo(4),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/4') {
          return ok({
            number: 4,
            title: 'feat: old merged change',
            body: '',
            created_at: daysAgo(46),
            updated_at: daysAgo(45),
            closed_at: daysAgo(45),
            merged_at: daysAgo(45),
            auto_merge: null,
            labels: [],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/deadbeef9999/pulls?per_page=10') {
          return ok([
            {
              number: 3,
              title: 'feat: old commit target',
              body: '',
              created_at: daysAgo(44),
              updated_at: daysAgo(43),
              closed_at: daysAgo(43),
              merged_at: daysAgo(43),
              head: { sha: 'deadbeef9999000011112222' },
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(requestedPaths).toContain('/repos/harlan-zw/harlan-agent-kit/pulls/4')
    expect(requestedPaths).toContain('/repos/harlan-zw/harlan-agent-kit/commits/deadbeef9999/pulls?per_page=10')
    expect(requestedPaths.some(path => path.includes('abcd1234ef56'))).toBe(false)
    expect(liveFixForward.status).toBe('complete')
    expect(liveFixForward.last7Days).toMatchObject({
      mergedCount: 4,
      fixForwardCount: 3,
    })

    // 4. Failed out-of-window fix-forward lookup degrades truthfully to incomplete.
    const failedFixForwardLookup = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 430,
              title: 'fix: regression from missing PR',
              body: 'Fixes regression from #3.',
              created_at: hoursAgo(8),
              updated_at: hoursAgo(6),
              closed_at: hoursAgo(6),
              merged_at: hoursAgo(6),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/3')
          return err('Not Found')
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(failedFixForwardLookup.status).toBe('incomplete')
    expect(failedFixForwardLookup.last7Days.fixForwardCount).toBe(0)
    expect(failedFixForwardLookup.reason).toContain('#3')
  })

  it('fetches single-PR merger details for in-window revert targets missing merged_by and degrades when lookup fails or hits cap', async () => {
    // 1. In-window list PR omits merged_by, has auto_merge: null, and has no Pulld auto-merge marker;
    // single-PR read reveals bot merger -> must count revertedAutoMergedCount: 1.
    const requestedPaths: string[] = []
    const botMergedInWindow = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        requestedPaths.push(path)
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 500,
              title: 'feat: bot merged without auto_merge flag',
              body: '',
              created_at: hoursAgo(24),
              updated_at: hoursAgo(20),
              closed_at: hoursAgo(20),
              merged_at: hoursAgo(20),
              auto_merge: null,
              labels: [],
            },
            {
              number: 501,
              title: 'Revert "feat: bot merged without auto_merge flag (#500)"',
              body: 'Reverts #500',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/500') {
          return ok({
            number: 500,
            title: 'feat: bot merged without auto_merge flag',
            body: '',
            created_at: hoursAgo(24),
            updated_at: hoursAgo(20),
            closed_at: hoursAgo(20),
            merged_at: hoursAgo(20),
            auto_merge: null,
            merged_by: { login: 'harlan-github-agent[bot]', type: 'Bot' },
            labels: [],
          })
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(requestedPaths).toContain('/repos/harlan-zw/harlan-agent-kit/pulls/500')
    expect(botMergedInWindow.status).toBe('complete')
    expect(botMergedInWindow.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 1,
      revertedAutoMergedCount: 1,
    })

    // 2. In-window list PR has a Pulld overview mentioning auto-merge, but single-PR detail shows a human merged it
    // with auto_merge: null -> must NOT count as auto-merged.
    const humanMergedWithOverview = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 510,
              title: 'feat: human merged despite overview marker',
              body: '',
              created_at: hoursAgo(24),
              updated_at: hoursAgo(20),
              closed_at: hoursAgo(20),
              merged_at: hoursAgo(20),
              auto_merge: null,
              labels: [],
            },
            {
              number: 511,
              title: 'Revert "feat: human merged despite overview marker (#510)"',
              body: 'Reverts #510',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/510') {
          return ok({
            number: 510,
            title: 'feat: human merged despite overview marker',
            body: '',
            created_at: hoursAgo(24),
            updated_at: hoursAgo(20),
            closed_at: hoursAgo(20),
            merged_at: hoursAgo(20),
            auto_merge: null,
            merged_by: { login: 'harlan-zw', type: 'User' },
            labels: [],
          })
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/issues/510/comments?per_page=100') {
          return ok([
            {
              user: { login: 'github-actions[bot]' },
              created_at: hoursAgo(22),
              body: '<!-- pulld:overview:pr-510 -->\n<!-- pulld:reviewed-sha:510aaaa -->\n🟢 **Ready** · auto-merge',
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/510/commits?per_page=100') {
          return ok([
            {
              sha: '510aaaa',
              author: { login: 'harlan-zw', type: 'User' },
              commit: {
                committer: {
                  date: hoursAgo(23),
                },
              },
            },
          ])
        }
        if (path.includes('/commits/510aaaa/check-runs?')) {
          return ok({
            total_count: 1,
            check_runs: [
              {
                name: 'pulld / review',
                status: 'completed',
                conclusion: 'success',
                started_at: hoursAgo(22),
                completed_at: hoursAgo(21.5),
                output: { title: 'Ready · V80' },
              },
            ],
          })
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(humanMergedWithOverview.status).toBe('complete')
    expect(humanMergedWithOverview.last7Days).toMatchObject({
      mergedCount: 2,
      revertCount: 1,
      revertedAutoMergedCount: 0,
    })

    // 3. Failed or capped single-PR merger detail read degrades truthfully to incomplete.
    const failedDetailRead = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 520,
              title: 'feat: detail read fails',
              body: '',
              created_at: hoursAgo(24),
              updated_at: hoursAgo(20),
              closed_at: hoursAgo(20),
              merged_at: hoursAgo(20),
              auto_merge: null,
              labels: [],
            },
            {
              number: 521,
              title: 'Revert "feat: detail read fails (#520)"',
              body: 'Reverts #520',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/520')
          return err('Internal Server Error')
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(failedDetailRead.status).toBe('incomplete')
    expect(failedDetailRead.reason).toContain('520')

    const cappedDetailRead = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      maxRevertLookups: 0,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 530,
              title: 'feat: detail read capped',
              body: '',
              created_at: hoursAgo(24),
              updated_at: hoursAgo(20),
              closed_at: hoursAgo(20),
              merged_at: hoursAgo(20),
              auto_merge: null,
              labels: [],
            },
            {
              number: 531,
              title: 'Revert "feat: detail read capped (#530)"',
              body: 'Reverts #530',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(cappedDetailRead.status).toBe('incomplete')
    expect(cappedDetailRead.reason).toContain('530')
  })

  it('prefers unique mergeCommitSha over headSha and rejects ambiguous headSha prefix matches', async () => {
    // 1. PR #600 (listed first) has headSha matching PR #601's mergeCommitSha.
    // A SHA-only revert of that SHA must attribute PR #601 (the merge commit owner), not PR #600.
    const mergePrecedence = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 600,
          title: 'feat: unrelated PR sharing headSha',
          body: '',
          createdAt: hoursAgo(30),
          mergedAt: hoursAgo(28),
          mergeCommitSha: '000011112222333344445555',
          headSha: 'abc1234567890abcdef12345',
          githubAutoMerge: false,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(29),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 601,
          title: 'feat: auto-merged PR owning mergeCommitSha',
          body: '',
          createdAt: hoursAgo(26),
          mergedAt: hoursAgo(24),
          mergeCommitSha: 'abc1234567890abcdef12345',
          headSha: '999988887777666655554444',
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(25),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 602,
          title: 'Revert "feat: auto-merged PR owning mergeCommitSha"',
          body: 'This reverts commit abc1234567890.',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(mergePrecedence.status).toBe('complete')
    expect(mergePrecedence.last7Days).toMatchObject({
      mergedCount: 3,
      revertCount: 1,
      revertedAutoMergedCount: 1,
    })

    // 2. Two PRs with identical headSha must be treated as ambiguous rather than picking the first.
    const ambiguousExactHead = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 610,
          title: 'feat: first PR with shared headSha',
          body: '',
          createdAt: hoursAgo(30),
          mergedAt: hoursAgo(28),
          mergeCommitSha: '1111aaaa2222bbbb3333cccc',
          headSha: 'def5678901234567890abcde',
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(29),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 611,
          title: 'feat: second PR with identical headSha',
          body: '',
          createdAt: hoursAgo(26),
          mergedAt: hoursAgo(24),
          mergeCommitSha: '4444dddd5555eeee6666ffff',
          headSha: 'def5678901234567890abcde',
          githubAutoMerge: false,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(25),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 612,
          title: 'Revert "feat: ambiguous headSha"',
          body: 'This reverts commit def5678901234567890abcde.',
          createdAt: hoursAgo(10),
          mergedAt: hoursAgo(8),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(9),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(ambiguousExactHead.status).toBe('incomplete')
    expect(ambiguousExactHead.last7Days).toMatchObject({
      mergedCount: 3,
      revertCount: 0,
      revertedAutoMergedCount: 0,
    })

    // 3. Live commit-to-PR lookup prefers unique merge_commit_sha over head.sha and rejects ambiguous head.sha prefixes.
    const liveMergePrecedence = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 620,
              title: 'Revert "feat: out-of-window merge sha owner"',
              body: 'This reverts commit face1234567.',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/face1234567/pulls?per_page=10') {
          return ok([
            {
              number: 7,
              title: 'feat: candidate with head sha only',
              body: '',
              created_at: daysAgo(50),
              updated_at: daysAgo(49),
              closed_at: daysAgo(49),
              merged_at: daysAgo(49),
              merge_commit_sha: '0000000000000000',
              head: { sha: 'face1234567890abcdef' },
              auto_merge: null,
              labels: [],
            },
            {
              number: 8,
              title: 'feat: candidate owning merge_commit_sha',
              body: '',
              created_at: daysAgo(45),
              updated_at: daysAgo(44),
              closed_at: daysAgo(44),
              merged_at: daysAgo(44),
              merge_commit_sha: 'face1234567890abcdef',
              head: { sha: '9999999999999999' },
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/8') {
          return ok({
            number: 8,
            title: 'feat: candidate owning merge_commit_sha',
            body: '',
            created_at: daysAgo(45),
            updated_at: daysAgo(44),
            closed_at: daysAgo(44),
            merged_at: daysAgo(44),
            merge_commit_sha: 'face1234567890abcdef',
            head: { sha: '9999999999999999' },
            auto_merge: null,
            merged_by: { login: 'harlan-github-agent[bot]', type: 'Bot' },
            labels: [],
          })
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(liveMergePrecedence.status).toBe('complete')
    expect(liveMergePrecedence.last7Days).toMatchObject({
      mergedCount: 1,
      revertCount: 1,
      revertedAutoMergedCount: 1,
    })

    const liveAmbiguousHead = await collectPulldOutcomeTelemetryFromGitHub({
      repositories: ['harlan-zw/harlan-agent-kit'],
      now: () => now,
      read: async (path) => {
        if (path.includes('/pulls?state=closed')) {
          return ok([
            {
              number: 630,
              title: 'Revert "feat: ambiguous out-of-window head sha"',
              body: 'This reverts commit bead1234.',
              created_at: hoursAgo(10),
              updated_at: hoursAgo(8),
              closed_at: hoursAgo(8),
              merged_at: hoursAgo(8),
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path === '/repos/harlan-zw/harlan-agent-kit/commits/bead1234/pulls?per_page=10') {
          return ok([
            {
              number: 9,
              title: 'feat: first matching head prefix',
              body: '',
              created_at: daysAgo(50),
              updated_at: daysAgo(49),
              closed_at: daysAgo(49),
              merged_at: daysAgo(49),
              merge_commit_sha: '1111111111111111',
              head: { sha: 'bead1234aaaa0000' },
              auto_merge: null,
              labels: [],
            },
            {
              number: 10,
              title: 'feat: second matching head prefix',
              body: '',
              created_at: daysAgo(45),
              updated_at: daysAgo(44),
              closed_at: daysAgo(44),
              merged_at: daysAgo(44),
              merge_commit_sha: '2222222222222222',
              head: { sha: 'bead1234bbbb0000' },
              auto_merge: null,
              labels: [],
            },
          ])
        }
        if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
          return ok([])
        return err(`Unexpected path: ${path}`)
      },
    })
    expect(liveAmbiguousHead.status).toBe('incomplete')
    expect(liveAmbiguousHead.last7Days).toMatchObject({
      mergedCount: 1,
      revertCount: 0,
      revertedAutoMergedCount: 0,
    })
  })

  it('marks coverage incomplete when a fix-forward target lacks known merge status', async () => {
    const runFixForwardWithTargetPayload = async (targetPayload: Record<string, unknown>) =>
      collectPulldOutcomeTelemetryFromGitHub({
        repositories: ['harlan-zw/harlan-agent-kit'],
        now: () => now,
        read: async (path) => {
          if (path.includes('/pulls?state=closed')) {
            return ok([
              {
                number: 700,
                title: 'fix: regression from #4',
                body: 'Fixes regression from #4.',
                created_at: hoursAgo(8),
                updated_at: hoursAgo(6),
                closed_at: hoursAgo(6),
                merged_at: hoursAgo(6),
                auto_merge: null,
                labels: [],
              },
            ])
          }
          if (path === '/repos/harlan-zw/harlan-agent-kit/pulls/4')
            return ok(targetPayload)
          if (path.endsWith('/reviews?per_page=100') || path.endsWith('/comments?per_page=100') || path.endsWith('/commits?per_page=100'))
            return ok([])
          return err(`Unexpected path: ${path}`)
        },
      })

    // Missing merged_at without explicit unmerged confirmation must degrade to incomplete (never Ok).
    const missingMergedAt = await runFixForwardWithTargetPayload({
      number: 4,
      title: 'feat: payload omits merged_at',
      body: '',
      created_at: daysAgo(46),
      updated_at: daysAgo(45),
      closed_at: daysAgo(45),
      auto_merge: null,
      labels: [],
    })
    expect(missingMergedAt.status).toBe('incomplete')
    expect(missingMergedAt.last7Days.fixForwardCount).toBe(0)
    const missingStore = seedDatabase(() => {})
    const missingEvidence = collectAgentRetroEvidence(missingStore, now, missingMergedAt)
    missingStore.close()
    expect(missingEvidence.outcomeHealth.circuitBreaker._tag).toBe('Unavailable')

    // Unparseable merged_at and contradictory merged: true with merged_at: null must also mark incomplete.
    const invalidMergedAt = await runFixForwardWithTargetPayload({
      number: 4,
      title: 'feat: invalid merged_at',
      body: '',
      created_at: daysAgo(46),
      merged_at: 'not-a-timestamp',
      auto_merge: null,
      labels: [],
    })
    expect(invalidMergedAt.status).toBe('incomplete')

    const contradictoryMerged = await runFixForwardWithTargetPayload({
      number: 4,
      title: 'feat: contradictory merged flag',
      body: '',
      created_at: daysAgo(46),
      merged: true,
      merged_at: null,
      auto_merge: null,
      labels: [],
    })
    expect(contradictoryMerged.status).toBe('incomplete')

    // Explicitly unmerged target (merged: false, merged_at: null) has known merge status -> complete with 0 fix-forwards.
    const explicitlyUnmerged = await runFixForwardWithTargetPayload({
      number: 4,
      title: 'feat: closed without merge',
      body: '',
      state: 'closed',
      merged: false,
      created_at: daysAgo(46),
      closed_at: daysAgo(45),
      merged_at: null,
      auto_merge: null,
      labels: [],
    })
    expect(explicitlyUnmerged.status).toBe('complete')
    expect(explicitlyUnmerged.last7Days.fixForwardCount).toBe(0)

    // Direct aggregation also rejects fix-forward targets with unknown/invalid merge status.
    const aggregatedUnknown = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 701,
          title: 'feat: unknown merge status',
          body: '',
          createdAt: daysAgo(20),
          mergedAt: 'not-a-timestamp',
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 702,
          title: 'fix: regression from #701',
          body: 'Fixes regression from #701.',
          createdAt: hoursAgo(8),
          mergedAt: hoursAgo(6),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(7),
          humanCommitAfterReady: false,
        },
      ],
    })
    expect(aggregatedUnknown.status).toBe('incomplete')
    expect(aggregatedUnknown.last7Days.fixForwardCount).toBe(0)
    expect(aggregatedUnknown.reason).toContain('harlan-zw/harlan-agent-kit#702')
  })

  it('deduplicates SHA index entries by PR identity so duplicate snapshots of one PR never erase a valid revert', () => {
    const duplicateSnapshots = aggregatePulldOutcomeTelemetry({
      now,
      status: 'complete',
      humanCommitsMeasured: true,
      reviewHistoryMeasured: true,
      pullRequests: [
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 710,
          title: 'feat: auto-merged PR in main list',
          body: '',
          createdAt: hoursAgo(30),
          mergedAt: hoursAgo(28),
          mergeCommitSha: 'c0ffee1234567890abcdef12',
          headSha: 'bada551234567890abcdef12',
          githubAutoMerge: true,
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(29),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 711,
          title: 'Revert "feat: auto-merged PR in main list"',
          body: 'This reverts commit c0ffee1234567890abcdef12.',
          createdAt: hoursAgo(12),
          mergedAt: hoursAgo(10),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(11),
          humanCommitAfterReady: false,
        },
        {
          repository: 'harlan-zw/harlan-agent-kit',
          number: 712,
          title: 'Revert "feat: auto-merged PR via headSha"',
          body: 'This reverts commit bada551234.',
          createdAt: hoursAgo(8),
          mergedAt: hoursAgo(6),
          reviewRounds: 1,
          firstReviewStartedAt: hoursAgo(7),
          humanCommitAfterReady: false,
        },
      ],
      externalRevertTargets: [
        {
          repository: 'Harlan-ZW/harlan-agent-kit',
          number: 710,
          title: 'feat: auto-merged PR duplicate snapshot',
          body: '',
          createdAt: hoursAgo(30),
          mergedAt: hoursAgo(28),
          mergeCommitSha: 'c0ffee1234567890abcdef12',
          headSha: 'bada551234567890',
          githubAutoMerge: true,
        },
      ],
    })
    expect(duplicateSnapshots.status).toBe('complete')
    expect(duplicateSnapshots.last7Days).toMatchObject({
      mergedCount: 3,
      revertCount: 2,
      revertedAutoMergedCount: 2,
    })
  })
})
