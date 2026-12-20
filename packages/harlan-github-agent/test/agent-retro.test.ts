import type { WorkflowEvent, WorkflowFailureGroup } from '../src/types.ts'
import { describe, expect, it } from 'vitest'
import {
  aggregateAutoMergeHolds,
  collectAgentRetroEvidence,
  computeDxFunnel,
  evaluateOutcomeCircuitBreaker,
  percentile,
  revertRatePerThousand,
  summarizeOutcomeHealth,
  summarizeOutcomeWindow,
} from '../src/agent-retro.ts'
import { getRoutine } from '../src/routines/index.ts'

const at = '2026-10-11T00:00:00.000Z'
const event: WorkflowEvent = {
  id: 1,
  stream: 'task',
  event: 'failed',
  entityId: 'task-1',
  repository: 'harlan-zw/example',
  itemNumber: 7,
  revisionId: null,
  taskId: 'task-1',
  from: 'Running',
  to: 'Failed',
  reason: 'Bearer abcdefghijklmnopqrstuvwxyz',
  attempt: 3,
  fence: 1,
  durationMilliseconds: 60000,
  usage: null,
  occurredAt: at,
}

const group: WorkflowFailureGroup = {
  stream: 'task',
  event: 'failed',
  to: 'Failed',
  reason: 'Bearer abcdefghijklmnopqrstuvwxyz',
  count: 2,
  retried: 1,
  newestOccurredAt: at,
  examples: [
    {
      id: 1,
      entityId: 'task-1',
      repository: 'harlan-zw/example',
      itemNumber: 7,
      occurredAt: at,
    },
  ],
}

const emptyOutcomeCounts = {
  mergedCount: 0,
  revertCount: 0,
  revertedAutoMergedCount: 0,
  humanCommitCount: 0,
  closedUnmergedCount: 0,
}

