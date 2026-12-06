import type { MergeRiskFloorResult } from '../src/merge-risk.ts'
import type { PullRequestAssessmentInput } from '../src/review-score.ts'
import { describe, expect, it } from 'vitest'
import { detectImplementationDrift, evaluateIssueIntake, evaluateIssueScore } from '../src/issue-scoring.ts'
import { rankIssues, rankNeedsYouPullRequests, rankServiceQueue } from '../src/queue-ranking.ts'
import { assessPullRequest, hasAdvisoryFindingRisk, isBlockingFinding, sanitizeConfidence, sortReviewFindings, worthToValue } from '../src/review-score.ts'
import { BUILTIN_REVIEW_POLICIES, PRESET_ANCHORS, resolvePresetBucket, resolveReviewPolicy, selectEffectiveModelTier } from '../src/risk-profile.ts'

function floor(overrides: Partial<MergeRiskFloorResult> = {}): MergeRiskFloorResult {
  return {
    risk: { _tag: 'Contained' },
    easeFloor: 5,
    hasProtectedPaths: false,
    hasSensitivePaths: false,
    prodFiles: 1,
    prodLines: 20,
    testFiles: 1,
    lockFiles: 0,
    isProseOnly: false,
    reasons: [],
    ...overrides,
  }
}

function assess(overrides: Partial<PullRequestAssessmentInput> = {}) {
  return assessPullRequest({
    worth: 3,
    floor: floor(),
    ciStatus: 'passing',
    hasTargetedTest: true,
    mergeProofEligible: true,
    ...overrides,
  })
}

