import { describe, expect, it } from 'vitest'
import { summariseIssueBand } from '../src/triage-evaluation.ts'

describe('summariseIssueBand', () => {
  it('reports no routed issues when the band bypasses nothing', () => {
    const summary = summariseIssueBand([
      { stored: 'READY_TO_IMPLEMENT', route: 'AGENT_TRIAGE', confidence: 0.99 },
      { stored: 'NEEDS_INFO', route: 'NEEDS_INFO', confidence: 0.6 },
    ], 0.9)
    expect(summary.agreed).toBe(2)
    expect(summary.routedAsStored).toBe(0)
  })

  it('counts a bypass the Agent agreed with as routed as stored', () => {
    const summary = summariseIssueBand([
      { stored: 'NEEDS_INFO', route: 'NEEDS_INFO', confidence: 0.95 },
    ], 0.9)
    expect(summary.routedAsStored).toBe(1)
  })
})
