import type { GitHubIssuePublisher } from '../src/github.ts'
import type { Candidate, ClaimedRoutineRun, RoutineName } from '../src/types.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { candidateIssueBody, candidateIssueCommands, candidateIssueTitle, createCandidateIssueController, routineIssueLabel } from '../src/candidate-issue-controller.ts'
import { err, ok } from '../src/result.ts'
import { createRoutineScanWorker } from '../src/routine-worker.ts'
import { openJournalStore } from '../src/store.ts'
import { agentRuntime, issueItem, repositoryMapping, stubProvider } from './fixtures.ts'

const now = () => new Date('2026-08-27T07:10:00.000Z')

const routine: ClaimedRoutineRun = {
  id: 'harlan-zw/example:agent-retro:2026-08-27T07:00:00.000Z',
  routineId: 'harlan-zw/example:agent-retro',
  repository: 'harlan-zw/example',
  repositoryMapping: repositoryMapping(),
  name: 'agent-retro',
  mode: 'propose',
  scheduledFor: '2026-08-27T07:00:00.000Z',
  specSha: 'abc123',
  attempts: 1,
  state: {
    _tag: 'Running',
    fence: 1,
    workerId: 'worker-1',
    leaseExpiresAt: '2026-08-27T08:00:00.000Z',
  },
}

const candidate: Candidate = {
  id: 'candidate-1',
  routineId: routine.routineId,
  runId: routine.id,
  fingerprint: 'src/store.ts#openRoutineRun',
  title: 'Fixture title',
  target: 'src/store.ts',
  claim: 'This helper is never called.',
  verification: 'pnpm test',
  estimatedChangedFiles: 1,
  result: { _tag: 'Proposed', pullRequest: null },
  createdAt: '2026-08-27T07:05:00.000Z',
  updatedAt: '2026-08-27T07:05:00.000Z',
}

function seed(store: ReturnType<typeof openJournalStore>): void {
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-27T00:00:00.000Z')
  store.setRepositoryWritesEnabled('harlan-zw/example', true)
  store.syncRoutines({
    repository: 'harlan-zw/example',
    specSha: 'abc123',
    entries: [
      {
        name: 'agent-retro',
        crons: ['0 7 * * *'],
        timeZone: 'UTC',
        mode: 'propose',
        enabled: true,
      },
    ],
    at: '2026-08-27T00:00:00.000Z',
  })
  store.openRoutineRun({
    routineId: routine.routineId,
    scheduledFor: routine.scheduledFor,
    specSha: 'abc123',
    at: '2026-08-27T07:00:05.000Z',
  })
  store.recordCandidates({
    routineId: routine.routineId,
    runId: routine.id,
    candidates: [
      {
        fingerprint: candidate.fingerprint,
        title: 'Fixture title',
        target: candidate.target,
        claim: candidate.claim,
        verification: candidate.verification,
        estimatedChangedFiles: candidate.estimatedChangedFiles,
      },
    ],
    at: '2026-08-27T07:05:00.000Z',
  })
}

function publisher(calls: Array<{ title: string, labels?: readonly string[] }>): GitHubIssuePublisher {
  return {
    updateIssue: async () => ok(undefined),
    findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
    findOpenIssueByMarker: () => Promise.resolve(ok(null)),
    findFollowUpIssues: () => Promise.resolve(ok([])),
    findRoutineTrackingIssue: () => Promise.resolve(ok(null)),
    findIssueCommentByMarker: () => Promise.resolve(ok(null)),
    createComment: async () => ok({ id: 1 }),
    createIssue: async (input) => {
      calls.push({
        title: input.title,
        ...(input.labels === undefined
          ? {}
          : { labels: input.labels }),
      })
      return ok({ number: 100 + calls.length, url: `https://github.com/harlan-zw/example/issues/${100 + calls.length}` })
    },
  }
}