describe('risk profile presets and Voronoi triangle resolution', () => {
  it('resolves all 5,151 integer simplex points deterministically with safety-first tie-break', () => {
    let count = 0
    for (let speed = 0; speed <= 100; speed++) {
      for (let mustWork = 0; mustWork <= 100 - speed; mustWork++) {
        const budget = 100 - speed - mustWork
        const resolved = resolvePresetBucket({ speed, mustWork, budget })
        expect(resolved._tag).toBe('Ok')
        if (resolved._tag === 'Ok') {
          expect([
            'strict',
            'balanced',
            'frugal',
            'rapid',
          ]).toContain(resolved.value)
        }
        count++
      }
    }
    expect(count).toBe(5151)

    for (const anchor of PRESET_ANCHORS) {
      expect(resolvePresetBucket({ speed: anchor.speed, mustWork: anchor.mustWork, budget: anchor.budget })).toEqual({
        _tag: 'Ok',
        value: anchor.bucket,
      })
    }

    // Equidistant boundary point between strict (15,70,15) and balanced (40,45,15) breaks safety-first to strict.
    expect(resolvePresetBucket({ speed: 27.5, mustWork: 57.5, budget: 15 })).toEqual({ _tag: 'Ok', value: 'strict' })
  })

  it('rejects invalid triangle coordinates that are negative, non-finite, or all zero', () => {
    expect(resolvePresetBucket({ speed: -5, mustWork: 60, budget: 45 })._tag).toBe('Err')
    expect(resolvePresetBucket({ speed: 0, mustWork: 0, budget: 0 })._tag).toBe('Err')
    expect(resolvePresetBucket({ speed: Number.NaN, mustWork: 50, budget: 50 })._tag).toBe('Err')
  })

  it('enables multi-agent specialist pooling only on strict by default and supports YAML extends + custom labels', () => {
    expect(BUILTIN_REVIEW_POLICIES.strict.multiAgentPool).toBe(true)
    expect(BUILTIN_REVIEW_POLICIES.strict.reviewers).toEqual(['correctness', 'security', 'regression'])
    expect(BUILTIN_REVIEW_POLICIES.balanced.multiAgentPool).toBe(false)
    expect(BUILTIN_REVIEW_POLICIES.balanced.reviewers).toEqual(['correctness'])
    expect(BUILTIN_REVIEW_POLICIES.frugal.multiAgentPool).toBe(false)
    expect(BUILTIN_REVIEW_POLICIES.rapid.multiAgentPool).toBe(false)

    const resolved = resolveReviewPolicy({
      preset: 'my-saas',
      presets: {
        'my-saas': {
          extends: 'balanced',
          labels: { ready: 'bot:ship' },
          verifyAfterMerge: { mode: 'deploy-and-smoke' },
        },
      },
      labels: { spec: 'bot:spec' },
    })
    expect(resolved._tag).toBe('Ok')
    if (resolved._tag === 'Ok') {
      expect(resolved.value.preset).toBe('balanced')
      expect(resolved.value.name).toBe('my-saas')
      expect(resolved.value.labels.ready).toBe('bot:ship')
      expect(resolved.value.labels.spec).toBe('bot:spec')
      expect(resolved.value.labels.autoMerge).toBe('auto-merge')
      expect(resolved.value.verifyAfterMerge.mode).toBe('deploy-and-smoke')
    }

    const fromTriangle = resolveReviewPolicy({
      triangle: { speed: 10, mustWork: 85, budget: 5 },
    })
    expect(fromTriangle._tag).toBe('Ok')
    if (fromTriangle._tag === 'Ok')
      expect(fromTriangle.value.preset).toBe('strict')
  })

  it('always elevates security, protected, W5, low-ease, and fork reviews to flagship even on frugal/rapid', () => {
    expect(selectEffectiveModelTier(BUILTIN_REVIEW_POLICIES.frugal, { ease: 5, worth: 2, hasProtectedPaths: false })).toBe('standard')
    expect(selectEffectiveModelTier(BUILTIN_REVIEW_POLICIES.frugal, { ease: 5, worth: 2, hasProtectedPaths: true })).toBe('flagship')
    expect(selectEffectiveModelTier(BUILTIN_REVIEW_POLICIES.rapid, { ease: 2, worth: 3, hasProtectedPaths: false })).toBe('flagship')
    expect(selectEffectiveModelTier(BUILTIN_REVIEW_POLICIES.rapid, { ease: 5, worth: 5, hasProtectedPaths: false })).toBe('flagship')
    expect(selectEffectiveModelTier(BUILTIN_REVIEW_POLICIES.rapid, {
      ease: 5,
      worth: 2,
      hasProtectedPaths: false,
      isExternalFork: true,
    })).toBe('flagship')
  })
})

