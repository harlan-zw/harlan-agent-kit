import type { GitHubIssuePublisher } from '../src/github.ts'
import type { Trial } from '../src/trials.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { candidateIssueCommands, createCandidateIssueController } from '../src/candidate-issue-controller.ts'
import { ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { collectTrialReportEvidence, readCheckinTrial, suggestVerdict } from '../src/trial-report.ts'
import { TRIALS } from '../src/trials.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

type Store = ReturnType<typeof openJournalStore>

const stores: Store[] = []
const directories: string[] = []
afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
})

function createStore(repositories: string[]): Store {
  const store = openJournalStore(':memory:')
  stores.push(store)
  store.syncRepositories(repositories.map(github => repositoryMapping({ github })), '2026-11-01T00:00:00.000Z')
  return store
}

const start = '2026-11-18T00:00:00.000Z'
const trialText = {
  metric: 'Fixture metric.',
  keepRule: 'Fixture keep rule.',
  killRule: 'Fixture kill rule.',
  before: 'Fixture before.',
  onMiss: { _tag: 'Kill' as const },
}

const checkinTrial: Trial = {
  _tag: 'Measured',
  id: 'checkin',
  title: '1. Check-in when changed',
  start: { _tag: 'On', at: start },
  weeks: 4,
  ...trialText,
  measure: {
    _tag: 'CheckinWhenChanged',
    whenChangedRepositories: ['harlan-zw/changed'],
    everyRunRepositories: ['harlan-zw/every'],
    priorDays: 14,
  },
}

const discussionTrial: Trial = {
  _tag: 'Measured',
  id: 'discussion',
  title: '3. Discussion route',
  start: { _tag: 'On', at: start },
  weeks: 2,
  ...trialText,
  measure: {
    _tag: 'DiscussionRouteShadow',
    labelSample: 10,
    killConfidence: 0.9,
    minimumTriageShare: 0.1,
    listLimit: 25,
  },
}

function agentRun(repository: string, issues: number): string {
  return `daily-checkin on ${repository} | 2 found | ${issues} new | 0 already known | 0 outside allowed scope | 0 over 5 files | ${issues} issues requested`
}

function unchangedRun(repository: string): string {
  return `daily-checkin on ${repository} | unchanged since run earlier | head abc123 | no deploy workflow configured, so head SHA only | no Agent turn | 0 issues requested`
}

/** Writes one historical daily-checkin run row into SQLite, as an upgraded Journal holds after retirement. */
function recordHistoricalCheckin(database: DatabaseSync, repository: string, scheduledFor: string, outcome: { evidence: string, input?: number } | 'failed'): void {
  const routineId = `${repository}:daily-checkin`
  const opened = new Date(Date.parse(scheduledFor) + 60_000).toISOString()
  const usage = outcome === 'failed' || outcome.input === undefined
    ? JSON.stringify({ _tag: 'Unavailable' })
    : JSON.stringify({
        _tag: 'Available',
        input: outcome.input,
        cachedInput: 0,
        cacheWrite: 0,
        output: 1,
        reasoning: 0,
      })
  database.prepare(`
    INSERT INTO routine_runs (
      id, routine_id, scheduled_for, spec_sha, mode, state_tag,
      worker_id, lease_expires_at, fence, attempts, evidence, reason, usage, created_at, updated_at
    ) VALUES (?, ?, ?, 'abc123', 'propose', ?, NULL, NULL, 1, ?, ?, ?, ?, ?, ?)
  `).run(
    `${routineId}:${scheduledFor}`,
    routineId,
    scheduledFor,
    outcome === 'failed'
      ? 'Failed'
      : 'Completed',
    outcome === 'failed'
      ? 3
      : 1,
    outcome === 'failed'
      ? null
      : outcome.evidence,
    outcome === 'failed'
      ? 'The provider failed.'
      : null,
    usage,
    opened,
    opened,
  )
}

