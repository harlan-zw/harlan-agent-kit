import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { createControlClient } from '../src/index.ts'
import { dashboardSnapshot } from './fixtures.ts'

const baseUrl = 'https://hogwild.example.test'
const password = 'test-password-with-at-least-32-bytes'

function clientWith(responses: Response[], requests: Request[]) {
  return createControlClient({
    authentication: { _tag: 'Basic', password },
    baseUrl,
    fetch: async (input, init) => {
      requests.push(new Request(input, init))
      const response = responses.shift()
      if (response === undefined)
        throw new Error('No response was prepared.')
      return response
    },
  })
}

describe('harlan GitHub Agent control client', () => {
  it.each([
    {
      _tag: 'Ok',
      value: { taskId: 'wrong-task', activity: [] },
    },
    {
      _tag: 'Ok',
      value: {
        taskId: 'task',
        activity: [
          {
            _tag: 'Progress',
            at: 'now',
            text: 'Reading.',
            percent: 101,
          },
        ],
      },
    },
    {
      _tag: 'Err',
      error: {
        _tag: 'TaskActivityUnavailable',
        taskId: 'task',
        state: 'Unknown',
        message: 'Unavailable.',
      },
    },
    {
      _tag: 'Err',
      error: { _tag: 'TaskNotFound', taskId: 'wrong-task', message: 'Missing.' },
    },
  ])('rejects invalid focused activity: %j', async (response) => {
    const created = clientWith([
      Response.json(response),
    ], [])
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.activity('task')).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
  })

  it('encodes a Repair Task ID in the focused activity request', async () => {
    const requests: Request[] = []
    const taskId = `logged-finding:${'a'.repeat(64)}`
    const created = clientWith([
      Response.json({
        _tag: 'Ok',
        value: { taskId, activity: [] },
      }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.activity(taskId)).toEqual({ _tag: 'Ok', value: [] })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/tasks/activity?task=logged-finding%3A${'a'.repeat(64)}`)
  })

  it('pins a helper Update commit and parses its preparation phase', async () => {
    const requests: Request[] = []
    const targetCommit = 'c'.repeat(40)
    const receipt = {
      _tag: 'Requested',
      id: 'update-1',
      source: 'helper',
      operation: { _tag: 'Update', targetCommit, preparation: 'Ready' },
      requestedAt: '2026-10-12T01:00:00.000Z',
    }
    const created = clientWith([
      Response.json(receipt, { status: 202 }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.update(targetCommit)).toEqual({ _tag: 'Ok', value: receipt })
    expect(await requests[0]?.json()).toEqual({ source: 'helper', targetCommit })
  })

  it.each(['Queued', 'AlreadyQueued'])('reruns exact Issue triage: %s', async (_tag) => {
    const requests: Request[] = []
    const receipt = {
      _tag,
      taskId: 'b'.repeat(64),
    }
    const created = clientWith([
      Response.json(receipt, { status: 202 }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.rerunIssueTriage('harlan-zw/example', 12, 'a'.repeat(64))).toEqual({ _tag: 'Ok', value: receipt })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/issues/rerun-triage`)
    expect(requests[0]?.headers.get('origin')).toBe(baseUrl)
    expect(await requests[0]?.json()).toEqual({
      repository: 'harlan-zw/example',
      issueNumber: 12,
      revisionId: 'a'.repeat(64),
    })
  })

  it('rejects malformed Issue triage acceptance', async () => {
    const created = clientWith([
      Response.json({ _tag: 'Queued', taskId: '' }, { status: 202 }),
    ], [])
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.rerunIssueTriage('harlan-zw/example', 12, 'a'.repeat(64))).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
  })
  it.each([
    [
      {
        _tag: 'Apply',
        taskId: `logged-finding:${'a'.repeat(64)}`,
        commitSha: 'b'.repeat(40),
        expectedBase: 'c'.repeat(40),
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        reason: 'Failed',
      },
    ],
    [
      {
        _tag: 'Plan',
        taskId: 'another-task',
        commitSha: 'b'.repeat(40),
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        reason: 'Failed',
      },
    ],
  ])('refuses invalid Repair inspection data: %j', async (candidate) => {
    const created = clientWith([
      Response.json({
        ...dashboardSnapshot(),
        repairRecoveryCandidates: [candidate],
      }),
    ], [])
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.state()).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
  })
  it('returns durable Repair acceptance without waiting for repository checks', async () => {
    const requests: Request[] = []
    const taskId = `logged-finding:${'a'.repeat(64)}`
    const receipt = { _tag: 'Accepted', taskId, fence: 4 }
    const created = clientWith([
      Response.json(receipt, { status: 202 }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    const request = {
      _tag: 'Apply' as const,
      taskId,
      commitSha: 'c'.repeat(40),
      expectedBase: 'b'.repeat(40),
    }
    expect(await created.value.recoverRepair(request)).toEqual({ _tag: 'Ok', value: receipt })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/tasks/recover-repair`)
    expect(requests[0]?.headers.get('origin')).toBe(baseUrl)
    expect(await requests[0]?.json()).toEqual(request)
  })
  it('reads health before the shared dashboard state', async () => {
    const requests: Request[] = []
    const snapshot = dashboardSnapshot()
    const created = clientWith([
      Response.json({
        status: 'ready',
        mutationsEnabled: false,
        repositories: 2,
        issues: 3,
        pullRequests: 4,
        tasks: 5,
      }),
      Response.json(snapshot),
    ], requests)

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.status()

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        health: {
          status: 'ready',
          mutationsEnabled: false,
          repositories: 2,
          issues: 3,
          pullRequests: 4,
          tasks: 5,
        },
        state: snapshot,
      },
    })
    expect(requests.map(request => request.url)).toEqual([
      `${baseUrl}/health`,
      `${baseUrl}/api/state`,
    ])
    expect(requests[0]?.headers.get('authorization')).toBe(`Basic ${Buffer.from(`agent:${password}`).toString('base64')}`)
  })

  it('sends one guarded Restart request through the existing control API', async () => {
    const requests: Request[] = []
    const accepted = {
      _tag: 'Requested' as const,
      id: 'request-1',
      source: 'helper' as const,
      operation: { _tag: 'Restart' as const },
      requestedAt: '2026-09-02T01:00:00.000Z',
    }
    const created = clientWith([
      Response.json(accepted, { status: 202 }),
    ], requests)

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.restart()

    expect(result).toEqual({ _tag: 'Ok', value: accepted })
    expect(requests[0]?.method).toBe('POST')
    expect(requests[0]?.headers.get('origin')).toBe(baseUrl)
    await expect(requests[0]?.json()).resolves.toEqual({ source: 'helper' })
  })

  it('reloads external watches through the control API', async () => {
    const requests: Request[] = []
    const created = clientWith([
      Response.json({ repositories: 3, issues: 12 }),
    ], requests)

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.reloadExternalWatches()

    expect(result).toEqual({
      _tag: 'Ok',
      value: { repositories: 3, issues: 12 },
    })
    expect(requests[0]?.method).toBe('POST')
    expect(requests[0]?.url).toBe(`${baseUrl}/api/external-watches/reload`)
  })

  it('stops Service Review for the exact head', async () => {
    const requests: Request[] = []
    const created = clientWith([
      Response.json({ _tag: 'Stopped' }),
    ], requests)
    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.stopReview('harlan-zw/example', 24, 'a'.repeat(40))
    expect(result).toEqual({
      _tag: 'Ok',
      value: { _tag: 'Stopped' },
    })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/reviews/stop`)
    await expect(requests[0]?.json()).resolves.toEqual({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      headSha: 'a'.repeat(40),
    })
  })

  it('returns an HTTP failure as a value', async () => {
    const created = clientWith([
      Response.json({ message: 'The task already finished.' }, { status: 409 }),
    ], [])

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.cancelTask('a'.repeat(64))

    expect(result).toEqual({
      _tag: 'Err',
      error: { _tag: 'HttpFailure', status: 409, message: 'The task already finished.' },
    })
  })

  it('returns an HTTP failure with the status for a non-JSON error body', async () => {
    const created = clientWith([
      new Response('<html>Bad Gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      }),
    ], [])

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.cancelTask('a'.repeat(64))

    expect(result).toEqual({
      _tag: 'Err',
      error: { _tag: 'HttpFailure', status: 502, message: 'The service returned HTTP 502.' },
    })
  })

  it('opens a Routine run through the service', async () => {
    const requests: Request[] = []
    const run = {
      id: 'harlan-zw/example:daily-checkin:2026-09-03T04:10:00.000Z',
      routineId: 'harlan-zw/example:daily-checkin',
      scheduledFor: '2026-09-03T04:10:00.000Z',
      state: { _tag: 'Queued' },
    }
    const created = clientWith([
      Response.json(run, { status: 202 }),
    ], requests)

    expect(created._tag).toBe('Ok')
    if (created._tag === 'Err')
      return
    const result = await created.value.runRoutine('harlan-zw/example:daily-checkin')

    expect(result).toEqual({ _tag: 'Ok', value: run })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/routines/run`)
    expect(await requests[0]?.json()).toEqual({ routineId: 'harlan-zw/example:daily-checkin' })
  })
})

describe('incident resolution client boundary', () => {
  const input = {
    incidentId: 'a'.repeat(64),
    lastSeenAt: '2026-10-12T00:00:00.000Z',
    evidence: 'Merged fix verified.',
  }
  it.each(['Resolved', 'AlreadyResolved'])('parses %s and sends the exact recovery evidence', async (_tag) => {
    const requests: Request[] = []
    const created = clientWith([
      Response.json({ _tag }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.resolveIncident(input)).toEqual({
      _tag: 'Ok',
      value: { _tag },
    })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/incidents/resolve`)
    expect(await requests[0]?.json()).toEqual(input)
    expect(requests[0]?.headers.get('origin')).toBe(baseUrl)
  })
  it('rejects malformed request before HTTP and malformed acceptance after HTTP', async () => {
    const requests: Request[] = []
    const created = clientWith([
      Response.json({ _tag: 'Accepted' }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.resolveIncident({ ...input, evidence: '' })).toMatchObject({ _tag: 'Err' })
    expect(requests).toEqual([])
    expect(await created.value.resolveIncident(input)).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
  })
})

describe('review reads', () => {
  it('reads authenticated Review history and filters by the exact head', async () => {
    const requests: Request[] = []
    const run = {
      id: 'review-a',
      repository: 'harlan-zw/example',
      pullRequestNumber: 12,
      headSha: 'a'.repeat(40),
      outcome: { _tag: 'Ready' },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      findings: [],
      startedAt: '2026-10-12T01:00:00Z',
      completedAt: '2026-10-12T01:01:00Z',
    }
    const created = clientWith([
      Response.json({
        runs: [
          run,
          {
            ...run,
            id: 'review-b',
            headSha: 'b'.repeat(40),
          },
        ],
      }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.reviews({ repository: run.repository, number: 12, head: run.headSha })).toEqual({
      _tag: 'Ok',
      value: {
        runs: [run],
      },
    })
    expect(requests[0]?.url).toBe(`${baseUrl}/api/reviews?repository=harlan-zw%2Fexample&pull_request=12`)
    expect(requests[0]?.headers.get('authorization')).toBe(`Basic ${Buffer.from(`agent:${password}`).toString('base64')}`)
  })
  it('rejects invalid targets before requesting and malformed Review responses after requesting', async () => {
    const requests: Request[] = []
    const created = clientWith([
      Response.json({
        runs: [
          { headSha: 'latest' },
        ],
      }),
    ], requests)
    if (created._tag === 'Err')
      throw new Error(created.error.message)
    expect(await created.value.reviews({ repository: 'harlan-zw/example', number: 12, head: 'latest' })).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
    expect(requests).toEqual([])
    expect(await created.value.reviews({ repository: 'harlan-zw/example', number: 12 })).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'InvalidResponse' },
    })
  })
})
