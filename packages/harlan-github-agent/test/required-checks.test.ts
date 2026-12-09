import { describe, expect, it } from 'vitest'
import { requiredCheckContexts } from '../src/github-agent-source.ts'

describe('required check contexts from branch rules', () => {
  it('reads the required contexts out of a branch rules response', () => {
    expect(requiredCheckContexts([
      { type: 'deletion', ruleset_id: 1 },
      {
        type: 'required_status_checks',
        ruleset_id: 2,
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: [
            { context: 'ci-ok', integration_id: 15368 },
            { context: 'ci / test' },
          ],
        },
      },
    ])).toEqual(['ci-ok', 'ci / test'])
    expect(requiredCheckContexts([
      { type: 'deletion', ruleset_id: 1 },
    ])).toEqual([])
    expect(requiredCheckContexts([])).toEqual([])
    expect(requiredCheckContexts({ message: 'Not Found' })).toEqual([])
  })
})