describe('daily-checkin when changed trial', () => {
  function seed(): Store {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-trial-checkin-'))
    directories.push(directory)
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path)
    stores.push(store)
    const repositories = ['harlan-zw/changed', 'harlan-zw/every', 'harlan-zw/other']
    store.syncRepositories(repositories.map(github => repositoryMapping({ github })), '2026-11-01T00:00:00.000Z')
    const database = new DatabaseSync(path)
    try {
      const insertRoutine = database.prepare(`
        INSERT INTO routines (id, repository, name, crons, time_zone, mode, enabled, run_when, spec_sha, last_run_at, retired_at, updated_at)
        VALUES (?, ?, 'daily-checkin', '["0 7 * * *"]', 'Australia/Melbourne', 'propose', 1, ?, 'abc123', NULL, '2026-12-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
      `)
      insertRoutine.run('harlan-zw/changed:daily-checkin', 'harlan-zw/changed', 'changed')
      insertRoutine.run('harlan-zw/every:daily-checkin', 'harlan-zw/every', null)
      insertRoutine.run('harlan-zw/other:daily-checkin', 'harlan-zw/other', null)
      // Fourteen days before the trial.
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-03T23:59:00.000Z', {
        evidence: agentRun('harlan-zw/changed', 5),
        input: 100,
      })
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-10T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/changed', 1),
        input: 100,
      })
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-17T23:59:00.000Z', {
        evidence: agentRun('harlan-zw/changed', 0),
        input: 100,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-10T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 0),
        input: 100,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-11T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 0),
        input: 100,
      })
      // The trial so far. The first run lands on the start instant.
      recordHistoricalCheckin(database, 'harlan-zw/changed', start, {
        evidence: agentRun('harlan-zw/changed', 1),
        input: 200,
      })
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-21T00:00:00.000Z', {
        evidence: unchangedRun('harlan-zw/changed'),
      })
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-26T00:00:00.000Z', {
        evidence: unchangedRun('harlan-zw/changed'),
      })
      recordHistoricalCheckin(database, 'harlan-zw/changed', '2026-11-27T00:00:00.000Z', {
        evidence: unchangedRun('harlan-zw/changed'),
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-20T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 0),
        input: 300,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-21T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 0),
        input: 300,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-26T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 1),
        input: 300,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-27T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 0),
        input: 300,
      })
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-11-28T00:00:00.000Z', 'failed')
      recordHistoricalCheckin(database, 'harlan-zw/other', '2026-11-20T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/other', 0),
        input: 300,
      })
      // The report instant itself belongs to next week.
      recordHistoricalCheckin(database, 'harlan-zw/every', '2026-12-02T00:00:00.000Z', {
        evidence: agentRun('harlan-zw/every', 9),
        input: 300,
      })
    }
    finally {
      database.close()
    }
    return store
  }

  it('compares issues and Agent runs per site per week for both groups of sites', () => {
    const evidence = collectTrialReportEvidence(seed(), new Date('2026-12-02T00:00:00.000Z'), [checkinTrial])
    const [reading] = evidence.trials
    if (reading?._tag !== 'Measured' || reading.metrics?._tag !== 'CheckinWhenChanged')
      throw new Error('Expected a measured check-in trial.')

    expect(reading.state).toEqual({
      _tag: 'Running',
      startedAt: start,
      endsAt: '2026-12-16T00:00:00.000Z',
      week: 3,
      weeks: 4,
    })
    expect(reading.metrics.toDate.whenChanged).toEqual({
      sites: 1,
      runs: 4,
      agentRuns: 1,
      unchangedRuns: 3,
      failedRuns: 0,
      issuesRequested: 1,
      inputTokens: 200,
      issuesPerSiteWeek: 0.5,
      agentRunsPerSiteWeek: 0.5,
    })
    expect(reading.metrics.toDate.everyRun).toMatchObject({
      sites: 1,
      runs: 5,
      agentRuns: 4,
      unchangedRuns: 0,
      failedRuns: 1,
      issuesRequested: 1,
      inputTokens: 1200,
      issuesPerSiteWeek: 0.5,
      agentRunsPerSiteWeek: 2,
    })
    expect(reading.metrics.lastSevenDays.whenChanged).toMatchObject({ agentRuns: 0, unchangedRuns: 2, issuesPerSiteWeek: 0 })
    expect(reading.metrics.lastSevenDays.everyRun).toMatchObject({
      agentRuns: 2,
      failedRuns: 1,
      issuesPerSiteWeek: 1,
      agentRunsPerSiteWeek: 2,
    })
    expect(reading.metrics.beforeTrial.whenChanged).toMatchObject({ agentRuns: 2, issuesRequested: 1, agentRunsPerSiteWeek: 1 })
    expect(reading.metrics.beforeTrial.everyRun).toMatchObject({ agentRuns: 2, issuesRequested: 0, agentRunsPerSiteWeek: 1 })
    expect(reading.metrics.otherRepositories).toEqual(['harlan-zw/other'])
    expect(reading.metrics.scheduleMismatches).toEqual([
      { repository: 'harlan-zw/changed', expected: 'WhenChanged', actual: 'NotScheduled' },
      { repository: 'harlan-zw/every', expected: 'EveryRun', actual: 'NotScheduled' },
    ])

    expect(reading.keep.map(rule => rule._tag)).toEqual(['Met', 'Met'])
    expect(reading.kill).toEqual([
      {
        _tag: 'OwnerCheck',
        detail: expect.stringContaining('3 unchanged runs'),
      },
    ])
    expect(reading.suggestion).toEqual({
      verdict: 'Continue',
      reason: expect.stringContaining('Week 3 of 4'),
    })
    expect(reading.markdown).toContain('| Issues requested, `when: changed` | 0 | 0.5 | 0.5 |')
    expect(reading.markdown).toContain('| Agent runs, every run | 2 | 2 | 1 |')
  })

  it('names a site whose schedule does not match its group', () => {
    const span = { from: start, to: '2026-11-25T00:00:00.000Z', days: 7 }
    const reading = readCheckinTrial({
      measure: checkinTrial._tag === 'Measured' && checkinTrial.measure._tag === 'CheckinWhenChanged'
        ? checkinTrial.measure
        : (() => { throw new Error('Expected check-in measure.') })(),
      runs: [],
      schedules: [
        { repository: 'harlan-zw/changed' },
        { repository: 'harlan-zw/every', when: 'changed' },
      ],
      windows: {
        lastSevenDays: span,
        toDate: span,
        beforeTrial: { from: '2026-11-04T00:00:00.000Z', to: start, days: 14 },
      },
    })

    expect(reading.metrics.scheduleMismatches).toEqual([
      { repository: 'harlan-zw/changed', expected: 'WhenChanged', actual: 'EveryRun' },
      { repository: 'harlan-zw/every', expected: 'EveryRun', actual: 'WhenChanged' },
    ])
    expect(reading.keep.map(rule => rule._tag)).toEqual(['NotYetMeasurable', 'NotYetMeasurable'])
  })
})