describe('agent retro evidence', () => {
  it('keeps failure identity and timing while redacting known token shapes', () => {
    const result = collectAgentRetroEvidence({
      listIncidents: () => [],
      listWorkflowEvents: () => [
        { ...event, reason: `Bearer abcdefghijklmnopqrstuvwxyz ${'x'.repeat(1000)}` },
      ],
      summarizeWorkflowEvents: () => [],
      groupWorkflowFailures: () => [group],
      listRoutineYieldRuns: () => [],
      readOutcomeWindowCounts: () => emptyOutcomeCounts,
      listAutoMergeHoldGroups: () => [],
      listMergedPullRequestFunnel: () => [],
    }, new Date(at))
    expect(result.failureSample[0]).toMatchObject({
      id: 1,
      taskId: 'task-1',
      reason: expect.stringMatching(/^Bearer \*\*\* x+$/),
      durationMilliseconds: 60000,
    })
    expect(result.failureSample[0]?.reason).toHaveLength(400)
    expect(result.failureGroups.rows).toEqual([
      [
        'task',
        'failed',
        'Failed',
        'Bearer ***',
        2,
        1,
        [
          [
            1,
            'task-1',
            'harlan-zw/example',
            7,
            at,
          ],
        ],
      ],
    ])
    expect(result.coverage).toMatchObject({
      events: 'complete',
      failureEvents: 2,
      failureGroups: 1,
      omittedFailureGroups: 0,
    })
  })

  it('states incomplete coverage when failure groups exceed the limit', () => {
    const groups = Array.from({ length: 151 }, (_, index) => ({ ...group, reason: `cause ${index}` }))
    const result = collectAgentRetroEvidence({
      listIncidents: () => [],
      listWorkflowEvents: () => [],
      summarizeWorkflowEvents: () => [],
      groupWorkflowFailures: () => groups,
      listRoutineYieldRuns: () => [],
      readOutcomeWindowCounts: () => emptyOutcomeCounts,
      listAutoMergeHoldGroups: () => [],
      listMergedPullRequestFunnel: () => [],
    }, new Date(at))
    expect(result.failureGroups.rows).toHaveLength(150)
    expect(result.coverage).toMatchObject({
      events: 'incomplete',
      failureEvents: 302,
      failureGroups: 151,
      omittedFailureGroups: 1,
    })
  })

  it('refuses scans on another repository', () => {
    expect(getRoutine('agent-retro').prepare('harlan-zw/example')._tag).toBe('Err')
  })

  it('requires a bounded report and verdict even with no proposed fix', () => {
    const routine = getRoutine('agent-retro')
    expect(routine.parseResponse({ report: '', candidates: [] })._tag).toBe('Err')
    expect(routine.parseResponse({ report: 'Read 12 events.', candidates: [] })._tag).toBe('Err')
    expect(routine.parseResponse({
      report: 'x'.repeat(20001),
      verdict: { severity: 'GREEN', coverage: 'complete' },
      candidates: [],
    })._tag).toBe('Err')
    expect(routine.parseResponse({
      report: 'No evidence for a repair.',
      verdict: { severity: 'AMBER', coverage: 'incomplete' },
      candidates: [],
    })).toMatchObject({
      _tag: 'Ok',
      value: { candidates: [] },
    })
  })

  it('limits proposed work to two changes inside the Agent service or Skills', () => {
    const candidate = {
      fingerprint: 'one',
      title: 'Fix one',
      target: 'packages/harlan-github-agent/src/store.ts',
      claim: 'Failure.',
      verification: 'pnpm test',
      estimatedChangedFiles: 2,
    }
    const routine = getRoutine('agent-retro')
    expect(routine.selectCandidates([
      { ...candidate, target: '../../outside' },
      candidate,
      { ...candidate, fingerprint: 'two' },
      { ...candidate, fingerprint: 'three' },
    ])).toHaveLength(2)
    expect(routine.issueWork.verifyChanges(candidate.target, [candidate.target, 'packages/harlan-github-agent/test/store.test.ts'])._tag).toBe('Ok')
    expect(routine.issueWork.verifyChanges(candidate.target, [candidate.target, 'agent-context/AGENTS.md'])._tag).toBe('Err')
  })
})