describe('w · C · E pull request scoring (T1-T16 + red-team guardrails)', () => {
  it('enforces the strict 20-step Value grid and Reconsider V60 cap', () => {
    expect(worthToValue(0, 'Aligned')).toBe(0)
    expect(worthToValue(3, 'Aligned')).toBe(60)
    expect(worthToValue(5, 'Aligned')).toBe(100)
    expect(worthToValue(5, 'Reconsider')).toBe(60)
    expect(worthToValue(2, 'Reconsider')).toBe(40)
    expect(worthToValue(5, 'Misaligned')).toBe(0)
  })

  it('t1/T2: routes isolated proven PRs to Fast and critical W5 PRs to Delicate (never auto-merged)', () => {
    const t1 = assess({ worth: 3 })
    expect(t1.verdict).toBe('Fast')
    expect(t1.face).toBe('Fast · V60')
    expect(t1.fastEligible).toBe(true)

    const t2 = assess({
      worth: 5,
      floor: floor({ easeFloor: 5 }),
    })
    expect(t2.verdict).toBe('Delicate')
    expect(t2.face).toBe('Delicate · V100')
    expect(t2.fastEligible).toBe(false)
    expect(t2.needsYou).toBe(true)
  })

  it('t3/T4/T5: handles protected paths, Reconsider, and Misaligned with doc citation guard', () => {
    const protectedPr = assess({
      worth: 3,
      floor: floor({ hasProtectedPaths: true, easeFloor: 2 }),
    })
    expect(protectedPr.verdict).toBe('Delicate')
    expect(protectedPr.fastEligible).toBe(false)

    const reconsider = assess({ worth: 4, visionFit: 'Reconsider' })
    expect(reconsider.verdict).toBe('Review')
    expect(reconsider.value).toBe(60)
    expect(reconsider.skipRepair).toBe(true)

    // Without a cited doc, Misaligned downgrades to Reconsider (no hallucinated Reject).
    const uncitedMisaligned = assess({ worth: 4, visionFit: 'Misaligned', citedVisionDoc: null })
    expect(uncitedMisaligned.verdict).toBe('Review')
    expect(uncitedMisaligned.visionFit).toBe('Reconsider')

    const citedMisaligned = assess({ worth: 4, visionFit: 'Misaligned', citedVisionDoc: 'VISION.md' })
    expect(citedMisaligned.verdict).toBe('Reject')
    expect(citedMisaligned.value).toBe(0)
    expect(citedMisaligned.serviceLabel).toBe('Dismissal recommended')
    expect(citedMisaligned.skipRepair).toBe(true)
  })

  it('t6-T10: enforces WrongPremise -> V0, blocking findings before Pending, failing CI before Pending, and advisory caps', () => {
    const wrongPremise = assess({ worth: 4, scopeFit: 'WrongPremise' })
    expect(wrongPremise.verdict).toBe('Reject')
    expect(wrongPremise.value).toBe(0)

    const blockedWhilePending = assess({
      ciStatus: 'pending',
      requiredChecksPending: true,
      findings: [
        { severity: 'high', confidence: 85 },
      ],
    })
    expect(blockedWhilePending.verdict).toBe('Blocked')

    const failingWhilePending = assess({ ciStatus: 'failing', requiredChecksPending: true })
    expect(failingWhilePending.verdict).toBe('Unproven')

    expect(hasAdvisoryFindingRisk([
      { severity: 'high', confidence: 79 },
    ])).toBe(true)
    expect(hasAdvisoryFindingRisk([
      { severity: 'medium', confidence: 80 },
      { severity: 'medium', confidence: 82 },
    ])).toBe(true)
    const advisoryPr = assess({
      findings: [
        { severity: 'high', confidence: 79 },
      ],
    })
    expect(advisoryPr.fastEligible).toBe(false)
    expect(advisoryPr.verdict).toBe('Review')
  })

  it('t11-T16: prevents PR black holes on untrusted forks, exhausted Repair, hung checks, NaN confidence, and prose Worth inflation', () => {
    const forkPr = assess({ isFork: true, worth: 3 })
    expect(forkPr.verdict).toBe('Review')
    expect(forkPr.fastEligible).toBe(false)
    expect(forkPr.skipRepair).toBe(true)
    expect(forkPr.needsYou).toBe(true)

    const exhaustedRepair = assess({
      repairRound: BUILTIN_REVIEW_POLICIES.balanced.repairMaxRounds,
      findings: [
        { severity: 'critical', confidence: 95 },
      ],
    })
    expect(exhaustedRepair.verdict).toBe('Delicate')
    expect(exhaustedRepair.needsYou).toBe(true)
    expect(exhaustedRepair.skipRepair).toBe(true)

    const hungCheck = assess({ requiredCheckHung: true, requiredChecksPending: true })
    expect(hungCheck.verdict).toBe('Unproven')
    expect(hungCheck.needsYou).toBe(true)

    expect(sanitizeConfidence(Number.NaN)).toBe(0)
    expect(sanitizeConfidence(150)).toBe(100)
    expect(isBlockingFinding({ severity: 'critical', confidence: Number.NaN })).toBe(false)

    const prosePr = assess({ worth: 5, isProseOnly: true })
    expect(prosePr.worth).toBe(2)
    expect(prosePr.value).toBe(40)

    const bloat = assess({
      worth: 1,
      floor: floor({ easeFloor: 2 }),
    })
    expect(bloat.verdict).toBe('Reject')
    const usefulHard = assess({
      worth: 2,
      floor: floor({ easeFloor: 2 }),
    })
    expect(usefulHard.verdict).toBe('Delicate')
  })

  it('applies preset differences: strict blocks non-docs Fast merge; rapid allows sanity-only Fast merge', () => {
    const strictCode = assess({
      policy: BUILTIN_REVIEW_POLICIES.strict,
      isProseOnly: false,
      floor: floor({ prodFiles: 1 }),
    })
    expect(strictCode.fastEligible).toBe(false)
    expect(strictCode.verdict).toBe('Review')

    const strictDocs = assess({
      policy: BUILTIN_REVIEW_POLICIES.strict,
      isProseOnly: true,
      floor: floor({ prodFiles: 0, isProseOnly: true }),
    })
    expect(strictDocs.fastEligible).toBe(true)
    expect(strictDocs.verdict).toBe('Fast')

    const rapidSanity = assess({
      policy: BUILTIN_REVIEW_POLICIES.rapid,
      mergeProofEligible: false,
      ranSanityOnly: true,
      floor: floor({ easeFloor: 4 }),
    })
    expect(rapidSanity.fastEligible).toBe(true)
    expect(rapidSanity.verdict).toBe('Fast')
  })

  it('sorts findings deterministically by severity, confidence, path, and line', () => {
    const sorted = sortReviewFindings([
      {
        severity: 'low',
        confidence: 99,
        path: 'a.ts',
        line: 1,
      },
      {
        severity: 'high',
        confidence: 80,
        path: 'b.ts',
        line: 2,
      },
      {
        severity: 'high',
        confidence: 90,
        path: 'c.ts',
        line: 1,
      },
      {
        severity: 'critical',
        confidence: 75,
        path: 'z.ts',
        line: 9,
      },
    ])
    expect(sorted.map(f => `${f.severity}:${f.confidence}`)).toEqual([
      'critical:75',
      'high:90',
      'high:80',
      'low:99',
    ])
  })
})

