import { describe, expect, it } from 'vitest'
import { classifyFailedJob } from '../src/github-agent-source.ts'

describe('a failing job with no failed step', () => {
  it('reads a killed container as a lost runner', () => {
    expect(classifyFailedJob([
      { conclusion: 'success' },
      { conclusion: null },
      { conclusion: null },
    ])).toEqual({ _tag: 'RunnerLost', incompleteSteps: 2 })
  })

  it('reads a failed step as a genuine failure', () => {
    expect(classifyFailedJob([
      { conclusion: 'success' },
      { conclusion: 'failure' },
      { conclusion: null },
    ])).toEqual({ _tag: 'StepFailed' })
  })

  it('reads a container killed during a step as a genuine failure', () => {
    // An OOM kill inside a step leaves one failed step and no incomplete step.
    // GitHub also loses the log. From here that is a broken build, and it must
    // stay one. Do not widen the lost runner shape to cover it.
    expect(classifyFailedJob([
      { conclusion: 'success' },
      { conclusion: 'failure' },
    ])).toEqual({ _tag: 'StepFailed' })
  })

  it('refuses to guess when no step failed and no step is incomplete', () => {
    expect(classifyFailedJob([
      { conclusion: 'success' },
    ])._tag).toBe('Unknown')
    expect(classifyFailedJob([])._tag).toBe('Unknown')
  })
})
