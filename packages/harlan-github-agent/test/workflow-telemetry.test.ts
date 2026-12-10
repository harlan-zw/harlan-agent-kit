import { afterEach, describe, expect, it } from 'vitest'
import { openJournalStore } from '../src/store.ts'
import { repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => stores.splice(0).forEach(store => store.close()))

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  return store
}

describe('workflow telemetry', () => {
  it('stores Routine Agent usage and every retry transition', () => {
    const store = createStore()
    const [routine] = store.syncRoutines({
      repository: 'harlan-zw/example',
      specSha: 'spec-1',
      entries: [
        {
          name: 'daily-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'UTC',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-08-13T01:00:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-08-13T07:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-08-13T07:00:00.000Z',
    })
    if (run === null)
      throw new Error('Expected a Routine run.')
    const first = store.claimNextRoutineRun('routine-1', '2026-08-13T07:00:10.000Z', 60_000)
    if (first === null)
      throw new Error('Expected a Routine claim.')
    store.failRoutineRun({
      taskId: first.id,
      workerId: first.state.workerId,
      fence: first.state.fence,
      at: '2026-08-13T07:00:20.000Z',
      reason: 'The Agent provider timed out.',
    })
    const second = store.claimNextRoutineRun('routine-2', '2026-08-13T07:00:30.000Z', 60_000)
    if (second === null)
      throw new Error('Expected a Routine retry.')
    store.completeRoutineRun({
      taskId: second.id,
      workerId: second.state.workerId,
      fence: second.state.fence,
      at: '2026-08-13T07:00:50.000Z',
      evidence: '0 Candidates',
      usage: {
        _tag: 'Available',
        input: 100,
        cachedInput: 50,
        cacheWrite: 0,
        output: 20,
        reasoning: 10,
      },
    })

    expect(store.getRoutineRun(run.id)).toMatchObject({
      usage: {
        _tag: 'Available',
        input: 100,
        cachedInput: 50,
        cacheWrite: 0,
        output: 20,
        reasoning: 10,
      },
    })
    expect(store.listWorkflowEvents({ stream: 'routine_run', limit: 10 })).toMatchObject([
      {
        event: 'Completed',
        from: 'Running',
        to: 'Completed',
        attempt: 2,
        durationMilliseconds: 20_000,
      },
      {
        event: 'Claimed',
        from: 'Queued',
        to: 'Running',
        attempt: 2,
        durationMilliseconds: 10_000,
      },
      {
        event: 'Retrying',
        from: 'Running',
        to: 'Queued',
        attempt: 1,
        durationMilliseconds: 10_000,
      },
      {
        event: 'Claimed',
        from: 'Queued',
        to: 'Running',
        attempt: 1,
        durationMilliseconds: 10_000,
      },
      {
        event: 'Opened',
        from: null,
        to: 'Queued',
        attempt: 0,
        durationMilliseconds: null,
      },
    ])
    expect(store.listWorkflowEvents({ stream: 'routine_run', limit: 1 })[0]?.usage).toEqual({
      _tag: 'Available',
      input: 100,
      cachedInput: 50,
      cacheWrite: 0,
      output: 20,
      reasoning: 10,
    })
  })
})