describe('discussion route shadow trial', () => {
  function recordHistoricalReading(database: DatabaseSync, number: number, at: string, reading: { route: 'DISCUSSION' | 'AGENT_TRIAGE', confidence: number, skipsTriage: boolean }): void {
    database.prepare(`
      INSERT INTO workflow_events (
        stream, event, entity_id, repository, item_number, revision_id,
        from_state, to_state, reason, duration_ms, occurred_at
      ) VALUES ('issue_triage_status', 'discussion_shadow', ?, 'harlan-zw/example', ?, ?, NULL, ?, ?, NULL, ?)
    `).run(
      `issue-route:${number}:${at}`,
      number,
      `rev-${number}-${at}`,
      reading.route,
      JSON.stringify({
        confidence: reading.confidence,
        needsCodebaseReview: 0.1,
        band: 0.9,
        skipsTriage: reading.skipsTriage,
      }),
      at,
    )
  }

  it('counts each issue once by its latest reading and lists the DISCUSSION issues to label', () => {
    const directory = mkdtempSync(join(tmpdir(), 'harlan-trial-report-'))
    directories.push(directory)
    const path = join(directory, 'state.sqlite')
    const store = openJournalStore(path)
    stores.push(store)
    store.syncRepositories([
      repositoryMapping({ github: 'harlan-zw/example' }),
    ], '2026-11-01T00:00:00.000Z')
    const database = new DatabaseSync(path)
    try {
      recordHistoricalReading(database, 3, '2026-11-17T12:00:00.000Z', { route: 'DISCUSSION', confidence: 0.97, skipsTriage: true })
      recordHistoricalReading(database, 1, '2026-11-19T00:00:00.000Z', { route: 'DISCUSSION', confidence: 0.85, skipsTriage: false })
      recordHistoricalReading(database, 1, '2026-11-20T00:00:00.000Z', { route: 'DISCUSSION', confidence: 0.93, skipsTriage: true })
      recordHistoricalReading(database, 2, '2026-11-20T00:00:00.000Z', { route: 'AGENT_TRIAGE', confidence: 0.7, skipsTriage: false })
    }
    finally {
      database.close()
    }

    const [reading] = collectTrialReportEvidence(store, new Date('2026-11-25T00:00:00.000Z'), [discussionTrial]).trials
    if (reading?._tag !== 'Measured' || reading.metrics?._tag !== 'DiscussionRouteShadow')
      throw new Error('Expected a measured Discussion route trial.')

    expect(reading.metrics.toDate).toMatchObject({
      classifiedIssues: 2,
      discussionIssues: 1,
      skipsTriageIssues: 1,
      skipsTriageShare: 0.5,
    })
    expect(reading.metrics.issues).toEqual([
      {
        issue: 'harlan-zw/example#1',
        url: 'https://github.com/harlan-zw/example/issues/1',
        confidence: 0.93,
        needsCodebaseReview: 0.1,
        skipsTriage: true,
      },
    ])
    expect(reading.keep.map(rule => rule._tag)).toEqual(['OwnerCheck', 'Met'])
    expect(reading.kill).toEqual([
      {
        _tag: 'OwnerCheck',
        detail: expect.stringContaining('1 issue'),
      },
    ])
    expect(reading.suggestion.verdict).toBe('Continue')
    expect(reading.markdown).toContain('[harlan-zw/example#1](https://github.com/harlan-zw/example/issues/1)')
    expect(reading.markdown).not.toContain('Issue 1 at')
  })
})

