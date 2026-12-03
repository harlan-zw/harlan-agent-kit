import type { DirectionAssessment } from '../src/direction.ts'
import type { GitHubPullRequestItem, RepositoryMapping, ReviewRun } from '../src/types.ts'
import { describe, expect, it } from 'vitest'
import { boardCardDirectionBadge, directionPresentation } from '../dashboard/app/utils/dashboard.ts'
import { feedbackLabel, feedbackTone } from '../dashboard/app/utils/history.ts'
import { parseAgentFeedback } from '../src/agent-feedback.ts'
import { autoMergeDecision } from '../src/auto-merge.ts'
import { issueTriageComment } from '../src/issue-triage-comment.ts'
import { enforceIssueTriageDirection, parseStoredIssueTriage } from '../src/issue-triage.ts'
import { issueWorkPrompt } from '../src/issue-work-worker.ts'
import { parseReviewResponse, terminalComment } from '../src/item-agent.ts'
import { openJournalStore } from '../src/store.ts'

function basePullRequest(overrides: Partial<GitHubPullRequestItem> = {}): GitHubPullRequestItem {
  return {
    kind: 'pull_request',
    repository: 'harlan-zw/example',
    number: 42,
    title: 'perf(nitro): cache normalized runtime config keys',
    author: 'harlan-zw',
    state: 'open',
    draft: false,
    mergeState: 'clean',
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    baseRef: 'main',
    headRef: 'perf/config-cache',
    headRepository: 'harlan-zw/example',
    url: 'https://github.com/harlan-zw/example/pull/42',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    mergedAt: null,
    mergeCommitSha: null,
    autoMerge: true,
    approvalLabels: [],
    controllerOwned: true,
    purpose: { _tag: 'Change' },
    priorAutomatedReview: { _tag: 'None' },
    ...overrides,
  }
}

function baseRepository(overrides: Partial<RepositoryMapping> = {}): RepositoryMapping {
  return {
    github: 'harlan-zw/example',
    checkout: '/tmp/example',
    ownership: 'owned',
    enabled: true,
    writesEnabled: true,
    defaultBranch: 'main',
    pullRequestReview: true,
    issueTriage: true,
    issueWork: true,
    takeOwnership: false,
    autoMerge: { _tag: 'Labelled', minimumConfidence: null },
    writablePullRequestAuthors: ['harlan-zw'],
    ...overrides,
  } as RepositoryMapping
}

function readyReviewRun(direction: DirectionAssessment | null): ReviewRun {
  return {
    id: 'run-1',
    repository: 'harlan-zw/example',
    pullRequestNumber: 42,
    revisionId: 'rev-1',
    headSha: 'a'.repeat(40),
    baseRef: 'main',
    provider: 'codex',
    sessionId: 'sess-1',
    model: 'gpt-5.3-codex',
    agentVersion: '0.0.0',
    skillDigest: 'd'.repeat(64),
    startedAt: '2026-12-04T00:00:00.000Z',
    completedAt: '2026-12-04T00:01:00.000Z',
    usage: { _tag: 'Unavailable' },
    gates: {
      merge: { _tag: 'Passed', evidence: [] },
      review: { _tag: 'Passed', evidence: [] },
      ci: { _tag: 'Passed', evidence: [] },
    },
    outcome: { _tag: 'Ready', confidence: 96 },
    findings: [],
    feedback: null,
    gatePublication: { _tag: 'Published', publicationId: 'pub-1' },
    publications: [{
      id: 'pub-1',
      reviewRunId: 'run-1',
      body: 'body',
      bodySha256: 'e'.repeat(64),
      at: '2026-12-04T00:01:01.000Z',
      result: { _tag: 'Published', githubCommentId: 101, url: 'https://github.com/harlan-zw/example/pull/42#issuecomment-101' },
    }],
    direction,
  }
}