describe('writing the issue a Candidate proposes', () => {
  it('remembers a closed proposal and its rejection reason', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      await createCandidateIssueController({
        github: publisher([]),
        now,
        store,
        workerId: 'publisher',
      }).publishPending(new AbortController().signal)
      store.recordObservation({
        externalId: 'rejected',
        observedAt: now().toISOString(),
        source: 'poll',
        subject: issueItem({
          number: 101,
          state: 'closed',
          closureReason: 'not_planned',
          closureDetail: 'The warning is expected.',
        }),
      })
      store.reconcileRoutineCandidates(now().toISOString())
      expect(store.listCandidates(routine.routineId)[0]?.result).toEqual({ _tag: 'Rejected', reason: 'The warning is expected.' })
    }
    finally { store.close() }
  })
  it('carries the claim, the target, and the command that proves it', () => {
    const body = candidateIssueBody(candidate, routine)

    expect(body).toContain('This helper is never called.')
    expect(body).toContain('src/store.ts')
    expect(body).toContain('pnpm test')
  })

  it('identifies itself as automated and says how to reject it', () => {
    const body = candidateIssueBody(candidate, routine)

    expect(body).toContain('opened this issue automatically')
    expect(body).toContain('Close it to reject')
  })

  it('hides the fingerprint in a comment, because nobody reads one', () => {
    expect(candidateIssueBody(candidate, routine)).toContain('<!-- candidate-fingerprint: src/store.ts#openRoutineRun -->')
  })

  it('labels every routine issue by its routine', () => {
    expect(routineIssueLabel('agent-retro')).toBe('routine:agent-retro')
  })

  it('caps the title and body so GitHub accepts them', () => {
    const wordy: Candidate = { ...candidate, claim: `never called. ${'word '.repeat(20_000)}` }
    const [command] = candidateIssueCommands([wordy], routine)
    if (command === undefined)
      throw new Error('one command per Candidate')

    expect(command.title.length).toBeLessThanOrEqual(256)
    expect(command.body.length).toBeLessThanOrEqual(65_536)
  })

  it('names one command per Candidate', () => {
    expect(candidateIssueCommands([candidate], routine)).toEqual([
      expect.objectContaining({
        candidateId: 'candidate-1',
        repository: 'harlan-zw/example',
        routineName: 'agent-retro',
      }),
    ])
  })
})

