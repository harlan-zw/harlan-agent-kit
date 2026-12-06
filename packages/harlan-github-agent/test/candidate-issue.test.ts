import type { GitHubIssuePublisher } from '../src/github.ts'
import type { Candidate, ClaimedRoutineRun } from '../src/types.ts'
import { describe, expect, it } from 'vitest'
import { candidateFingerprintMarker, candidateIssueBody, candidateIssueCommands, candidateIssueTitle, createCandidateIssueController, routineIssueLabel } from '../src/candidate-issue-controller.ts'
import { err, ok } from '../src/result.ts'
import { getRoutine } from '../src/routines/index.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, repositoryMapping } from './fixtures.ts'

const now = () => new Date('2026-08-27T07:10:00.000Z')

const routine: ClaimedRoutineRun = {
  id: 'harlan-zw/example:pr-triage:2026-08-27T07:00:00.000Z',
  routineId: 'harlan-zw/example:pr-triage',
  repository: 'harlan-zw/example',
  repositoryMapping: repositoryMapping(),
  name: 'pr-triage',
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
        name: 'pr-triage',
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
    expect(routineIssueLabel('sentry-checkin')).toBe('routine:sentry-checkin')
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
        routineName: 'pr-triage',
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
      expect(calls[0]?.labels).toEqual(['routine:pr-triage'])
      expect(store.getRoutineIssueSource('harlan-zw/example', 101)).toEqual({
        routineName: 'pr-triage',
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

  it('reuses one open dependency issue when a different version batch arrives', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      const dependencyRoutine = { ...routine, name: 'dependency-updates' as const }
      store.recordCandidates({
        routineId: routine.routineId,
        runId: routine.id,
        candidates: [
          { ...candidate, fingerprint: 'dependency-updates:new-version' },
        ],
        at: now().toISOString(),
      })
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId), dependencyRoutine),
        at: now().toISOString(),
      })
      let open: { number: number, url: string } | null = null
      const created: string[] = []
      const searched: string[] = []
      const controller = createCandidateIssueController({
        now,
        store,
        workerId: 'controller-1',
        github: {
          findOpenIssueByFingerprint: async ({ fingerprint }) => {
            searched.push(fingerprint)
            return ok(open)
          },
          createIssue: async ({ body }) => {
            created.push(body)
            open = { number: 7, url: 'https://github.com/harlan-zw/example/issues/7' }
            return ok(open)
          },
        },
      })
      const results = await controller.publishPending(new AbortController().signal)
      expect(results).toEqual([
        {
          _tag: 'Ok',
          value: { repository: routine.repository, issueNumber: 7 },
        },
        {
          _tag: 'Ok',
          value: { repository: routine.repository, issueNumber: 7 },
        },
      ])
      expect(created).toHaveLength(1)
      expect(created[0]).toContain('<!-- candidate-fingerprint: dependency-updates -->')
      expect(searched).toEqual(['dependency-updates', 'dependency-updates'])
    }
    finally {
      store.close()
    }
  })

  it('files minor and patch work and major work as two dependency issues', async () => {
    const store = openJournalStore(':memory:')
    try {
      seed(store)
      const dependencyRoutine = { ...routine, name: 'dependency-updates' as const }
      const parsed = getRoutine('dependency-updates').parseResponse({
        outcome: 'complete',
        report: 'Registry scan completed.',
        updates: [
          {
            manifest: 'package.json',
            name: 'vue',
            current: '3.5.0',
            latest: '3.6.0',
          },
          {
            manifest: 'package.json',
            name: 'nuxt',
            current: '4.0.0',
            latest: '5.0.0',
          },
        ],
      })
      if (parsed._tag !== 'Ok')
        throw new Error('Expected dependency proposals.')
      store.recordCandidates({
        routineId: routine.routineId,
        runId: routine.id,
        candidates: parsed.value.candidates,
        at: now().toISOString(),
      })
      store.stageCandidateIssues({
        commands: candidateIssueCommands(store.listCandidates(routine.routineId).filter(value => value.fingerprint.startsWith('dependency-updates:')), dependencyRoutine),
        at: now().toISOString(),
      })
      // GitHub finds an open issue by its exact marker, as the real search does.
      const bodies: string[] = []
      const controller = createCandidateIssueController({
        now,
        store,
        workerId: 'controller-1',
        github: {
          findOpenIssueByFingerprint: async ({ fingerprint }) => {
            const index = bodies.findIndex(body => body.includes(candidateFingerprintMarker(fingerprint)))
            return ok(index === -1
              ? null
              : { number: 7 + index, url: `https://github.com/harlan-zw/example/issues/${7 + index}` })
          },
          createIssue: async ({ body }) => {
            bodies.push(body)
            return ok({ number: 6 + bodies.length, url: `https://github.com/harlan-zw/example/issues/${6 + bodies.length}` })
          },
        },
      })

      const results = await controller.publishPending(new AbortController().signal)

      expect(results.map(result => result._tag === 'Ok'
        ? result.value.issueNumber
        : result.error).sort()).toEqual([7, 8])
      expect(bodies).toHaveLength(2)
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