describe('review Direction parsing and comment rendering', () => {
  it('parses a Reconsider direction in parseReviewResponse and tags valuesSource', async () => {
    const parsed = await parseReviewResponse(JSON.stringify({
      premise: { verdict: 'sound', reason: 'No bug in the diff.' },
      findings: [],
      confidence: 95,
      checked: 'Config normalization edge cases',
      notChecked: null,
      mergeRisk: { verdict: 'reviewable', reason: 'Adds runtime state.' },
      direction: {
        score: 62,
        verdict: 'reconsider',
        basis: 'simplicity',
        reason: 'Adds a caching layer for a single cold startup path.',
        alternative: 'Normalize keys once at boot without a cache.',
        citedDoc: null,
      },
    }), 'vision')

    expect(parsed._tag).toBe('Ok')
    if (parsed._tag === 'Ok') {
      expect(parsed.value.direction).toEqual({
        _tag: 'Reconsider',
        score: 62,
        basis: 'simplicity',
        reason: 'Adds a caching layer for a single cold startup path.',
        alternative: 'Normalize keys once at boot without a cache.',
        citedDoc: null,
        valuesSource: 'vision',
      })
    }
  })

  it('prints Reconsider below Ready and blocks without fake findings on Misaligned', () => {
    const reconsiderBody = terminalComment({
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      findings: [],
      confidence: 95,
      reportedChecks: [],
      direction: {
        _tag: 'Reconsider',
        score: 62,
        basis: 'simplicity',
        reason: 'Adds a cache layer for a cold path.',
        alternative: 'Normalize keys once at boot.',
        citedDoc: null,
      },
    })
    expect(reconsiderBody).toContain('🟢 **Ready** · `95/100`')
    expect(reconsiderBody).toContain('Direction: **Reconsider** `62/100` (`simplicity`). Adds a cache layer for a cold path.')
    expect(reconsiderBody).toContain('Alternative: Normalize keys once at boot.')

    const misalignedBody = terminalComment({
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Failed', reason: 'Wrong direction (22/100, vision): Violates VISION.md.', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      findings: [],
      confidence: undefined,
      reportedChecks: [],
      direction: {
        _tag: 'Misaligned',
        score: 22,
        basis: 'vision',
        reason: 'Adds crawler observability listed under What it is not.',
        alternative: null,
        citedDoc: 'VISION.md',
      },
    })
    expect(misalignedBody).toContain('🟠 **Blocked** · wrong direction (`22/100`)')
    expect(misalignedBody).toContain('Direction: **Misaligned** `22/100` (`vision` · `VISION.md`). Adds crawler observability listed under What it is not.')
  })
})

describe('auto merge holds on non-aligned Direction', () => {
  const changedFiles = { _tag: 'Read' as const, baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40), paths: ['src/config.ts'] }
  const policy = { _tag: 'Enabled' as const, minimumConfidence: 90, method: 'squash' as const }

  it('holds Auto merge when Direction is Reconsider even with label and 96/100 confidence', () => {
    const decision = autoMergeDecision({
      attempts: [readyReviewRun({
        _tag: 'Reconsider',
        score: 60,
        basis: 'simplicity',
        reason: 'Adds an unnecessary abstraction.',
        alternative: 'Inline the helper.',
        citedDoc: null,
      })],
      changedFiles,
      mergedWithFailingChecks: null,
      policy,
      pullRequest: basePullRequest(),
      repository: baseRepository(),
    })

    expect(decision._tag).toBe('Hold')
    if (decision._tag === 'Hold')
      expect(decision.cause).toBe('DirectionReconsider')
  })

  it('allows Auto merge when Direction is Aligned', () => {
    const decision = autoMergeDecision({
      attempts: [readyReviewRun({
        _tag: 'Aligned',
        score: 92,
        reason: 'Directly solves the reported bug.',
      })],
      changedFiles,
      mergedWithFailingChecks: null,
      policy,
      pullRequest: basePullRequest(),
      repository: baseRepository(),
    })

    expect(decision._tag).toBe('Merge')
  })
})