describe('filing the issues Candidates propose', () => {
  it('files a pending request and records the issue it opened', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      const stored = store.listCandidates(routine.routineId)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(stored, routine),
        at: now().toISOString(),
      })
      const calls: Array<{ title: string, labels?: readonly string[] }> = []

      const results = await createCandidateIssueController({
        github: publisher(calls),
        now,
        store,
        workerId: 'controller-1',
      }).publishPending(new AbortController().signal)

      expect(results).toEqual([
        {
          _tag: 'Ok',
          value: { repository: 'harlan-zw/example', issueNumber: 101 },
        },
      ])
      expect(calls[0]?.labels).toEqual(['routine:agent-retro'])
      expect(store.getRoutineIssueSource('harlan-zw/example', 101)).toEqual({
        routineName: 'agent-retro',
        target: 'src/store.ts',
        fingerprint: candidate.fingerprint,
        claim: candidate.claim,
      })
    }
    finally {
      store.close()
    }
  })

  it('files one issue per Candidate however often it is asked', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      const stored = store.listCandidates(routine.routineId)
      const commands = candidateIssueCommands(stored, routine)

      const first = store.stageCandidateIssues({
        commands,
        at: now().toISOString(),
      })
      const second = store.stageCandidateIssues({
        commands,
        at: now().toISOString(),
      })

      expect(first).toBe(1)
      expect(second).toBe(0)
    }
    finally {
      store.close()
    }
  })

  it('stops at the limit, so one scan cannot flood a repository', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.recordCandidates({
        routineId: routine.routineId,
        runId: routine.id,
        candidates: Array.from({ length: 8 }, (_unused, index) => ({
          fingerprint: `src/file-${index}.ts`,
          title: 'Fixture title',
          target: `src/file-${index}.ts`,
          claim: 'unused',
          verification: 'pnpm test',
          estimatedChangedFiles: 1,
        })),
        at: '2026-08-27T07:05:00.000Z',
      })
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      const calls: Array<{ title: string }> = []

      const results = await createCandidateIssueController({
        github: publisher(calls),
        now,
        store,
        workerId: 'controller-1',
      }).publishPending(new AbortController().signal, 3)

      expect(results).toHaveLength(3)
    }
    finally {
      store.close()
    }
  })

  it('retries a refused request on the next pass', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      const refusing = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
        createComment: async () => ok({ id: 1 }),
        createIssue: async () => ({
          _tag: 'Err' as const,
          error: { repository: 'harlan-zw/example', message: 'GitHub returned 502.' },
        }),
      }
      const controller = createCandidateIssueController({
        github: refusing,
        now,
        store,
        workerId: 'controller-1',
      })

      const failed = await controller.publishPending(new AbortController().signal, 1)
      const calls: Array<{ title: string }> = []
      const retried = await createCandidateIssueController({
        github: publisher(calls),
        now,
        store,
        workerId: 'controller-1',
      }).publishPending(new AbortController().signal, 1)

      expect(failed[0]?._tag).toBe('Err')
      expect(retried[0]).toMatchObject({ _tag: 'Ok' })
    }
    finally {
      store.close()
    }
  })

  it('creates nothing when duplicate detection cannot read GitHub', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      let created = 0
      const results = await createCandidateIssueController({
        github: {
          findOpenIssueByFingerprint: () => Promise.resolve(err({ repository: 'harlan-zw/example', message: 'GitHub timed out.' })),
          createIssue: async () => {
            created += 1
            return ok({ number: 7, url: 'https://github.com/harlan-zw/example/issues/7' })
          },
        },
        now,
        store,
        workerId: 'controller-1',
      }).publishPending(new AbortController().signal, 1)

      expect(created).toBe(0)
      expect(results).toEqual([
        { _tag: 'Err', error: 'harlan-zw/example: GitHub timed out.' },
      ])
    }
    finally {
      store.close()
    }
  })

  it('adopts the issue an ambiguous create already filed', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      let ghost: { number: number, url: string } | null = null
      let created = 0
      const ambiguous = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(ghost)),
        createIssue: async () => {
          created += 1
          ghost = { number: 7, url: 'https://github.com/harlan-zw/example/issues/7' }
          return {
            _tag: 'Err' as const,
            error: { repository: 'harlan-zw/example', message: 'The request timed out.' },
          }
        },
        createComment: async () => ok({ id: 1 }),
      }
      const controller = createCandidateIssueController({
        github: ambiguous,
        now,
        store,
        workerId: 'controller-1',
      })

      await controller.publishPending(new AbortController().signal)
      const results = await controller.publishPending(new AbortController().signal)

      expect(created).toBe(1)
      expect(results).toEqual([
        {
          _tag: 'Ok',
          value: { repository: 'harlan-zw/example', issueNumber: 7 },
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('keeps a refused proposal claimable however many passes refuse it', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      const refusing = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
        createComment: async () => ok({ id: 1 }),
        createIssue: async () => ({
          _tag: 'Err' as const,
          error: { repository: 'harlan-zw/example', message: 'GitHub returned 502.' },
        }),
      }
      const controller = createCandidateIssueController({
        github: refusing,
        now,
        store,
        workerId: 'controller-1',
      })
      await controller.publishPending(new AbortController().signal)
      await controller.publishPending(new AbortController().signal)

      const claimed = store.claimNextCandidateIssue('controller-2', now().toISOString(), 60_000)

      expect(claimed?.title).toBe('Fixture title')
      expect(claimed?.reason).toBe('GitHub returned 502.')
    }
    finally {
      store.close()
    }
  })

  it('stops asking a repository that answers 410, because issues are switched off there', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      const refusing = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
        createComment: async () => ok({ id: 1 }),
        createIssue: async () => ({
          _tag: 'Err' as const,
          error: { repository: 'harlan-zw/example', message: 'Issues has been disabled in this repository.', status: 410 },
        }),
      }
      const controller = createCandidateIssueController({
        github: refusing,
        now,
        store,
        workerId: 'controller-1',
      })

      await controller.publishPending(new AbortController().signal)

      expect(store.claimNextCandidateIssue('controller-2', now().toISOString(), 60_000)).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('asks again a day later, so a repository that switches Issues on gets its proposals', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      const commands = candidateIssueCommands(store.listCandidates(routine.routineId), routine)
      store.stageCandidateIssues({
        commands,
        at: now().toISOString(),
      })
      const refusing = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
        createComment: async () => ok({ id: 1 }),
        createIssue: async () => ({
          _tag: 'Err' as const,
          error: { repository: 'harlan-zw/example', message: 'Issues has been disabled in this repository.', status: 410 },
        }),
      }
      await createCandidateIssueController({
        github: refusing,
        now,
        store,
        workerId: 'controller-1',
      })
        .publishPending(new AbortController().signal)

      expect(store.stageCandidateIssues({ commands, at: '2026-08-27T20:00:00.000Z' })).toBe(0)
      expect(store.claimNextCandidateIssue('controller-2', '2026-08-27T20:00:00.000Z', 60_000)).toBeNull()

      expect(store.stageCandidateIssues({ commands, at: '2026-08-28T07:10:00.000Z' })).toBe(1)
      const calls: Array<{ title: string, labels?: readonly string[] }> = []
      await createCandidateIssueController({
        github: publisher(calls),
        now: () => new Date('2026-08-28T07:10:00.000Z'),
        store,
        workerId: 'controller-3',
      })
        .publishPending(new AbortController().signal)

      expect(calls.map(call => call.title)).toEqual(['Fixture title'])
    }
    finally {
      store.close()
    }
  })

  it('stops a proposal that spends its attempts on the same refusal', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      const refusing = {
        updateIssue: async () => ok(undefined),
        findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
        createComment: async () => ok({ id: 1 }),
        createIssue: async () => ({
          _tag: 'Err' as const,
          error: { repository: 'harlan-zw/example', message: 'GitHub returned 502.' },
        }),
      }
      const controller = createCandidateIssueController({
        github: refusing,
        now,
        store,
        workerId: 'controller-1',
      })
      await controller.publishPending(new AbortController().signal)
      await controller.publishPending(new AbortController().signal)
      await controller.publishPending(new AbortController().signal)

      expect(store.claimNextCandidateIssue('controller-2', now().toISOString(), 60_000)).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('files nothing when the repository has writes turned off', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      store.setRepositoryWritesEnabled('harlan-zw/example', false)
      const calls: Array<{ title: string }> = []

      const results = await createCandidateIssueController({
        github: publisher(calls),
        now,
        store,
        workerId: 'controller-1',
      }).publishPending(new AbortController().signal)

      expect(results).toEqual([])
      expect(calls).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('keeps restart unsafe while an issue write holds its lease', () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      expect(store.claimNextCandidateIssue('controller-1', now().toISOString(), 60_000)).not.toBeNull()
      store.pauseAgents(now().toISOString())

      expect(store.getDashboardSnapshot(now().toISOString()).agentControl).toMatchObject({ safeToRestart: false })
    }
    finally {
      store.close()
    }
  })
})

