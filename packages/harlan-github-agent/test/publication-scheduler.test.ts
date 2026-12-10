import { describe, expect, it } from 'vitest'
import { createPublicationScheduler } from '../src/publication-scheduler.ts'
import { err, ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

function stagedStore() {
  const store = openJournalStore(':memory:')
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  store.recordObservation({
    externalId: 'conflicting',
    observedAt: '2026-08-13T01:00:00.000Z',
    source: 'poll',
    subject: pullRequestItem(),
  })
  const task = store.claimNextConflictTask('worker-1', '2026-08-13T01:01:00.000Z', 10 * 60_000)
  if (task === null)
    throw new Error('Expected a conflict task.')
  const staged = store.stagePublication({
    taskId: task.id,
    workerId: 'worker-1',
    fence: task.state.fence,
    at: '2026-08-13T01:02:00.000Z',
    publication: {
      _tag: 'UpdatePullRequest',
      taskKind: 'resolve_conflict',
      pullRequestNumber: task.pullRequestNumber,
      commitSha: 'commit123',
      baseSha: 'base123',
      baseRef: 'main',
      expectedHeadSha: 'abc123',
      headRef: 'fix/broken-thing',
      artifactRef: 'refs/harlan-github-agent/publications/task-1',
      patchDigest: 'patch123',
      changedFiles: 1,
    },
  })
  if (staged._tag !== 'Staged')
    throw new Error('Expected a staged publication.')
  return store
}

function stagedIssueStore() {
  const store = openJournalStore(':memory:')
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  const observed = store.recordObservation({
    externalId: 'issue',
    observedAt: '2026-08-13T01:00:00.000Z',
    source: 'poll',
    subject: issueItem({ author: 'harlan-zw' }),
  })
  if (observed._tag !== 'Inserted')
    throw new Error('Expected issue observation.')
  const task = store.claimNextIssueWorkTask('worker', '2026-08-13T01:01:03.000Z', 60_000)
  if (task === null)
    throw new Error('Expected issue work.')
  store.stagePublication({
    taskId: task.id,
    workerId: 'worker',
    fence: task.state.fence,
    at: '2026-08-13T01:01:04.000Z',
    publication: {
      _tag: 'OpenPullRequest',
      taskKind: 'issue_work',
      issueNumber: 12,
      pullRequestTitle: 'Fix #12',
      pullRequestBody: 'Closes #12.',
      diagram: null,
      commitSha: 'issue-commit',
      baseSha: 'base-sha',
      baseRef: 'main',
      expectedHeadSha: 'base-sha',
      headRef: 'fix/issue-12',
      artifactRef: 'refs/harlan-github-agent/publications/issue',
      patchDigest: 'patch',
      changedFiles: 1,
    },
  })
  return store
}

function stagedCombinedIssueStore(companionNumber = 13) {
  const store = openJournalStore(':memory:')
  store.syncRepositories([
    repositoryMapping(),
  ], '2026-08-13T00:00:00.000Z')
  for (const [index, number] of [12, companionNumber].entries()) {
    const observed = store.recordObservation({
      externalId: `issue-${number}`,
      observedAt: `2026-08-13T01:00:0${index}.000Z`,
      source: 'poll',
      subject: issueItem({ number, author: 'harlan-zw' }),
    })
    if (observed._tag !== 'Inserted')
      throw new Error(`Expected issue #${number} observation.`)
  }
  const companion = store.getDashboardSnapshot('2026-08-13T01:01:00.000Z')
    .tasks
    .find(task => task.kind === 'issue_work' && task.issueNumber === companionNumber)
  if (companion === undefined)
    throw new Error('Expected queued companion task.')
  const task = store.claimNextIssueWorkTask('worker', '2026-08-13T01:01:03.000Z', 60_000)
  if (task === null)
    throw new Error('Expected issue work.')
  const staged = store.stagePublication({
    taskId: task.id,
    workerId: 'worker',
    fence: task.state.fence,
    at: '2026-08-13T01:01:04.000Z',
    publication: {
      _tag: 'OpenPullRequest',
      taskKind: 'issue_work',
      issueNumber: 12,
      combinedIssueNumbers: [companionNumber],
      combinedIssues: [
        {
          issueNumber: companionNumber,
          taskId: companion.id,
          revisionId: companion.revisionId,
        },
      ],
      pullRequestTitle: 'Fix #12 and #13',
      pullRequestBody: `Closes #12.\nCloses #${companionNumber}.`,
      diagram: null,
      commitSha: 'issue-commit',
      baseSha: 'base-sha',
      baseRef: 'main',
      expectedHeadSha: 'base-sha',
      headRef: 'fix/issue-12',
      artifactRef: 'refs/harlan-github-agent/publications/issue',
      patchDigest: 'patch',
      changedFiles: 1,
    },
  })
  if (staged._tag !== 'Staged')
    throw new Error('Expected staged combined publication.')
  return { store, companion }
}

describe('publication scheduler', () => {
  it('blocks a prepared conflict fix when publication authority is revoked', async () => {
    const store = stagedStore()
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => {
          calls.push('finalize')
          return Promise.resolve(ok({ evidence: 'Published.' }))
        },
        getHeadSha: () => Promise.resolve(ok('abc123')),
        push: () => {
          calls.push('push')
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => {
          calls.push('authority')
          return Promise.resolve(err('Repository policy does not authorize this pull request branch.'))
        },
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['authority'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state).toEqual({
      _tag: 'Superseded',
      reason: 'Repository policy does not authorize this pull request branch.',
    })
    await scheduler.stop()
    store.close()
  })

  it('pushes a new branch before creating one pull request', async () => {
    const store = stagedIssueStore()
    let head: string | null = null
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => {
          calls.push('pull request')
          return Promise.resolve(ok({ evidence: 'Opened pull request #42.', pullRequestNumber: 42 }))
        },
        getHeadSha: () => Promise.resolve(ok(head)),
        push: (command) => {
          calls.push('push')
          head = command.commitSha
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['push', 'pull request'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks.find(task => task.kind === 'issue_work')?.state).toEqual({
      _tag: 'Completed',
      evidence: 'Opened pull request #42.',
    })
    await scheduler.stop()
    store.close()
  })

  it('recovers a push completed before its acknowledgement', async () => {
    const store = stagedStore()
    let pushes = 0
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => Promise.resolve(ok({ evidence: 'Published commit123.' })),
        getHeadSha: () => Promise.resolve(ok('commit123')),
        push: () => {
          pushes += 1
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher-1',
    })

    await scheduler.runNow()

    expect(pushes).toBe(0)
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state).toEqual({
      _tag: 'Completed',
      evidence: 'Published commit123.',
    })
    await scheduler.stop()
    store.close()
  })

  it('publishes only while the remote head matches its expected SHA', async () => {
    const store = stagedStore()
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => Promise.resolve(ok({ evidence: 'Published commit123.' })),
        getHeadSha: () => Promise.resolve(ok('different123')),
        push: () => {
          calls.push('push')
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher-1',
    })

    await scheduler.runNow()

    expect(calls).toEqual([])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state._tag).toBe('Superseded')
    await scheduler.stop()
    store.close()
  })

  it('replaces a leftover branch from an earlier attempt when it opens a pull request', async () => {
    const store = stagedIssueStore()
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => Promise.resolve(ok({ evidence: 'Opened pull request #7.', pullRequestNumber: 7 })),
        // The branch survives from an attempt that never opened a pull request.
        getHeadSha: () => Promise.resolve(ok(calls.includes('push')
          ? 'issue-commit'
          : 'orphan-commit')),
        push: () => {
          calls.push('push')
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => {
          calls.push('validate')
          return Promise.resolve(ok(undefined))
        },
      },
      workerId: 'publisher-1',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['validate', 'push'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state).toEqual({ _tag: 'Completed', evidence: 'Opened pull request #7.' })
    await scheduler.stop()
    store.close()
  })

  it('keeps an unknown push outcome pending until remote reconciliation succeeds', async () => {
    const store = stagedStore()
    let reads = 0
    let pushes = 0
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => Promise.resolve(ok({ evidence: 'Published commit123.' })),
        getHeadSha: () => {
          reads += 1
          return Promise.resolve(reads === 1
            ? ok('abc123')
            : err('network unavailable'))
        },
        push: () => {
          pushes += 1
          return Promise.resolve(err('connection closed'))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher-1',
    })

    await scheduler.runNow()
    await scheduler.runNow()

    expect(pushes).toBe(1)
    expect(store.getDashboardSnapshot('2026-08-13T02:00:00.000Z').tasks[0]?.state._tag).toBe('Publishing')
    await scheduler.stop()
    store.close()
  })

  it('blocks opening a combined pull request when a companion loses approval after push', async () => {
    const { store, companion } = stagedCombinedIssueStore()
    let head: string | null = null
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => {
          calls.push('finalize')
          return Promise.resolve(ok({ evidence: 'Opened pull request #42.', pullRequestNumber: 42 }))
        },
        getHeadSha: () => Promise.resolve(ok(head)),
        push: (command) => {
          calls.push('push')
          head = command.commitSha
          // Companion loses approval while the push is in flight.
          store.cancelTask({
            taskId: companion.id,
            at: '2026-08-13T02:00:00.000Z',
          })
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['push'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:01.000Z').tasks.find(task => task.kind === 'issue_work' && task.issueNumber === 12)?.state._tag).toBe('Superseded')
    await scheduler.stop()
    store.close()
  })

  it('blocks opening a combined pull request when a companion loses approval while recovering an earlier push', async () => {
    const { store } = stagedCombinedIssueStore()
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      beforeAuthorize: async () => {
        calls.push('beforeAuthorize')
        // Companion was edited on GitHub before the earlier push recovered.
        store.recordObservation({
          externalId: 'issue-13-edited',
          observedAt: '2026-08-13T02:00:00.000Z',
          source: 'poll',
          subject: issueItem({
            number: 13,
            author: 'harlan-zw',
            title: 'Changed companion scope',
            contentDigest: '9'.repeat(64),
            updatedAt: '2026-08-13T02:00:00.000Z',
          }),
        })
        return ok(undefined)
      },
      publisher: {
        finalize: () => {
          calls.push('finalize')
          return Promise.resolve(ok({ evidence: 'Opened pull request #42.', pullRequestNumber: 42 }))
        },
        // Branch already has the commit from an earlier interrupted attempt.
        getHeadSha: () => Promise.resolve(ok('issue-commit')),
        push: () => {
          calls.push('push')
          return Promise.resolve(ok(undefined))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['beforeAuthorize'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:01.000Z').tasks.find(task => task.kind === 'issue_work' && task.issueNumber === 12)?.state._tag).toBe('Superseded')
    await scheduler.stop()
    store.close()
  })

  it('blocks opening a combined pull request when a companion is dismissed during push error reconciliation', async () => {
    const { store } = stagedCombinedIssueStore()
    let reads = 0
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: () => {
          calls.push('finalize')
          return Promise.resolve(ok({ evidence: 'Opened pull request #42.', pullRequestNumber: 42 }))
        },
        getHeadSha: () => {
          reads += 1
          return Promise.resolve(ok(reads === 1
            ? null
            : 'issue-commit'))
        },
        push: () => {
          calls.push('push')
          store.dismissItem({
            repository: 'harlan-zw/example',
            itemNumber: 13,
            at: '2026-08-13T02:00:00.000Z',
          })
          return Promise.resolve(err('connection reset after push'))
        },
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['push'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:01.000Z').tasks.find(task => task.kind === 'issue_work' && task.issueNumber === 12)?.state._tag).toBe('Superseded')
    await scheduler.stop()
    store.close()
  })

  it('blocks pull request creation when a companion loses approval during finalize preparation', async () => {
    const { store, companion } = stagedCombinedIssueStore()
    const calls: string[] = []
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 10_000,
      now: () => new Date('2026-08-13T02:00:00.000Z'),
      onError: (error) => { throw error },
      store,
      publisher: {
        finalize: async (_command, _signal, beforeCreate) => {
          calls.push('finalize-prepare')
          // Companion loses approval while finalize is preparing (e.g. uploading diagram) right before pulls.create.
          store.cancelTask({
            taskId: companion.id,
            at: '2026-08-13T02:00:00.000Z',
          })
          const authorized = await beforeCreate?.()
          if (authorized?._tag === 'Err')
            return authorized
          calls.push('create-pr')
          return ok({ evidence: 'Opened pull request #42.', pullRequestNumber: 42 })
        },
        getHeadSha: () => Promise.resolve(ok('issue-commit')),
        push: () => Promise.resolve(ok(undefined)),
        validateAuthority: () => Promise.resolve(ok(undefined)),
      },
      workerId: 'publisher',
    })

    await scheduler.runNow()

    expect(calls).toEqual(['finalize-prepare'])
    expect(store.getDashboardSnapshot('2026-08-13T02:00:01.000Z').tasks.find(task => task.kind === 'issue_work' && task.issueNumber === 12)?.state._tag).toBe('Superseded')
    await scheduler.stop()
    store.close()
  })
})