describe('outcome revert rate and circuit breaker', () => {
  it.each([
    [0, 0, null],
    [1, 0, null],
    [-1, 10, null],
    [0, 200, 0],
    [1, 200, 5],
    [2, 200, 10],
    [1, 3, 333.33],
  ])('computes revertRatePerThousand(%s, %s) as %s', (reverts, merges, expected) => {
    expect(revertRatePerThousand(reverts, merges)).toBe(expected)
  })

  it('uses the Pulldemon warning threshold for Journal reverts', () => {
    const counts = {
      mergedCount: 1000,
      revertCount: 3,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    }
    expect(evaluateOutcomeCircuitBreaker(counts)._tag).toBe('Ok')
    expect(evaluateOutcomeCircuitBreaker({ ...counts, mergedCount: 250, revertCount: 1 })._tag).toBe('Elevated')
  })

  it('stays Ok when merges are clean or revert rate stays within baseline', () => {
    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 1000,
      revertCount: 2,
      revertedAutoMergedCount: 0,
      humanCommitCount: 50,
      closedUnmergedCount: 10,
    })).toEqual({ _tag: 'Ok', reasons: [] })
  })

  it('elevates on a single high-rate revert, approaching revert threshold, or high human-commit escape rate', () => {
    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 100,
      revertCount: 1,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    })._tag).toBe('Elevated')

    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 500,
      revertCount: 2,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    })._tag).toBe('Elevated')

    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 8,
      revertCount: 0,
      revertedAutoMergedCount: 0,
      humanCommitCount: 2,
      closedUnmergedCount: 0,
    })._tag).toBe('Elevated')

    // Below minimum merge volume (5), human commits alone do not elevate.
    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 4,
      revertCount: 0,
      revertedAutoMergedCount: 0,
      humanCommitCount: 2,
      closedUnmergedCount: 0,
    })._tag).toBe('Ok')
  })

  it('trips on any reverted auto-merged pull request or >5/1000 revert rate with >=2 reverts', () => {
    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 1000,
      revertCount: 1,
      revertedAutoMergedCount: 1,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    })).toMatchObject({
      _tag: 'Tripped',
      reasons: [
        expect.stringContaining('auto-merged'),
      ],
    })

    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 200,
      revertCount: 2,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    })).toMatchObject({
      _tag: 'Tripped',
      reasons: [
        expect.stringContaining('10 per 1,000 merges'),
      ],
    })

    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 0,
      revertCount: 2,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
    })._tag).toBe('Tripped')
  })

  it('combines 7-day and 30-day windows by taking the stricter circuit breaker state', () => {
    const okWindow = summarizeOutcomeWindow({
      since: '2026-10-04T00:00:00.000Z',
      until: at,
      counts: {
        mergedCount: 50,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 2,
        closedUnmergedCount: 1,
      },
    })
    const trippedWindow = summarizeOutcomeWindow({
      since: '2026-09-11T00:00:00.000Z',
      until: at,
      counts: {
        mergedCount: 100,
        revertCount: 1,
        revertedAutoMergedCount: 1,
        humanCommitCount: 0,
        closedUnmergedCount: 0,
      },
    })
    const summary = summarizeOutcomeHealth({ last7Days: okWindow, last30Days: trippedWindow })
    expect(summary.circuitBreaker._tag).toBe('Tripped')
    expect(summary.circuitBreaker.reasons).toEqual([
      expect.stringMatching(/^30d: .*auto-merged/),
    ])

    const ok30dWindow = summarizeOutcomeWindow({
      since: '2026-09-11T00:00:00.000Z',
      until: at,
      counts: {
        mergedCount: 100,
        revertCount: 0,
        revertedAutoMergedCount: 0,
        humanCommitCount: 1,
        closedUnmergedCount: 0,
        fixForwardCount: 0,
      },
    })
    expect(summarizeOutcomeHealth({ last7Days: okWindow, last30Days: ok30dWindow }, { pulldTelemetryStatus: 'complete' }).circuitBreaker).toEqual({
      _tag: 'Ok',
      reasons: [],
    })
    expect(summarizeOutcomeHealth({ last7Days: okWindow, last30Days: ok30dWindow }, { pulldTelemetryStatus: 'incomplete' }).circuitBreaker._tag).toBe('Unavailable')
    expect(summarizeOutcomeHealth({ last7Days: okWindow, last30Days: ok30dWindow }).circuitBreaker._tag).toBe('Unavailable')
  })

  it('elevates when combined revert and fix-forward escape rate exceeds 25 per 1,000 merges', () => {
    expect(evaluateOutcomeCircuitBreaker({
      mergedCount: 40,
      revertCount: 0,
      revertedAutoMergedCount: 0,
      humanCommitCount: 0,
      closedUnmergedCount: 0,
      fixForwardCount: 2,
    })).toMatchObject({
      _tag: 'Elevated',
      reasons: [
        expect.stringContaining('escape rate reached 50 per 1,000 merges'),
      ],
    })
  })
})