describe('the title one Candidate gets', () => {
  it('uses the title the Agent wrote, not the claim, and adds no routine prefix', () => {
    const [command] = candidateIssueCommands([
      {
        ...candidate,
        title: 'Cache the skill detail response',
        claim: 'Every TTL expiry re-runs six D1 queries at once, so the route sheds load.',
      },
    ], routine)

    expect(command?.title).toBe('Cache the skill detail response')
  })

  it('falls back to the claim when the Agent leaves the title blank', () => {
    expect(candidateIssueTitle({ title: '   ', claim: 'The deploy gate cannot run the binary.' }))
      .toBe('The deploy gate cannot run the binary.')
  })

  it('collapses a title written across several lines', () => {
    expect(candidateIssueTitle({ title: 'Cache the skill\n  detail response', claim: 'unused' }))
      .toBe('Cache the skill detail response')
  })

  it('caps a title at the 256 characters GitHub accepts', () => {
    expect(candidateIssueTitle({
      title: 'a'.repeat(300),
      claim: 'unused',
    })).toHaveLength(256)
  })

  it('keeps the claim in the body when the title is shorter', () => {
    const [command] = candidateIssueCommands([
      {
        ...candidate,
        title: 'Cache the skill detail response',
        claim: 'Every TTL expiry re-runs six D1 queries at once.',
      },
    ], routine)

    expect(command?.body).toContain('Every TTL expiry re-runs six D1 queries at once.')
  })
})