describe('issue triage Direction gating and comment formatting', () => {
  it('demotes READY_TO_IMPLEMENT to READY_TO_SPEC on Reconsider and WAIT_TO_IMPLEMENT on Misaligned', () => {
    const reconsider = parseStoredIssueTriage(JSON.stringify({
      _tag: 'READY_TO_IMPLEMENT',
      difficulty: 2,
      impact: 3,
      hasReproduction: true,
      needsCodebaseReview: false,
      summary: 'Adds a new config flag for retries.',
      nextAction: 'Add retryCount option to config.',
      relatedIssues: [],
      duplicateIssue: null,
      relatedPullRequests: [],
      ask: [],
      direction: {
        score: 64,
        verdict: 'reconsider',
        basis: 'simplicity',
        reason: 'Exposes a tuning knob where a sane default works.',
        alternative: 'Use exponential backoff with a fixed cap.',
        citedDoc: null,
      },
    }), 'vision')
    expect(reconsider).not.toBeNull()
    const enforcedReconsider = enforceIssueTriageDirection(reconsider!)
    expect(enforcedReconsider._tag).toBe('READY_TO_SPEC')
    expect(issueTriageComment(enforcedReconsider)).toContain('Direction: **Reconsider** `64/100` (`simplicity`)')

    const misaligned = parseStoredIssueTriage(JSON.stringify({
      _tag: 'READY_TO_SPEC',
      difficulty: 3,
      impact: 3,
      hasReproduction: false,
      needsCodebaseReview: true,
      summary: 'Adds an embedded crawler to request-indexing.',
      nextAction: 'Design a crawler module.',
      relatedIssues: [],
      duplicateIssue: null,
      relatedPullRequests: [],
      ask: [],
      direction: {
        score: 18,
        verdict: 'misaligned',
        basis: 'vision',
        reason: 'VISION.md explicitly drops crawler observability.',
        alternative: null,
        citedDoc: 'VISION.md',
      },
    }), 'vision')
    expect(misaligned).not.toBeNull()
    expect(enforceIssueTriageDirection(misaligned!)._tag).toBe('WAIT_TO_IMPLEMENT')
  })
})

