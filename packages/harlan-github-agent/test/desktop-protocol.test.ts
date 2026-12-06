import { describe, expect, it } from 'vitest'
import { DESKTOP_PROTOCOL, parseDesktopEvents, parseDesktopReport, parseDesktopWorktree, readDesktopResponse } from '../src/desktop-protocol.ts'
import { DESKTOP_WORKTREE_LIMITS } from '../src/desktop-worktree.ts'

describe('desktop boundaries', () => {
  it('preserves a provider evidence refusal across hosts without accepting model prose', () => {
    const event = {
      _tag: 'VitalsComparison',
      result: { _tag: 'Unavailable', requestId: '5b7a9978-6b09-4d3e-a978-bebef7e65091', reason: 'The raw reports are missing.' },
      retainedDirectory: null,
    }
    expect(parseDesktopEvents([event])).toEqual([event])
    expect(() => parseDesktopEvents([
      {
        ...event,
        result: {
          _tag: 'Accepted',
          requestId: event.result.requestId,
          reason: 'Model says it is faster.',
          comparisons: [],
        },
      },
    ])).toThrow()
    expect(() => parseDesktopEvents([
      { ...event, retainedDirectory: '../../controller' },
    ])).toThrow('location is invalid')
  })
  it.each(['host-cancelled', 'sandbox-setup', 'resource-limit'])('preserves %s attribution across hosts', (cause) => {
    const event = { _tag: 'Failed', reason: 'The host stopped the turn.', cause }
    expect(parseDesktopEvents([event])).toEqual([event])
    expect(() => parseDesktopEvents([
      { ...event, cause: 'unknown' },
    ])).toThrow('failure cause is invalid')
  })
  it('keeps whether usage counts one turn or the whole session across hosts', () => {
    const event = {
      _tag: 'Usage',
      scope: 'Session',
      usage: {
        _tag: 'Available',
        input: 46_000,
        cachedInput: 35_700,
        cacheWrite: 0,
        output: 10,
        reasoning: 0,
      },
    }
    expect(parseDesktopEvents([event])).toEqual([event])
    expect(() => parseDesktopEvents([
      { _tag: 'Usage', usage: event.usage },
    ])).toThrow('unsupported')
  })
  it('reads a desktop that names no protocol as the revision before the field', () => {
    expect(parseDesktopReport({
      memoryGiB: 16,
      reservedGiB: 0,
      agents: 0,
      actions: 0,
    }).protocol).toBe(1)
    expect(parseDesktopReport({
      protocol: DESKTOP_PROTOCOL,
      memoryGiB: 16,
      reservedGiB: 0,
      agents: 0,
      actions: 0,
    }).protocol).toBe(DESKTOP_PROTOCOL)
    expect(parseDesktopReport({
      protocol: 'two',
      memoryGiB: 16,
      reservedGiB: 0,
      agents: 0,
      actions: 0,
    }).protocol).toBe(1)
  })

  it('preserves memory committed above a newly lowered limit', () => {
    expect(parseDesktopReport({
      memoryGiB: 8,
      reservedGiB: 16,
      agents: 1,
      actions: 1,
    })).toEqual({
      protocol: 1,
      memoryGiB: 8,
      reservedGiB: 16,
      agents: 1,
      actions: 1,
      jobs: { _tag: 'Unavailable' },
    })
    expect(() => parseDesktopReport({
      memoryGiB: 16,
      reservedGiB: -1,
      agents: 0,
      actions: 0,
    })).toThrow()
  })
  it('refuses arbitrary provider events and non-GitHub source repositories', () => {
    expect(parseDesktopEvents([
      { _tag: 'SessionStarted', sessionId: 'abc' },
    ])).toEqual([
      { _tag: 'SessionStarted', sessionId: 'abc' },
    ])
    expect(() => parseDesktopEvents([
      { _tag: 'Progress', text: 'bad', percent: 999 },
    ])).toThrow()
    expect(() => parseDesktopWorktree({
      head: 'a'.repeat(40),
      origin: '/tmp/repo',
      history: { _tag: 'Held' },
      patch: '',
      files: [],
    })).toThrow('origin is not a GitHub repository')
  })

  it.each([
    {
      _tag: 'ContextBudgetWarned',
      cachedTokensRead: 15_000_000,
      delivery: { _tag: 'Sent' },
    },
    {
      _tag: 'ContextBudgetWarned',
      cachedTokensRead: 15_000_000,
      delivery: { _tag: 'Failed', reason: 'The opencode server answered 500.' },
    },
  ])('carries a Context budget warning from the desktop', (event) => {
    expect(parseDesktopEvents([event])).toEqual([event])
  })

  it('refuses a Context budget warning without a delivery', () => {
    expect(() => parseDesktopEvents([
      { _tag: 'ContextBudgetWarned', cachedTokensRead: 15_000_000 },
    ])).toThrow('unsupported')
  })

  it('names the part of a Worktree it refuses', () => {
    const worktree = {
      head: 'a'.repeat(40),
      origin: 'https://github.com/harlan-zw/nuxtseo.com',
      history: { _tag: 'Held' as const },
      patch: '',
      files: [],
    }
    expect(parseDesktopWorktree(worktree)).toEqual(worktree)
    expect(() => parseDesktopWorktree({ ...worktree, head: 'nope' })).toThrow('head commit is invalid')
    expect(() => parseDesktopWorktree({
      ...worktree,
      history: {
        _tag: 'Whole',
        bundle: 'a'.repeat(DESKTOP_WORKTREE_LIMITS.bundle + 1),
      },
    }))
      .toThrow('The desktop cannot run a turn for https://github.com/harlan-zw/nuxtseo.com. Its history is 257 MiB, and the limit is 256 MiB.')
  })

  it('refuses a history whose shape it does not know', () => {
    const worktree = {
      head: 'a'.repeat(40),
      origin: 'https://github.com/harlan-zw/nuxtseo.com',
      history: { _tag: 'Held' as const },
      patch: '',
      files: [],
    }
    expect(parseDesktopWorktree({
      ...worktree,
      history: { _tag: 'Incremental', bundle: 'AAAA' },
    }).history).toEqual({ _tag: 'Incremental', bundle: 'AAAA' })
    // A bundle alongside Held is dropped, so no reader can act on both.
    expect(parseDesktopWorktree({
      ...worktree,
      history: { _tag: 'Held', bundle: 'AAAA' },
    }).history).toEqual({ _tag: 'Held' })
    for (const history of [
      undefined,
      {},
      { _tag: 'Incremental' },
      { _tag: 'Everything', bundle: 'AAAA' },
    ])
      expect(() => parseDesktopWorktree({ ...worktree, history })).toThrow('history is invalid')
  })
})

it('treats a no-content desktop claim as an empty Queue', async () => {
  await expect(readDesktopResponse(new Response(null, { status: 204 }))).resolves.toBeNull()
  await expect(readDesktopResponse(Response.json({ id: 'next-turn' }))).resolves.toEqual({ id: 'next-turn' })
  await expect(readDesktopResponse(new Response('invalid JSON'))).rejects.toThrow()
})