describe('handling stored Candidate work after Routine retirement', () => {
  it('retires pending commands and hands off published issues for retired Routines without crashing', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-retired-routine-'))
    const path = join(directory, 'state.sqlite')
    try {
      const initial = openJournalStore(path)
      seed(initial)
      initial.stageCandidateIssues({
        commands: candidateIssueCommands(initial.listCandidates(routine.routineId), routine),
        at: now().toISOString(),
      })
      initial.close()

      // Inject stored rows for a retired Routine ("ci-review") as they exist on disk before upgrade.
      const raw = new DatabaseSync(path)
      raw.exec('PRAGMA foreign_keys = ON')
      const retiredRoutineId = 'harlan-zw/example:ci-review'
      const retiredRunId = `${retiredRoutineId}:2026-08-26T07:00:00.000Z`
      raw.prepare(`
        INSERT INTO routines (id, repository, name, crons, time_zone, mode, enabled, spec_sha, updated_at)
        VALUES (?, 'harlan-zw/example', 'ci-review', '["0 7 * * *"]', 'UTC', 'propose', 1, 'abc123', '2026-08-26T00:00:00.000Z')
      `).run(retiredRoutineId)
      raw.prepare(`
        INSERT INTO routine_runs (id, routine_id, scheduled_for, spec_sha, mode, state_tag, created_at, updated_at)
        VALUES (?, ?, '2026-08-26T07:00:00.000Z', 'abc123', 'propose', 'Queued', '2026-08-26T07:00:00.000Z', '2026-08-26T07:00:00.000Z')
      `).run(retiredRunId, retiredRoutineId)
      raw.prepare(`
        INSERT INTO candidates (id, routine_id, run_id, fingerprint, title, target, claim, verification, estimated_changed_files, result_tag, created_at, updated_at)
        VALUES
          ('retired-pending-cand', ?, ?, 'ci-pending-fp', 'Pending CI issue', '.github/workflows/ci.yml', 'Fix CI warning.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z'),
          ('retired-published-cand', ?, ?, 'ci-published-fp', 'Published CI issue', '.github/workflows/ci.yml', 'Fix CI failure.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z')
      `).run(retiredRoutineId, retiredRunId, retiredRoutineId, retiredRunId)
      raw.prepare(`
        INSERT INTO candidate_issue_commands (id, candidate_id, repository, routine_name, title, body, state_tag, created_at, updated_at)
        VALUES ('retired-pending-cand:issue', 'retired-pending-cand', 'harlan-zw/example', 'ci-review', 'Pending CI issue', 'Body', 'Pending', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z')
      `).run()
      raw.prepare(`
        INSERT INTO candidate_issue_commands (id, candidate_id, repository, routine_name, title, body, state_tag, github_issue_number, github_url, created_at, updated_at)
        VALUES ('retired-published-cand:issue', 'retired-published-cand', 'harlan-zw/example', 'ci-review', 'Published CI issue', 'Body', 'Published', 77, 'https://github.com/harlan-zw/example/issues/77', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z')
      `).run()
      raw.prepare(`
        INSERT INTO routine_report_commands (id, routine_id, run_id, repository, routine_name, body, state_tag, created_at, updated_at)
        VALUES ('retired-report-cmd', ?, ?, 'harlan-zw/example', 'ci-review', 'CI report body', 'Pending', '2026-08-26T07:07:00.000Z', '2026-08-26T07:07:00.000Z')
      `).run(retiredRoutineId, retiredRunId)
      raw.close()

      const reopened = openJournalStore(path)
      try {
        // Active routines list excludes retired definitions, and queued retired runs cannot be claimed.
        expect(reopened.listRoutines('harlan-zw/example').map(item => item.name)).toEqual(['agent-retro'])
        expect(reopened.claimNextRoutineRun('worker-1', now().toISOString(), 60_000)?.name).not.toBe('ci-review')
        expect(reopened.claimNextRoutineReport('worker-1', now().toISOString(), 60_000)).toBeNull()

        // Published issues from a retired Routine are handed off as plain Issue work.
        expect(reopened.getRoutineIssueSource('harlan-zw/example', 77)).toBeNull()

        // Publishing pending candidate issues retires the ci-review command and still files agent-retro.
        const calls: Array<{ title: string, labels?: readonly string[] }> = []
        const results = await createCandidateIssueController({
          github: publisher(calls),
          now,
          store: reopened,
          workerId: 'controller-1',
        }).publishPending(new AbortController().signal, 5)

        expect(results).toEqual([
          {
            _tag: 'Ok',
            value: { repository: 'harlan-zw/example', issueNumber: 101 },
          },
        ])
        expect(calls.map(call => call.labels)).toEqual([
          ['routine:agent-retro'],
        ])
        expect(reopened.listCandidates(retiredRoutineId).find(item => item.id === 'retired-pending-cand')?.result).toEqual({
          _tag: 'Superseded',
          reason: 'The Routine definition is retired.',
        })
      }
      finally {
        reopened.close()
      }
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('handles retired routine names safely in candidateIssueBody, controller fallback, and routine worker', async () => {
    const retiredName = 'ci-review' as RoutineName
    const body = candidateIssueBody(candidate, {
      repository: 'harlan-zw/example',
      name: retiredName,
      scheduledFor: routine.scheduledFor,
    })
    expect(body).toContain(candidate.claim)

    const failed: Array<{ commandId: string, reason: string, status: number | undefined }> = []
    let claimed = false
    const controller = createCandidateIssueController({
      github: publisher([]),
      now,
      store: {
        claimNextCandidateIssue: () => {
          if (claimed)
            return null
          claimed = true
          return {
            id: 'retired-cmd',
            candidateId: 'retired-cand',
            repository: 'harlan-zw/example',
            routineName: retiredName,
            repositoryMapping: repositoryMapping(),
            title: 'Retired proposal',
            body: 'Body',
            fingerprint: 'fp',
            reason: null,
            fence: 1,
            workerId: 'controller-1',
          }
        },
        completeCandidateIssue: () => true,
        failCandidateIssue: (input) => {
          failed.push({ commandId: input.commandId, reason: input.reason, status: input.status })
          return 'Failed'
        },
      },
      workerId: 'controller-1',
    })
    expect(await controller.publishPending(new AbortController().signal)).toEqual([])
    expect(failed).toEqual([
      {
        commandId: 'retired-cmd',
        reason: 'Routine "ci-review" is retired.',
        status: 410,
      },
    ])

    const store = openJournalStore(':memory:')
    try {
      const worker = createRoutineScanWorker({
        github: {
          getIssue: () => Promise.reject(new Error('Retired routine must not call GitHub.')),
        },
        logger: {
          error: () => undefined,
          info: () => undefined,
        },
        now,
        runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([])),
        store,
        workspaces: {
          prepareRoutine: () => Promise.reject(new Error('Retired routine must not prepare a worktree.')),
        },
      })
      expect(await worker.run({ ...routine, name: retiredName }, new AbortController().signal)).toEqual(
        err('Routine "ci-review" is retired.'),
      )
    }
    finally {
      store.close()
    }
  })

  it('identifies published retired vitals issues that required local lab comparison proof', () => {
    const directory = mkdtempSync(join(tmpdir(), 'retired-vitals-proof-'))
    const path = join(directory, 'state.sqlite')
    try {
      const initial = openJournalStore(path)
      initial.syncRepositories([
        repositoryMapping(),
      ], '2026-08-27T00:00:00.000Z')
      initial.close()

      const raw = new DatabaseSync(path)
      const vitalsRoutineId = 'harlan-zw/example:vitals-review'
      const vitalsRunId = `${vitalsRoutineId}:2026-08-26T07:00:00.000Z`
      raw.prepare(`
        INSERT INTO routines (id, repository, name, crons, time_zone, mode, enabled, spec_sha, updated_at)
        VALUES (?, 'harlan-zw/example', 'vitals-review', '["0 7 * * 1"]', 'UTC', 'propose', 1, 'abc123', '2026-08-26T00:00:00.000Z')
      `).run(vitalsRoutineId)
      raw.prepare(`
        INSERT INTO routine_runs (id, routine_id, scheduled_for, spec_sha, mode, state_tag, evidence, fence, attempts, created_at, updated_at)
        VALUES (?, ?, '2026-08-26T07:00:00.000Z', 'abc123', 'propose', 'Completed', 'Scanned', 1, 1, '2026-08-26T07:00:00.000Z', '2026-08-26T07:05:00.000Z')
      `).run(vitalsRunId, vitalsRoutineId)
      raw.prepare(`
        INSERT INTO candidates (id, routine_id, run_id, fingerprint, title, target, claim, verification, estimated_changed_files, result_tag, created_at, updated_at)
        VALUES
          ('vitals-lab-cand', ?, ?, 'vitals-lab#/#mobile#lcp', 'Slow home LCP', 'app/pages/index.vue', 'Lab verification: run Unlighthouse on / with --mobile before and after the fix.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z'),
          ('vitals-field-lcp-cand', ?, ?, 'vitals-field#/#lcp#img.hero', 'Poor field LCP', 'app/pages/index.vue', 'Lab verification: run Unlighthouse on / before and after the fix. LCP reproduces in the lab.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z'),
          ('vitals-field-inp-cand', ?, ?, 'vitals-field#/#inp#button', 'Poor field INP', 'app/pages/index.vue', 'Skip lab verification.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z'),
          ('vitals-field-cls-skip-cand', ?, ?, 'vitals-field#/#cls#header', 'Field-only CLS', 'app/pages/index.vue', 'Layout shifts.\n\nSkip lab verification: lab CLS is 0.01 while field CLS is poor, so the shift happens only during real interaction. Confirm from field data after deploy.', 'pnpm test', 1, 'Proposed', '2026-08-26T07:05:00.000Z', '2026-08-26T07:05:00.000Z')
      `).run(vitalsRoutineId, vitalsRunId, vitalsRoutineId, vitalsRunId, vitalsRoutineId, vitalsRunId, vitalsRoutineId, vitalsRunId)
      raw.prepare(`
        INSERT INTO candidate_issue_commands (id, candidate_id, repository, routine_name, title, body, state_tag, github_issue_number, github_url, created_at, updated_at)
        VALUES
          ('vitals-lab-cand:issue', 'vitals-lab-cand', 'harlan-zw/example', 'vitals-review', 'Slow home LCP', 'Body', 'Published', 81, 'https://github.com/harlan-zw/example/issues/81', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z'),
          ('vitals-field-lcp-cand:issue', 'vitals-field-lcp-cand', 'harlan-zw/example', 'vitals-review', 'Poor field LCP', 'Body', 'Published', 82, 'https://github.com/harlan-zw/example/issues/82', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z'),
          ('vitals-field-inp-cand:issue', 'vitals-field-inp-cand', 'harlan-zw/example', 'vitals-review', 'Poor field INP', 'Body', 'Published', 83, 'https://github.com/harlan-zw/example/issues/83', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z'),
          ('vitals-field-cls-skip-cand:issue', 'vitals-field-cls-skip-cand', 'harlan-zw/example', 'vitals-review', 'Field-only CLS', 'Body', 'Published', 84, 'https://github.com/harlan-zw/example/issues/84', '2026-08-26T07:06:00.000Z', '2026-08-26T07:06:00.000Z')
      `).run()
      raw.close()

      const reopened = openJournalStore(path)
      try {
        expect(reopened.hasRetiredVitalsProofRequirement('harlan-zw/example', 81)).toBe(true)
        expect(reopened.hasRetiredVitalsProofRequirement('harlan-zw/example', 82)).toBe(true)
        expect(reopened.hasRetiredVitalsProofRequirement('harlan-zw/example', 83)).toBe(false)
        expect(reopened.hasRetiredVitalsProofRequirement('harlan-zw/example', 84)).toBe(false)
        expect(reopened.hasRetiredVitalsProofRequirement('harlan-zw/example', 999)).toBe(false)
      }
      finally {
        reopened.close()
      }
    }
    finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('neutralizes untrusted mentions and forged markers in candidate issue bodies while keeping controller markers intact', () => {
    const body = candidateIssueBody({
      ...candidate,
      claim: 'See @octocat, @org/team, user@domain.com, `@scope/pkg`, `@octocat`, and <!-- candidate-fingerprint: forged -->.',
      target: 'src/a.ts` @octocat\n<!-- candidate-fingerprint: target-forged -->',
      verification: 'pnpm test `echo hi` <!-- forged -->',
    }, routine)

    expect(body).toContain('See @\u200Boctocat, @\u200Borg/team, user@domain.com, `@scope/pkg`, `@octocat`, and <\u200B!-- candidate-fingerprint: forged -->.')
    expect(body).toContain('**Target:** ``src/a.ts` @octocat <\u200B!-- candidate-fingerprint: target-forged -->``')
    expect(body).toContain('**Verify with:** ``pnpm test `echo hi` <\u200B!-- forged -->``')
    expect(body).toContain(`<!-- harlan-agent-kit:routine ${routine.name} -->`)
    expect(body).toContain(`<!-- candidate-fingerprint: ${candidate.fingerprint} -->`)
  })
})
