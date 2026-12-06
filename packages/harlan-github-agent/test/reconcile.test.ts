import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createApprovalController } from '../src/approval-controller.ts'
import { routedResult } from '../src/issue-classification.ts'
import { reconcileRepository } from '../src/reconcile.ts'
import { err, ok } from '../src/result.ts'
import { AGENT_ACTOR_LOGIN } from '../src/review-comment.ts'
import { routineReportCommand } from '../src/routine-report-controller.ts'
import { openJournalStore, revisionIdFor } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const noFinalRead = {
  getIssue: () => Promise.reject(new Error('No issue should need a final read.')),
  getPullRequest: () => Promise.reject(new Error('No pull request should need a final read.')),
}

describe('gitHub reconciliation', () => {
  it('records repeated unknown mergeability after the base moves without a poll conflict', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    let minute = 0
    let subject = pullRequestItem({ mergeState: 'clean', baseSha: 'base-a' })
    const poll = () => reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([subject])),
      },
      store,
      now: () => new Date(`2026-08-13T01:0${minute++}:00.000Z`),
    })
    try {
      expect((await poll())._tag).toBe('Ok')
      subject = { ...subject, mergeState: 'unknown' }
      expect((await poll())._tag).toBe('Ok')
      subject = { ...subject, baseSha: 'base-b' }
      expect((await poll())._tag).toBe('Ok')
      subject = { ...subject, baseSha: 'base-a' }
      expect((await poll())._tag).toBe('Ok')
      expect((await poll())._tag).toBe('Ok')
      expect(store.listIncidents()).toEqual([])
      expect(store.listOpenPullRequestNumbers(repository.github)).toEqual([subject.number])
    }
    finally {
      store.close()
    }
  })

  it('keeps a failed Review refresh visible until its own operation recovers', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const scope = { _tag: 'Repository' as const, repository: repository.github }
    const at = '2026-08-13T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.recordPollFailure(repository.github, at, 'GitHub could not list open items.')
    store.recordIncident({
      scope,
      kind: 'unknown',
      severity: 'error',
      operation: 'review_status_publication',
      message: 'GitHub could not publish the Review.',
      recovery: { _tag: 'ActionRequired' },
      at,
    })
    const github = {
      ...noFinalRead,
      listOpenItems: () => Promise.resolve(ok([])),
    }
    let refreshes = 0
    let merges = 0
    try {
      const failedRefresh = await reconcileRepository(repository, {
        github,
        store,
        now: () => new Date(at),
        refreshReviewGates: async () => {
          refreshes++
          store.recordIncident({
            scope,
            kind: 'unknown',
            severity: 'error',
            operation: 'review_gate_refresh',
            message: 'GitHub could not read the Review gates.',
            recovery: { _tag: 'ActionRequired' },
            at,
          })
          return err('GitHub could not read the Review gates.')
        },
        autoMerge: {
          reconcile: async () => { merges++ },
        },
      })
      expect(failedRefresh._tag).toBe('Ok')
      expect(refreshes).toBe(1)
      expect(merges).toBe(0)
      expect(store.listIncidents().map(incident => incident.operation).sort()).toEqual(['review_gate_refresh', 'review_status_publication'])

      const recovered = await reconcileRepository(repository, {
        github,
        store,
        now: () => new Date('2026-08-13T01:01:00.000Z'),
        refreshReviewGates: async () => {
          store.resolveIncidents(scope, '2026-08-13T01:01:00.000Z', 'review_gate_refresh')
          return ok(undefined)
        },
      })
      expect(recovered._tag).toBe('Ok')
      expect(store.listIncidents().map(incident => incident.operation)).toEqual(['review_status_publication'])
    }
    finally {
      store.close()
    }
  })

  it('refreshes settled Review gates after observations and before Auto merge', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const order: string[] = []
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            pullRequestItem({ mergeState: 'clean' }),
          ])),
        },
        store,
        now: () => new Date('2026-08-13T01:00:00.000Z'),
        refreshReviewGates: async (mapping) => {
          expect(store.listOpenPullRequestNumbers(mapping.github)).toEqual([24])
          order.push('refresh')
          return ok(undefined)
        },
        autoMerge: {
          reconcile: async () => { order.push('merge') },
        },
      })
      expect(result._tag).toBe('Ok')
      expect(order).toEqual(['refresh', 'merge'])
    }
    finally {
      store.close()
    }
  })

  it('does not Auto merge an eligible pull request when the gate refresh aborts', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    const signal = new AbortController()
    signal.abort()
    let merges = 0
    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          pullRequestItem({ autoMerge: true, mergeState: 'clean' }),
        ])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      signal: signal.signal,
      refreshReviewGates: async (_repository, refreshSignal) => refreshSignal.aborted
        ? err('Review gate refresh was aborted.')
        : ok(undefined),
      autoMerge: {
        reconcile: async () => { merges++ },
      },
    })
    expect(result._tag).toBe('Ok')
    expect(merges).toBe(0)
    store.close()
  })

  it('never asks for a triage verdict in Manual Selection without the Review label', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.setSelectionMode('manual')
    let verdicts = 0
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            pullRequestItem({ mergeState: 'clean' }),
          ])),
        },
        store,
        now: () => new Date(at),
        pullRequestTriage: {
          verdict: async () => {
            verdicts++
            throw new Error('No verdict was asked for.')
          },
          settle: async () => { throw new Error('No settle was asked for.') },
        },
      })
      expect(result._tag).toBe('Ok')
      expect(verdicts).toBe(0)
    }
    finally {
      store.close()
    }
  })

  it('never asks for a triage verdict on a draft or untrusted pull request', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    let verdicts = 0
    try {
      const draft = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            pullRequestItem({ draft: true, mergeState: 'clean' }),
            pullRequestItem({ mergeState: 'conflicting' }),
            pullRequestItem({ mergeState: 'clean', author: 'outside-contributor' }),
          ])),
        },
        store,
        now: () => new Date(at),
        pullRequestTriage: {
          verdict: async () => {
            verdicts++
            throw new Error('No verdict was asked for.')
          },
          settle: async () => { throw new Error('No settle was asked for.') },
        },
      })
      expect(draft._tag).toBe('Ok')
      expect(verdicts).toBe(0)
    }
    finally {
      store.close()
    }
  })

  it('never asks for a triage verdict on a dismissed pull request', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.recordObservation({
      externalId: 'dismissed-pull-request',
      observedAt: '2026-09-18T00:59:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ mergeState: 'clean' }),
    })
    if (store.dismissItem({ repository: repository.github, itemNumber: 24, at: '2026-09-18T00:59:30.000Z' })._tag !== 'Dismissed')
      throw new Error('Expected the pull request to be dismissed.')
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            pullRequestItem({ mergeState: 'clean' }),
          ])),
        },
        store,
        now: () => new Date(at),
        pullRequestTriage: {
          verdict: async () => {
            throw new Error('No verdict was asked for.')
          },
          settle: async () => {
            throw new Error('No settle was asked for.')
          },
        },
      })
      expect(result._tag).toBe('Ok')
    }
    finally {
      store.close()
    }
  })

  it('never classifies or settles a dismissed issue', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    const issue = issueItem()
    store.recordObservation({
      externalId: 'dismissed-issue',
      observedAt: '2026-09-18T00:59:00.000Z',
      source: 'poll',
      subject: issue,
    })
    if (store.dismissItem({ repository: repository.github, itemNumber: issue.number, at: '2026-09-18T00:59:30.000Z' })._tag !== 'Dismissed')
      throw new Error('Expected the issue to be dismissed.')
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([issue])),
        },
        store,
        now: () => new Date(at),
        issueClassification: {
          verdict: async () => {
            throw new Error('No verdict was asked for.')
          },
          settle: async () => {
            throw new Error('No settle was asked for.')
          },
        },
      })
      expect(result._tag).toBe('Ok')
    }
    finally {
      store.close()
    }
  })

  it('reads a missing dismissed issue only after it is restored', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-09-18T01:00:00.000Z'
    const issue = issueItem()
    const exactReads: number[] = []
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.recordObservation({
      externalId: 'missing-dismissed-issue',
      observedAt: at,
      source: 'poll',
      subject: issue,
    })
    store.dismissItem({ repository: repository.github, itemNumber: issue.number, at })
    const poll = () => reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([])),
        getIssue: async (_mapping, number) => {
          exactReads.push(number)
          return ok({ ...issue, state: 'closed' as const })
        },
      },
      store,
      now: () => new Date(at),
    })
    try {
      expect((await poll())._tag).toBe('Ok')
      expect(exactReads).toEqual([])

      store.restoreItem({ repository: repository.github, itemNumber: issue.number, at })
      expect((await poll())._tag).toBe('Ok')
      expect(exactReads).toEqual([issue.number])
      expect(store.listOpenIssueNumbers(repository.github)).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('labels a live Discussion route once, queues no triage, and retries the label from the stored row', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    store.syncRepositories([repository], '2026-09-18T01:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)
    const issue = issueItem({ author: 'harlan-zw' })
    let verdicts = 0
    const settled: string[] = []
    let minute = 0
    const poll = () => reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([issue])),
      },
      store,
      now: () => new Date(`2026-09-18T01:0${minute++}:00.000Z`),
      issueClassification: {
        verdict: async () => {
          verdicts++
          return {
            _tag: 'Discussion' as const,
            reading: {
              mode: 'Live' as const,
              band: 0.9,
              route: 'DISCUSSION' as const,
              confidence: 0.95,
              needsCodebaseReview: 0.1,
              skipsTriage: true,
            },
            title: 'Should sitemaps support i18n?',
            body: 'Curious what you think.',
          }
        },
        settle: async (_repository, _issue, route) => {
          settled.push(route._tag)
          return settled.length === 1
            ? err('GitHub refused the label.')
            : ok(undefined)
        },
      },
    })
    try {
      expect((await poll())._tag).toBe('Ok')
      expect((await poll())._tag).toBe('Ok')
      expect(verdicts).toBe(1)
      expect(settled).toEqual(['DISCUSSION', 'DISCUSSION'])
      expect(store.claimNextIssueTriageTask('triager-1', '2026-09-18T01:05:00.000Z', 60_000)).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('a failed routed settle records the failure without stopping the pass', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    let merges = 0
    let settles = 0
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            issueItem(),
          ])),
        },
        store,
        now: () => new Date(at),
        issueClassification: {
          verdict: async () => ({
            _tag: 'Routed' as const,
            confidence: 0.95,
            title: 'Button does nothing',
            body: 'Steps: open the app.',
            result: routedResult({
              route: 'NEEDS_INFO',
              difficulty: 2,
              impact: 3,
              hasReproduction: true,
            }),
          }),
          settle: async () => {
            settles++
            return err('GitHub refused the routed comment.')
          },
        },
        autoMerge: {
          reconcile: async () => { merges++ },
        },
      })
      expect(result._tag).toBe('Ok')
      expect(merges).toBe(1)
      // The failure is transient by design: the stored decision retries the
      // settle on the next poll, which needs the pass to have continued.
      expect(settles).toBe(1)
    }
    finally {
      store.close()
    }
  })

  it('never classifies a routine tracking issue the table knows', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    const tracking = issueItem({ number: 42 })
    const [routine] = store.syncRoutines({
      repository: repository.github,
      specSha: 'abc123',
      entries: [
        {
          name: 'sentry-checkin',
          crons: ['0 7 * * *'],
          timeZone: 'Australia/Melbourne',
          mode: 'report',
          enabled: true,
        },
      ],
      at: '2026-09-18T00:00:00.000Z',
    })
    if (routine === undefined)
      throw new Error('Expected a stored Routine.')
    const run = store.openRoutineRun({
      routineId: routine.id,
      scheduledFor: '2026-09-18T07:00:00.000Z',
      specSha: routine.specSha,
      at: '2026-09-18T07:00:00.000Z',
    })
    if (run === null)
      throw new Error('Expected a Routine run.')
    {
      const task = store.claimNextRoutineRun('scanner', '2026-09-18T07:00:00.500Z', 45 * 60_000)
      if (task === null)
        throw new Error('Expected a queued Routine run.')
      store.completeRoutineRun({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: '2026-09-18T07:00:01.000Z',
        evidence: 'No open Sentry issues.',
      })
    }
    store.stageRoutineReport({
      command: routineReportCommand({
        repository: routine.repository,
        routineId: routine.id,
        routineName: routine.name,
        run: { id: run.id, scheduledFor: run.scheduledFor },
        report: {
          _tag: 'Scanned',
          evidence: 'No open Sentry issues.',
          tally: {
            found: 0,
            fresh: 0,
            known: 0,
            outsideScope: 0,
            oversized: null,
            fingerprints: [],
          },
        },
      }),
      at: '2026-09-18T07:00:02.000Z',
    })
    const command = store.claimNextRoutineReport('reporter-1', '2026-09-18T07:00:03.000Z', 60_000)
    if (command === null)
      throw new Error('Expected a claimed Routine report.')
    store.completeRoutineReport({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-09-18T07:00:04.000Z',
      commentId: 1234,
      trackingIssueNumber: tracking.number,
    })
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([tracking])),
        },
        store,
        now: () => new Date(at),
        issueClassification: {
          verdict: async () => {
            throw new Error('No verdict was asked for.')
          },
          settle: async () => {
            throw new Error('No settle was asked for.')
          },
        },
      })
      expect(result._tag).toBe('Ok')
    }
    finally {
      store.close()
    }
  })

  it('settles nothing and asks no classification on a read-only deployment', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-09-18T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, true)
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(ok([
            pullRequestItem({ mergeState: 'clean' }),
            issueItem(),
          ])),
        },
        mutationsEnabled: false,
        store,
        now: () => new Date(at),
        pullRequestTriage: {
          verdict: async () => {
            throw new Error('No verdict was asked for.')
          },
          settle: async () => {
            throw new Error('No settle was asked for.')
          },
        },
      })
      expect(result._tag).toBe('Ok')
    }
    finally {
      store.close()
    }
  })

  it('ignores issues authored by automated accounts', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          issueItem({ author: 'github-actions[bot]' }),
        ])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 0,
        inserted: 0,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').items).toEqual([])
    store.close()
  })

  it('closes an allowed bot issue and clears its failed triage incident', async () => {
    const store = openJournalStore(':memory:')
    const botIssue = issueItem({ author: AGENT_ACTOR_LOGIN })
    const repository = repositoryMapping({
      writablePullRequestAuthors: ['harlan-zw', AGENT_ACTOR_LOGIN],
    })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'allowed-bot-issue',
      observedAt: '2026-08-13T00:01:00.000Z',
      source: 'poll',
      subject: botIssue,
    })

    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T00:01:0${attempt}.000Z`
      const task = store.claimNextIssueTriageTask(`worker-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected Issue triage attempt ${attempt}.`)
      store.failWorkerTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before triage started.',
      })
    }
    expect(store.listIncidents()).toHaveLength(1)

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        getIssue: () => Promise.resolve(ok({ ...botIssue, state: 'closed' as const })),
        listOpenItems: () => Promise.resolve(ok([botIssue])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 0,
        inserted: 0,
        duplicates: 0,
        stale: 0,
        closed: 1,
      },
    })
    expect(store.listIncidents()).toEqual([])
    store.close()
  })

  it('keeps an issue open when its exact GitHub read says it is open', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const issue = issueItem({ author: 'harlan-zw' })
    let exactReads = 0
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue-before-missing-list-result',
      observedAt: '2026-08-13T00:01:00.000Z',
      source: 'poll',
      subject: issue,
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        getIssue: () => {
          exactReads += 1
          return Promise.resolve(ok(issue))
        },
        listOpenItems: () => Promise.resolve(ok([])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 0,
        inserted: 0,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(exactReads).toBe(1)
    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').items)
      .toEqual([
        expect.objectContaining({ kind: 'issue', number: issue.number, state: 'open' }),
      ])
    store.close()
  })

  it('keeps an issue open when its exact GitHub read fails', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const issue = issueItem({ author: 'harlan-zw' })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'issue-before-read-failure',
      observedAt: '2026-08-13T00:01:00.000Z',
      source: 'poll',
      subject: issue,
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        getIssue: () => Promise.resolve(err({
          repository: repository.github,
          message: 'GitHub did not return the issue.',
          status: 503,
        })),
        listOpenItems: () => Promise.resolve(ok([])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Err',
      error: { repository: repository.github, message: 'GitHub did not return the issue.' },
    })
    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').items)
      .toEqual([
        expect.objectContaining({ kind: 'issue', number: issue.number, state: 'open' }),
      ])
    store.close()
  })

  it.each([
    { kind: 'issue', status: 404 },
    { kind: 'issue', status: 503 },
    { kind: 'pull_request', status: 403 },
    { kind: 'pull_request', status: 503 },
  ] as const)('observes fresh Items when a missing $kind returns $status', async ({ kind, status }) => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const before = '2026-08-13T00:01:00.000Z'
    const at = '2026-08-13T01:00:00.000Z'
    const unavailable = kind === 'issue'
      ? issueItem()
      : pullRequestItem({ author: 'contributor', mergeState: 'clean' })
    const closedIssue = issueItem({ number: 15 })
    const closedPullRequest = pullRequestItem({ number: 25, mergeState: 'clean' })
    const routineIssue = issueItem({ number: 41, author: AGENT_ACTOR_LOGIN, routineFiled: true })
    const pendingIssue = issueItem({ number: 42 })
    const approvedIssue = issueItem({
      number: 43,
      approvalLabels: ['review'],
    })
    const pendingPullRequest = pullRequestItem({ number: 44, mergeState: 'clean' })
    const approvedPullRequest = pullRequestItem({
      number: 45,
      mergeState: 'clean',
      approvalLabels: ['review'],
    })
    const fresh = [
      routineIssue,
      pendingIssue,
      approvedIssue,
      pendingPullRequest,
      approvedPullRequest,
    ]
    const message = `GitHub could not read ${kind} ${unavailable.number}.`
    const failure = err({ repository: repository.github, message, status })
    const consumed: number[] = []
    store.syncRepositories([repository], before)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.setSelectionMode('manual')
    store.recordPollSuccess(repository.github, before)
    for (const subject of [unavailable, closedIssue, closedPullRequest]) {
      store.recordPollObservation({ observedAt: before, subject })
    }
    const originalTasks = store.listTasks().filter(task => task.revisionId === revisionIdFor(unavailable))
    const approvals = createApprovalController({
      store,
      now: () => new Date(at),
      github: {
        clearAgentLabels: () => Promise.reject(new Error('No labels should need clearing.')),
        consumeApprovalLabel: (_repository, _kind, number) => {
          consumed.push(number)
          return Promise.resolve(ok(undefined))
        },
        ensureApprovalLabel: () => Promise.resolve(ok(undefined)),
        upsertReviewStatus: () => Promise.reject(new Error('No Approval prompt should be posted in Manual Selection.')),
      },
    })

    try {
      const result = await reconcileRepository(repository, {
        approvals,
        github: {
          listOpenItems: () => Promise.resolve(ok(fresh)),
          getIssue: (_repository, number) => Promise.resolve(kind === 'issue' && number === unavailable.number
            ? failure
            : ok({ ...closedIssue, state: 'closed' as const })),
          getPullRequest: (_repository, number) => Promise.resolve(kind === 'pull_request' && number === unavailable.number
            ? failure
            : ok({ ...closedPullRequest, state: 'closed' as const })),
        },
        store,
        now: () => new Date(at),
      })

      expect(result).toEqual(err({ repository: repository.github, message }))
      const snapshot = store.getDashboardSnapshot(at)
      expect(snapshot.items).toEqual(expect.arrayContaining(fresh.map(subject => expect.objectContaining({
        kind: subject.kind,
        number: subject.number,
        state: 'open',
      }))))
      expect(snapshot.items.find(item => item.kind === kind && item.number === unavailable.number))
        .toEqual(expect.objectContaining({
          state: 'open',
          revisionId: revisionIdFor(unavailable),
        }))
      expect(store.listTasks().filter(task => task.revisionId === revisionIdFor(unavailable))).toEqual(originalTasks)
      if (unavailable.kind === 'issue')
        expect(store.isIssueApprovalPending(repository.github, unavailable.number, revisionIdFor(unavailable))).toBe(true)
      else
        expect(store.hasPullRequestApproval(repository.github, unavailable.number, revisionIdFor(unavailable), 'review')).toBe(false)
      expect(store.getOpenIssueStatus(repository.github, closedIssue.number)).toBeNull()
      expect(store.getPullRequestWatchState(repository.github, closedPullRequest.number)?._tag).toBe('Closed')
      expect(store.isIssueApprovalPending(repository.github, pendingIssue.number, revisionIdFor(pendingIssue))).toBe(true)
      expect(store.isIssueApprovalPending(repository.github, approvedIssue.number, revisionIdFor(approvedIssue))).toBe(false)
      expect(store.hasPullRequestApproval(repository.github, pendingPullRequest.number, revisionIdFor(pendingPullRequest), 'review')).toBe(false)
      expect(store.hasPullRequestApproval(repository.github, approvedPullRequest.number, revisionIdFor(approvedPullRequest), 'review')).toBe(true)
      expect(consumed).toEqual([approvedIssue.number])
      expect(snapshot.repositories[0]).toEqual(expect.objectContaining({ lastError: message, lastSuccessAt: before, lastAttemptAt: at }))
      expect(store.listIncidents()).toEqual([
        expect.objectContaining({ operation: 'poll', message }),
      ])
      const review = store.claimNextAdversarialReviewTask('review', at, 10_000)
      expect(review?.pullRequestNumber).toBe(approvedPullRequest.number)
      const triage = [1, 2].map(index => store.claimNextIssueTriageTask(`triage-${index}`, at, 10_000)?.issueNumber)
      expect(triage.sort()).toEqual([routineIssue.number, approvedIssue.number])
      expect(store.claimNextIssueTriageTask('triage-3', at, 10_000)).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it.each([
    { repositoryWrites: false, mutationsEnabled: true },
    { repositoryWrites: true, mutationsEnabled: false },
  ])('observes a partial poll with write authority $repositoryWrites/$mutationsEnabled', async ({ repositoryWrites, mutationsEnabled }) => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const at = '2026-08-13T01:00:00.000Z'
    const unavailable = issueItem()
    const fresh = issueItem({
      number: 41,
      approvalLabels: ['review'],
    })
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, repositoryWrites)
    store.recordPollObservation({ observedAt: at, subject: unavailable })
    const approvals = createApprovalController({
      store,
      now: () => new Date(at),
      github: {
        clearAgentLabels: () => Promise.reject(new Error('Writes are disabled.')),
        consumeApprovalLabel: () => Promise.reject(new Error('Writes are disabled.')),
        ensureApprovalLabel: () => Promise.reject(new Error('Writes are disabled.')),
        upsertReviewStatus: () => Promise.reject(new Error('Writes are disabled.')),
      },
    })
    try {
      const result = await reconcileRepository(repository, {
        approvals,
        mutationsEnabled,
        github: {
          ...noFinalRead,
          getIssue: () => Promise.resolve(err({ repository: repository.github, message: 'Issue unavailable.', status: 404 })),
          listOpenItems: () => Promise.resolve(ok([fresh])),
        },
        store,
        now: () => new Date(at),
      })
      expect(result).toEqual(err({ repository: repository.github, message: 'Issue unavailable.' }))
      expect(store.getOpenIssueStatus(repository.github, fresh.number)?.revisionId).toBe(revisionIdFor(fresh))
      expect(store.isIssueApprovalPending(repository.github, fresh.number, revisionIdFor(fresh))).toBe(true)
      expect(store.getOpenIssueStatus(repository.github, unavailable.number)?.revisionId).toBe(revisionIdFor(unavailable))
      expect(store.getDashboardSnapshot(at).repositories[0]?.lastSuccessAt).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('keeps observations and Tasks unchanged when the open Item list fails', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const at = '2026-08-13T01:00:00.000Z'
    store.syncRepositories([repository], at)
    store.recordPollObservation({
      observedAt: at,
      subject: issueItem(),
    })
    store.recordPollObservation({
      observedAt: at,
      subject: pullRequestItem(),
    })
    const before = store.getDashboardSnapshot(at)
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          listOpenItems: () => Promise.resolve(err({ repository: repository.github, message: 'Open Item list unavailable.', status: 503 })),
        },
        store,
        now: () => new Date('2026-08-13T01:01:00.000Z'),
      })
      expect(result).toEqual(err({ repository: repository.github, message: 'Open Item list unavailable.' }))
      const after = store.getDashboardSnapshot(at)
      expect(after.items).toEqual(before.items)
      expect(after.tasks).toEqual(before.tasks)
      expect(after.repositories[0]?.lastSuccessAt).toBeNull()
    }
    finally {
      store.close()
    }
  })

  it('stops before partial observations when shutdown aborts an exact read', async () => {
    const store = openJournalStore(':memory:', true)
    const repository = repositoryMapping()
    const controller = new AbortController()
    const at = '2026-08-13T01:00:00.000Z'
    const unavailable = pullRequestItem()
    store.syncRepositories([repository], at)
    store.recordPollObservation({ observedAt: at, subject: unavailable })
    const before = store.getDashboardSnapshot(at)
    try {
      const result = await reconcileRepository(repository, {
        github: {
          ...noFinalRead,
          getPullRequest: () => {
            controller.abort()
            return Promise.resolve(err({ repository: repository.github, message: 'This operation was aborted.' }))
          },
          listOpenItems: () => Promise.resolve(ok([
            issueItem({ author: 'harlan-zw' }),
          ])),
        },
        store,
        now: () => new Date(at),
        signal: controller.signal,
      })
      expect(result).toEqual(err({ repository: repository.github, message: 'This operation was aborted.' }))
      const after = store.getDashboardSnapshot(at)
      expect(after.items).toEqual(before.items)
      expect(after.tasks).toEqual(before.tasks)
      expect(after.repositories[0]?.lastError).toBeNull()
      expect(store.listIncidents()).toEqual([])
    }
    finally {
      store.close()
    }
  })

  it('keeps a Routine candidate issue eligible for Issue triage', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          issueItem({
            number: 41,
            author: AGENT_ACTOR_LOGIN,
            routineFiled: true,
            url: 'https://github.com/harlan-zw/example/issues/41',
          }),
        ])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 1,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(store.claimNextIssueTriageTask('triage', '2026-08-13T01:00:01.000Z', 10_000)).not.toBeNull()
    store.close()
  })

  it('keeps an orphaned Routine tracking issue out of Issue triage', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const trackingIssue = issueItem({
      number: 42,
      author: AGENT_ACTOR_LOGIN,
      title: 'sentry-checkin: run log for harlan-zw/example',
      routineFiled: true,
    })
    store.recordObservation({
      externalId: 'orphaned-routine-tracking-issue',
      observedAt: '2026-08-13T00:01:00.000Z',
      source: 'poll',
      subject: trackingIssue,
    })
    for (const attempt of [1, 2, 3]) {
      const at = `2026-08-13T00:01:0${attempt}.000Z`
      const task = store.claimNextIssueTriageTask(`triage-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected Issue triage attempt ${attempt}.`)
      store.failWorkerTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before triage started.',
      })
    }
    expect(store.listIncidents()).toHaveLength(1)

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          { ...trackingIssue, routineTracking: true },
        ])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 1,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(store.claimNextIssueTriageTask('triage', '2026-08-13T01:00:01.000Z', 10_000)).toBeNull()
    expect(store.listIncidents()).toEqual([])
    store.close()
  })

  it('counts only the controller pull requests open in enabled repositories', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    expect(store.countOpenPullRequests()).toBe(0)

    const github = {
      ...noFinalRead,
      listOpenItems: () => Promise.resolve(ok([
        pullRequestItem({ number: 24, controllerOwned: true }),
        pullRequestItem({ number: 25, controllerOwned: true }),
        // Somebody else's pull request. The controller cannot close it, so
        // counting it would throttle automated work behind work it never owned.
        pullRequestItem({ number: 26, controllerOwned: false }),
        issueItem({ number: 12, author: 'harlan-zw' }),
      ])),
    }
    await reconcileRepository(repository, {
      github,
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })
    expect(store.countOpenPullRequests()).toBe(2)

    // A pull request that disappears from the open list closes, so it stops counting.
    await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        getIssue: () => Promise.resolve(ok(issueItem({ number: 12, author: 'harlan-zw' }))),
        getPullRequest: () => Promise.resolve(ok({
          ...pullRequestItem({ number: 25, controllerOwned: true }),
          state: 'closed' as const,
          mergedAt: null,
        })),
        listOpenItems: () => Promise.resolve(ok([
          pullRequestItem({ number: 24, controllerOwned: true }),
          pullRequestItem({ number: 26, controllerOwned: false }),
        ])),
      },
      store,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
    })
    expect(store.countOpenPullRequests()).toBe(1)

    store.syncRepositories([
      { ...repository, enabled: false },
    ], '2026-08-13T03:00:00.000Z')
    expect(store.countOpenPullRequests()).toBe(0)
    store.close()
  })

  it('reads a missing pull request before recording its final GitHub state', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'pull-request-before-merge',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the open pull request.')
    const review = store.claimNextAdversarialReviewTask('review-agent', '2026-08-13T01:01:00.000Z', 600_000)
    if (review === null)
      throw new Error('Expected the Review Task.')
    const staged = store.stageReviewStatus({
      taskKind: 'adversarial_review',
      phase: 'terminal',
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      revisionId: review.revisionId,
      expectedHeadSha: pullRequest.headSha,
      body: '### 🤖 PENDING',
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimReviewStatus(staged.commandId, 'status-agent', '2026-08-13T01:02:01.000Z', 60_000)
    if (command === null)
      throw new Error('Expected the review status command.')
    store.completeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-13T01:02:02.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
    })
    store.completeWorkerTask({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-13T01:02:03.000Z',
      evidence: 'Review completed with a PENDING CI gate.',
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([])),
        getPullRequest: () => Promise.resolve(ok({
          ...pullRequest,
          state: 'closed',
          mergedAt: '2026-08-13T01:03:00.000Z',
          updatedAt: '2026-08-13T01:03:00.000Z',
        })),
      },
      store,
      now: () => new Date('2026-08-13T01:04:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 0,
        inserted: 0,
        duplicates: 0,
        stale: 0,
        closed: 1,
      },
    })
    expect(store.listStoppedReviews()).toEqual([
      expect.objectContaining({
        disposition: { _tag: 'Merged' },
        pullRequestNumber: 24,
      }),
    ])
    store.close()
  })

  it('keeps a pull request open when its exact final read fails', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'pull-request-before-read-failure',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequestItem({ controllerOwned: true }),
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([])),
        getPullRequest: () => Promise.resolve(err({
          repository: repository.github,
          message: 'GitHub did not return the pull request.',
          status: 503,
        })),
      },
      store,
      now: () => new Date('2026-08-13T01:04:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Err',
      error: { repository: repository.github, message: 'GitHub did not return the pull request.' },
    })
    expect(store.countOpenPullRequests()).toBe(1)
    expect(store.getDashboardSnapshot('2026-08-13T01:04:00.000Z').repositories[0]?.lastError)
      .toBe('GitHub did not return the pull request.')
    store.close()
  })

  it.each([false, true])('rechecks a legacy CLOSED status before trusting its final state, read fails: %s', async (readFails) => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const pullRequest = pullRequestItem({ mergeState: 'clean' })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const observed = store.recordObservation({
      externalId: 'legacy-closure-open',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })
    if (observed._tag !== 'Inserted')
      throw new Error('Expected the open pull request.')
    const review = store.claimNextAdversarialReviewTask('review-agent', '2026-08-13T01:01:00.000Z', 600_000)
    if (review === null)
      throw new Error('Expected the Review Task.')
    const staged = store.stageReviewStatus({
      taskKind: 'adversarial_review',
      phase: 'review',
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-13T01:02:00.000Z',
      revisionId: review.revisionId,
      expectedHeadSha: pullRequest.headSha,
      body: '### 🤖 REVIEWING',
    })
    if (staged._tag === 'Rejected')
      throw new Error(staged.reason)
    const command = store.claimReviewStatus(staged.commandId, 'status-agent', '2026-08-13T01:02:01.000Z', 60_000)
    if (command === null)
      throw new Error('Expected the Review status command.')
    store.completeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: '2026-08-13T01:02:02.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
    })
    store.completeWorkerTask({
      taskId: review.id,
      workerId: review.state.workerId,
      fence: review.state.fence,
      at: '2026-08-13T01:02:03.000Z',
      evidence: 'Review stopped before a final outcome.',
    })
    store.closeMissingItems(repository.github, [], '2026-08-13T01:03:00.000Z')
    expect(store.recordStoppedReviewStatus({
      taskId: review.id,
      taskKind: 'adversarial_review',
      revisionId: observed.revisionId,
      expectedHeadSha: pullRequest.headSha,
      body: '<!-- workflow-state: {"_tag":"PullRequestClosed","headSha":"abc123"} -->\n### 🤖 CLOSED',
      at: '2026-08-13T01:03:01.000Z',
      commentId: 42,
      url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42',
    })).toBe(true)
    expect(store.listStoppedReviews()).toEqual([])
    let exactReads = 0

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          issueItem({ number: 41, author: 'harlan-zw' }),
        ])),
        getPullRequest: () => {
          exactReads += 1
          if (readFails)
            return Promise.resolve(err({ repository: repository.github, message: 'Pull request unavailable.', status: 404 }))
          return Promise.resolve(ok({
            ...pullRequest,
            state: 'closed',
            mergedAt: '2026-08-13T01:02:30.000Z',
            updatedAt: '2026-08-13T01:02:30.000Z',
          }))
        },
      },
      store,
      now: () => new Date('2026-08-13T01:05:00.000Z'),
    })

    expect(exactReads).toBe(1)
    expect(result._tag).toBe(readFails ? 'Err' : 'Ok')
    expect(store.getOpenIssueStatus(repository.github, 41)).not.toBeNull()
    if (readFails) {
      expect(store.getPullRequestWatchState(repository.github, pullRequest.number)?._tag).toBe('PendingClosure')
      expect(store.listUnverifiedClosedPullRequestNumbers(repository.github)).toEqual([pullRequest.number])
      expect(store.listStoppedReviews()).toEqual([])
    }
    else {
      expect(store.getPullRequestWatchState(repository.github, pullRequest.number)?._tag).toBe('Merged')
      expect(store.listStoppedReviews()).toEqual([
        expect.objectContaining({
          disposition: { _tag: 'Merged' },
        }),
      ])
    }
    store.close()
  })

  it('keeps a newer open head when a delayed exact closure returns', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const pullRequest = pullRequestItem({ updatedAt: '2026-08-13T01:00:00.000Z' })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: 'open-before-delayed-closure',
      observedAt: '2026-08-13T01:00:00.000Z',
      source: 'poll',
      subject: pullRequest,
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([])),
        getPullRequest: () => {
          store.recordObservation({
            externalId: 'new-head-before-delayed-closure',
            observedAt: '2026-08-13T04:00:00.000Z',
            source: 'webhook',
            subject: {
              ...pullRequest,
              headSha: 'new-head',
              updatedAt: '2026-08-13T04:00:00.000Z',
            },
          })
          return Promise.resolve(ok({
            ...pullRequest,
            state: 'closed',
            updatedAt: '2026-08-13T01:30:00.000Z',
          }))
        },
      },
      store,
      now: () => new Date('2026-08-13T05:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 0,
        inserted: 0,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(store.listOpenPullRequestNumbers(repository.github)).toEqual([pullRequest.number])
    store.close()
  })

  it('records a pull request from an explicitly allowed GitHub App', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping({
      writablePullRequestAuthors: ['harlan-zw', 'harlan-github-agent[bot]'],
    })
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([
          pullRequestItem({ author: 'harlan-github-agent[bot]' }),
        ])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 1,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    store.close()
  })

  it('records subjects idempotently and updates poll health', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const github = {
      ...noFinalRead,
      listOpenItems: () => Promise.resolve(ok([
        issueItem({ author: 'harlan-zw' }),
      ])),
    }
    const now = () => new Date('2026-08-13T01:00:00.000Z')

    const first = await reconcileRepository(repository, { github, store, now })
    const second = await reconcileRepository(repository, { github, store, now })

    expect(first).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 1,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    expect(second).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 0,
        duplicates: 1,
        stale: 0,
        closed: 0,
      },
    })
    expect(store.getDashboardSnapshot(now().toISOString()).repositories[0]?.lastError).toBeNull()
    store.close()
  })

  it('reconciles Approval labels for issues', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const issue = issueItem({
      approvalLabels: ['review'],
    })
    const approved: Array<{ kind: string, revisionId: string }> = []
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.setRepositoryWritesEnabled(repository.github, true)

    const result = await reconcileRepository(repository, {
      approvals: {
        reconcile: (_mapping, subject, revisionId) => {
          approved.push({ kind: subject.kind, revisionId })
          return Promise.resolve(ok(undefined))
        },
      },
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([issue])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result._tag).toBe('Ok')
    expect(approved).toEqual([
      {
        kind: 'issue',
        revisionId: expect.stringMatching(/^[a-f\d]{64}$/),
      },
    ])
    store.close()
  })

  it('observes a repository without running mutation controllers while writes are disabled', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const issue = issueItem({
      approvalLabels: ['review'],
    })
    let mutationCalls = 0
    store.syncRepositories([repository], '2026-09-02T00:00:00.000Z')

    const result = await reconcileRepository(repository, {
      approvals: {
        reconcile: () => {
          mutationCalls += 1
          return Promise.resolve(ok(undefined))
        },
      },
      autoMerge: {
        reconcile: () => {
          mutationCalls += 1
          return Promise.resolve()
        },
      },
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([issue])),
      },
      store,
      now: () => new Date('2026-09-02T00:01:00.000Z'),
    })

    expect(result._tag).toBe('Ok')
    expect(mutationCalls).toBe(0)
    expect(store.getDashboardSnapshot('2026-09-02T00:01:00.000Z').items).toHaveLength(1)
    store.close()
  })

  it('surfaces GitHub failures in repository health', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const github = {
      ...noFinalRead,
      listOpenItems: () => Promise.resolve(err({ repository: repository.github, message: 'Rate limited' })),
    }
    const now = () => new Date('2026-08-13T01:00:00.000Z')

    const result = await reconcileRepository(repository, { github, store, now })

    expect(result).toEqual({
      _tag: 'Err',
      error: { repository: repository.github, message: 'Rate limited' },
    })
    expect(store.getDashboardSnapshot(now().toISOString()).repositories[0]?.lastError).toBe('Rate limited')
    store.close()
  })

  it('does not report shutdown cancellation as repository failure', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const controller = new AbortController()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    controller.abort()

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(err({ repository: repository.github, message: 'This operation was aborted' })),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      signal: controller.signal,
    })

    expect(result).toEqual({
      _tag: 'Err',
      error: { repository: repository.github, message: 'This operation was aborted' },
    })
    expect(store.getDashboardSnapshot('2026-08-13T01:00:00.000Z').repositories[0]?.lastError).toBeNull()
    expect(store.listIncidents()).toEqual([])
    store.close()
  })

  it('does not reuse legacy observation identities after revision schema changes', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    const incoming = issueItem({ author: 'harlan-zw' })
    const legacyExternalId = createHash('sha256')
      .update(`${repository.github}:${incoming.kind}:${incoming.number}:${JSON.stringify(incoming)}`)
      .digest('hex')
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    store.recordObservation({
      externalId: legacyExternalId,
      observedAt: '2026-08-13T00:30:00.000Z',
      source: 'poll',
      subject: issueItem({ title: 'Legacy snapshot' }),
    })

    const result = await reconcileRepository(repository, {
      github: {
        ...noFinalRead,
        listOpenItems: () => Promise.resolve(ok([incoming])),
      },
      store,
      now: () => new Date('2026-08-13T01:00:00.000Z'),
    })

    expect(result).toEqual({
      _tag: 'Ok',
      value: {
        repository: repository.github,
        subjects: 1,
        inserted: 1,
        duplicates: 0,
        stale: 0,
        closed: 0,
      },
    })
    store.close()
  })
})