describe('auto-merge hold aggregation', () => {
  it('aggregates holds by cause and repository, redacts secrets, and bounds output', () => {
    const summary = aggregateAutoMergeHolds([
      {
        cause: 'ProtectedPath',
        repository: 'harlan-zw/nuxtseo.com',
        count: 4,
        pullRequests: 3,
        heldOnlyByLabel: 0,
        newestOccurredAt: '2026-10-10T10:00:00.000Z',
      },
      {
        cause: 'ProtectedPath',
        repository: 'harlan-zw/harlan-agent-kit',
        count: 2,
        pullRequests: 2,
        heldOnlyByLabel: 0,
        newestOccurredAt: '2026-10-10T12:00:00.000Z',
      },
      {
        cause: 'NoLabel',
        repository: 'harlan-zw/nuxtseo.com',
        count: 5,
        pullRequests: 5,
        heldOnlyByLabel: 5,
        newestOccurredAt: '2026-10-10T11:00:00.000Z',
      },
      {
        cause: 'Bearer abcdefghijklmnopqrstuvwxyz',
        repository: 'harlan-zw/example',
        count: 1,
        pullRequests: 1,
        heldOnlyByLabel: 0,
        newestOccurredAt: '2026-10-09T08:00:00.000Z',
      },
    ], { causeLimit: 2, pairLimit: 3 })

    expect(summary.totalHolds).toBe(12)
    expect(summary.byCause).toEqual([
      {
        cause: 'ProtectedPath',
        count: 6,
        pullRequests: 5,
        heldOnlyByLabel: 0,
        repositories: ['harlan-zw/harlan-agent-kit', 'harlan-zw/nuxtseo.com'],
      },
      {
        cause: 'NoLabel',
        count: 5,
        pullRequests: 5,
        heldOnlyByLabel: 5,
        repositories: ['harlan-zw/nuxtseo.com'],
      },
    ])
    expect(summary.omittedCauses).toBe(1)
    expect(summary.byCauseAndRepository).toHaveLength(3)
    expect(summary.omittedPairs).toBe(1)
    expect(aggregateAutoMergeHolds([
      {
        cause: 'Bearer abcdefghijklmnopqrstuvwxyz',
        repository: 'harlan-zw/example',
        count: 1,
        pullRequests: 1,
        heldOnlyByLabel: 0,
        newestOccurredAt: '2026-10-09T08:00:00.000Z',
      },
    ]).byCause[0]?.cause).toBe('Bearer ***')
  })
})

describe('dX funnel percentiles', () => {
  it('returns null percentiles for empty inputs', () => {
    expect(percentile([], 50)).toBeNull()
    expect(computeDxFunnel([])).toEqual({
      mergedPullRequests: 0,
      reviewedPullRequests: 0,
      reviewRoundsP50: null,
      reviewRoundsP95: null,
      medianHoursOpenToMerge: null,
      medianHoursFirstReviewToMerge: null,
    })
  })

  it('computes P50 and P95 review rounds and median hours to merge', () => {
    const funnel = computeDxFunnel([
      {
        openedAt: '2026-10-10T00:00:00.000Z',
        mergedAt: '2026-10-10T02:00:00.000Z',
        reviewRounds: 1,
        firstReviewStartedAt: '2026-10-10T01:00:00.000Z',
      },
      {
        openedAt: '2026-10-10T00:00:00.000Z',
        mergedAt: '2026-10-10T04:00:00.000Z',
        reviewRounds: 1,
        firstReviewStartedAt: '2026-10-10T01:00:00.000Z',
      },
      {
        openedAt: '2026-10-10T00:00:00.000Z',
        mergedAt: '2026-10-10T06:00:00.000Z',
        reviewRounds: 2,
        firstReviewStartedAt: '2026-10-10T02:00:00.000Z',
      },
      {
        openedAt: '2026-10-10T00:00:00.000Z',
        mergedAt: '2026-10-10T10:00:00.000Z',
        reviewRounds: 5,
        firstReviewStartedAt: '2026-10-10T04:00:00.000Z',
      },
      {
        openedAt: null,
        mergedAt: '2026-10-10T01:00:00.000Z',
        reviewRounds: 0,
        firstReviewStartedAt: null,
      },
    ])

    expect(funnel).toEqual({
      mergedPullRequests: 5,
      reviewedPullRequests: 4,
      reviewRoundsP50: 1,
      reviewRoundsP95: 4.4,
      medianHoursOpenToMerge: 5,
      medianHoursFirstReviewToMerge: 3.5,
    })
  })
})
