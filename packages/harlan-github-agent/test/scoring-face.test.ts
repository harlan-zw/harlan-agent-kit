import type { RepositoryWithPolicy } from '../dashboard/app/utils/scoring-face.ts'
import type { DashboardTask, QueueEntry, RepositoryStatus, ReviewAgent } from '../src/types.ts'
import { describe, expect, it } from 'vitest'
import { boardColumns } from '../dashboard/app/utils/dashboard.ts'
import {
  compareScoringSortKeys,
  deriveBoardCardScoringFace,
  deriveIssueScoringFace,
  deriveItemScoringFace,
  derivePullRequestScoringFace,
  formatTriangleWeights,
  repoProfileLabel,
  resolveRepositoryProfile,
  scoringAxisTone,
  scoringFaceFromIssueScore,
  scoringFaceFromPullRequestAssessment,
  snapToValueGrid,
  sortByScoringKey,
  verdictServiceLabel,
  verdictTone,
} from '../dashboard/app/utils/scoring-face.ts'
import { evaluateIssueScore } from '../src/issue-scoring.ts'
import { assessPullRequest } from '../src/review-score.ts'
import { BUILTIN_REVIEW_POLICIES } from '../src/risk-profile.ts'
import { dashboardSnapshot, issueItem, pullRequestItem } from './fixtures.ts'

function repo(overrides: Partial<RepositoryWithPolicy> = {}): RepositoryWithPolicy {
  return {
    github: 'harlan-zw/nuxt-seo',
    enabled: true,
    writesEnabled: true,
    ownership: 'owned',
    lastAttemptAt: null,
    lastSuccessAt: '2026-08-14T11:00:00.000Z',
    lastError: null,
    paused: false,
    subjectCount: 1,
    ...overrides,
  }
}

function reviewAgent(overrides: Partial<ReviewAgent> = {}): ReviewAgent {
  return {
    _tag: 'ReviewAgent',
    baseRef: 'main',
    role: 'adversarial_review',
    id: 'review-1',
    repository: 'harlan-zw/nuxt-seo',
    repositoryUrl: 'https://github.com/harlan-zw/nuxt-seo',
    pullRequestNumber: 412,
    revisionId: 'rev-a',
    headSha: 'abc1234',
    provider: 'codex',
    sessionId: 'session-1',
    model: 'gpt-5.6-sol',
    agentVersion: '1.0.0',
    skillDigest: 'sha256:0',
    startedAt: '2026-08-14T11:00:00.000Z',
    completedAt: '2026-08-14T11:30:00.000Z',
    title: 'Fix canonical URLs',
    subjectUrl: 'https://github.com/harlan-zw/nuxt-seo/pull/412',
    commitUrl: 'https://github.com/harlan-zw/nuxt-seo/commit/abc1234',
    pullRequestStatus: { _tag: 'Open' },
    updatedAt: '2026-08-14T11:30:00.000Z',
    gates: {
      merge: { _tag: 'Passed', evidence: [] },
      review: { _tag: 'Passed', evidence: [] },
      ci: { _tag: 'Passed', evidence: [] },
    },
    outcome: { _tag: 'Ready', confidence: 94 },
    findings: [],
    usage: { _tag: 'Unavailable' },
    feedback: null,
    gatePublication: { _tag: 'Unpublished' },
    publications: [],
    ...overrides,
  } as ReviewAgent
}

function queueEntry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  return {
    position: 1,
    kind: 'pull_request',
    revisionId: 'rev-a',
    repository: 'harlan-zw/nuxt-seo',
    repositoryUrl: 'https://github.com/harlan-zw/nuxt-seo',
    number: 412,
    title: 'Fix canonical URLs',
    author: 'harlan-zw',
    subjectUrl: 'https://github.com/harlan-zw/nuxt-seo/pull/412',
    headSha: 'abc1234',
    commitUrl: 'https://github.com/harlan-zw/nuxt-seo/commit/abc1234',
    createdAt: '2026-08-14T10:00:00.000Z',
    updatedAt: '2026-08-14T11:00:00.000Z',
    state: { _tag: 'AwaitingApproval', kind: 'review' },
    ...overrides,
  } as QueueEntry
}