describe('issue scoring, intake, drift detection, and cross-repo ranking', () => {
  it('routes well-described feature requests to READY_TO_SPEC without asking for a bug repro', () => {
    const intake = evaluateIssueIntake({ kind: 'feature', worth: 4, hasSufficientContext: true })
    expect(intake._tag).toBe('ProceedToTriage')

    const scored = evaluateIssueScore({
      kind: 'feature',
      worth: 4,
      hasSufficientContext: true,
      confidence: 80,
      ease: 4,
      needsDesignSpec: true,
    })
    expect(scored.route).toBe('READY_TO_SPEC')
    expect(scored.face).toBe('Spec · V80')
  })

  it('routes clear proven bugs to READY_TO_IMPLEMENT and respects strict higher Ease bar', () => {
    const balancedBug = evaluateIssueScore({
      kind: 'bug',
      worth: 4,
      hasSufficientContext: true,
      confidence: 85,
      ease: 3,
      policy: BUILTIN_REVIEW_POLICIES.balanced,
    })
    expect(balancedBug.route).toBe('READY_TO_IMPLEMENT')

    const strictSameBug = evaluateIssueScore({
      kind: 'bug',
      worth: 4,
      hasSufficientContext: true,
      confidence: 85,
      ease: 3,
      policy: BUILTIN_REVIEW_POLICIES.strict,
    })
    expect(strictSameBug.route).toBe('READY_TO_SPEC')
  })

  it('detects implementation drift when diff Ease drops from E>=4 to E<=2', () => {
    expect(detectImplementationDrift({ linkedIssueEase: 4, diffEaseFloor: 2 })._tag).toBe('DemoteToSpec')
    expect(detectImplementationDrift({ linkedIssueEase: 4, diffEaseFloor: 4 })._tag).toBe('WithinScope')
  })

  it('ranks cross-repo Needs you and Service queues by Value, FleetPriority, then Ease', () => {
    const balancedPr = {
      id: 'balanced-v60',
      assessment: assess({
        worth: 3,
        floor: floor({ easeFloor: 3 }),
      }),
      fleetPriority: BUILTIN_REVIEW_POLICIES.balanced.fleetPriority,
    }
    const rapidPr = {
      id: 'rapid-v60',
      assessment: assess({
        worth: 3,
        floor: floor({ easeFloor: 3 }),
        policy: BUILTIN_REVIEW_POLICIES.balanced,
      }),
      fleetPriority: BUILTIN_REVIEW_POLICIES.rapid.fleetPriority,
    }
    const fastPr = {
      id: 'fast-excluded',
      assessment: assess({ worth: 4 }),
      fleetPriority: BUILTIN_REVIEW_POLICIES.balanced.fleetPriority,
    }
    const highValuePr = {
      id: 'strict-v100',
      assessment: assess({ worth: 5 }),
      fleetPriority: BUILTIN_REVIEW_POLICIES.strict.fleetPriority,
    }

    expect(rankNeedsYouPullRequests([
      rapidPr,
      fastPr,
      balancedPr,
      highValuePr,
    ]).map(e => e.id)).toEqual([
      'strict-v100',
      'balanced-v60',
      'rapid-v60',
    ])

    const rankedQueue = rankServiceQueue([
      {
        kind: 'routine',
        id: 'r1',
        value: 100,
        fleetPriority: 4,
      },
      {
        kind: 'issue_ready',
        id: 'i1',
        value: 80,
        fleetPriority: 4,
        ease: 4,
      },
      {
        kind: 'pr_review_repair',
        id: 'p1',
        value: 60,
        fleetPriority: 3,
        ease: 4,
      },
    ])
    expect(rankedQueue.map(e => e.id)).toEqual(['p1', 'i1', 'r1'])

    const issues = rankIssues([
      {
        id: 'wait',
        fleetPriority: 4,
        score: evaluateIssueScore({
          kind: 'chore',
          worth: 0,
          hasSufficientContext: true,
          confidence: 80,
          ease: 3,
        }),
      },
      {
        id: 'ready',
        fleetPriority: 3,
        score: evaluateIssueScore({
          kind: 'bug',
          worth: 4,
          hasSufficientContext: true,
          confidence: 90,
          ease: 4,
        }),
      },
    ])
    expect(issues.map(i => i.id)).toEqual(['ready', 'wait'])
  })

  it('prevents rapid fast-merge on Reviewable floors, supports repoHasNoCi, and guards prototype preset names', () => {
    const rapidReviewable = assess({
      policy: BUILTIN_REVIEW_POLICIES.rapid,
      floor: floor({
        risk: { _tag: 'Reviewable', reason: 'File removed' },
        easeFloor: 3,
      }),
    })
    expect(rapidReviewable.verdict).toBe('Review')
    expect(rapidReviewable.fastEligible).toBe(false)

    const noCi = assess({ ciStatus: 'missing', repoHasNoCi: true, hasTargetedTest: true })
    expect(noCi.verdict).toBe('Review')
    expect(noCi.needsYou).toBe(true)

    expect(resolveReviewPolicy({
      preset: 'constructor',
      presets: { custom: {} },
    })._tag).toBe('Err')
    const customStrict = resolveReviewPolicy({
      preset: 'strict',
      presets: {
        strict: {
          addReviewers: ['perf'],
        },
      },
    })
    expect(customStrict._tag).toBe('Ok')
    if (customStrict._tag === 'Ok') {
      expect(customStrict.value.preset).toBe('strict')
      expect(customStrict.value.reviewers).toContain('security')
      expect(customStrict.value.reviewers).toContain('perf')
    }
  })
})
