import { afterEach, expect, it, vi } from 'vitest'
import { createDesktopTurnLease, readDesktopControllerResponse } from '../src/desktop-turn-client.ts'

afterEach(() => vi.useRealTimers())

it('ends a rejected event request even while heartbeats succeed', async () => {
  vi.useFakeTimers()
  const lease = createDesktopTurnLease({
    signal: new AbortController().signal,
    stop: vi.fn(),
    now: Date.now,
  })
  const send = vi.fn(() => readDesktopControllerResponse(
    Response.json({ message: 'Desktop event is unsupported.' }, { status: 400 }),
    '/api/desktop/events',
  ))
  const outcome = vi.fn()
  const pending = lease.request(send).catch(outcome)
  try {
    await lease.heartbeat(async () => ({ active: true }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(send).toHaveBeenCalledOnce()
    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({
      message: 'The Controller rejected /api/desktop/events with HTTP 400. Desktop event is unsupported.',
    }))
  }
  finally {
    lease.close()
    await pending
  }
})

it('stops the Agent when the Controller rejects its heartbeat', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const lease = createDesktopTurnLease({ signal: new AbortController().signal, stop, now: Date.now })
  const send = vi.fn(() => readDesktopControllerResponse<{ active: boolean }>(
    new Response(null, { status: 403 }),
    '/api/desktop/heartbeat',
  ))
  const pending = lease.heartbeat(send)
  try {
    await vi.advanceTimersByTimeAsync(1000)
    expect(stop).toHaveBeenCalledOnce()
    expect(lease.signal.reason).toMatchObject({
      message: 'The Controller rejected /api/desktop/heartbeat with HTTP 403.',
    })
    expect(send).toHaveBeenCalledOnce()
  }
  finally {
    lease.close()
    await pending
  }
})

it.each([408, 425, 429, 502])('retries HTTP %s within the lease', async (status) => {
  vi.useFakeTimers()
  const lease = createDesktopTurnLease({
    signal: new AbortController().signal,
    stop: vi.fn(),
    now: Date.now,
  })
  const send = vi.fn<() => Promise<{ accepted: boolean } | null>>()
    .mockImplementationOnce(() => readDesktopControllerResponse(new Response(null, { status }), '/api/desktop/events'))
    .mockResolvedValueOnce({ accepted: true })
  const pending = lease.request(send)
  const result = expect(pending).resolves.toEqual({ accepted: true })
  try {
    await vi.advanceTimersByTimeAsync(250)
    await result
    expect(send).toHaveBeenCalledTimes(2)
  }
  finally {
    lease.close()
  }
})

it('recovers one failed heartbeat while its authority lease remains live', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  let calls = 0
  const lease = createDesktopTurnLease({ signal: new AbortController().signal, stop, now: Date.now })
  const api = async () => {
    if (++calls === 1) {
      await new Promise(resolve => setTimeout(resolve, 10_000))
      throw new Error('Temporary connection failure.')
    }
    return { active: true }
  }
  const recovering = lease.heartbeat(api)
  await vi.advanceTimersByTimeAsync(10_250)
  await recovering
  await vi.advanceTimersByTimeAsync(3000)
  await lease.heartbeat(api)
  await vi.advanceTimersByTimeAsync(12_001)
  expect(stop).not.toHaveBeenCalled()
  lease.close()
})

it('stops at lease expiry even when a heartbeat request never returns', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const lease = createDesktopTurnLease({ signal: new AbortController().signal, stop, now: Date.now })
  void lease.heartbeat(() => new Promise(() => {}))
  await vi.advanceTimersByTimeAsync(15_000)
  expect(stop).toHaveBeenCalledOnce()
  expect(lease.signal.aborted).toBe(true)
  lease.close()
})

it('honours explicit cancellation immediately and never retries its result', async () => {
  const stop = vi.fn()
  const lease = createDesktopTurnLease({ signal: new AbortController().signal, stop, now: Date.now })
  await lease.heartbeat(async () => ({ active: false }))
  const send = vi.fn(async () => true)
  await expect(lease.request(send)).rejects.toThrow()
  expect(stop).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  lease.close()
})

it('retries the same event after an acknowledgement disappears', async () => {
  vi.useFakeTimers()
  const sent: unknown[] = []
  const event = {
    sequence: 0,
    events: [
      { _tag: 'Message', text: 'one' },
    ],
  }
  const lease = createDesktopTurnLease({
    signal: new AbortController().signal,
    stop: vi.fn(),
    now: Date.now,
  })
  const response = lease.request(async () => {
    sent.push(event)
    if (sent.length === 1)
      throw new Error('Response lost after acceptance.')
    return { accepted: true }
  })
  await vi.advanceTimersByTimeAsync(300)
  await expect(response).resolves.toEqual({ accepted: true })
  expect(sent).toEqual([event, event])
  lease.close()
})
