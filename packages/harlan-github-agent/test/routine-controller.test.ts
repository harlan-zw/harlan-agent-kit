import type { GitHubReadError, GitHubSource, RoutineSpecSource } from '../src/github.ts'
import type { Result } from '../src/result.ts'
import { describe, expect, it } from 'vitest'
import { ok } from '../src/result.ts'
import { planRoutineRuns, retireUnmappedRoutines, syncRepositoryRoutines } from '../src/routine-controller.ts'
import { openJournalStore } from '../src/store.ts'
import { repositoryMapping } from './fixtures.ts'

const specText = `
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 7 * * *"
    timezone: UTC
`

function githubReturning(source: Result<RoutineSpecSource, GitHubReadError>): Pick<GitHubSource, 'readRoutineSpec'> {
  return {
    readRoutineSpec: async () => source,
  }
}

const at = (iso = '2026-08-27T08:00:00.000Z') => () => new Date(iso)
const mapped = [
  repositoryMapping(),
]

describe('syncing one repository Routine spec', () => {
  it('stores what the default branch declares, with its commit', async () => {
    const store = openJournalStore(':memory:')
    try {
      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Present', specSha: 'abc123', text: specText })),
        now: at(),
        store,
      })

      expect(outcome).toMatchObject({ _tag: 'Synced' })
      expect(store.listRoutines()).toMatchObject([
        {
          name: 'daily-checkin',
          specSha: 'abc123',
          crons: ['0 7 * * *'],
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('stores nothing when the repository declares no spec, which is normal', async () => {
    const store = openJournalStore(':memory:')
    try {
      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Absent', specSha: 'abc123' })),
        now: at(),
        store,
      })

      expect(outcome).toEqual({ _tag: 'Absent', retired: [] })
      expect(store.listRoutines()).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('names the routines it retires when a declared spec disappears', async () => {
    const store = openJournalStore(':memory:')
    try {
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({
          _tag: 'Present',
          specSha: 'abc123',
          text: 'version: 1\nroutines:\n  - name: daily-checkin\n    on:\n      schedule:\n        - cron: "0 5 * * *"\n    timezone: Australia/Sydney\n    mode: propose\n    enabled: true\n',
        })),
        now: at(),
        store,
      })
      expect(store.listRoutines().map(routine => routine.name)).toEqual(['daily-checkin'])

      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Absent', specSha: 'def456' })),
        now: at(),
        store,
      })

      expect(outcome).toEqual({
        _tag: 'Absent',
        retired: ['daily-checkin'],
      })
      expect(store.listRoutines()).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('refuses a spec that reaches past its authority, and runs none of it', async () => {
    const store = openJournalStore(':memory:')
    try {
      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({
          _tag: 'Present',
          specSha: 'abc123',
          text: 'version: 1\nroutines:\n  - name: daily-checkin\n    command: rm -rf /\n    on:\n      schedule:\n        - cron: "0 9 * * *"\n',
        })),
        now: at(),
        store,
      })

      expect(outcome).toMatchObject({ _tag: 'Refused' })
      expect(store.listRoutines()).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('refuses a spec whose cron can never come due', async () => {
    const store = openJournalStore(':memory:')
    try {
      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({
          _tag: 'Present',
          specSha: 'abc123',
          text: 'version: 1\nroutines:\n  - name: daily-checkin\n    on:\n      schedule:\n        - cron: "0 99 * * *"\n',
        })),
        now: at(),
        store,
      })

      expect(outcome).toMatchObject({ _tag: 'Refused', reason: 'daily-checkin: Write a hour from 0 to 23.' })
      expect(store.listRoutines()).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('keeps stored Routines when GitHub cannot answer, because the spec may be fine', async () => {
    const store = openJournalStore(':memory:')
    try {
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Present', specSha: 'abc123', text: specText })),
        now: at(),
        store,
      })
      const outcome = await syncRepositoryRoutines(repositoryMapping(), {
        github: {
          readRoutineSpec: async () => ({
            _tag: 'Err',
            error: { repository: 'harlan-zw/example', message: 'GitHub is unavailable.' },
          }),
        },
        now: at('2026-08-27T09:00:00.000Z'),
        store,
      })

      expect(outcome).toMatchObject({ _tag: 'Unread' })
      expect(store.listRoutines()).toHaveLength(1)
    }
    finally {
      store.close()
    }
  })

  it('requests saved Candidates when a report Routine changes to propose', async () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRepositories([
        repositoryMapping(),
      ], '2026-08-27T00:00:00.000Z')
      store.setRepositoryWritesEnabled('harlan-zw/example', true)
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Present', specSha: 'report-sha', text: specText })),
        now: at('2026-08-27T00:00:00.000Z'),
        store,
      })
      const run = store.openRoutineRun({
        routineId: 'harlan-zw/example:daily-checkin',
        scheduledFor: '2026-08-27T07:00:00.000Z',
        specSha: 'report-sha',
        at: '2026-08-27T07:00:05.000Z',
      })
      if (run === null)
        throw new Error('Expected a Routine run.')
      const [candidate] = store.recordCandidates({
        routineId: run.routineId,
        runId: run.id,
        candidates: [
          {
            fingerprint: 'src/cache.ts#stale-fallback',
            title: 'Fixture title',
            target: 'src/cache.ts',
            claim: 'The stale fallback differs between cache readers.',
            verification: 'pnpm test',
            estimatedChangedFiles: 2,
          },
        ],
        at: '2026-08-27T07:05:00.000Z',
      })
      if (candidate === undefined)
        throw new Error('Expected a saved Candidate.')

      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({
          _tag: 'Present',
          specSha: 'propose-sha',
          text: specText.replace('timezone: UTC', 'timezone: UTC\n    mode: propose'),
        })),
        now: at('2026-08-27T08:00:00.000Z'),
        store,
      })

      expect(store.claimNextCandidateIssue('controller-1', '2026-08-27T08:01:00.000Z', 60_000))
        .toMatchObject({ candidateId: candidate.id })
    }
    finally {
      store.close()
    }
  })
})