describe('trial report evidence', () => {
  it('reads every trial, including a parked one, as JSON the Routine can carry', () => {
    const store = createStore(['harlan-zw/example'])
    const evidence = collectTrialReportEvidence(store, new Date('2026-11-25T00:00:00.000Z'))

    expect(JSON.parse(JSON.stringify(evidence))).toEqual(evidence)
    expect(evidence.observedAt).toBe('2026-11-25T00:00:00.000Z')
    expect(evidence.trials.map(trial => [
      trial.id,
      trial._tag,
      trial._tag === 'Measured'
        ? trial.state._tag
        : null,
      trial._tag === 'Measured'
        ? trial.suggestion.verdict
        : null,
    ]))
      .toEqual(TRIALS.map(trial => [
        trial.id,
        trial._tag,
        trial._tag === 'Parked'
          ? null
          : trial.start._tag === 'On'
            ? 'Running'
            : 'NotStarted',
        trial._tag === 'Parked'
          ? null
          : 'Continue',
      ]))
    const parked = evidence.trials.find(trial => trial._tag === 'Parked')
    expect(parked?.markdown).toContain('Parked.')
  })
})

describe('suggested trial verdict', () => {
  const ended = { _tag: 'Ended' as const, startedAt: start, endedAt: '2026-12-16T00:00:00.000Z' }
  const running = {
    _tag: 'Running' as const,
    startedAt: start,
    endsAt: '2026-12-16T00:00:00.000Z',
    week: 2,
    weeks: 4,
  }
  const met = { _tag: 'Met' as const, detail: 'Met in the fixture.' }
  const notMet = { _tag: 'NotMet' as const, detail: 'Missed in the fixture.' }
  const ownerCheck = { _tag: 'OwnerCheck' as const, detail: 'Check the fixture runs.' }
  const kill = { _tag: 'Kill' as const }

  it('keeps an ended trial whose keep rule is met, and names the checks left for Harlan', () => {
    expect(suggestVerdict(ended, [met, met], [ownerCheck], kill)).toEqual({
      verdict: 'Keep',
      reason: expect.stringContaining('Check the fixture runs.'),
    })
  })

  it('kills an ended trial whose keep rule is not met', () => {
    expect(suggestVerdict(ended, [met, notMet], [ownerCheck], kill)).toEqual({
      verdict: 'Kill',
      reason: expect.stringContaining('Missed in the fixture.'),
    })
  })

  it('waits for Harlan when a keep rule needs his judgement', () => {
    expect(suggestVerdict(ended, [ownerCheck, met], [], kill)).toEqual({
      verdict: 'Continue',
      reason: expect.stringContaining('Check the fixture runs.'),
    })
  })

  it('asks for a revision, never a kill, when a measurement trial ends under its keep rule', () => {
    expect(suggestVerdict(ended, [notMet], [], { _tag: 'Revise', what: 'The fixture prompt' }))
      .toEqual({
        verdict: 'Revise',
        reason: expect.stringContaining('The fixture prompt needs work. Missed in the fixture.'),
      })
  })

  it('kills a running trial once its kill rule is met', () => {
    expect(suggestVerdict(running, [met, met], [met], kill)).toEqual({
      verdict: 'Kill',
      reason: expect.stringContaining('Met in the fixture.'),
    })
  })
})