function triageTask(evidence: Record<string, unknown>, overrides: Partial<DashboardTask> = {}): DashboardTask {
  return {
    id: 'task-triage-1',
    kind: 'issue_triage',
    repository: 'unjs/unhead',
    issueNumber: 1112,
    revisionId: 'rev-i',
    state: {
      _tag: 'Completed',
      evidence: JSON.stringify(evidence),
    },
    updatedAt: '2026-08-14T11:30:00.000Z',
    progress: { percent: 100, label: 'Triage complete' },
    ...overrides,
  } as DashboardTask
}

describe('snapToValueGrid', () => {
  it('enforces the strict 20-step grid from V0 to V100 and fails closed on invalid numbers', () => {
    expect(snapToValueGrid(0)).toBe(0)
    expect(snapToValueGrid(19)).toBe(20)
    expect(snapToValueGrid(65)).toBe(60)
    expect(snapToValueGrid(75)).toBe(80)
    expect(snapToValueGrid(140)).toBe(100)
    expect(snapToValueGrid(-10)).toBe(0)
    expect(snapToValueGrid(Number.NaN)).toBe(0)
    expect(snapToValueGrid(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('verdict labels and tones', () => {
  it('maps Reject to Dismissal recommended and keeps canonical Glossary verdicts', () => {
    expect(verdictServiceLabel('Reject')).toBe('Dismissal recommended')
    expect(verdictServiceLabel('Fast')).toBe('Fast')
    expect(verdictServiceLabel('Delicate')).toBe('Delicate')
    expect(verdictServiceLabel('Pending')).toBe('Pending')
    expect(verdictServiceLabel('Unproven')).toBe('Unproven')
    expect(verdictServiceLabel('Blocked')).toBe('Blocked')
    expect(verdictServiceLabel('Ready')).toBe('Ready')
    expect(verdictServiceLabel('Spec')).toBe('Spec')
    expect(verdictServiceLabel('Needs info')).toBe('Needs info')
  })

  it('uses 3-state colour plus neutral only', () => {
    expect(verdictTone('Fast')).toBe('success')
    expect(verdictTone('Ready')).toBe('success')
    expect(verdictTone('Delicate')).toBe('warning')
    expect(verdictTone('Pending')).toBe('warning')
    expect(verdictTone('Unproven')).toBe('warning')
    expect(verdictTone('Spec')).toBe('warning')
    expect(verdictTone('Needs info')).toBe('warning')
    expect(verdictTone('Blocked')).toBe('error')
    expect(verdictTone('Reject')).toBe('error')
    expect(verdictTone('Review')).toBe('neutral')
    expect(verdictTone('Discussion')).toBe('neutral')
  })

  it('highlights only weak W, C, E axes inside slideover breakdowns', () => {
    expect(scoringAxisTone('worth', 4)).toBe('neutral')
    expect(scoringAxisTone('worth', 2)).toBe('warning')
    expect(scoringAxisTone('worth', 1)).toBe('error')
    expect(scoringAxisTone('confidence', 90)).toBe('neutral')
    expect(scoringAxisTone('confidence', 70)).toBe('warning')
    expect(scoringAxisTone('confidence', 40)).toBe('error')
    expect(scoringAxisTone('ease', 4)).toBe('neutral')
    expect(scoringAxisTone('ease', 3)).toBe('warning')
    expect(scoringAxisTone('ease', 2)).toBe('error')
  })
})

describe('resolveRepositoryProfile', () => {
  it('defaults gracefully to Balanced when reviewPolicy is absent', () => {
    const profile = resolveRepositoryProfile(repo())
    expect(profile).toEqual({
      preset: 'balanced',
      label: 'Balanced',
      fleetPriority: 4,
      triangle: BUILTIN_REVIEW_POLICIES.balanced.triangle,
      multiAgentPool: false,
      configured: false,
    })
    expect(formatTriangleWeights(profile.triangle)).toBe('S40 · M45 · B15')
  })

  it('reads configured Strict, Balanced, Frugal, and Rapid policies including custom names', () => {
    expect(repoProfileLabel('strict')).toBe('Strict')
    expect(repoProfileLabel('balanced')).toBe('Balanced')
    expect(repoProfileLabel('frugal')).toBe('Frugal')
    expect(repoProfileLabel('rapid')).toBe('Rapid')

    const strict = resolveRepositoryProfile(repo({
      github: 'harlan-zw/pulld',
      reviewPolicy: BUILTIN_REVIEW_POLICIES.strict,
    }))
    expect(strict.label).toBe('Strict')
    expect(strict.fleetPriority).toBe(3)
    expect(strict.multiAgentPool).toBe(true)
    expect(strict.configured).toBe(true)

    const custom = resolveRepositoryProfile(repo({
      reviewPolicy: { ...BUILTIN_REVIEW_POLICIES.balanced, name: 'saas-d1' },
    }))
    expect(custom.label).toBe('Balanced')
    expect(custom.customName).toBe('saas-d1')
    expect(custom.configured).toBe(true)

    const rapid = resolveRepositoryProfile(repo({ preset: 'rapid' }))
    expect(rapid.label).toBe('Rapid')
    expect(rapid.fleetPriority).toBe(1)
    expect(rapid.configured).toBe(true)
  })
})

describe('structured assessment and issue score conversion', () => {
  it('preserves strict 20-step grid, Reconsider V60 cap, and Dismissal recommended label', () => {
    const floor = {
      risk: { _tag: 'Contained' as const, reason: 'Isolated diff.' },
      easeFloor: 5 as const,
      hasProtectedPaths: false,
      hasSensitivePaths: false,
      prodFiles: 1,
      prodLines: 20,
      testFiles: 1,
      lockFiles: 0,
      isProseOnly: false,
      reasons: [],
    }

    const reconsider = assessPullRequest({
      worth: 5,
      visionFit: 'Reconsider',
      floor,
      ciStatus: 'passing',
      hasTargetedTest: true,
      mergeProofEligible: true,
    })
    const reconsiderFace = scoringFaceFromPullRequestAssessment(reconsider)
    expect(reconsiderFace.verdict).toBe('Review')
    expect(reconsiderFace.value).toBe(60)
    expect(reconsiderFace.face).toBe('Review · V60')

    const rejected = assessPullRequest({
      worth: 5,
      visionFit: 'Misaligned',
      citedVisionDoc: 'VISION.md',
      floor,
      ciStatus: 'passing',
      hasTargetedTest: true,
    })
    const rejectedFace = scoringFaceFromPullRequestAssessment(rejected)
    expect(rejectedFace.verdict).toBe('Reject')
    expect(rejectedFace.label).toBe('Dismissal recommended')
    expect(rejectedFace.value).toBe(0)
    expect(rejectedFace.face).toBe('Dismissal recommended · V0')
    expect(rejectedFace.tone).toBe('error')
  })

  it('converts IssueScore cleanly into Verdict · V##', () => {
    const score = evaluateIssueScore({
      kind: 'bug',
      worth: 5,
      hasSufficientContext: true,
      confidence: 95,
      ease: 4,
    })
    const face = scoringFaceFromIssueScore(score, resolveRepositoryProfile(repo({ preset: 'strict' })))
    expect(face.face).toBe('Ready · V100')
    expect(face.tone).toBe('success')
    expect(face.sortKey).toEqual({ value: 100, fleetPriority: 3, ease: 4 })
  })
})

describe('graceful snapshot derivation', () => {
  it('derives Fast, Delicate, Blocked, Pending, Unproven, and Dismissal recommended from existing ReviewAgents', () => {
    const containedReview = reviewAgent({
      pullRequestNumber: 10,
      mergeRisk: {
        floor: { _tag: 'Contained' },
        claim: { _tag: 'Contained' },
        combined: { _tag: 'Contained' },
      },
      direction: { _tag: 'Aligned', score: 82, reason: 'Matches product goals.' },
      outcome: { _tag: 'Ready', confidence: 95 },
    })
    const delicateReview = reviewAgent({
      pullRequestNumber: 11,
      mergeRisk: {
        floor: { _tag: 'Sensitive', reason: 'Touches auth.' },
        claim: { _tag: 'Sensitive', reason: 'Touches auth.' },
        combined: { _tag: 'Sensitive', reason: 'Touches auth.' },
      },
      direction: { _tag: 'Aligned', score: 96, reason: 'Closes tenant gap.' },
      outcome: { _tag: 'Ready', confidence: 92 },
    })
    const dismissalReview = reviewAgent({
      pullRequestNumber: 12,
      outcome: { _tag: 'Blocked' },
      findings: [
        {
          _tag: 'Open',
          summary: 'Wrong premise.',
          nextAction: 'Dismiss.',
          resolution: 'Dismissal',
        },
      ],
    })
    const pendingReview = reviewAgent({
      pullRequestNumber: 13,
      outcome: { _tag: 'Pending' },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Pending', reason: 'Checks still running.', evidence: [] },
      },
    })
    const failingCiReview = reviewAgent({
      pullRequestNumber: 14,
      outcome: { _tag: 'Ready', confidence: 88 },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Failed', reason: 'Tests failed.', evidence: [] },
      },
    })

    const snapshot = dashboardSnapshot({
      repositories: [
        repo(),
      ],
      agents: [
        containedReview,
        delicateReview,
        dismissalReview,
        pendingReview,
        failingCiReview,
      ],
    })

    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 10 }, snapshot)?.face).toBe('Fast · V80')
    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 11 }, snapshot)?.face).toBe('Delicate · V100')
    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 12 }, snapshot)?.face).toBe('Dismissal recommended · V0')
    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 13 }, snapshot)?.face).toBe('Pending · V60')
    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 14 }, snapshot)?.face).toBe('Unproven · V60')
    expect(derivePullRequestScoringFace({ repository: 'harlan-zw/nuxt-seo', number: 999 }, snapshot)).toBeUndefined()
  })

  it('derives issue faces from completed issue_triage tasks and inverts difficulty to Ease', () => {
    const snapshot = dashboardSnapshot({
      repositories: [
        repo({ github: 'unjs/unhead', preset: 'strict' }) as RepositoryStatus,
      ],
      tasks: [
        triageTask({
          _tag: 'READY_TO_IMPLEMENT',
          impact: 5,
          difficulty: 2,
          hasReproduction: true,
          needsCodebaseReview: false,
          summary: 'Breaks KeepAlive title updates.',
          nextAction: 'Fix lifecycle hook.',
        }, { issueNumber: 1112 }),
        triageTask({
          _tag: 'READY_TO_SPEC',
          impact: 4,
          difficulty: 5,
          hasReproduction: false,
          needsCodebaseReview: true,
          summary: 'Needs RBAC design.',
          nextAction: 'Draft spec.',
        }, { id: 'task-triage-2', issueNumber: 1113 }),
        triageTask({
          _tag: 'WAIT_TO_IMPLEMENT',
          impact: 1,
          difficulty: 5,
          hasReproduction: false,
          needsCodebaseReview: false,
          summary: 'Outside scope.',
          nextAction: 'Dismiss.',
        }, { id: 'task-triage-3', issueNumber: 1114 }),
      ],
    })

    const ready = deriveIssueScoringFace({ repository: 'unjs/unhead', number: 1112 }, snapshot)
    expect(ready?.face).toBe('Ready · V100')
    expect(ready?.breakdown.ease).toBe(4)
    expect(ready?.profile.label).toBe('Strict')

    const spec = deriveIssueScoringFace({ repository: 'unjs/unhead', number: 1113 }, snapshot)
    expect(spec?.face).toBe('Spec · V80')
    expect(spec?.breakdown.ease).toBe(1)

    const rejected = deriveIssueScoringFace({ repository: 'unjs/unhead', number: 1114 }, snapshot)
    expect(rejected?.face).toBe('Dismissal recommended · V0')
    expect(rejected?.tone).toBe('error')

    expect(deriveIssueScoringFace({ repository: 'unjs/unhead', number: 9999 }, snapshot)).toBeUndefined()
  })

  it('keeps V## off Done card faces while exposing it for slideovers', () => {
    const review = reviewAgent({
      direction: { _tag: 'Aligned', score: 92, reason: 'High value.' },
    })
    const snapshot = dashboardSnapshot({
      agents: [review],
    })
    const doneCard = {
      _tag: 'Done' as const,
      key: review.id,
      record: {
        _tag: 'Review' as const,
        key: review.id,
        at: review.completedAt,
        agent: review,
      },
    }

    expect(deriveBoardCardScoringFace(doneCard, snapshot)).toBeUndefined()
    expect(deriveBoardCardScoringFace(doneCard, snapshot, { includeDone: true })?.face).toBe('Delicate · V100')
  })

  it('derives scoring faces for open pull requests and issues on Watching', () => {
    const review = reviewAgent({
      repository: 'harlan-zw/nuxt-seo',
      pullRequestNumber: 412,
      direction: { _tag: 'Aligned', score: 80, reason: 'Helpful fix.' },
      mergeRisk: {
        floor: { _tag: 'Contained' },
        claim: { _tag: 'Contained' },
        combined: { _tag: 'Contained' },
      },
    })
    const openPr = {
      ...pullRequestItem({
        repository: 'harlan-zw/nuxt-seo',
        number: 412,
        headSha: review.headSha,
        mergeState: 'clean',
      }),
      revisionId: review.revisionId,
      observedAt: '2026-08-14T11:00:00.000Z',
      dismissed: false,
      approval: { _tag: 'NotRequired' as const },
    }
    const conflictingPr = {
      ...pullRequestItem({
        repository: 'harlan-zw/nuxt-seo',
        number: 413,
        headSha: review.headSha,
        mergeState: 'conflicting',
      }),
      revisionId: 'rev-conflict',
      observedAt: '2026-08-14T11:00:00.000Z',
      dismissed: false,
      approval: { _tag: 'NotRequired' as const },
    }
    const conflictingReview = reviewAgent({
      ...review,
      id: 'review-conflict',
      pullRequestNumber: 413,
      revisionId: 'rev-conflict',
    })
    const openIssue = {
      ...issueItem({ repository: 'unjs/unhead', number: 1112 }),
      revisionId: 'rev-i',
      observedAt: '2026-08-14T11:00:00.000Z',
      dismissed: false,
    }
    const snapshot = dashboardSnapshot({
      agents: [review, conflictingReview],
      items: [openPr, conflictingPr, openIssue],
      tasks: [
        triageTask({
          _tag: 'NEEDS_INFO',
          impact: 3,
          difficulty: 3,
          hasReproduction: false,
          needsCodebaseReview: false,
          summary: 'Missing repro.',
          nextAction: 'Ask for repro.',
        }),
      ],
    })

    expect(deriveItemScoringFace(openPr, snapshot)?.face).toBe('Fast · V80')
    expect(deriveItemScoringFace(conflictingPr, snapshot)?.face).toBe('Delicate · V80')
    expect(deriveItemScoringFace(openIssue, snapshot)?.face).toBe('Needs info · V60')
  })
})