describe('planning the Routine runs that are due', () => {
  async function seed(store: ReturnType<typeof openJournalStore>, text = specText): Promise<void> {
    await syncRepositoryRoutines(repositoryMapping(), {
      github: githubReturning(ok({ _tag: 'Present', specSha: 'abc123', text })),
      now: at('2026-08-26T00:00:00.000Z'),
      store,
    })
  }

  it('opens a run for a Routine whose instant has passed', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store)
      const plan = planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      })

      expect(plan.opened).toMatchObject([
        { name: 'daily-checkin', scheduledFor: '2026-08-27T07:00:00.000Z' },
      ])
      expect(plan.skipped).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('opens nothing on a second pass, so one instant runs once', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store)
      planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      })
      const second = planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:31:00.000Z'),
        store,
      })

      expect(second.opened).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('records a skip for an instant outside the catch-up window', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store)
      planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      })
      const later = planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-29T06:00:00.000Z'),
        store,
      })

      expect(later.opened).toEqual([])
      expect(later.skipped).toMatchObject([
        { scheduledFor: '2026-08-28T07:00:00.000Z' },
      ])
    }
    finally {
      store.close()
    }
  })

  it('writes nothing to GitHub for a skipped run, and keeps the run for the Dashboard', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store)
      planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      })
      planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-29T06:00:00.000Z'),
        store,
      })

      expect(store.getDashboardSnapshot('2026-08-29T06:00:00.000Z').routineRuns.find(run => run.scheduledFor === '2026-08-28T07:00:00.000Z'))
        .toMatchObject({
          state: { _tag: 'Skipped' },
          reportState: null,
          report: null,
        })
    }
    finally {
      store.close()
    }
  })

  it('opens one run for a Routine that lists two schedules on the same morning', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store, `
version: 1
routines:
  - name: daily-checkin
    timezone: UTC
    on:
      schedule:
        - cron: "0 7 * * *"
        - cron: "0 7 * * 4"
`)
      const plan = planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      })

      expect(plan.opened).toHaveLength(1)
      expect(plan.opened[0]?.scheduledFor).toBe('2026-08-27T07:00:00.000Z')
    }
    finally {
      store.close()
    }
  })

  it('opens nothing for a disabled Routine, and no catch-up when it returns', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seed(store, `
version: 1
routines:
  - name: daily-checkin
    enabled: false
    timezone: UTC
    on:
      schedule:
        - cron: "0 7 * * *"
`)

      expect(planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-27T07:30:00.000Z'),
        store,
      }).opened).toEqual([])
    }
    finally {
      store.close()
    }
  })
})

const sydneySpec = 'version: 1\nroutines:\n  - name: daily-checkin\n    on:\n      schedule:\n        - cron: "0 5 * * *"\n    timezone: Australia/Sydney\n    mode: propose\n    enabled: true\n'

