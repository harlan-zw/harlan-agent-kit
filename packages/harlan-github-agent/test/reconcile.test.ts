import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AGENT_ACTOR_LOGIN } from '../src/github-comment-format.ts'
import { reconcileRepository } from '../src/reconcile.ts'
import { err, ok } from '../src/result.ts'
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

  it('closes an allowed bot issue and clears its failed work incident', async () => {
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
      const task = store.claimNextIssueWorkTask(`worker-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected Issue work attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before work started.',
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
    { kind: 'pull_request', status: 404 },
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
    const pendingPullRequest = pullRequestItem({ number: 44, mergeState: 'clean' })
    const fresh = [
      routineIssue,
      pendingIssue,
      pendingPullRequest,
    ]
    const message = `GitHub could not read ${kind} ${unavailable.number}.`
    const failure = err({ repository: repository.github, message, status })
    store.syncRepositories([repository], before)
    store.setRepositoryWritesEnabled(repository.github, true)
    store.setSelectionMode('manual')
    store.recordPollSuccess(repository.github, before)
    for (const subject of [unavailable, closedIssue, closedPullRequest]) {
      store.recordPollObservation({ observedAt: before, subject })
    }
    const originalTasks = store.listTasks().filter(task => task.revisionId === revisionIdFor(unavailable))

    try {
      const result = await reconcileRepository(repository, {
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
      expect(store.hasPullRequestApproval(repository.github, pendingPullRequest.number, revisionIdFor(pendingPullRequest), 'review')).toBe(false)
      expect(snapshot.repositories[0]).toEqual(expect.objectContaining({ lastError: message, lastSuccessAt: before, lastAttemptAt: at }))
      expect(store.listIncidents()).toEqual([
        expect.objectContaining({ operation: 'poll', message }),
      ])
      expect(store.claimNextIssueWorkTask('work-1', at, 10_000)?.issueNumber).toBe(routineIssue.number)
      expect(store.claimNextIssueWorkTask('work-2', at, 10_000)).toBeNull()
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
    const repository = repositoryMapping({ issueWork: true })
    const at = '2026-08-13T01:00:00.000Z'
    const unavailable = issueItem()
    const fresh = issueItem({
      number: 41,
      approvalLabels: ['review'],
    })
    store.syncRepositories([repository], at)
    store.setRepositoryWritesEnabled(repository.github, repositoryWrites)
    store.recordPollObservation({ observedAt: at, subject: unavailable })
    try {
      const result = await reconcileRepository(repository, {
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
    expect(store.claimNextIssueWorkTask('work', '2026-08-13T01:00:01.000Z', 10_000)).not.toBeNull()
    store.close()
  })

  it('keeps an orphaned Routine tracking issue out of Issue work', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping()
    store.syncRepositories([repository], '2026-08-13T00:00:00.000Z')
    const trackingIssue = issueItem({
      number: 42,
      author: AGENT_ACTOR_LOGIN,
      title: 'seo-review: run log for harlan-zw/example',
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
      const task = store.claimNextIssueWorkTask(`work-${attempt}`, at, 10_000)
      if (task === null)
        throw new Error(`Expected Issue work attempt ${attempt}.`)
      store.failTask({
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at,
        reason: 'The issue changed before work started.',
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
    expect(store.claimNextIssueWorkTask('work', '2026-08-13T01:00:01.000Z', 10_000)).toBeNull()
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
    expect(store.getPullRequestWatchState(repository.github, pullRequest.number)?._tag).toBe('Merged')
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

  it('observes a repository without running mutation controllers while writes are disabled', async () => {
    const store = openJournalStore(':memory:')
    const repository = repositoryMapping({ issueWork: true })
    const issue = issueItem({
      approvalLabels: ['review'],
    })
    let mutationCalls = 0
    store.syncRepositories([repository], '2026-09-02T00:00:00.000Z')

    const result = await reconcileRepository(repository, {
      recoverRunnerIncidents: async () => {
        mutationCalls += 1
        return ok(0)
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