describe('retro follow-through trial', () => {
  const kit = 'harlan-zw/harlan-agent-kit'
  const routineId = `${kit}:agent-retro`
  const retroTrial: Trial = {
    _tag: 'Measured',
    id: 'retro-follow-through',
    title: '7. Retro follow-through',
    start: { _tag: 'On', at: start },
    weeks: 6,
    ...trialText,
    onMiss: { _tag: 'Revise', what: 'The agent-retro prompt' },
    measure: { _tag: 'RetroFollowThrough', mergeDays: 14, minimumMergedShare: 0.5 },
  }

  const publisher: GitHubIssuePublisher = {
    updateIssue: async () => ok(undefined),
    findOpenIssueByFingerprint: () => Promise.resolve(ok(null)),
    findOpenIssueByMarker: () => Promise.resolve(ok(null)),
    findFollowUpIssues: async () => ok([]),
    findRoutineTrackingIssue: () => Promise.resolve(ok(null)),
    findIssueCommentByMarker: () => Promise.resolve(ok(null)),
    createComment: async () => ok({ id: 1 }),
    createIssue: async (input) => {
      const number = Number(/#(\d+)/.exec(input.body)?.[1] ?? 0)
      return ok({ number, url: `https://github.com/${kit}/issues/${number}` })
    },
  }

  const later = (at: string, minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString()

  /** Files one agent-retro Candidate as an issue through the real controller, and merges its fix when asked. */
  async function proposal(store: Store, issueNumber: number, at: string, mergedAt?: string): Promise<void> {
    store.openRoutineRun({
      routineId,
      scheduledFor: at,
      specSha: 'abc123',
      at,
    })
    store.recordCandidates({
      routineId,
      runId: `${routineId}:${at}`,
      candidates: [
        {
          fingerprint: `retro-${issueNumber}`,
          title: 'Fixture title',
          target: 'src/a.ts',
          claim: `Issue #${issueNumber} wastes a turn.`,
          verification: 'pnpm test',
          estimatedChangedFiles: 1,
        },
      ],
      at,
    })
    const fresh = store.listCandidates(routineId).filter(candidate => candidate.fingerprint === `retro-${issueNumber}`)
    store.stageCandidateIssues({
      commands: candidateIssueCommands(fresh, { repository: kit, name: 'agent-retro', scheduledFor: at }),
      at: later(at, 1),
    })
    await createCandidateIssueController({
      github: publisher,
      now: () => new Date(later(at, 2)),
      store,
      workerId: 'publisher',
    }).publishPending(new AbortController().signal)
    store.recordObservation({
      externalId: `issue-${issueNumber}`,
      observedAt: later(at, 3),
      source: 'poll',
      subject: issueItem({
        repository: kit,
        number: issueNumber,
        author: 'harlan-zw',
        routineFiled: true,
        url: `https://github.com/${kit}/issues/${issueNumber}`,
        createdAt: later(at, 2),
        updatedAt: later(at, 3),
      }),
    })
    if (mergedAt === undefined) {
      // Nothing works an unmerged proposal, so it never takes a later proposal's turn.
      store.dismissItem({
        repository: kit,
        itemNumber: issueNumber,
        at: later(at, 4),
      })
      return
    }
    const work = store.claimNextIssueWorkTask('issue-worker', later(at, 6), 600_000)
    if (work === null)
      throw new Error(`Expected Issue work for #${issueNumber}.`)
    const pullRequest = issueNumber + 100
    store.stagePublication({
      taskId: work.id,
      workerId: 'issue-worker',
      fence: work.state.fence,
      at: later(at, 7),
      publication: {
        _tag: 'OpenPullRequest',
        taskKind: 'issue_work',
        issueNumber,
        pullRequestTitle: 'fix: spend fewer turns',
        pullRequestBody: `Closes #${issueNumber}.`,
        diagram: null,
        commitSha: `commit-${issueNumber}`,
        baseSha: 'base-1',
        baseRef: 'main',
        expectedHeadSha: 'base-1',
        headRef: `fix/issue-${issueNumber}`,
        artifactRef: `refs/artifact-${issueNumber}`,
        patchDigest: `digest-${issueNumber}`,
        changedFiles: 1,
      },
    })
    const command = store.claimNextPublication('publisher', later(at, 8), 600_000)
    if (command === null)
      throw new Error(`Expected the publication for #${issueNumber}.`)
    store.completePublication({
      commandId: command.id,
      workerId: 'publisher',
      fence: command.fence,
      at: later(at, 9),
      evidence: `Opened pull request #${pullRequest}.`,
      pullRequestNumber: pullRequest,
    })
    store.recordObservation({
      externalId: `merged-${pullRequest}`,
      observedAt: mergedAt,
      source: 'poll',
      subject: pullRequestItem({
        repository: kit,
        number: pullRequest,
        state: 'closed',
        mergedAt,
        headRef: `fix/issue-${issueNumber}`,
        headRepository: kit,
        url: `https://github.com/${kit}/pull/${pullRequest}`,
      }),
    })
    store.reconcileRoutineCandidates(mergedAt)
  }

  async function seed(): Promise<Store> {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    store.syncRepositories([
      repositoryMapping({ github: kit }),
    ], '2026-11-01T00:00:00.000Z')
    store.setRepositoryWritesEnabled(kit, true)
    store.syncRoutines({
      repository: kit,
      specSha: 'abc123',
      entries: [
        {
          name: 'agent-retro',
          crons: ['0 7 * * 1'],
          timeZone: 'Australia/Melbourne',
          mode: 'propose',
          enabled: true,
        },
      ],
      at: '2026-11-01T00:00:00.000Z',
    })
    // Before the trial.
    await proposal(store, 1, '2026-11-10T00:00:00.000Z')
    // Week 1: one merged in 6 days, one never merged.
    await proposal(store, 2, '2026-11-19T00:00:00.000Z', '2026-11-25T00:00:00.000Z')
    await proposal(store, 3, '2026-11-20T00:00:00.000Z')
    // Week 3: merged after 20 days, too late.
    await proposal(store, 4, '2026-12-03T00:00:00.000Z', '2026-12-23T00:00:00.000Z')
    return store
  }

  it('counts each week\'s Candidates, their issues, and the ones merged within 14 days', async () => {
    const [reading] = collectTrialReportEvidence(await seed(), new Date('2026-12-10T00:00:00.000Z'), [retroTrial]).trials
    if (reading?._tag !== 'Measured' || reading.metrics?._tag !== 'RetroFollowThrough')
      throw new Error('Expected a measured retro trial.')

    expect(reading.metrics.weeks.map(week => [
      week.week,
      week.candidates,
      week.issues,
      week.mergedInTime,
      week.open,
    ])).toEqual([
      [1, 2, 2, 1, 0],
      [2, 0, 0, 0, 0],
      [3, 1, 1, 0, 1],
      [4, 0, 0, 0, 0],
    ])
    expect(reading.metrics.toDate).toMatchObject({
      candidates: 3,
      issues: 3,
      mergedInTime: 1,
      judged: 2,
      mergedShare: 0.5,
    })
    expect(reading.keep).toEqual([
      {
        _tag: 'Met',
        detail: expect.stringContaining('1 of 2'),
      },
    ])
    expect(reading.kill).toEqual([])
    expect(reading.markdown).toContain('| Week 1 | 2 | 2 | 1 | 0 |')
  })

  it('says the retro prompt needs work, and never suggests Kill, when the trial ends under half', async () => {
    const [reading] = collectTrialReportEvidence(await seed(), new Date('2027-01-05T00:00:00.000Z'), [retroTrial]).trials
    if (reading?._tag !== 'Measured')
      throw new Error('Expected a measured retro trial.')

    expect(reading.state._tag).toBe('Ended')
    expect(reading.keep).toEqual([
      {
        _tag: 'NotMet',
        detail: expect.stringContaining('1 of 3'),
      },
    ])
    expect(reading.suggestion).toEqual({
      verdict: 'Revise',
      reason: expect.stringContaining('The agent-retro prompt needs work'),
    })
  })

  it('waits 14 days before it counts an unmerged Candidate as missed', async () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    store.syncRepositories([
      repositoryMapping({ github: kit }),
    ], '2026-11-01T00:00:00.000Z')
    store.setRepositoryWritesEnabled(kit, true)
    store.syncRoutines({
      repository: kit,
      specSha: 'abc123',
      entries: [
        {
          name: 'agent-retro',
          crons: ['0 7 * * 1'],
          timeZone: 'Australia/Melbourne',
          mode: 'propose',
          enabled: true,
        },
      ],
      at: '2026-11-01T00:00:00.000Z',
    })
    await proposal(store, 3, '2026-11-20T00:00:00.000Z')

    const [reading] = collectTrialReportEvidence(store, new Date('2026-11-25T00:00:00.000Z'), [retroTrial]).trials
    if (reading?._tag !== 'Measured' || reading.metrics?._tag !== 'RetroFollowThrough')
      throw new Error('Expected a measured retro trial.')
    expect(reading.metrics.toDate).toMatchObject({
      candidates: 1,
      issues: 1,
      judged: 0,
      mergedShare: null,
    })
    expect(reading.keep.map(rule => rule._tag)).toEqual(['NotYetMeasurable'])
  })
})