describe('moving a Routine spec', () => {
  it('keeps the last run across retire and revive, so a missed instant is still reported', async () => {
    const store = openJournalStore(':memory:')
    try {
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Present', specSha: 'abc123', text: sydneySpec })),
        now: at('2026-08-30T18:00:00.000Z'),
        store,
      })
      const onTime = planRoutineRuns({
        repositories: mapped,
        now: at('2026-08-30T19:00:30.000Z'),
        store,
      })
      expect(onTime.opened.map(run => run.scheduledFor)).toEqual(['2026-08-30T19:00:00.000Z'])

      // The next morning passes with no pass planning it. That afternoon the
      // spec file moves, so one sync retires the Routine and the next revives it.
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Absent', specSha: 'def456' })),
        now: at('2026-09-01T04:21:49.000Z'),
        store,
      })
      await syncRepositoryRoutines(repositoryMapping(), {
        github: githubReturning(ok({ _tag: 'Present', specSha: 'def456', text: sydneySpec })),
        now: at('2026-09-01T04:21:50.000Z'),
        store,
      })

      const afterMove = planRoutineRuns({
        repositories: mapped,
        now: at('2026-09-01T04:25:00.000Z'),
        store,
      })
      expect(afterMove.opened).toEqual([])
      expect(afterMove.skipped.map(run => run.scheduledFor)).toEqual(['2026-08-31T19:00:00.000Z'])
    }
    finally {
      store.close()
    }
  })
})

describe('routines of a repository with no Repository mapping', () => {
  async function seedQueuedRun(store: ReturnType<typeof openJournalStore>): Promise<void> {
    await syncRepositoryRoutines(repositoryMapping(), {
      github: githubReturning(ok({ _tag: 'Present', specSha: 'abc123', text: specText })),
      now: at('2026-08-26T00:00:00.000Z'),
      store,
    })
    planRoutineRuns({
      repositories: mapped,
      now: at('2026-08-27T07:30:00.000Z'),
      store,
    })
  }

  it('opens no run and names the Routine when its repository left the mapping', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seedQueuedRun(store)
      const renamed = repositoryMapping({ github: 'harlan-zw/example.com' })

      const plan = planRoutineRuns({
        repositories: [renamed],
        now: at('2026-08-28T07:30:00.000Z'),
        store,
      })

      expect(plan.opened).toEqual([])
      expect(plan.skipped).toEqual([])
      expect(plan.unmapped).toEqual([
        {
          repository: 'harlan-zw/example',
          names: ['daily-checkin'],
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('opens no run for a repository whose mapping is disabled', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seedQueuedRun(store)

      const plan = planRoutineRuns({
        repositories: [
          repositoryMapping({ enabled: false }),
        ],
        now: at('2026-08-28T07:30:00.000Z'),
        store,
      })

      expect(plan.opened).toEqual([])
      expect(plan.unmapped).toEqual([
        {
          repository: 'harlan-zw/example',
          names: ['daily-checkin'],
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('retires the Routines and supersedes their queued runs after a settled discovery', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seedQueuedRun(store)

      const outcome = retireUnmappedRoutines({
        repositories: [
          repositoryMapping({ github: 'harlan-zw/example.com' }),
        ],
        unresolved: [],
        now: at('2026-08-28T00:00:00.000Z'),
        store,
      })

      expect(outcome).toEqual({
        retired: [
          {
            repository: 'harlan-zw/example',
            names: ['daily-checkin'],
          },
        ],
        deferred: [],
      })
      expect(store.listRoutines()).toEqual([])
      const runs = store.listRoutineRuns('harlan-zw/example:daily-checkin')
      expect(runs.map(run => run.state)).toEqual([
        {
          _tag: 'Superseded',
          reason: expect.stringContaining('Repository mapping'),
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('keeps the Routines of a repository discovery could not settle', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seedQueuedRun(store)

      const outcome = retireUnmappedRoutines({
        repositories: [],
        unresolved: ['Harlan-ZW/Example'],
        now: at('2026-08-28T00:00:00.000Z'),
        store,
      })

      expect(outcome).toEqual({
        retired: [],
        deferred: [
          {
            repository: 'harlan-zw/example',
            names: ['daily-checkin'],
          },
        ],
      })
      expect(store.listRoutines().map(routine => routine.name)).toEqual(['daily-checkin'])
      const runs = store.listRoutineRuns('harlan-zw/example:daily-checkin')
      expect(runs.map(run => run.state._tag)).toEqual(['Queued'])
    }
    finally {
      store.close()
    }
  })

  it('leaves the Routines of a mapped repository alone, whatever the letter case', async () => {
    const store = openJournalStore(':memory:')
    try {
      await seedQueuedRun(store)

      const outcome = retireUnmappedRoutines({
        repositories: [
          repositoryMapping({ github: 'Harlan-ZW/Example' }),
        ],
        unresolved: [],
        now: at('2026-08-28T00:00:00.000Z'),
        store,
      })

      expect(outcome).toEqual({ retired: [], deferred: [] })
      expect(store.listRoutines().map(routine => routine.name)).toEqual(['daily-checkin'])
    }
    finally {
      store.close()
    }
  })
})