describe('cross-repo sorting (Value desc, FleetPriority desc, Ease desc)', () => {
  it('breaks ties strictly by Value, then FleetPriority, then Ease, keeping unscored items after scored ones', () => {
    const entries = [
      { id: 'unscored-a', key: undefined },
      {
        id: 'rapid-v80-e5',
        key: { value: 80 as const, fleetPriority: 1, ease: 5 as const },
      },
      {
        id: 'strict-v80-e4',
        key: { value: 80 as const, fleetPriority: 3, ease: 4 as const },
      },
      {
        id: 'balanced-v80-e2',
        key: { value: 80 as const, fleetPriority: 4, ease: 2 as const },
      },
      {
        id: 'balanced-v80-e4',
        key: { value: 80 as const, fleetPriority: 4, ease: 4 as const },
      },
      {
        id: 'rapid-v100-e1',
        key: { value: 100 as const, fleetPriority: 1, ease: 1 as const },
      },
      { id: 'unscored-b', key: undefined },
    ]

    expect(compareScoringSortKeys(undefined, undefined)).toBe(0)
    expect(sortByScoringKey(entries, entry => entry.key).map(entry => entry.id)).toEqual([
      'rapid-v100-e1',
      'balanced-v80-e4',
      'balanced-v80-e2',
      'strict-v80-e4',
      'rapid-v80-e5',
      'unscored-a',
      'unscored-b',
    ])
  })

  it('orders boardColumns.needsYou across repositories by Value desc, FleetPriority desc, Ease desc', () => {
    const snapshot = dashboardSnapshot({
      repositories: [
        repo({ github: 'harlan-zw/harlanzw.com', reviewPolicy: BUILTIN_REVIEW_POLICIES.rapid }) as RepositoryStatus,
        repo({ github: 'harlan-zw/gscdump.com', reviewPolicy: BUILTIN_REVIEW_POLICIES.balanced }) as RepositoryStatus,
        repo({ github: 'harlan-zw/pulld', reviewPolicy: BUILTIN_REVIEW_POLICIES.strict }) as RepositoryStatus,
      ],
      agents: [
        reviewAgent({
          id: 'rev-rapid',
          repository: 'harlan-zw/harlanzw.com',
          pullRequestNumber: 1,
          revisionId: 'r1',
          headSha: 'sha1',
          direction: { _tag: 'Aligned', score: 80, reason: 'Good.' },
        }),
        reviewAgent({
          id: 'rev-strict',
          repository: 'harlan-zw/pulld',
          pullRequestNumber: 2,
          revisionId: 'r2',
          headSha: 'sha2',
          direction: { _tag: 'Aligned', score: 80, reason: 'Good.' },
        }),
        reviewAgent({
          id: 'rev-balanced',
          repository: 'harlan-zw/gscdump.com',
          pullRequestNumber: 3,
          revisionId: 'r3',
          headSha: 'sha3',
          direction: { _tag: 'Aligned', score: 80, reason: 'Good.' },
        }),
      ],
      queue: [
        queueEntry({
          position: 1,
          repository: 'harlan-zw/harlanzw.com',
          number: 1,
          revisionId: 'r1',
          headSha: 'sha1',
        }),
        queueEntry({
          position: 2,
          repository: 'harlan-zw/pulld',
          number: 2,
          revisionId: 'r2',
          headSha: 'sha2',
        }),
        queueEntry({
          position: 3,
          repository: 'harlan-zw/gscdump.com',
          number: 3,
          revisionId: 'r3',
          headSha: 'sha3',
        }),
      ],
    })

    const columns = boardColumns(snapshot)
    expect(columns.needsYou.map(card => card._tag === 'NeedsYou'
      ? card.entry.repository
      : '')).toEqual([
      'harlan-zw/gscdump.com',
      'harlan-zw/pulld',
      'harlan-zw/harlanzw.com',
    ])
  })
})
