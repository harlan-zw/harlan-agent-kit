import type { GitHubCheck } from '../src/github-agent-source.ts'
import { describe, expect, it } from 'vitest'
import { baselineChecksPassed } from '../src/baseline-repair-state.ts'

function check(overrides: Partial<GitHubCheck> = {}): GitHubCheck {
  return {
    conclusion: 'success',
    failure: { _tag: 'NotAsked' },
    id: 1,
    name: 'ci / test',
    source: { _tag: 'CheckRun', appId: 15368 },
    status: 'completed',
    ...overrides,
  }
}

describe('baselineChecksPassed', () => {
  // nuxt-modules/sitemap#764 merged after a GitHub incident fired no CI run.
  // An empty check set must never read as passed CI.
  it('does not pass an empty check set', () => {
    expect(baselineChecksPassed({ _tag: 'Available', checks: [] })).toBe(false)
  })

  it('does not pass an unavailable snapshot', () => {
    expect(baselineChecksPassed({ _tag: 'Unavailable', reason: 'GitHub did not answer.' })).toBe(false)
  })

  it('does not pass a check that is still running', () => {
    expect(baselineChecksPassed({
      _tag: 'Available',
      checks: [
        check({ status: 'in_progress', conclusion: null }),
      ],
    })).toBe(false)
  })

  it('passes completed successful and skipped checks', () => {
    expect(baselineChecksPassed({
      _tag: 'Available',
      checks: [
        check(),
        check({ id: 2, name: 'ci / lint', conclusion: 'skipped' }),
      ],
    })).toBe(true)
  })
})