describe('journal persistence, WrongDirection feedback, and Dashboard helpers', () => {
  it('accepts WrongDirection feedback with a reason and rejects empty reason', () => {
    expect(parseAgentFeedback({
      reviewRunId: 'run-1',
      feedback: { _tag: 'WrongDirection', reason: 'Belongs in gscdump, not request-indexing.' },
    })).toEqual({
      _tag: 'Ok',
      value: {
        reviewRunId: 'run-1',
        feedback: { _tag: 'WrongDirection', reason: 'Belongs in gscdump, not request-indexing.' },
      },
    })
    expect(parseAgentFeedback({
      reviewRunId: 'run-1',
      feedback: { _tag: 'WrongDirection', reason: '   ' },
    })._tag).toBe('Err')
  })

  it('persists Direction on ReviewRun and records WrongDirection Agent feedback in SQLite', () => {
    const store = openJournalStore(':memory:')
    const repo = baseRepository()
    const pr = basePullRequest()
    store.syncRepositories([repo], '2026-12-04T00:00:00.000Z')
    const obs = store.recordObservation({
      externalId: 'obs-1',
      observedAt: '2026-12-04T00:00:01.000Z',
      source: 'poll',
      subject: pr,
    })
    expect(obs._tag).toBe('Inserted')
    if (obs._tag !== 'Inserted')
      return

    const direction: DirectionAssessment = {
      _tag: 'Reconsider',
      score: 58,
      basis: 'architecture',
      reason: 'Reimplements cache logic already in nitro-cache.',
      alternative: 'Reuse the existing cache storage adapter.',
      citedDoc: 'docs/adr/003-cache.md',
      valuesSource: 'vision',
    }
    const recorded = store.recordReviewRun({
      id: 'run-dir-1',
      repository: repo.github,
      pullRequestNumber: pr.number,
      revisionId: obs.revisionId,
      headSha: pr.headSha,
      provider: 'codex',
      sessionId: 'sess-dir',
      model: 'gpt-5.3-codex',
      agentVersion: '0.0.0',
      skillDigest: 'c'.repeat(64),
      startedAt: '2026-12-04T00:00:02.000Z',
      completedAt: '2026-12-04T00:01:02.000Z',
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      confidence: 94,
      findings: [],
      direction,
      checked: 'Cache invalidation paths',
      notChecked: null,
    })
    expect(recorded._tag).toBe('Inserted')

    const runs = store.listReviewRuns(repo.github, pr.number)
    expect(runs[0]?.direction).toEqual(direction)

    const fb = store.recordAgentFeedback({
      reviewRunId: 'run-dir-1',
      feedback: { _tag: 'WrongDirection', reason: 'Cache layer violates KISS rule.' },
      at: '2026-12-04T00:02:00.000Z',
    })
    expect(fb._tag).toBe('Recorded')
    const listed = store.listAgentFeedback(5)
    expect(listed[0]?.feedback._tag).toBe('WrongDirection')
    expect(listed[0]?.direction).toEqual(direction)
    store.close()
  })

  it('formats Dashboard Direction badges and feedback labels cleanly', () => {
    const aligned = directionPresentation({ _tag: 'Aligned', score: 90, reason: 'Matches repo values.' })
    expect(aligned?.tone).toBe('success')
    expect(aligned?.score).toBe(90)

    const reconsider = directionPresentation({
      _tag: 'Reconsider',
      score: 65,
      basis: 'simplicity',
      reason: 'Adds flag.',
      alternative: 'Use default.',
      citedDoc: null,
    })
    expect(reconsider?.tone).toBe('warning')
    expect(reconsider?.alternative).toBe('Use default.')

    expect(feedbackLabel('WrongDirection')).toBe('Wrong direction')
    expect(feedbackTone('WrongDirection')).toBe('error')

    const doneAligned = boardCardDirectionBadge({
      _tag: 'Done',
      key: 'k1',
      record: { _tag: 'Review', key: 'r1', at: '2026-12-04T00:01:00.000Z', agent: { _tag: 'ReviewAgent', role: 'adversarial_review', repositoryUrl: '', title: '', author: '', subjectUrl: '', commitUrl: '', pullRequestStatus: { _tag: 'Unknown' }, updatedAt: '', ...readyReviewRun({ _tag: 'Aligned', score: 92, reason: 'Good.' }) } },
    }, { agents: [] } as never)
    expect(doneAligned).toBeUndefined()

    const doneReconsider = boardCardDirectionBadge({
      _tag: 'Done',
      key: 'k2',
      record: { _tag: 'Review', key: 'r2', at: '2026-12-04T00:01:00.000Z', agent: { _tag: 'ReviewAgent', role: 'adversarial_review', repositoryUrl: '', title: '', author: '', subjectUrl: '', commitUrl: '', pullRequestStatus: { _tag: 'Unknown' }, updatedAt: '', ...readyReviewRun({ _tag: 'Reconsider', score: 58, basis: 'simplicity', reason: 'Heavy.', alternative: 'Keep thin.', citedDoc: null }) } },
    }, { agents: [] } as never)
    expect(doneReconsider).toEqual({ label: 'Reconsider', tone: 'warning', confidence: 58, uppercase: false })
  })

  it('injects trusted base VISION.md and rethink instructions into issueWorkPrompt', () => {
    const prompt = issueWorkPrompt({
      task: {
        id: 'task-1',
        kind: 'issue_work',
        repository: 'harlan-zw/example',
        issueNumber: 12,
        revisionId: 'rev-1',
        issue: { title: 'Add crawler' },
      } as never,
      body: 'Please add a crawler.',
      comments: [],
      template: '### Description\n',
      routineSource: null,
      triage: null,
      instructionFiles: ['AGENTS.md'],
      projectValues: {
        valuesSource: 'vision',
        vision: 'Not a crawler.',
        agents: null,
        adrTitles: ['001-thin-client.md'],
        glossaryBanned: null,
      },
    })
    expect(prompt).toContain('Trusted base VISION.md')
    expect(prompt).toContain('Not a crawler.')
    expect(prompt).toContain('docs/adr/001-thin-client.md')
    expect(prompt).toContain('outcome rethink')
  })
})
