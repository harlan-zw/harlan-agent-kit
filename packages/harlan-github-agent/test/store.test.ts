import type { ReviewGates } from '../src/types.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentProfile, CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { MAXIMUM_RECOVERY_ATTEMPTS } from '../src/failure.ts'
import { repositoryQuarantineReason } from '../src/github-write-gate.ts'
import { routineReportCommand } from '../src/routine-report-controller.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []
const temporaryDirectories: string[] = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  temporaryDirectories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
})

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

function passedReviewGates(): ReviewGates {
  return {
    merge: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'mergeability',
          sha256: 'b'.repeat(64),
        },
      ],
    },
    review: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'review',
          sha256: 'c'.repeat(64),
        },
      ],
    },
    ci: {
      _tag: 'Passed',
      evidence: [
        {
          label: 'required-ci',
          sha256: 'e'.repeat(64),
        },
      ],
    },
  }
}

describe('journal store', () => {
  it('does not enqueue retired local adversarial_review tasks on PR observation', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ pullRequestReview: true }),
    ], '2026-09-02T00:00:00.000Z')
    store.recordObservation({
      externalId: 'clean-pr-no-local-review',
      observedAt: '2026-09-02T00:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'harlan-zw', mergeState: 'clean' }),
    })

    expect(store.claimNextAdversarialReviewTask('reviewer', '2026-09-02T00:02:00.000Z', 60_000)).toBeNull()
    expect(store.listTasks().filter(task => task.kind === 'adversarial_review')).toEqual([])
    expect(store.getDashboardSnapshot('2026-09-02T00:02:00.000Z').queue).toEqual([])
  })

  it('holds write-dependent Tasks until repository writes are enabled', () => {
    const repository = repositoryMapping()
    const mutationStore = openJournalStore(':memory:', true)
    stores.push(mutationStore)
    mutationStore.syncRepositories([repository], '2026-09-02T00:00:00.000Z')
    mutationStore.recordObservation({
      externalId: 'quarantined-conflict',
      observedAt: '2026-09-02T00:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    expect(mutationStore.claimNextConflictTask('conflict-worker', '2026-09-02T00:02:00.000Z', 60_000)).toBeNull()

    mutationStore.setRepositoryWritesEnabled(repository.github, true)

    expect(mutationStore.claimNextConflictTask('conflict-worker', '2026-09-02T00:03:00.000Z', 60_000)).not.toBeNull()

    const triageStore = openJournalStore(':memory:', true)
    stores.push(triageStore)
    triageStore.syncRepositories([repository], '2026-09-02T00:00:00.000Z')
    triageStore.recordObservation({
      externalId: 'quarantined-triage',
      observedAt: '2026-09-02T00:01:01.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })

    expect(triageStore.claimNextIssueTriageTask('triage-worker', '2026-09-02T00:02:00.000Z', 60_000)).toBeNull()

    triageStore.setRepositoryWritesEnabled(repository.github, true)

    expect(triageStore.claimNextIssueTriageTask('triage-worker', '2026-09-02T00:03:00.000Z', 60_000)).not.toBeNull()
  })

  it('defers a running Task without an Incident when repository writes are disabled', () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-09-02T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    store.recordObservation({
      externalId: 'disabled-during-triage',
      observedAt: '2026-09-02T00:01:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const task = store.claimNextIssueTriageTask('triage-worker', '2026-09-02T00:02:00.000Z', 60_000)
    if (task === null)
      throw new Error('Expected a triage Task.')

    store.setRepositoryWritesEnabled(repository.github, false)

    expect(store.failWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-09-02T00:02:01.000Z',
      reason: repositoryQuarantineReason(repository.github),
    })).toBe('Retrying')
    expect(store.getDashboardSnapshot('2026-09-02T00:02:02.000Z').tasks)
      .toContainEqual(expect.objectContaining({
        id: task.id,
        state: { _tag: 'Queued' },
      }))
    expect(store.listIncidents()).toEqual([])
  })

  it.each(['owned', 'maintained'] as const)('defers an %s Publication when repository writes are disabled', (ownership) => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const repository = repositoryMapping({ ownership })
    store.syncRepositories([repository], '2026-09-02T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    store.recordObservation({
      externalId: 'disabled-during-publication',
      observedAt: '2026-09-02T00:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('conflict-worker', '2026-09-02T00:02:00.000Z', 60_000)
    if (task === null)
      throw new Error('Expected a conflict resolution Task.')
    if (task.pullRequest.baseRef === undefined)
      throw new Error('Expected a base branch.')
    const staged = store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-09-02T00:02:01.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'resolved-commit',
        baseSha: task.pullRequest.baseSha,
        baseRef: task.pullRequest.baseRef,
        expectedHeadSha: task.pullRequest.headSha,
        headRef: task.pullRequest.headRef,
        artifactRef: 'resolved-artifact',
        patchDigest: 'resolved-patch',
        changedFiles: 1,
      },
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimNextPublication('publisher', '2026-09-02T00:02:02.000Z', 60_000)
    if (command === null)
      throw new Error('Expected a Publication.')

    store.setRepositoryWritesEnabled(repository.github, false)

    expect(store.failPublication({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-09-02T00:02:03.000Z',
      reason: repositoryQuarantineReason(repository.github),
    })).toBe('Retrying')
    expect(store.claimNextPublication('publisher', '2026-09-02T00:02:04.000Z', 60_000)).toBeNull()
    expect(store.listIncidents()).toEqual([])

    store.setRepositoryWritesEnabled(repository.github, true)

    expect(store.claimNextPublication('publisher', '2026-09-02T00:02:05.000Z', 60_000)).not.toBeNull()
  })

  it('includes Routines and their recent runs in the dashboard snapshot', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-28T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'Australia/Melbourne',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-28T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-28T21:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-28T21:00:00.000Z',
    })
    if (run === null)
      throw new Error('Expected a Routine run.')

    const snapshot = store.getDashboardSnapshot('2026-08-28T21:00:01.000Z')

    expect(snapshot.routines).toEqual([
      expect.objectContaining({ id: routine.id, name: 'sentry-checkin' }),
    ])
    expect(snapshot.routineRuns).toEqual([
      expect.objectContaining({
        id: run.id,
        state: { _tag: 'Queued' },
      }),
    ])
  })

  it('keeps retired Routine Runs visible in the dashboard history', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-28T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'UTC',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-28T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-28T07:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-28T07:00:01.000Z',
    })
    if (run === null)
      throw new Error('Expected a stored Routine run.')
    store.syncRoutines({
      repository: routine.repository,
      specSha: 'def456',
      entries: [],
      at: '2026-08-28T08:00:00.000Z',
    })

    expect(store.getDashboardSnapshot('2026-08-28T08:00:01.000Z').routineRuns)
      .toContainEqual(expect.objectContaining({ id: run.id, mode: 'report' }))
  })

  it('exposes each Routine run report state in the dashboard snapshot', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-28T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'Australia/Melbourne',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-28T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-28T21:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-28T21:00:00.000Z',
    })
    if (run === null)
      throw new Error('Expected a Routine run.')
    {
      const task = store.claimNextRoutineRun('scanner', '2026-08-28T21:00:00.500Z', 45 * 60_000)
      if (task === null || task.id !== run.id)
        throw new Error('Expected a queued Routine run.')
      store.completeRoutineRun({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: '2026-08-28T21:00:01.000Z',
        evidence: 'No open Sentry issues.',
      })
    }

    expect(store.getDashboardSnapshot('2026-08-28T21:00:01.000Z').routineRuns[0]?.reportState).toBeNull()

    store.stageRoutineReport({
      command: routineReportCommand({
        repository: routine.repository,
        routineId: routine.id,
        routineName: routine.name,
        run: { id: run.id, scheduledFor: run.scheduledFor },
        report: {
          _tag: 'Scanned',
          evidence: 'No open Sentry issues.',
          tally: {
            found: 0,
            fresh: 0,
            known: 0,
            outsideScope: 0,
            oversized: null,
            fingerprints: [],
          },
        },
      }),
      at: '2026-08-28T21:00:02.000Z',
    })
    expect(store.getDashboardSnapshot('2026-08-28T21:00:03.000Z').routineRuns[0]?.reportState).toBe('Pending')

    store.setRepositoryWritesEnabled(routine.repository, true)
    const command = store.claimNextRoutineReport('reporter-1', '2026-08-28T21:00:04.000Z', 60_000)
    if (command === null)
      throw new Error('Expected a claimed Routine report.')
    expect(store.getDashboardSnapshot('2026-08-28T21:00:05.000Z').routineRuns[0]?.reportState).toBe('Running')

    store.completeRoutineReport({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-28T21:00:06.000Z',
      commentId: 1234,
      trackingIssueNumber: 42,
    })
    expect(store.getDashboardSnapshot('2026-08-28T21:00:07.000Z').routineRuns[0]?.reportState).toBe('Published')
  })

  it('supersedes failed Issue triage when the issue becomes a Routine tracking issue', () => {
    const store = createStore()
    const repository = repositoryMapping()
    const trackingIssue = issueItem({
      number: 42,
      author: 'harlan-github-agent[bot]',
      routineFiled: true,
    })
    store.syncRepositories([repository], '2026-08-28T00:00:00.000Z')
    store.recordObservation({
      externalId: 'routine-tracking-issue-before-registration',
      observedAt: '2026-08-28T00:01:00.000Z',
      source: 'poll',
      subject: trackingIssue,
    })
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-28T00:01:0${attempt}.000Z`
      const task = store.claimNextIssueTriageTask(`triage-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected Issue triage attempt ${attempt}.`)
      store.failWorkerTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before triage started.',
      })
    }
    expect(store.listIncidents()).toHaveLength(1)

    const [routine] = store.syncRoutines({
      repository: repository.github,
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'Australia/Melbourne',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-28T00:02:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-28T07:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-28T07:00:00.000Z',
    })
    if (run === null)
      throw new Error('Expected a Routine run.')
    {
      const task = store.claimNextRoutineRun('scanner', '2026-08-28T07:00:00.500Z', 45 * 60_000)
      if (task === null || task.id !== run.id)
        throw new Error('Expected a queued Routine run.')
      store.completeRoutineRun({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: '2026-08-28T07:00:01.000Z',
        evidence: 'No open Sentry issues.',
      })
    }
    store.stageRoutineReport({
      command: routineReportCommand({
        repository: routine.repository,
        routineId: routine.id,
        routineName: routine.name,
        run: { id: run.id, scheduledFor: run.scheduledFor },
        report: {
          _tag: 'Scanned',
          evidence: 'No open Sentry issues.',
          tally: {
            found: 0,
            fresh: 0,
            known: 0,
            outsideScope: 0,
            oversized: null,
            fingerprints: [],
          },
        },
      }),
      at: '2026-08-28T07:00:01.000Z',
    })
    store.setRepositoryWritesEnabled(repository.github, true)
    const report = store.claimNextRoutineReport('reporter', '2026-08-28T07:00:02.000Z', 60_000)
    if (report === null)
      throw new Error('Expected a Routine report.')
    store.completeRoutineReport({
      commandId: report.id,
      workerId: report.workerId,
      fence: report.fence,
      at: '2026-08-28T07:00:03.000Z',
      commentId: 1234,
      trackingIssueNumber: trackingIssue.number,
    })

    store.recordObservation({
      externalId: 'routine-tracking-issue-after-registration',
      observedAt: '2026-08-28T07:01:00.000Z',
      source: 'poll',
      subject: trackingIssue,
    })

    expect(store.listIncidents()).toEqual([])
  })

  it('persists Pause and reports when restart is safe', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-github-agent-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'journal.sqlite')
    const store = openJournalStore(path)

    expect(store.getAgentControl()).toEqual({ _tag: 'Running' })
    expect(store.pauseAgents('2026-08-13T01:00:00.000Z')).toEqual({
      _tag: 'Paused',
      pausedAt: '2026-08-13T01:00:00.000Z',
    })
    expect(store.getDashboardSnapshot('2026-08-13T01:00:01.000Z').agentControl).toEqual({
      _tag: 'Paused',
      pausedAt: '2026-08-13T01:00:00.000Z',
      safeToRestart: true,
    })
    store.close()

    const reopened = openJournalStore(path)
    stores.push(reopened)
    expect(reopened.getAgentControl()).toEqual({
      _tag: 'Paused',
      pausedAt: '2026-08-13T01:00:00.000Z',
    })
    expect(reopened.resumeAgents('2026-08-13T01:00:02.000Z')).toEqual({ _tag: 'Running' })
  })

  it('reports restart unsafe until active work and publication finish', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'pause-active-work',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    expect(store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)).not.toBeNull()

    store.pauseAgents('2026-08-13T01:01:01.000Z')

    expect(store.getDashboardSnapshot('2026-08-13T01:01:02.000Z').agentControl).toEqual({
      _tag: 'Paused',
      pausedAt: '2026-08-13T01:01:01.000Z',
      safeToRestart: false,
    })
  })

  it('allows restart after a dead Task lease expires', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'restart-expired-task',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    expect(store.claimNextConflictTask('conflict-1', '2026-08-13T01:01:00.000Z', 60_000)).not.toBeNull()

    expect(store.prepareForRestart('2026-08-13T01:01:59.999Z')).toBe(false)
    expect(store.prepareForRestart('2026-08-13T01:02:00.000Z')).toBe(true)

    expect(store.recoverInterruptedAgentTasks('2026-08-13T01:02:01.000Z')).toBe(1)
    expect(store.claimNextConflictTask('conflict-2', '2026-08-13T01:02:02.000Z', 60_000)?.state.fence).toBe(2)
  })

  it('deduplicates one immutable observation', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const input = {
      externalId: 'delivery-1',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll' as const,
      subject: issueItem(),
    }

    expect(store.recordObservation(input)._tag).toBe('Inserted')
    expect(store.recordObservation(input)._tag).toBe('Duplicate')
    expect(store.getDashboardSnapshot(input.observedAt).items).toHaveLength(1)
  })

  it('keeps the same issue Revision when its Approval label changes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const first = store.recordObservation({
      externalId: 'issue-without-label',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })
    const labelled = store.recordObservation({
      externalId: 'issue-with-label',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject: issueItem({
        approvalLabels: ['review'],
      }),
    })

    if (first._tag !== 'Inserted')
      throw new Error('Expected the first issue Revision.')
    expect(labelled).toEqual({ _tag: 'Duplicate', revisionId: first.revisionId })
    expect(store.getDashboardSnapshot('2026-08-13T01:01:00.000Z').tasks).toEqual([
      expect.objectContaining({
        kind: 'issue_triage',
        state: { _tag: 'Queued' },
      }),
    ])
  })

  it('rejects one observation identity with different content', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')

    store.recordObservation({
      externalId: 'delivery-1',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'webhook',
      subject: issueItem(),
    })
    const result = store.recordObservation({
      externalId: 'delivery-1',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'webhook',
      subject: issueItem({ title: 'Different content' }),
    })

    expect(result._tag).toBe('Conflict')
  })

  it.each(['owned', 'maintained'] as const)('queues conflict resolution for a writable branch when ownership is %s', (ownership) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ ownership }),
    ], '2026-08-13T00:00:00.000Z')

    store.recordObservation({
      externalId: 'poll-pr-24',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').tasks).toEqual([
      expect.objectContaining({
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        state: { _tag: 'Queued' },
      }),
    ])
  })

  it('keeps an older current failed Task in the Queue after newer history passes the snapshot limit', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'failed-current-task',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    let failedTaskId = ''
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T01:00:0${attempt}.000Z`
      const task = store.claimNextConflictTask(`failed-worker-${attempt}`, at, 60_000)
      if (task === null)
        throw new Error(`Expected failed Task attempt ${attempt}.`)
      failedTaskId = task.id
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The mutation failed for an unknown reason.',
      })
    }

    for (let index = 0; index < 101; index += 1) {
      const observedAt = new Date(Date.parse('2026-08-13T02:00:00.000Z') + index * 1_000).toISOString()
      store.recordObservation({
        externalId: `newer-history-${index}`,
        observedAt,
        source: 'poll',
        subject: pullRequestItem({
          number: 25,
          url: 'https://github.com/harlan-zw/example/pull/25',
          headRef: 'fix/newer-history',
          headSha: `newer-head-${index}`,
          mergeState: 'clean',
          updatedAt: observedAt,
        }),
      })
    }

    const snapshot = store.getDashboardSnapshot('2026-08-13T03:00:00.000Z')
    expect(snapshot.tasks).toContainEqual(expect.objectContaining({
      id: failedTaskId,
      state: { _tag: 'Failed', reason: 'The mutation failed for an unknown reason.' },
    }))
    expect(snapshot.queue).toContainEqual(expect.objectContaining({
      number: 24,
      state: { _tag: 'ActionRequired', reason: 'The mutation failed for an unknown reason. Merge main into fix/broken-thing by hand.', work: 'conflict_resolution' },
    }))
  })

  it('names the policy that leaves maintained merge conflicts for Harlan', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ ownership: 'maintained', conflictResolution: false }),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'maintained-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Conflict resolution is off for harlan-zw/example. Set conflict_resolution: true for harlan-zw/example in the Service configuration, or merge main into fix/broken-thing by hand.',
      work: 'conflict_resolution',
    })
  })

  it('names the branch rule a conflict waits on instead of a switch that is on', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({
        writablePullRequestHeadPrefixes: ['feat/'],
      }),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'slashless',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ headRef: 'feat-funnel-steps' }),
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:01.000Z').queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Branch feat-funnel-steps does not start with feat/. Merge main into it by hand. Use a writable prefix for the next branch.',
      work: 'conflict_resolution',
    })
  })

  it('names a step when a cancelled conflict leaves no live Task', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.getDashboardSnapshot('2026-08-13T01:00:01.000Z').tasks.find(value => value.kind === 'resolve_conflict')
    if (task === undefined)
      throw new Error('Expected a conflict Task.')
    store.cancelTask({ taskId: task.id, at: '2026-08-13T01:00:02.000Z' })
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:00:03.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:04.000Z').queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'No conflict resolution is running for this head commit. Merge main into fix/broken-thing by hand. A new head commit starts another.',
      work: 'conflict_resolution',
    })
  })

  it('marks an Agent conflict stop as conflict resolution work', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker', '2026-08-13T01:00:01.000Z', 60_000)
    if (task === null)
      throw new Error('Expected a running conflict Task.')
    store.needsAttentionTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      reason: 'Intent is ambiguous. Merge main into fix/broken-thing by hand.',
      evidence: 'local fixture',
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:03.000Z').queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Intent is ambiguous. Merge main into fix/broken-thing by hand.',
      work: 'conflict_resolution',
    })
  })

  it('requeues conflict resolution when GitHub reports conflicts again', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const conflicting = pullRequestItem({ mergeState: 'conflicting' })
    store.recordObservation({
      externalId: 'conflicting-1',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: conflicting,
    })
    store.recordObservation({
      externalId: 'clean',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    store.recordObservation({
      externalId: 'conflicting-1',
      observedAt: '2026-08-13T01:02:00.000Z',
      source: 'poll',
      subject: conflicting,
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').queue[0]?.state).toEqual({
      _tag: 'Queued',
      work: 'conflict_resolution',
    })
  })

  it('requeues a re-conflict free of recovery budget', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const conflicting = pullRequestItem({ mergeState: 'conflicting' })
    let elapsed = 0
    const at = (): string => new Date(Date.parse('2026-08-13T01:00:00.000Z') + (elapsed += 1000)).toISOString()
    store.recordObservation({
      externalId: 'flapping',
      observedAt: at(),
      source: 'poll',
      subject: conflicting,
    })
    // More rounds than the recovery budget. GitHub changing its mind is not
    // the controller's failure, so none of these spend budget.
    for (let round = 0; round < MAXIMUM_RECOVERY_ATTEMPTS + 2; round += 1) {
      store.recordObservation({
        externalId: 'clean',
        observedAt: at(),
        source: 'poll',
        subject: pullRequestItem({ mergeState: 'clean' }),
      })
      store.recordObservation({
        externalId: 'flapping',
        observedAt: at(),
        source: 'poll',
        subject: conflicting,
      })
    }

    expect(store.getDashboardSnapshot(at()).queue[0]?.state).toEqual({
      _tag: 'Queued',
      work: 'conflict_resolution',
    })
  })

  it('does not requeue conflict work after branch authority is revoked', () => {
    const store = createStore()
    const mapping = repositoryMapping()
    store.syncRepositories([mapping], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem()
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    store.recordObservation({
      externalId: 'clean',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject: { ...subject, mergeState: 'clean' },
    })
    store.syncRepositories([
      {
        ...mapping,
        writablePullRequestHeadPrefixes: ['feat/'],
      },
    ], '2026-08-13T01:02:00.000Z')
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:03:00.000Z',
      source: 'poll',
      subject,
    })

    expect(store.claimNextConflictTask('worker', '2026-08-13T01:03:01.000Z', 60_000)).toBeNull()
  })

  it('does not claim queued conflict work after branch authority is revoked', () => {
    const store = createStore()
    const mapping = repositoryMapping()
    store.syncRepositories([mapping], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    store.syncRepositories([
      {
        ...mapping,
        writablePullRequestHeadPrefixes: ['feat/'],
      },
    ], '2026-08-13T01:01:00.000Z')

    expect(store.claimNextConflictTask('worker', '2026-08-13T01:01:01.000Z', 60_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:01:02.000Z').tasks[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Branch fix/broken-thing does not start with feat/. Merge main into it by hand. Use a writable prefix for the next branch.',
    })
  })

  it.each([
    'Verification requires a corrected test mock.',
    'The controller cannot write this pull request branch.',
  ])('preserves an Agent conflict blocker across unchanged polls: %s', (reason) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-10-29T00:00:00.000Z')
    const subject = pullRequestItem()
    store.recordObservation({
      externalId: 'first-conflict',
      observedAt: '2026-10-29T00:01:00.000Z',
      source: 'poll',
      subject,
    })
    const task = store.claimNextConflictTask('worker', '2026-10-29T00:01:01.000Z', 60_000)
    if (task === null)
      throw new Error('Expected a running conflict Task.')
    expect(store.needsAttentionTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-10-29T00:01:02.000Z',
      reason,
      evidence: 'local fixture',
    })).toBe(true)

    for (const second of ['03', '04', '05']) {
      const at = `2026-10-29T00:01:${second}.000Z`
      store.recordObservation({
        externalId: 'unchanged-conflict',
        observedAt: at,
        source: 'poll',
        subject,
      })
      expect(store.getDashboardSnapshot(at).tasks.find(value => value.id === task.id)?.state).toEqual({
        _tag: 'ActionRequired',
        reason,
      })
      expect(store.claimNextConflictTask('another-worker', at, 60_000)).toBeNull()
    }
  })

  it.each([false, true])('resumes conflict work after branch authority returns, blocked at claim: %s', (blockedAtClaim) => {
    const store = createStore()
    const mapping = repositoryMapping()
    const restricted = {
      ...mapping,
      writablePullRequestHeadPrefixes: ['feat/'],
    }
    store.syncRepositories([
      blockedAtClaim ? mapping : restricted,
    ], '2026-10-29T00:00:00.000Z')
    const subject = pullRequestItem()
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-10-29T00:01:00.000Z',
      source: 'poll',
      subject,
    })
    if (blockedAtClaim)
      store.syncRepositories([restricted], '2026-10-29T00:01:01.000Z')
    expect(store.claimNextConflictTask('worker', '2026-10-29T00:01:02.000Z', 60_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-10-29T00:01:03.000Z').tasks[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Branch fix/broken-thing does not start with feat/. Merge main into it by hand. Use a writable prefix for the next branch.',
    })

    store.syncRepositories([mapping], '2026-10-29T00:01:04.000Z')
    store.recordObservation({
      externalId: 'conflict',
      observedAt: '2026-10-29T00:01:05.000Z',
      source: 'poll',
      subject,
    })
    expect(store.claimNextConflictTask('worker', '2026-10-29T00:01:06.000Z', 60_000)).not.toBeNull()
  })

  it('stops requeueing a conflict whose publication keeps losing the base branch race', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    let elapsed = 0
    const at = (): string => new Date(Date.parse('2026-08-13T01:00:00.000Z') + (elapsed += 1000)).toISOString()
    store.recordObservation({
      externalId: 'base-race',
      observedAt: at(),
      source: 'poll',
      subject,
    })
    const supersededPublication = (): boolean => {
      const task = store.claimNextConflictTask('worker-1', at(), 600_000)
      if (task === null)
        return false
      const staged = store.stagePublication({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: at(),
        publication: {
          _tag: 'UpdatePullRequest',
          taskKind: 'resolve_conflict',
          pullRequestNumber: task.pullRequestNumber,
          commitSha: `merge-${elapsed}`,
          baseSha: task.pullRequest.baseSha,
          baseRef: 'main',
          expectedHeadSha: task.pullRequest.headSha,
          headRef: task.pullRequest.headRef,
          artifactRef: `refs/harlan-github-agent/publications/${elapsed}`,
          patchDigest: 'patch',
          changedFiles: 1,
        },
      })
      if (staged._tag !== 'Staged')
        throw new Error(`Expected a staged publication, got ${staged._tag}.`)
      const command = store.claimNextPublication('publisher-1', at(), 600_000)
      if (command === null)
        throw new Error('Expected a claimed publication.')
      store.supersedePublication({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: at(),
        reason: 'The base branch changed before publication.',
      })
      // The next poll still sees the same head commit conflicting.
      store.recordObservation({
        externalId: 'base-race',
        observedAt: at(),
        source: 'poll',
        subject,
      })
      return true
    }

    // Each lost race repeats one whole agent turn for the same head commit.
    // The first turn is free; every requeue after it spends one recovery.
    for (let round = 0; round < MAXIMUM_RECOVERY_ATTEMPTS + 1; round += 1)
      expect(supersededPublication()).toBe(true)

    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
    expect(store.getDashboardSnapshot(at()).queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'The base branch changed before publication. The controller resolved this conflict 6 times without publishing. Resolve it by hand, or push a new commit to the pull request.',
      work: 'conflict_resolution',
    })
    // A later poll of the same head commit must not wake it again.
    store.recordObservation({
      externalId: 'base-race',
      observedAt: at(),
      source: 'poll',
      subject,
    })
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
  })

  it('stops requeueing a pull request that conflicts again after every resolution', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    let elapsed = 0
    const at = (): string => new Date(Date.parse('2026-08-13T01:00:00.000Z') + (elapsed += 1000)).toISOString()
    // Every resolution publishes a merge commit, so the next poll sees a new
    // head that GitHub still reports as conflicting. Each head is a new
    // Revision with a fresh recovery budget, which is how one pull request
    // took 148 turns in two days.
    const observeConflict = (round: number): void => {
      store.recordObservation({
        externalId: `stale-${round}`,
        observedAt: at(),
        source: 'poll',
        subject: pullRequestItem({ mergeState: 'conflicting', headSha: `head-${round}` }),
      })
    }
    const resolveOnce = (): void => {
      const task = store.claimNextConflictTask('worker-1', at(), 600_000)
      if (task === null)
        throw new Error('Expected a running conflict task.')
      expect(store.completeTask({
        taskId: task.id,
        workerId: 'worker-1',
        fence: task.state.fence,
        at: at(),
        evidence: 'merged',
      })).toBe(true)
    }
    for (let round = 0; round < MAXIMUM_RECOVERY_ATTEMPTS; round += 1) {
      observeConflict(round)
      resolveOnce()
    }

    observeConflict(MAXIMUM_RECOVERY_ATTEMPTS)

    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
    expect(store.getDashboardSnapshot(at()).queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'The controller resolved this conflict 5 times in one day and the pull request conflicts again. Rebase it by hand.',
      work: 'conflict_resolution',
    })
    // The same head polled again must not wake it.
    store.recordObservation({
      externalId: `stale-${MAXIMUM_RECOVERY_ATTEMPTS}`,
      observedAt: at(),
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'conflicting', headSha: `head-${MAXIMUM_RECOVERY_ATTEMPTS}` }),
    })
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
  })

  it('keeps completed clean merges settled until changed base inputs become stable', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting', headSha: 'head-1', baseSha: 'base-1' })
    let elapsed = 0
    const at = (): string => new Date(Date.parse('2026-08-13T01:00:00.000Z') + (elapsed += 1000)).toISOString()
    store.recordObservation({
      externalId: 'clean-merge',
      observedAt: at(),
      source: 'poll',
      subject,
    })
    const task = store.claimNextConflictTask('worker-1', at(), 600_000)
    if (task === null)
      throw new Error('Expected a running conflict task.')
    const cleanMerge = JSON.stringify({
      _tag: 'CleanMerge',
      headSha: 'head-1',
      baseSha: 'base-1',
      baseRef: 'main',
    })

    expect(store.completeTask({
      taskId: task.id,
      workerId: 'worker-1',
      fence: task.state.fence,
      at: at(),
      evidence: cleanMerge,
    })).toBe(true)

    // GitHub keeps reporting the same stale state for the same head and base.
    store.recordObservation({
      externalId: 'clean-merge',
      observedAt: at(),
      source: 'poll',
      subject,
    })
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
    // A new Revision with the same head and base, such as a title edit, must not spend a turn either.
    store.recordObservation({
      externalId: 'clean-merge-renamed',
      observedAt: at(),
      source: 'poll',
      subject: { ...subject, title: 'Renamed' },
    })
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({
        scope: {
          _tag: 'Task',
          taskId: task.id,
          repository: 'harlan-zw/example',
          itemNumber: subject.number,
        },
        severity: 'warning',
        operation: 'resolve_conflict',
        occurrences: 1,
      }),
    ])

    // The base moved, so the merge must be redone and the stale warning closes.
    store.recordObservation({
      externalId: 'clean-merge-moved',
      observedAt: at(),
      source: 'poll',
      subject: { ...subject, baseSha: 'base-2' },
    })
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
    elapsed += 120_000
    expect(store.claimNextConflictTask('worker-1', at(), 600_000)?.pullRequest.baseSha).toBe('base-2')
    expect(store.listIncidents()).toEqual([])
  })

  it('keeps a manually cancelled task cancelled across later polls', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    store.recordObservation({
      externalId: 'cancelled-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)
    if (task === null)
      throw new Error('Expected a running conflict task.')

    expect(store.cancelTask({ taskId: task.id, at: '2026-08-13T01:02:00.000Z' })).toEqual({ _tag: 'Cancelled' })
    expect(store.heartbeatTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:01.000Z',
      leaseMilliseconds: 10_000,
    })).toBe(false)

    store.recordObservation({
      externalId: 'cancelled-conflict',
      observedAt: '2026-08-13T01:03:00.000Z',
      source: 'poll',
      subject,
    })
    expect(store.claimNextConflictTask('worker-2', '2026-08-13T01:04:00.000Z', 10_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:04:00.000Z').tasks.find(candidate => candidate.id === task.id)?.state).toEqual({
      _tag: 'Superseded',
      reason: 'Cancelled from the dashboard.',
    })
  })

  it('cancels current work when its pull request closes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    store.recordObservation({
      externalId: 'open-pull-request',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)
    if (task === null)
      throw new Error('Expected a running conflict task.')

    store.recordObservation({
      externalId: 'closed-pull-request',
      observedAt: '2026-08-13T01:02:00.000Z',
      source: 'poll',
      subject: { ...subject, state: 'closed', updatedAt: '2026-08-13T01:02:00.000Z' },
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').tasks.find(candidate => candidate.id === task.id)?.state).toEqual({
      _tag: 'Superseded',
      reason: 'The pull request closed.',
    })
    expect(store.cancelTask({ taskId: task.id, at: '2026-08-13T01:03:00.000Z' })).toEqual({ _tag: 'AlreadyCancelled' })
  })

  it.each([
    ['a transient failure', 'wt list returned an invalid worktree entry.', true],
    ['a permanent failure', 'The worker changed a file the merge did not touch: src/index.ts.', false],
  ])('requeues a failed conflict task on the next poll only after %s', (_name, reason, requeued) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem()
    store.recordObservation({
      externalId: 'conflict-recovery',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)
    if (task === null)
      throw new Error('Expected the conflict Task.')
    // Fail it until every attempt and every recovery is spent, so it is Failed
    // for good and only a poll can bring it back.
    const start = Date.parse('2026-08-13T01:02:00.000Z')
    const at = (step: number, offsetMs = 0): string => new Date(start + step * 3_600_000 + offsetMs).toISOString()
    let claimed: typeof task | null = task
    let step = 0
    while (claimed !== null && step < 90) {
      // Fail inside the lease, otherwise the claim simply expires and the
      // attempt is never counted.
      store.failTask({
        taskId: claimed.id,
        workerId: claimed.state.workerId,
        fence: claimed.state.fence,
        at: at(step, 5_000),
        reason,
      })
      step++
      claimed = store.claimNextConflictTask('worker-1', at(step), 10_000)
    }
    expect(claimed).toBeNull()

    store.recordObservation({
      externalId: 'conflict-recovery',
      observedAt: '2026-08-14T00:00:00.000Z',
      source: 'poll',
      subject,
    })

    expect(store.claimNextConflictTask('worker-1', '2026-08-14T00:01:00.000Z', 10_000) !== null).toBe(requeued)
  })

  it('cancels a conflict task before its commit is pushed', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'cancelled-publication',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)
    if (task === null)
      throw new Error('Expected a running conflict task.')
    expect(store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:01:01.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'merge123',
        baseSha: task.pullRequest.baseSha,
        baseRef: 'main',
        expectedHeadSha: task.pullRequest.headSha,
        headRef: task.pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/cancelled',
        patchDigest: 'patch',
        changedFiles: 1,
      },
    })._tag).toBe('Staged')

    expect(store.cancelTask({ taskId: task.id, at: '2026-08-13T01:02:00.000Z' })).toEqual({ _tag: 'Cancelled' })
    expect(store.claimNextPublication('publisher-1', '2026-08-13T01:02:01.000Z', 10_000)).toBeNull()
  })

  it('retries base movement without asking for attention', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    store.recordObservation({
      externalId: 'moving-base',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextConflictTask(`worker-${attempt}`, `2026-08-13T01:00:0${attempt}.000Z`, 10_000)
      if (task === null)
        throw new Error(`Expected conflict attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T01:00:0${attempt}.000Z`,
        reason: 'Fetched base branch no longer matches the claimed base commit SHA.',
      })
    }

    store.recordObservation({
      externalId: 'moving-base',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject,
    })
    expect(store.getDashboardSnapshot('2026-08-13T01:01:00.000Z').queue[0]?.state).toEqual({
      _tag: 'Queued',
      work: 'conflict_resolution',
    })
  })

  it('retries conflict verification after the patch buffer limit is repaired', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    store.recordObservation({
      externalId: 'large-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject,
    })
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextConflictTask(`worker-${attempt}`, `2026-08-13T01:00:0${attempt}.000Z`, 10_000)
      if (task === null)
        throw new Error(`Expected conflict attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T01:00:0${attempt}.000Z`,
        reason: 'Could not read the conflict resolution patch: ',
      })
    }

    store.recordObservation({
      externalId: 'large-conflict',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject,
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:01:00.000Z').queue[0]?.state).toEqual({
      _tag: 'Queued',
      work: 'conflict_resolution',
    })
  })

  it('stops requeueing a conflict that keeps failing for the same transient reason', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'conflicting' })
    let elapsed = 0
    const at = (): string => new Date(Date.parse('2026-08-13T01:00:00.000Z') + (elapsed += 1000)).toISOString()
    store.recordObservation({
      externalId: 'spinning-conflict',
      observedAt: at(),
      source: 'poll',
      subject,
    })
    // One round more than the recovery budget. Without a budget the planner
    // requeued this free of charge and the same failure ran forever.
    for (let round = 0; round < 6; round += 1) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const task = store.claimNextConflictTask('worker-1', at(), 600_000)
        if (task === null)
          break
        store.failTask({
          taskId: task.id,
          workerId: task.state.workerId,
          fence: task.state.fence,
          at: at(),
          reason: 'Could not list wt worktrees: spawn wt ENOENT',
        })
      }
      store.recordObservation({
        externalId: 'spinning-conflict',
        observedAt: at(),
        source: 'poll',
        subject,
      })
    }

    expect(store.claimNextConflictTask('worker-1', at(), 600_000)).toBeNull()
  })

  it('surfaces a running conflict Worker as live agent activity', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'running-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected a conflict resolution Task.')
    store.saveWorkerSession('harlan-zw/example', 24, 'conflict_resolution', 'session-1', '2026-08-13T01:01:05.000Z')
    expect(store.updateAgentProgress({
      taskId: task.id,
      taskKind: task.kind,
      workerId: 'worker-1',
      fence: task.state.fence,
      progress: { percent: 70, label: 'Running tests and checks' },
      at: '2026-08-13T01:01:30.000Z',
    })).toBe(true)

    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').agents).toEqual([
      expect.objectContaining({
        _tag: 'ActiveAgent',
        id: task.id,
        provider: 'codex',
        role: 'conflict_resolution',
        session: { _tag: 'Connected', id: 'session-1' },
        repository: 'harlan-zw/example',
        subjectKind: 'pull_request',
        itemNumber: 24,
        subjectUrl: 'https://github.com/harlan-zw/example/pull/24',
        progress: { percent: 70, label: 'Running tests and checks' },
        state: expect.objectContaining({ _tag: 'Working', workerId: 'worker-1' }),
      }),
    ])
    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').tasks)
      .toContainEqual(expect.objectContaining({
        id: task.id,
        progress: { percent: 70, label: 'Running tests and checks' },
      }))
  })

  it('keeps active agents in stable positions when progress changes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'active-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    store.recordObservation({
      externalId: 'active-issue',
      observedAt: '2026-08-13T01:00:01.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const conflict = store.claimNextConflictTask('conflict-worker', '2026-08-13T01:01:00.000Z', 600_000)
    const issue = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:02:00.000Z', 600_000)
    if (conflict === null || issue === null)
      throw new Error('Expected two active agents.')

    const before = store.getDashboardSnapshot('2026-08-13T01:02:01.000Z').agents.map(agent => agent.id)
    store.updateAgentProgress({
      taskId: conflict.id,
      taskKind: conflict.kind,
      workerId: 'conflict-worker',
      fence: conflict.state.fence,
      progress: { percent: 80, label: 'Fix verified' },
      at: '2026-08-13T01:03:00.000Z',
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:03:01.000Z').agents.map(agent => agent.id)).toEqual(before)
  })

  it('does not report a heartbeat as agent progress', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'triage-heartbeat',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const task = store.claimNextIssueTriageTask('triage-1', '2026-08-13T01:01:00.000Z', 45 * 60_000)
    if (task === null)
      throw new Error('Expected a running triage.')

    expect(store.heartbeatWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      leaseMilliseconds: 45 * 60_000,
    })).toBe(true)

    const active = store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').agents.find(agent => agent._tag === 'ActiveAgent' && agent.id === task.id)
    expect(active?.updatedAt).toBe('2026-08-13T01:01:00.000Z')
  })

  it('orders active work, approvals, and issue triage in the Queue without queuing retired reviews', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    store.recordObservation({
      externalId: 'review-ready',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ number: 23, mergeState: 'clean' }),
    })
    store.recordObservation({
      externalId: 'approval',
      observedAt: '2026-08-13T01:02:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ number: 25, author: 'contributor', mergeState: 'clean' }),
    })
    store.recordObservation({
      externalId: 'active',
      observedAt: '2026-08-13T01:03:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ number: 26 }),
    })
    store.claimNextConflictTask('worker-1', '2026-08-13T01:04:00.000Z', 600_000)

    expect(store.claimNextAdversarialReviewTask('reviewer-1', '2026-08-13T01:04:30.000Z', 600_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:05:00.000Z').queue.map(entry => ({
      number: entry.number,
      position: entry.position,
      state: entry.state,
    }))).toEqual([
      {
        number: 26,
        position: 1,
        state: expect.objectContaining({ _tag: 'Active' }),
      },
      {
        number: 25,
        position: 2,
        state: { _tag: 'AwaitingApproval', kind: 'review' },
      },
      {
        number: 12,
        position: 3,
        state: { _tag: 'Queued', work: 'issue_triage' },
      },
    ])
  })

  it('reads the completed issue triage evidence back by Revision', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue-triage',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected an issue triage Task.')
    const evidence = JSON.stringify({ _tag: 'READY_TO_IMPLEMENT', summary: 'The parser drops the last byte.' })

    expect(store.getIssueTriageEvidence('harlan-zw/example', 12, task.revisionId)).toBeNull()
    store.completeWorkerTask({
      taskId: task.id,
      workerId: 'issue-worker',
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence,
    })

    expect(store.getIssueTriageEvidence('harlan-zw/example', 12, task.revisionId)).toBe(evidence)
    expect(store.getIssueTriageEvidence('harlan-zw/example', 12, 'other-revision')).toBeNull()
  })

  it('holds outside contributor issue triage until Approval, then continues into work on its own', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'issue-triage',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')

    expect(store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:01:00.000Z').queue).toEqual([
      expect.objectContaining({
        number: 12,
        state: { _tag: 'AwaitingApproval', kind: 'issue_triage' },
      }),
    ])
    expect(store.isIssueApprovalPending('harlan-zw/example', 12, observed.revisionId)).toBe(true)
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:01:01.000Z',
    })).toEqual({
      _tag: 'Approved',
      work: 'issue_triage',
      taskId: expect.any(String),
    })
    expect(store.isIssueApprovalPending('harlan-zw/example', 12, observed.revisionId)).toBe(false)

    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:02.000Z', 600_000)
    if (task === null)
      throw new Error('Expected an issue triage Task.')
    store.saveWorkerSession('harlan-zw/example', 12, 'issue_triage', 'issue-session', '2026-08-13T01:01:05.000Z')
    expect(store.completeWorkerTask({
      taskId: task.id,
      workerId: 'issue-worker',
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })).toBe(true)

    // One Approval covers the whole path. Nothing waits on a person again.
    expect(store.getDashboardSnapshot('2026-08-13T01:02:01.000Z').queue).toEqual([
      expect.objectContaining({
        number: 12,
        state: { _tag: 'Queued', work: 'issue_work' },
      }),
    ])
    const work = store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:02.000Z', 600_000)
    expect(work).toEqual(expect.objectContaining({ kind: 'issue_work', issueNumber: 12, revisionId: task.revisionId }))
    expect(store.getWorkerSession('harlan-zw/example', 12, 'issue_triage')).toBe('issue-session')
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:02:03.000Z',
    })).toEqual({ _tag: 'Duplicate', work: 'issue_work', taskId: work?.id })
  })

  it.each(['owned', 'maintained'] as const)('keeps every open %s issue visible for Approval', (ownership) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ ownership }),
    ], '2026-08-13T00:00:00.000Z')
    for (let number = 1; number <= 101; number += 1) {
      const observedAt = new Date(Date.parse('2026-08-13T01:00:00.000Z') + number * 1_000).toISOString()
      store.recordObservation({
        externalId: `outside-issue-${number}`,
        observedAt,
        source: 'poll',
        subject: issueItem({ number, url: `https://github.com/harlan-zw/example/issues/${number}`, updatedAt: observedAt }),
      })
    }

    const snapshot = store.getDashboardSnapshot('2026-08-13T02:00:00.000Z')
    expect(snapshot.items).toContainEqual(expect.objectContaining({ kind: 'issue', number: 1 }))
    expect(snapshot.queue).toContainEqual(expect.objectContaining({
      number: 1,
      state: { _tag: 'AwaitingApproval', kind: 'issue_triage' },
    }))
    expect(store.claimNextIssueTriageTask('issue-worker', '2026-08-13T02:01:00.000Z', 60_000)).toBeNull()

    const oldest = snapshot.items.find(item => item.kind === 'issue' && item.number === 1)
    if (oldest === undefined)
      throw new Error('Expected the oldest open issue.')
    expect(store.approveIssue({
      repository: oldest.repository,
      issueNumber: oldest.number,
      revisionId: oldest.revisionId,
      at: '2026-08-13T02:01:01.000Z',
    })).toEqual({
      _tag: 'Approved',
      work: 'issue_triage',
      taskId: expect.any(String),
    })
    expect(store.claimNextIssueTriageTask('issue-worker', '2026-08-13T02:01:02.000Z', 60_000))
      .toEqual(expect.objectContaining({ kind: 'issue_triage', issueNumber: 1, revisionId: oldest.revisionId }))
    expect(store.claimNextIssueTriageTask('another-worker', '2026-08-13T02:01:03.000Z', 60_000)).toBeNull()
  })

  it('records a triage comment GitHub accepted after the lease ran out', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'slow-issue-triage-comment',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected an issue triage Task.')
    const staged = store.stageIssueTriageComment({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      revisionId: observed.revisionId,
      body: '<!-- harlan-agent-kit:issue-triage -->\nTriage result.',
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    // Two minutes of lease, and GitHub answers twelve minutes later.
    const command = store.claimIssueTriageComment(staged.commandId, 'comment-controller', '2026-08-13T01:02:01.000Z', 120_000)
    if (command === null)
      throw new Error('Expected an issue triage comment command.')

    expect(store.completeIssueTriageComment({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-13T01:16:00.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/issues/12#issuecomment-42',
    })).toBe(true)
  })

  it('quarantines a newly discovered repository until a person enables writes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')

    // Discovery admitted it. Nothing has trusted it to write yet.
    expect(store.mayWriteRepository('harlan-zw/example')).toBe(false)
    expect(store.mayWriteRepository('nuxt/nuxt')).toBe(false)
    expect(store.getDashboardSnapshot('2026-08-13T00:01:00.000Z').repositories[0]?.writesEnabled).toBe(false)

    expect(store.setRepositoryWritesEnabled('harlan-zw/example', true)).toBe(true)
    expect(store.mayWriteRepository('harlan-zw/example')).toBe(true)
    expect(store.getDashboardSnapshot('2026-08-13T00:02:00.000Z').repositories[0]?.writesEnabled).toBe(true)

    expect(store.setRepositoryWritesEnabled('harlan-zw/example', false)).toBe(true)
    expect(store.mayWriteRepository('harlan-zw/example')).toBe(false)
    expect(store.setRepositoryWritesEnabled('nuxt/nuxt', true)).toBe(false)
  })

  it('stores one durable issue triage comment', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'issue-triage-comment',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected an issue triage Task.')

    const staged = store.stageIssueTriageComment({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      revisionId: observed.revisionId,
      body: '<!-- harlan-agent-kit:issue-triage -->\nTriage result.',
    })
    expect(staged).toEqual({
      _tag: 'Staged',
      commandId: expect.any(String),
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimIssueTriageComment(staged.commandId, 'comment-controller', '2026-08-13T01:02:01.000Z', 600_000)
    expect(command).toEqual(expect.objectContaining({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      commentId: null,
      body: '<!-- harlan-agent-kit:issue-triage -->\nTriage result.',
    }))
    if (command === null)
      throw new Error('Expected an issue triage comment command.')
    expect(store.completeIssueTriageComment({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-13T01:02:02.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/issues/12#issuecomment-42',
    })).toBe(true)
    expect(store.completeWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:03.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })).toBe(true)

    const changed = store.recordObservation({
      externalId: 'issue-triage-comment-rerun',
      observedAt: '2026-08-13T02:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw', title: 'Changed issue', updatedAt: '2026-08-13T02:00:00.000Z' }),
    })
    if (changed._tag !== 'Inserted')
      throw new Error('Expected a changed issue Revision.')
    const rerun = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T02:01:00.000Z', 600_000)
    if (rerun === null)
      throw new Error('Expected a rerun issue triage Task.')
    const restaged = store.stageIssueTriageComment({
      taskId: rerun.id,
      workerId: rerun.state.workerId,
      fence: rerun.state.fence,
      at: '2026-08-13T02:02:00.000Z',
      revisionId: changed.revisionId,
      body: '<!-- harlan-agent-kit:issue-triage -->\nUpdated triage result.',
    })
    if (restaged._tag === 'Rejected')
      throw new Error(restaged.reason)
    expect(store.claimIssueTriageComment(restaged.commandId, 'comment-controller', '2026-08-13T02:02:01.000Z', 600_000))
      .toEqual(expect.objectContaining({ commentId: 42 }))
  })

  it('stages a triage comment after the Running label moved updatedAt', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'label-bumped-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected an issue triage Task.')

    // The Running label write bumps GitHub's updatedAt without changing any
    // Revision content, and the next observation carries the new timestamp.
    store.recordObservation({
      externalId: 'label-bumped-issue-again',
      observedAt: '2026-08-13T01:01:30.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw', updatedAt: '2026-08-13T01:01:30.000Z' }),
    })

    const staged = store.stageIssueTriageComment({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:10:00.000Z',
      revisionId: observed.revisionId,
      body: '<!-- harlan-agent-kit:issue-triage -->\nTriage result.',
    })
    expect(staged).toEqual({
      _tag: 'Staged',
      commandId: expect.any(String),
    })
  })

  it('queues trusted author Issue work only after Ready to implement triage', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'trusted-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const triage = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (triage === null)
      throw new Error('Expected issue triage.')

    expect(store.completeWorkerTask({
      taskId: triage.id,
      workerId: 'issue-worker',
      fence: triage.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })).toBe(true)

    expect(store.getDashboardSnapshot('2026-08-13T01:02:01.000Z').queue).toEqual([
      expect.objectContaining({
        number: 12,
        state: { _tag: 'Queued', work: 'issue_work' },
      }),
    ])
    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:02.000Z', 600_000)).toEqual(
      expect.objectContaining({ kind: 'issue_work', issueNumber: 12, revisionId: triage.revisionId }),
    )
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: triage.revisionId,
      at: '2026-08-13T01:02:03.000Z',
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'ApprovalNotRequired' },
    })
  })

  it('holds issue work when its repository reaches the pull request limit', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ maxOpenPullRequests: 1 }),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'limited-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const triage = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (triage === null)
      throw new Error('Expected issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })

    // Somebody else's open pull request is not work waiting on Harlan, so the
    // limit ignores it and Issue work still starts.
    store.recordObservation({
      externalId: 'human-pull-request',
      observedAt: '2026-08-13T01:02:00.500Z',
      source: 'poll',
      subject: pullRequestItem({ number: 99, mergeState: 'clean', controllerOwned: false }),
    })

    const pullRequest = pullRequestItem({ mergeState: 'clean', controllerOwned: true })
    store.recordObservation({
      externalId: 'open-pull-request',
      observedAt: '2026-08-13T01:02:01.000Z',
      source: 'poll',
      subject: pullRequest,
    })

    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:02.000Z', 600_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:02:03.000Z').queue).toContainEqual(expect.objectContaining({
      number: 12,
      state: {
        _tag: 'ActionRequired',
        reason: 'harlan-zw/example has 1 open automated pull request; its limit is 1. Merge or close a pull request to start Issue work.',
      },
    }))

    store.recordObservation({
      externalId: 'closed-pull-request',
      observedAt: '2026-08-13T01:02:04.000Z',
      source: 'poll',
      subject: { ...pullRequest, state: 'closed', updatedAt: '2026-08-13T01:02:04.000Z' },
    })
    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:05.000Z', 600_000)).toEqual(
      expect.objectContaining({ kind: 'issue_work', issueNumber: 12 }),
    )
  })

  it('allows approved issue work in an explicitly configured maintained repository', () => {
    const store = createStore()
    const mapping = repositoryMapping({
      github: 'nuxt/scripts',
      ownership: 'maintained',
      conflictResolution: false,
    })
    store.syncRepositories([mapping], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'maintained-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ repository: 'nuxt/scripts' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue.')

    expect(store.getDashboardSnapshot('2026-08-13T01:00:01.000Z').queue).toContainEqual(expect.objectContaining({
      repository: 'nuxt/scripts',
      number: 12,
      state: { _tag: 'AwaitingApproval', kind: 'issue_triage' },
    }))
    expect(store.approveIssue({
      repository: 'nuxt/scripts',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:00:02.000Z',
    })).toEqual({
      _tag: 'Approved',
      work: 'issue_triage',
      taskId: expect.any(String),
    })
    const triage = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (triage === null)
      throw new Error('Expected issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:03.000Z', 600_000)).toEqual(
      expect.objectContaining({ kind: 'issue_work', issueNumber: 12, repositoryMapping: mapping }),
    )
  })

  it('plans explicitly enabled Issue work through personal authentication', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({
        github: 'nuxt/scripts',
        authentication: 'user',
        ownership: 'maintained',
        conflictResolution: false,
      }),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'user-authenticated-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ repository: 'nuxt/scripts', author: 'harlan-zw' }),
    })

    expect(store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)).toEqual(
      expect.objectContaining({ kind: 'issue_triage', issueNumber: 12 }),
    )
  })

  it.each(['READY_TO_SPEC', 'NEEDS_INFO', 'WAIT_TO_IMPLEMENT'] as const)('does not queue issue work for the %s route', (route) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: `issue-${route}`,
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:00:01.000Z',
    })).toEqual({
      _tag: 'Approved',
      work: 'issue_triage',
      taskId: expect.any(String),
    })
    const task = store.claimNextIssueTriageTask('issue-worker', '2026-08-13T01:01:00.000Z', 600_000)
    if (task === null)
      throw new Error('Expected issue triage.')

    store.completeWorkerTask({
      taskId: task.id,
      workerId: 'issue-worker',
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({ _tag: route }),
    })

    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:02:01.000Z', 600_000)).toBeNull()
    expect(store.isIssueApprovalPending('harlan-zw/example', 12, observed.revisionId)).toBe(false)
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:02:02.000Z',
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'NothingToStart' },
    })
  })

  it('requires attention when the pull request branch is outside authority', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')

    store.recordObservation({
      externalId: 'poll-pr-24',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ headRepository: 'contributor/example' }),
    })

    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').tasks[0]?.state._tag).toBe('ActionRequired')
  })

  it('queues conflict resolution for an approved outside contributor fork', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'approved-fork-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'contributor', headRepository: 'contributor/example' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    expect(store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      kind: 'review',
      at: '2026-08-13T01:01:00.000Z',
    })).toEqual({
      _tag: 'Approved',
      approval: { _tag: 'ReviewApproved', approvedAt: '2026-08-13T01:01:00.000Z' },
    })
    expect(store.recordObservation({
      externalId: 'approved-fork-conflict',
      observedAt: '2026-08-13T01:02:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'contributor', headRepository: 'contributor/example' }),
    })).toEqual(expect.objectContaining({ _tag: 'Duplicate' }))

    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').queue[0]?.state).toEqual({
      _tag: 'Queued',
      work: 'conflict_resolution',
    })
    expect(store.claimNextConflictTask('worker-1', '2026-08-13T01:02:01.000Z', 10_000)).not.toBeNull()
  })

  it('requires Revision-bound Review and repair approval for an outside contributor', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'outside-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'contributor', mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').items[0]).toEqual(expect.objectContaining({
      approval: { _tag: 'ReviewRequired' },
    }))
    expect(store.recordReviewRun({
      id: 'unapproved-attempt',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'unapproved-session',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:00:10.000Z',
      completedAt: '2026-08-13T01:00:20.000Z',
      gates: passedReviewGates(),
      confidence: 95,
      findings: [],
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'ReviewApprovalRequired' },
    })
    expect(store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      kind: 'review',
      at: '2026-08-13T01:01:00.000Z',
    })).toEqual({
      _tag: 'Approved',
      approval: { _tag: 'ReviewApproved', approvedAt: '2026-08-13T01:01:00.000Z' },
    })
    expect(store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      kind: 'review',
      at: '2026-08-13T01:02:00.000Z',
    })._tag).toBe('Duplicate')
  })

  it('lists the open pull requests this service opened, so a new one can stack on them', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'stack-source-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const triage = store.claimNextIssueTriageTask('triage-agent', '2026-08-13T01:01:00.000Z', 600_000)
    if (triage === null)
      throw new Error('Expected the triage Task.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      evidence: JSON.stringify({
        _tag: 'READY_TO_IMPLEMENT',
        difficulty: 2,
        impact: 4,
        hasReproduction: true,
        needsCodebaseReview: false,
        summary: 'Ready.',
        nextAction: 'Implement.',
      }),
    })
    const work = store.claimNextIssueWorkTask('issue-agent', '2026-08-13T01:03:00.000Z', 600_000)
    if (work === null)
      throw new Error('Expected the Issue work Task.')
    const staged = store.stagePublication({
      taskId: work.id,
      workerId: work.state.workerId,
      fence: work.state.fence,
      at: '2026-08-13T01:04:00.000Z',
      publication: {
        _tag: 'OpenPullRequest',
        taskKind: 'issue_work',
        issueNumber: work.issueNumber,
        pullRequestTitle: 'fix: handle issue',
        pullRequestBody: 'Fixes #12.',
        diagram: null,
        commitSha: 'issue-commit',
        baseSha: 'base123',
        baseRef: 'main',
        expectedHeadSha: 'base123',
        headRef: 'fix/issue-12',
        artifactRef: 'refs/harlan-github-agent/publications/issue-12',
        patchDigest: 'patch',
        changedFiles: 1,
      },
    })
    if (staged._tag !== 'Staged')
      throw new Error('Expected a staged publication.')
    const claimed = store.claimNextPublication('publisher', '2026-08-13T01:05:00.000Z', 60_000)
    if (claimed === null)
      throw new Error('Expected the publication command.')
    store.completePublication({
      commandId: claimed.id,
      workerId: claimed.workerId,
      fence: claimed.fence,
      at: '2026-08-13T01:05:30.000Z',
      evidence: 'Opened pull request #99.',
    })

    // The pull request GitHub now shows for that branch.
    store.recordObservation({
      externalId: 'stack-issue-pr',
      observedAt: '2026-08-13T01:06:00.000Z',
      source: 'poll',
      subject: pullRequestItem({
        number: 99,
        headRef: 'fix/issue-12',
        headSha: 'issue-commit',
        baseRef: 'main',
        mergeState: 'clean',
        url: 'https://github.com/harlan-zw/example/pull/99',
      }),
    })

    expect(store.listOpenAgentPullRequests('harlan-zw/example')).toEqual([
      {
        pullRequestNumber: 99,
        headRef: 'fix/issue-12',
        headSha: 'issue-commit',
        baseRef: 'main',
        taskKind: 'issue_work',
      },
    ])

    store.recordObservation({
      externalId: 'stack-issue-pr-closed',
      observedAt: '2026-08-13T01:07:00.000Z',
      source: 'poll',
      subject: pullRequestItem({
        number: 99,
        state: 'closed',
        headRef: 'fix/issue-12',
        headSha: 'issue-commit',
        baseRef: 'main',
        mergeState: 'clean',
        url: 'https://github.com/harlan-zw/example/pull/99',
      }),
    })

    expect(store.listOpenAgentPullRequests('harlan-zw/example')).toEqual([])
  })

  it('never offers a pull request someone else opened as a stack base', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'human-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })

    expect(store.listOpenAgentPullRequests('harlan-zw/example')).toEqual([])
  })

  it('queues a Baseline repair from a gate refresh of the current pull request Revision', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'baseline-gate-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the pull request Revision.')

    const queued = store.queueBaselineRepairForGate({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      baseSha: 'base123',
      at: '2026-08-13T01:02:00.000Z',
    })
    const again = store.queueBaselineRepairForGate({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      baseSha: 'base123',
      at: '2026-08-13T01:03:00.000Z',
    })
    const repair = store.claimNextBaselineRepairTask('baseline-agent', '2026-08-13T01:04:00.000Z', 600_000)

    expect(queued._tag).toBe('Queued')
    expect(again).toEqual({
      _tag: 'Existing',
      taskId: queued._tag === 'Queued'
        ? queued.taskId
        : '',
    })
    expect(repair).toEqual(expect.objectContaining({ kind: 'baseline_repair', pullRequestNumber: 24 }))
    expect(repair?.pullRequest.baseSha).toBe('base123')
  })

  it('refuses a gate refresh Baseline repair for a superseded pull request Revision', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'baseline-gate-stale-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the pull request Revision.')
    store.recordObservation({
      externalId: 'baseline-gate-stale-pr-moved',
      observedAt: '2026-08-13T01:01:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean', headSha: 'moved-head-commit', updatedAt: '2026-08-13T01:01:00.000Z' }),
    })

    const queued = store.queueBaselineRepairForGate({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      baseSha: 'base123',
      at: '2026-08-13T01:02:00.000Z',
    })

    expect(queued).toEqual({ _tag: 'Rejected', reason: 'The reviewed pull request Revision is no longer current.' })
    expect(store.claimNextBaselineRepairTask('baseline-agent', '2026-08-13T01:04:00.000Z', 600_000)).toBeNull()
  })

  it('does not carry Approval to a new Revision', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'outside-pr-old',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'contributor', mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      kind: 'review',
      at: '2026-08-13T01:01:00.000Z',
    })
    store.recordObservation({
      externalId: 'outside-pr-new',
      observedAt: '2026-08-13T02:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({
        author: 'contributor',
        mergeState: 'clean',
        headSha: 'new-head',
        updatedAt: '2026-08-13T02:00:00.000Z',
      }),
    })

    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').items[0]).toEqual(expect.objectContaining({
      approval: { _tag: 'ReviewRequired' },
    }))
  })

  it('keeps Approval when only GitHub activity time changes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'outside-pr-before-agent-comment',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ author: 'contributor', mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      kind: 'review',
      at: '2026-08-13T01:01:00.000Z',
    })

    const afterComment = store.recordObservation({
      externalId: 'outside-pr-after-agent-comment',
      observedAt: '2026-08-13T01:02:00.000Z',
      source: 'poll',
      subject: pullRequestItem({
        author: 'contributor',
        mergeState: 'clean',
        updatedAt: '2026-08-13T01:02:00.000Z',
      }),
    })

    expect(afterComment).toEqual({ _tag: 'Duplicate', revisionId: observed.revisionId })
    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').items[0]).toEqual(expect.objectContaining({
      updatedAt: '2026-08-13T01:02:00.000Z',
      approval: { _tag: 'ReviewApproved', approvedAt: '2026-08-13T01:01:00.000Z' },
    }))
  })

  it('keeps a newer revision current when an older observation arrives', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'newer',
      observedAt: '2026-08-13T02:00:00.000Z',
      source: 'poll',
      subject: issueItem({ title: 'New title', updatedAt: '2026-08-13T02:00:00.000Z' }),
    })

    const result = store.recordObservation({
      externalId: 'older',
      observedAt: '2026-08-13T03:00:00.000Z',
      source: 'webhook',
      subject: issueItem({ title: 'Old title', updatedAt: '2026-08-13T01:00:00.000Z' }),
    })

    expect(result._tag).toBe('Stale')
    expect(store.getDashboardSnapshot('2026-08-13T03:00:00.000Z').items[0]?.title).toBe('New title')
  })

  it('restores an exact open pull request over its inferred closure', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const pullRequest = pullRequestItem({ updatedAt: '2026-08-13T01:00:00.000Z' })
    const open = store.recordObservation({
      externalId: 'open-before-inferred-closure',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    if (open._tag !== 'Inserted')
      throw new Error('Expected the open pull request Revision.')
    store.closeMissingItems(pullRequest.repository, [], '2026-08-13T02:00:00.000Z')

    const exact = store.recordExactPullRequestObservation({
      externalId: 'exact-open-after-inferred-closure',
      observedAt: '2026-08-13T03:00:00.000Z',
      subject: pullRequest,
    })

    expect(exact).toEqual({ _tag: 'Duplicate', revisionId: open.revisionId })
    expect(store.listOpenPullRequestNumbers(pullRequest.repository)).toEqual([pullRequest.number])
  })

  it.each([
    {
      name: 'a newer open head from a poll',
      source: 'poll' as const,
      subject: pullRequestItem({ headSha: 'new-head', updatedAt: '2026-08-13T04:00:00.000Z' }),
    },
    {
      name: 'a newer closed Revision from a webhook',
      source: 'webhook' as const,
      subject: pullRequestItem({ state: 'closed', title: 'Closed on GitHub', updatedAt: '2026-08-13T04:00:00.000Z' }),
    },
  ])('keeps $name ahead of a delayed exact read', ({ source, subject }) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const pullRequest = pullRequestItem({ updatedAt: '2026-08-13T01:00:00.000Z' })
    store.recordObservation({
      externalId: 'open-before-delayed-exact-read',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    store.closeMissingItems(pullRequest.repository, [], '2026-08-13T02:00:00.000Z')
    store.recordObservation({
      externalId: `newer-before-delayed-exact-read-${source}`,
      observedAt: '2026-08-13T04:00:00.000Z',
      source,
      subject,
    })

    const exact = store.recordExactPullRequestObservation({
      externalId: `delayed-exact-read-${source}`,
      observedAt: '2026-08-13T05:00:00.000Z',
      subject: {
        ...pullRequest,
        state: 'closed',
        updatedAt: '2026-08-13T01:30:00.000Z',
      },
    })

    expect(exact._tag).toBe('Stale')
  })

  it('keeps a verified closure ahead of an older exact read', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const pullRequest = pullRequestItem({ updatedAt: '2026-08-13T01:00:00.000Z' })
    store.recordObservation({
      externalId: 'open-before-verified-closure',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    store.closeMissingItems(pullRequest.repository, [], '2026-08-13T02:00:00.000Z')
    const closed = store.recordExactPullRequestObservation({
      externalId: 'exact-verified-closure',
      observedAt: '2026-08-13T03:00:00.000Z',
      subject: {
        ...pullRequest,
        state: 'closed',
        updatedAt: '2026-08-13T01:30:00.000Z',
      },
    })
    if (closed._tag !== 'Inserted')
      throw new Error('Expected the exact closed pull request Revision.')
    expect(store.recordVerifiedPullRequestClosure({
      repository: pullRequest.repository,
      pullRequestNumber: pullRequest.number,
      revisionId: closed.revisionId,
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      disposition: { _tag: 'Closed' },
      at: '2026-08-13T03:00:00.000Z',
    })).toBe(true)

    const exact = store.recordExactPullRequestObservation({
      externalId: 'older-exact-after-verified-closure',
      observedAt: '2026-08-13T04:00:00.000Z',
      subject: pullRequest,
    })

    expect(exact._tag).toBe('Stale')
  })

  it('supersedes conflict work when the pull request becomes clean', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflicting',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    store.recordObservation({
      externalId: 'clean',
      observedAt: '2026-08-13T02:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean', updatedAt: '2026-08-13T02:00:00.000Z' }),
    })

    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state._tag).toBe('Superseded')
  })

  it('rejects completion from an expired worker fence', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflicting',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const first = store.claimNextConflictTask('worker-1', '2026-08-13T01:00:00.000Z', 1_000)
    const second = store.claimNextConflictTask('worker-2', '2026-08-13T01:00:02.000Z', 2_000)

    expect(first?.state.fence).toBe(1)
    expect(second?.state.fence).toBe(2)
    expect(store.completeTask({
      taskId: first?.id ?? '',
      workerId: 'worker-1',
      fence: first?.state.fence ?? 0,
      at: '2026-08-13T01:00:03.000Z',
      evidence: 'stale',
    })).toBe(false)
    expect(store.completeTask({
      taskId: second?.id ?? '',
      workerId: 'worker-2',
      fence: second?.state.fence ?? 0,
      at: '2026-08-13T01:00:03.000Z',
      evidence: 'verified',
    })).toBe(true)
  })

  it('rejects publication staging after the task lease expires', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflicting-expired',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:00:00.000Z', 1_000)
    if (task === null)
      throw new Error('Expected a conflict task.')

    expect(store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'commit123',
        baseSha: 'base123',
        baseRef: 'main',
        expectedHeadSha: 'abc123',
        headRef: 'fix/broken-thing',
        artifactRef: 'refs/harlan-github-agent/publications/task-1',
        patchDigest: 'patch123',
        changedFiles: 1,
      },
    })._tag).toBe('Rejected')
  })

  it('stages a content-equivalent merge commit', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'content-equivalent-conflict',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:00:00.000Z', 10_000)
    if (task === null)
      throw new Error('Expected a conflict task.')

    expect(store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:00:01.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'merge123',
        baseSha: 'base123',
        baseRef: 'main',
        expectedHeadSha: 'abc123',
        headRef: 'fix/broken-thing',
        artifactRef: 'refs/harlan-github-agent/publications/task-1',
        patchDigest: 'empty-patch',
        changedFiles: 0,
      },
    })._tag).toBe('Staged')
  })

  it('closes subjects missing from a complete repository snapshot', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue-open',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })

    expect(store.closeMissingItems('harlan-zw/example', [], '2026-08-13T02:00:00.000Z')).toBe(1)
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').items).toHaveLength(0)
  })

  it('disables removed repository mappings and supersedes their tasks', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'conflicting',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    store.syncRepositories([], '2026-08-13T02:00:00.000Z')

    const snapshot = store.getDashboardSnapshot('2026-08-13T02:00:00.000Z')
    expect(snapshot.repositories).toHaveLength(0)
    expect(snapshot.tasks[0]?.state._tag).toBe('Superseded')
  })

  it('supersedes review work when its repository topic policy is removed', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'clean-review',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })

    store.syncRepositories([
      repositoryMapping({ pullRequestReview: false }),
    ], '2026-08-13T01:01:00.000Z')

    expect(store.claimNextAdversarialReviewTask('worker-1', '2026-08-13T01:02:00.000Z', 10_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:02:00.000Z').queue).toEqual([])
  })

  it('rejects a GitHub review rerun command from an untrusted author', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'untrusted-review-command',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request.')

    expect(store.requestReviewRerun({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      requestId: 'github-comment:43:2026-08-13T01:01:00.000Z',
      source: 'github_comment',
      requestedBy: 'outside-contributor',
      at: '2026-08-13T01:01:00.000Z',
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'AuthorNotAllowed' },
    })
  })

  it.each([
    ['corrected publication staging becomes available', 'The task already has a different publication command.'],
    ['the desktop reconnects', 'Desktop disconnected during the Agent turn.'],
    ['GitHub App permissions are granted', 'The permissions requested are not granted to this installation.'],
  ])('retries mutation work after %s', (_scenario, reason) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'mutation-publication-staging-retry',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T01:00:0${attempt}.000Z`
      const task = store.claimNextConflictTask(`worker-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected conflict attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason,
      })
    }

    expect(store.retryRecoverableWorkerFailures('2026-08-13T01:00:04.000Z')).toBe(1)
    expect(store.claimNextConflictTask('worker-4', '2026-08-13T01:00:05.000Z', 10_000)?.state.fence).toBe(4)
  })

  it('stages a corrected publication after an earlier command failed', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'corrected-publication',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const firstTask = store.claimNextConflictTask('worker-1', '2026-08-13T01:00:01.000Z', 60_000)
    if (firstTask === null)
      throw new Error('Expected conflict work.')
    const first = store.stagePublication({
      taskId: firstTask.id,
      workerId: firstTask.state.workerId,
      fence: firstTask.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: firstTask.pullRequestNumber,
        commitSha: 'first-commit',
        baseSha: 'base-sha',
        baseRef: 'main',
        expectedHeadSha: firstTask.pullRequest.headSha,
        headRef: firstTask.pullRequest.headRef,
        artifactRef: 'first-artifact',
        patchDigest: 'first-patch',
        changedFiles: 1,
      },
    })
    if (first._tag === 'Rejected')
      throw new Error(first.reason)
    const reason = 'Could not list wt worktrees: spawn wt ENOENT'
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T01:00:0${attempt + 2}.000Z`
      const command = store.claimNextPublication(`publisher-${attempt}`, at, 10_000)
      if (command === null)
        throw new Error(`Expected publication attempt ${attempt}.`)
      store.failPublication({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at,
        reason,
      })
    }
    expect(store.retryRecoverableWorkerFailures('2026-08-13T01:00:06.000Z')).toBe(1)
    const secondTask = store.claimNextConflictTask('worker-2', '2026-08-13T01:00:07.000Z', 60_000)
    if (secondTask === null)
      throw new Error('Expected retried conflict work.')
    const second = store.stagePublication({
      taskId: secondTask.id,
      workerId: secondTask.state.workerId,
      fence: secondTask.state.fence,
      at: '2026-08-13T01:00:08.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: secondTask.pullRequestNumber,
        commitSha: 'corrected-commit',
        baseSha: 'base-sha',
        baseRef: 'main',
        expectedHeadSha: secondTask.pullRequest.headSha,
        headRef: secondTask.pullRequest.headRef,
        artifactRef: 'corrected-artifact',
        patchDigest: 'corrected-patch',
        changedFiles: 1,
      },
    })
    expect(second).toEqual({
      _tag: 'Staged',
      commandId: expect.not.stringMatching(first.commandId),
    })
    expect(store.claimNextPublication('publisher-4', '2026-08-13T01:00:09.000Z', 10_000)).toEqual(expect.objectContaining({
      commitSha: 'corrected-commit',
    }))
  })

  it.each([
    { ownership: 'owned', route: 'READY_TO_IMPLEMENT' },
    { ownership: 'maintained', route: 'READY_TO_IMPLEMENT' },
    { ownership: 'owned', route: 'WAIT_TO_IMPLEMENT' },
    { ownership: 'maintained', route: 'WAIT_TO_IMPLEMENT' },
  ] as const)('keeps Approval after fresh triage on $ownership with route $route', ({ ownership, route }) => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ ownership }),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'issue-scope-retry',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:00:00.500Z',
    })
    const triage = store.claimNextIssueTriageTask('triage-worker', '2026-08-13T01:00:01.000Z', 10_000)
    if (triage === null)
      throw new Error('Expected issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    const reason = 'The issue changed before work started.'
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T01:00:0${attempt + 3}.000Z`
      const task = store.claimNextIssueWorkTask(`issue-worker-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected issue work attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason,
      })
    }

    expect(store.retryRecoverableWorkerFailures('2026-08-13T01:00:07.000Z')).toBe(1)
    expect(store.claimNextIssueWorkTask('issue-worker-4', '2026-08-13T01:00:08.000Z', 10_000)).toBeNull()
    const retriage = store.claimNextIssueTriageTask('triage-worker-2', '2026-08-13T01:00:08.000Z', 10_000)
    if (retriage === null)
      throw new Error('Expected fresh issue triage.')
    expect(retriage.state.fence).toBe(2)
    store.completeWorkerTask({
      taskId: retriage.id,
      workerId: retriage.state.workerId,
      fence: retriage.state.fence,
      at: '2026-08-13T01:00:09.000Z',
      evidence: JSON.stringify({ _tag: route }),
    })
    const work = store.claimNextIssueWorkTask('issue-worker-4', '2026-08-13T01:00:12.000Z', 10_000)
    expect(work?.issueNumber ?? null).toBe(route === 'READY_TO_IMPLEMENT'
      ? 12
      : null)
    if (work !== null) {
      expect(work.revisionId).toBe(triage.revisionId)
      store.cancelTask({ taskId: work.id, at: '2026-08-13T01:00:13.000Z' })
      store.recordObservation({
        externalId: 'poll-after-cancellation',
        observedAt: '2026-08-13T01:00:14.000Z',
        source: 'poll',
        subject: issueItem(),
      })
      expect(store.claimNextIssueWorkTask('issue-worker-5', '2026-08-13T01:00:15.000Z', 10_000)).toBeNull()
    }
  })

  it('retries changed-scope issue work on a maintained repository', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping({ ownership: 'maintained' }),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'issue-scope-retry-maintained',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new issue Revision.')
    store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: observed.revisionId,
      at: '2026-08-13T01:00:00.500Z',
    })
    const triage = store.claimNextIssueTriageTask('triage-worker', '2026-08-13T01:00:01.000Z', 10_000)
    if (triage === null)
      throw new Error('Expected issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T01:00:0${attempt + 3}.000Z`
      const task = store.claimNextIssueWorkTask(`issue-worker-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected issue work attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before work started.',
      })
    }

    // The same capability that claims the work decides the retry. Maintained
    // repositories may work issues, so their changed-scope failures retriage.
    expect(store.retryRecoverableWorkerFailures('2026-08-13T01:00:07.000Z')).toBe(1)
    const retriage = store.claimNextIssueTriageTask('triage-worker-2', '2026-08-13T01:00:08.000Z', 10_000)
    expect(retriage?.state.fence).toBe(2)
  })

  it('invalidates triage and Approval when human Issue content changes', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const first = store.recordObservation({
      externalId: 'issue-content-first',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({
        contentDigest: 'a'.repeat(64),
      }),
    })
    if (first._tag !== 'Inserted')
      throw new Error('Expected the first Issue Revision.')
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: first.revisionId,
      at: '2026-08-13T01:00:00.500Z',
    })._tag).toBe('Approved')
    const triage = store.claimNextIssueTriageTask('triage-1', '2026-08-13T01:00:01.000Z', 60_000)
    if (triage === null)
      throw new Error('Expected Issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:00:03.000Z', 60_000)).toEqual(
      expect.objectContaining({ kind: 'issue_work', revisionId: first.revisionId }),
    )

    const changed = store.recordObservation({
      externalId: 'issue-content-changed',
      observedAt: '2026-08-13T01:00:04.000Z',
      source: 'poll',
      subject: issueItem({
        contentDigest: 'b'.repeat(64),
      }),
    })
    if (changed._tag !== 'Inserted')
      throw new Error('Expected changed Issue content to create a Revision.')

    // New text is new outside text. The old Approval names a state that no longer exists.
    expect(store.claimNextIssueWorkTask('issue-worker', '2026-08-13T01:00:05.000Z', 60_000)).toBeNull()
    expect(store.claimNextIssueTriageTask('triage-2', '2026-08-13T01:00:05.000Z', 60_000)).toBeNull()
    expect(store.getDashboardSnapshot('2026-08-13T01:00:05.000Z').queue).toContainEqual(
      expect.objectContaining({
        number: 12,
        revisionId: changed.revisionId,
        state: { _tag: 'AwaitingApproval', kind: 'issue_triage' },
      }),
    )
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: first.revisionId,
      at: '2026-08-13T01:00:06.000Z',
    })).toEqual({
      _tag: 'Rejected',
      reason: { _tag: 'RevisionMismatch' },
    })
    expect(store.approveIssue({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: changed.revisionId,
      at: '2026-08-13T01:00:06.000Z',
    })).toEqual({
      _tag: 'Approved',
      work: 'issue_triage',
      taskId: expect.any(String),
    })
    const fresh = store.claimNextIssueTriageTask('triage-2', '2026-08-13T01:00:07.000Z', 60_000)
    expect(fresh?.revisionId).toBe(changed.revisionId)
  })

  it('shows repeated pull request description failures instead of the Agent fallback', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue-description-retry',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const triage = store.claimNextIssueTriageTask('triage-worker', '2026-08-13T01:00:01.000Z', 10_000)
    if (triage === null)
      throw new Error('Expected Issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: triage.state.workerId,
      fence: triage.state.fence,
      at: '2026-08-13T01:00:02.000Z',
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    const rejected = 'The Agent returned invalid pull request text.'
    let taskId = ''
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextIssueWorkTask(`issue-worker-${attempt}`, `2026-08-13T01:00:0${attempt + 2}.000Z`, 10_000)
      if (task === null)
        throw new Error(`Expected Issue work attempt ${attempt}.`)
      taskId = task.id
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T01:00:0${attempt + 2}.000Z`,
        reason: rejected,
      })
    }
    expect(store.retryRecoverableWorkerFailures('2026-08-14T01:00:00.000Z')).toBe(1)
    for (const attempt of [4, 5]) {
      const task = store.claimNextIssueWorkTask(`issue-worker-${attempt}`, `2026-08-14T01:00:0${attempt}.000Z`, 10_000)
      if (task === null)
        throw new Error(`Expected Issue work attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-14T01:00:0${attempt}.000Z`,
        reason: rejected,
      })
    }
    const final = store.claimNextIssueWorkTask('issue-worker-6', '2026-08-14T01:00:06.000Z', 10_000)
    if (final === null)
      throw new Error('Expected the final Issue work attempt.')
    expect(final.id).toBe(taskId)
    store.needsAttentionTask({
      taskId: final.id,
      workerId: final.state.workerId,
      fence: final.state.fence,
      at: '2026-08-14T01:00:07.000Z',
      reason: 'The prepared worktree keeps changing.',
      evidence: 'Agent fallback.',
    })

    expect(store.getDashboardSnapshot('2026-08-14T01:00:08.000Z').queue[0]?.state).toEqual({
      _tag: 'ActionRequired',
      reason: 'Issue work stopped after 5 invalid pull request titles or descriptions. Update the issue to start fresh Issue triage.',
    })
  })

  it('requeues an agent task interrupted by a service restart', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'restart-recovery',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ author: 'harlan-zw' }),
    })
    expect(store.claimNextIssueTriageTask('worker-1', '2026-08-13T01:01:00.000Z', 10_000)).not.toBeNull()

    expect(store.recoverInterruptedAgentTasks('2026-08-13T01:02:00.000Z')).toBe(1)
    expect(store.claimNextIssueTriageTask('worker-2', '2026-08-13T01:03:00.000Z', 10_000)?.state.fence).toBe(2)
  })

  it('requeues a Routine run interrupted by a service restart', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'pr-triage',
          crons: ['0 9 * * *'],
          timeZone: 'UTC',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-13T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-13T09:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-13T09:00:01.000Z',
    })
    expect(store.claimNextRoutineRun('routine-1', '2026-08-13T09:00:02.000Z', 60_000)).not.toBeNull()

    expect(store.recoverInterruptedAgentTasks('2026-08-13T09:00:03.000Z')).toBe(1)
    expect(store.claimNextRoutineRun('routine-2', '2026-08-13T09:00:04.000Z', 60_000)).toMatchObject({
      attempts: 1,
      mode: 'report',
      state: { fence: 2 },
    })
    expect(store.listWorkflowEvents({ stream: 'routine_run', limit: 10 }).map(event => event.event))
      .toContain('RestartRecovered')
  })

  it('requeues a Routine run that failed while the Agent provider was unreachable', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 9 * * *'],
          timeZone: 'UTC',
          mode: 'propose',
          enabled: true,
        },
      ],
      at: '2026-08-13T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-13T09:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-13T09:00:01.000Z',
    })
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextRoutineRun('routine-1', `2026-08-13T09:0${attempt}:00.000Z`, 60_000)
      if (task === null)
        throw new Error('Expected a queued Routine run.')
      expect(store.failRoutineRun({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T09:0${attempt}:30.000Z`,
        reason: 'The opencode session failed: Internal network failure, please try again later.',
      })).toBe(attempt < 3
        ? 'Retrying'
        : 'Failed')
    }
    expect(store.claimNextRoutineRun('routine-2', '2026-08-13T09:04:00.000Z', 60_000)).toBeNull()

    expect(store.retryRecoverableWorkerFailures('2026-08-13T09:05:00.000Z')).toBe(1)
    expect(store.claimNextRoutineRun('routine-3', '2026-08-13T09:06:00.000Z', 60_000)).toMatchObject({
      attempts: 1,
      state: { fence: 4 },
    })
  })

  it('leaves a failed Routine run alone once a newer instant has its own run', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 9 * * *'],
          timeZone: 'UTC',
          mode: 'propose',
          enabled: true,
        },
      ],
      at: '2026-08-13T00:01:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-13T09:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-13T09:00:01.000Z',
    })
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextRoutineRun('routine-1', `2026-08-13T09:0${attempt}:00.000Z`, 60_000)
      if (task === null)
        throw new Error('Expected a queued Routine run.')
      store.failRoutineRun({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T09:0${attempt}:30.000Z`,
        reason: 'The opencode session failed: Internal network failure, please try again later.',
      })
    }
    store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-14T09:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-14T09:00:01.000Z',
    })

    expect(store.retryRecoverableWorkerFailures('2026-08-14T09:00:02.000Z')).toBe(0)
    expect(store.claimNextRoutineRun('routine-2', '2026-08-14T09:00:03.000Z', 60_000)?.scheduledFor).toBe('2026-08-14T09:00:00.000Z')
  })

  it('requeues a task that an earlier shutdown recorded as aborted', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'aborted-restart-recovery',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    for (const attempt of [1, 2, 3]) {
      const task = store.claimNextConflictTask(`worker-${attempt}`, `2026-08-13T01:01:0${attempt}.000Z`, 10_000)
      if (task === null)
        throw new Error(`Expected conflict attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: `2026-08-13T01:01:0${attempt}.000Z`,
        reason: 'The operation was aborted',
      })
    }

    expect(store.recoverInterruptedAgentTasks('2026-08-13T01:02:00.000Z')).toBe(1)
    expect(store.claimNextConflictTask('worker-4', '2026-08-13T01:03:00.000Z', 10_000)?.state.fence).toBe(4)
  })

  it('records one immutable review attempt and its exact published comment', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'clean-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')

    expect(store.recordReviewRun({
      id: 'attempt-1',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      usage: {
        _tag: 'Available' as const,
        input: 12_000,
        cachedInput: 90_000,
        cacheWrite: 0,
        output: 4_000,
        reasoning: 1_500,
      },
      gates: passedReviewGates(),
      confidence: 96,
      findings: [
        { _tag: 'Fixed', summary: 'Rejected an unsafe path.' },
      ],
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'attempt-1' })

    const body = '### 🤖 READY · 96/100\n\n- **Fixed:** Rejected an unsafe path.'
    expect(store.recordReviewPublication({
      id: 'publication-1',
      reviewRunId: 'attempt-1',
      body,
      at: '2026-08-13T01:03:00.000Z',
      result: {
        _tag: 'Published',
        githubCommentId: 42,
        url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
      },
    })).toEqual({ _tag: 'Inserted', publicationId: 'publication-1' })

    expect(store.listReviewRuns('harlan-zw/example', 24)).toEqual([
      expect.objectContaining({
        id: 'attempt-1',
        outcome: { _tag: 'Ready', confidence: 96 },
        findings: [
          { _tag: 'Fixed', summary: 'Rejected an unsafe path.' },
        ],
        publications: [
          expect.objectContaining({
            id: 'publication-1',
            body,
            result: {
              _tag: 'Published',
              githubCommentId: 42,
              url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
            },
          }),
        ],
      }),
    ])
    const dashboard = store.getDashboardSnapshot('2026-08-13T01:04:00.000Z')
    expect(dashboard.agents).toEqual([
      expect.objectContaining({
        _tag: 'ReviewAgent',
        id: 'attempt-1',
        provider: 'codex',
        model: 'gpt-5.6',
        subjectUrl: 'https://github.com/harlan-zw/example/pull/24',
        commitUrl: 'https://github.com/harlan-zw/example/commit/abc123',
        outcome: { _tag: 'Ready', confidence: 96 },
        findings: [
          { _tag: 'Fixed', summary: 'Rejected an unsafe path.' },
        ],
        publications: [
          expect.objectContaining({
            result: {
              _tag: 'Published',
              githubCommentId: 42,
              url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
            },
          }),
        ],
      }),
    ])
    expect(dashboard.queue).toEqual([])
  })

  it('keeps every current open pull request Review outside the recent History limit', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')

    for (let index = 0; index < 31; index += 1) {
      const number = index + 1
      const headSha = number.toString(16).padStart(40, '0')
      const observed = store.recordObservation({
        externalId: `open-review-${number}`,
        observedAt: '2026-08-13T01:00:00.000Z',
        source: 'poll',
        subject: pullRequestItem({ number, headSha, mergeState: 'clean' }),
      })
      if (observed._tag !== 'Inserted')
        throw new Error(`Expected pull request ${number}.`)
      expect(store.recordReviewRun({
        id: `review-${number}`,
        repository: 'harlan-zw/example',
        pullRequestNumber: number,
        revisionId: observed.revisionId,
        headSha,
        provider: 'codex',
        sessionId: `session-${number}`,
        model: 'gpt-5.6-sol',
        agentVersion: '1.2.3',
        skillDigest: 'f'.repeat(64),
        startedAt: '2026-08-13T01:01:00.000Z',
        completedAt: '2026-08-13T01:02:00.000Z',
        gates: passedReviewGates(),
        confidence: 96,
        findings: [],
      })).toEqual({ _tag: 'Inserted', reviewRunId: `review-${number}` })
    }

    const dashboard = store.getDashboardSnapshot('2026-08-13T01:03:00.000Z')

    expect(dashboard.agents.filter(agent => agent._tag === 'ReviewAgent')).toHaveLength(31)
    expect(dashboard.queue).toEqual([])
  })

  it('keeps a passing review that named no confidence', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'ready-without-confidence',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')

    expect(store.recordReviewRun({
      id: 'attempt-ready-without-confidence',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates: passedReviewGates(),
      findings: [],
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'attempt-ready-without-confidence' })
    expect(store.listReviewRuns('harlan-zw/example', 24)[0]?.outcome).toEqual({ _tag: 'Ready' })
  })

  it('keeps the Agent score while controller gates settle', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'waiting-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'unknown' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')

    const gates = passedReviewGates()
    gates.merge = { _tag: 'Pending', reason: 'GitHub has not computed mergeability.', evidence: [] }
    expect(store.recordReviewRun({
      id: 'attempt-waiting',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates,
      confidence: 79,
      findings: [],
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'attempt-waiting' })
    // The score answers how sure the agent was, so it survives independently
    // from the moving controller outcome.
    expect(store.listReviewRuns('harlan-zw/example', 24)[0]?.outcome).toEqual({ _tag: 'Pending', confidence: 79 })
  })

  it('names the item an agent is running on, and drops it once the task settles', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'running-label-issue',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: issueItem({ number: 24, author: 'harlan-zw' }),
    })

    expect(store.listRunningTaskItems()).toEqual([])

    const task = store.claimNextIssueTriageTask('triage-1', '2026-08-13T01:01:00.000Z', 60_000)
    if (task === null)
      throw new Error('Expected the queued triage Task.')

    expect(store.listRunningTaskItems()).toEqual([
      { repository: 'harlan-zw/example', itemNumber: 24 },
    ])

    store.completeWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:01:30.000Z',
      evidence: JSON.stringify({ _tag: 'NEEDS_INFO' }),
    })

    expect(store.listRunningTaskItems()).toEqual([])
  })

  it('never overwrites an immutable review attempt', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'immutable-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')
    const input = {
      id: 'attempt-immutable',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex' as const,
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      usage: {
        _tag: 'Available' as const,
        input: 12_000,
        cachedInput: 90_000,
        cacheWrite: 0,
        output: 4_000,
        reasoning: 1_500,
      },
      gates: passedReviewGates(),
      confidence: 96,
      findings: [],
    }

    expect(store.recordReviewRun(input)).toEqual({ _tag: 'Inserted', reviewRunId: input.id })
    expect(store.recordReviewRun(input)).toEqual({ _tag: 'Duplicate', reviewRunId: input.id })
    expect(store.recordReviewRun({ ...input, model: 'different-model' })).toEqual({
      _tag: 'Conflict',
      reviewRunId: input.id,
    })
    expect(store.listReviewRuns(input.repository, input.pullRequestNumber)[0]?.model).toBe('gpt-5.6')
    expect(store.listReviewRuns(input.repository, input.pullRequestNumber)[0]?.usage).toEqual(input.usage)
  })

  it('records comment publication failures for later analysis', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'blocked-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'conflicting' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')

    const gates = passedReviewGates()
    gates.merge = { _tag: 'Failed', reason: 'Merge conflicts present.', evidence: [] }
    store.recordReviewRun({
      id: 'attempt-blocked',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'claude',
      sessionId: 'session-2',
      model: 'claude-opus',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates,
      findings: [
        { _tag: 'Open', summary: 'Merge conflicts prevent review.', nextAction: 'Resolve conflicts.' },
      ],
    })

    expect(store.recordReviewPublication({
      id: 'publication-failed',
      reviewRunId: 'attempt-blocked',
      body: '### 🤖 BLOCKED',
      at: '2026-08-13T01:03:00.000Z',
      result: { _tag: 'Failed', reason: 'GitHub returned 502.' },
    })).toEqual({ _tag: 'Inserted', publicationId: 'publication-failed' })
    expect(store.listReviewRuns('harlan-zw/example', 24)[0]?.publications[0]?.result).toEqual({
      _tag: 'Failed',
      reason: 'GitHub returned 502.',
    })
  })

  it('reopens the journal without losing review attempts', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-github-agent-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'journal.sqlite')
    const store = openJournalStore(path)
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'persisted-pr',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected a new pull request revision.')

    expect(store.recordReviewRun({
      id: 'attempt-persisted',
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: observed.revisionId,
      headSha: 'abc123',
      provider: 'codex',
      sessionId: 'session-1',
      model: 'gpt-5.6',
      agentVersion: '1.2.3',
      skillDigest: 'f'.repeat(64),
      startedAt: '2026-08-13T01:01:00.000Z',
      completedAt: '2026-08-13T01:02:00.000Z',
      gates: passedReviewGates(),
      confidence: 96,
      findings: [],
    })).toEqual({ _tag: 'Inserted', reviewRunId: 'attempt-persisted' })
    store.close()

    const reopened = openJournalStore(path)
    stores.push(reopened)
    expect(reopened.listReviewRuns('harlan-zw/example', 24)[0]?.id).toBe('attempt-persisted')
  })

  it('reopens a staged Publication command', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-github-agent-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'journal.sqlite')
    const store = openJournalStore(path)
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'persisted-publication',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })
    const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10 * 60_000)
    if (task === null)
      throw new Error('Expected a conflict task.')
    expect(store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'commit123',
        baseSha: 'base123',
        baseRef: 'main',
        expectedHeadSha: 'abc123',
        headRef: 'fix/broken-thing',
        artifactRef: 'refs/harlan-github-agent/publications/task-1',
        patchDigest: 'patch123',
        changedFiles: 1,
      },
    })._tag).toBe('Staged')
    store.close()

    const reopened = openJournalStore(path)
    stores.push(reopened)
    expect(reopened.claimNextPublication('publisher-1', '2026-08-13T01:03:00.000Z', 10_000)).toEqual(expect.objectContaining({
      commitSha: 'commit123',
      expectedHeadSha: 'abc123',
      artifactRef: 'refs/harlan-github-agent/publications/task-1',
    }))
  })
})

describe('agent selection', () => {
  it('follows the configured Agent provider while nothing is stored', () => {
    const store = createStore()

    expect(store.getAgentSelection()).toEqual({ _tag: 'FollowsConfiguration' })
    expect(store.getDashboardSnapshot('2026-08-18T01:00:00.000Z').agentProfile.roles.issue_work.model).toBe('gpt-6.1-sol')
  })

  it('applies a switch to the dashboard profile and keeps agent capacity', () => {
    const store = createStore()

    store.selectAgent({
      _tag: 'Pinned',
      provider: 'opencode',
      model: 'opencode-go/deepseek-v4-pro',
      reasoningEffort: 'low',
    }, '2026-08-18T01:00:00.000Z')
    const profile = store.getDashboardSnapshot('2026-08-18T01:00:01.000Z').agentProfile

    expect(profile.provider).toBe('opencode')
    expect(profile.roles.adversarial_review).toEqual({ model: 'opencode-go/deepseek-v4-pro', reasoningEffort: 'low', reasoningEffortExplicit: true })
    expect(profile.maximumActiveAgents).toBe(CODEX_AGENT_PROFILE.maximumActiveAgents)
  })

  it('keeps a switch across a restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-agent-selection-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path)

    store.selectAgent({
      _tag: 'Pinned',
      provider: 'opencode',
      model: null,
      reasoningEffort: 'max',
    }, '2026-08-18T01:00:00.000Z')
    store.close()

    const reopened = openJournalStore(path)
    stores.push(reopened)
    expect(reopened.getAgentSelection()).toEqual({
      _tag: 'Pinned',
      provider: 'opencode',
      model: null,
      reasoningEffort: 'max',
    })
  })

  it('gives the choice back to the configuration when the selection is cleared', () => {
    const store = createStore()

    store.selectAgent({
      _tag: 'Pinned',
      provider: 'opencode',
      model: 'opencode-go/deepseek-v4-pro',
      reasoningEffort: 'low',
    }, '2026-08-18T01:00:00.000Z')
    const cleared = store.selectAgent({ _tag: 'FollowsConfiguration' }, '2026-08-18T01:01:00.000Z')
    const profile = store.getDashboardSnapshot('2026-08-18T01:01:01.000Z').agentProfile

    expect(cleared).toEqual({ _tag: 'FollowsConfiguration' })
    expect(profile.provider).toBe('codex')
    expect(profile.roles.issue_work).toEqual({ model: 'gpt-6.1-sol', reasoningEffort: 'medium' })
  })

  it('reads the configured Agent provider again after a restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-agent-selection-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'state.sqlite')
    const pinned = openJournalStore(path, false, agentProfile('codex'))
    pinned.selectAgent({
      _tag: 'Pinned',
      provider: 'opencode',
      model: null,
      reasoningEffort: 'max',
    }, '2026-08-18T01:00:00.000Z')
    pinned.selectAgent({ _tag: 'FollowsConfiguration' }, '2026-08-18T01:01:00.000Z')
    pinned.close()

    // The configuration file now names opencode, and the service restarted.
    const restarted = openJournalStore(path, false, agentProfile('opencode'))
    stores.push(restarted)

    expect(restarted.getAgentSelection()).toEqual({ _tag: 'FollowsConfiguration' })
    expect(restarted.getDashboardSnapshot('2026-08-18T01:02:00.000Z').agentProfile.provider).toBe('opencode')
  })

  it('reads a saved session for the selected Agent provider only', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-08-18T01:00:00.000Z')
    store.recordObservation({
      externalId: 'pr-1',
      observedAt: '2026-08-18T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem(),
    })

    store.saveWorkerSession('harlan-zw/example', 24, 'conflict_resolution', 'session-codex', '2026-08-18T01:00:00.000Z')
    const beforeSwitch = store.getWorkerSession('harlan-zw/example', 24, 'conflict_resolution')
    store.selectAgent({
      _tag: 'Pinned',
      provider: 'opencode',
      model: null,
      reasoningEffort: null,
    }, '2026-08-18T01:01:00.000Z')
    const afterSwitch = store.getWorkerSession('harlan-zw/example', 24, 'conflict_resolution')

    expect(beforeSwitch).toBe('session-codex')
    expect(afterSwitch).toBeNull()
  })
})

describe('agent slots', () => {
  it('follows the host default until a count is set', () => {
    const store = createStore()

    expect(store.getAgentSlots()).toEqual({ hogwild: null, desktop: null })
  })

  it('keeps each host count independent and reads back the last one set', () => {
    const store = createStore()

    store.setAgentSlots({ host: 'hogwild', slots: 4, at: '2026-09-16T01:00:00.000Z' })
    expect(store.getAgentSlots()).toEqual({ hogwild: 4, desktop: null })

    store.setAgentSlots({ host: 'desktop', slots: 2, at: '2026-09-16T01:01:00.000Z' })
    expect(store.getAgentSlots()).toEqual({ hogwild: 4, desktop: 2 })

    store.setAgentSlots({ host: 'hogwild', slots: 0, at: '2026-09-16T01:02:00.000Z' })
    expect(store.getAgentSlots()).toEqual({ hogwild: 0, desktop: 2 })
  })

  it('gives a host back its default when the count is cleared', () => {
    const store = createStore()

    store.setAgentSlots({ host: 'desktop', slots: 2, at: '2026-09-16T01:00:00.000Z' })
    store.setAgentSlots({ host: 'desktop', slots: null, at: '2026-09-16T01:01:00.000Z' })

    expect(store.getAgentSlots().desktop).toBeNull()
  })

  it('refuses a count that is not a whole number of Agents', () => {
    const store = createStore()

    expect(() => store.setAgentSlots({ host: 'hogwild', slots: -1, at: '2026-09-16T01:00:00.000Z' })).toThrow('nonnegative integer')
    expect(() => store.setAgentSlots({ host: 'hogwild', slots: 1.5, at: '2026-09-16T01:00:00.000Z' })).toThrow('nonnegative integer')
  })
})
