import type { GitHubPullRequestItem, ReviewGates } from '../src/types.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { terminalComment } from '../src/item-agent.ts'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

type Store = ReturnType<typeof openJournalStore>

const stores: Store[] = []
const directories: string[] = []
afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
})

const ALL = {
  kinds: [
    'HumanCommit',
    'ClosedUnmerged',
    'MergedUntouched',
    'LoggedFindingPickedUp',
  ] as const,
  limitPerKind: 10,
  origin: 'Any',
} as const
const passed: ReviewGates = {
  merge: { _tag: 'Passed', evidence: [] },
  review: { _tag: 'Passed', evidence: [] },
  ci: { _tag: 'Passed', evidence: [] },
}
const blocked: ReviewGates = {
  ...passed,
  review: { _tag: 'Failed', reason: 'An Open Review finding.', evidence: [] },
}

function at(minute: number): string {
  return new Date(Date.parse('2026-08-13T01:00:00.000Z') + minute * 60_000).toISOString()
}

function setup(path = ':memory:'): Store {
  const store = openJournalStore(path)
  stores.push(store)
  store.syncRepositories([
    repositoryMapping(),
  ], at(0))
  return store
}

function observe(store: Store, minute: number, overrides: Partial<GitHubPullRequestItem>): { revisionId: string, subject: GitHubPullRequestItem } {
  const subject = pullRequestItem({
    mergeState: 'clean',
    updatedAt: at(minute),
    ...overrides,
  })
  const write = store.recordPollObservation({
    observedAt: at(minute),
    subject,
  })
  if (write._tag !== 'Inserted' && write._tag !== 'Duplicate')
    throw new Error(`Expected a recorded pull request: ${JSON.stringify(write)}`)
  return { revisionId: write.revisionId, subject }
}

function review(store: Store, id: string, minute: number, observed: { revisionId: string, subject: GitHubPullRequestItem }, gates = passed): void {
  const recorded = store.recordReviewRun({
    id,
    repository: observed.subject.repository,
    pullRequestNumber: observed.subject.number,
    revisionId: observed.revisionId,
    headSha: observed.subject.headSha,
    provider: 'codex',
    sessionId: `session-${id}`,
    model: 'gpt-6.1-sol',
    agentVersion: '1',
    skillDigest: 'f'.repeat(64),
    startedAt: at(minute),
    completedAt: at(minute),
    gates,
    findings: [],
  })
  if (recorded._tag !== 'Inserted')
    throw new Error(`Expected a recorded Review run: ${JSON.stringify(recorded)}`)
}

function close(store: Store, minute: number, overrides: Partial<GitHubPullRequestItem>): boolean {
  const observed = observe(store, minute, { state: 'closed', ...overrides })
  return store.recordVerifiedPullRequestClosure({
    repository: observed.subject.repository,
    pullRequestNumber: observed.subject.number,
    revisionId: observed.revisionId,
    headSha: observed.subject.headSha,
    baseSha: observed.subject.baseSha,
    disposition: observed.subject.mergedAt === null
      ? { _tag: 'Closed' }
      : { _tag: 'Merged' },
    at: at(minute),
  })
}

describe('human commit after READY', () => {
  it('records one signal for each READY Review run a later head replaced', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }))

    observe(store, 3, { headSha: 'head-b' })
    observe(store, 4, { headSha: 'head-c' })

    expect(store.listImplicitSignals(ALL)).toEqual([
      expect.objectContaining({
        _tag: 'HumanCommit',
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        headSha: 'head-b',
        occurredAt: at(3),
        openedBy: null,
        reviewRun: {
          id: 'review-a',
          headSha: 'head-a',
          outcome: expect.objectContaining({ _tag: 'Ready' }),
        },
      }),
    ])
  })

  it('reads READY from the gate projection, which CI can settle after the Review run', () => {
    const directory = mkdtempSync(join(tmpdir(), 'implicit-signals-'))
    directories.push(directory)
    const path = join(directory, 'state.sqlite')
    const store = setup(path)
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }), {
      ...passed,
      ci: { _tag: 'Pending', reason: 'CI is running.', evidence: [] },
    })
    const database = new DatabaseSync(path)
    database.prepare('UPDATE review_gate_projections SET gates = ?, outcome_tag = \'Ready\' WHERE review_run_id = ?').run(JSON.stringify(passed), 'review-a')
    database.close()

    observe(store, 3, { headSha: 'head-b' })

    expect(store.listImplicitSignals(ALL)).toEqual([
      expect.objectContaining({
        _tag: 'HumanCommit',
        reviewRun: expect.objectContaining({
          id: 'review-a',
          outcome: expect.objectContaining({ _tag: 'Ready' }),
        }),
      }),
    ])
  })

  it('records nothing when the latest Review run was not READY', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }), blocked)

    observe(store, 3, { headSha: 'head-b' })

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })

  it('records nothing when the service published the new head', () => {
    const store = setup()
    const conflicting = observe(store, 1, { headSha: 'head-a', mergeState: 'conflicting' })
    review(store, 'review-a', 2, conflicting)
    const task = store.claimNextConflictTask('repair-agent', at(3), 10 * 60_000)
    if (task === null)
      throw new Error('Expected conflict resolution work.')
    const staged = store.stagePublication({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: at(4),
      publication: {
        _tag: 'UpdatePullRequest',
        taskKind: 'resolve_conflict',
        pullRequestNumber: task.pullRequestNumber,
        commitSha: 'service-head',
        baseSha: task.pullRequest.baseSha,
        baseRef: task.pullRequest.baseRef ?? 'main',
        expectedHeadSha: 'head-a',
        headRef: task.pullRequest.headRef,
        artifactRef: 'refs/harlan-github-agent/publications/signal-conflict',
        patchDigest: 'signal-patch',
        changedFiles: 1,
      },
    })
    if (staged._tag !== 'Staged')
      throw new Error(`Expected a staged Publication: ${JSON.stringify(staged)}`)

    observe(store, 5, { headSha: 'service-head' })

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })
})

describe('closed without merge', () => {
  it('records a verified close on a reviewed pull request', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }), blocked)

    expect(close(store, 3, { headSha: 'head-a' })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([
      expect.objectContaining({
        _tag: 'ClosedUnmerged',
        headSha: 'head-a',
        occurredAt: at(3),
        reviewRun: expect.objectContaining({
          id: 'review-a',
          outcome: { _tag: 'Blocked' },
        }),
      }),
    ])
  })

  it('records nothing for a closure the service only inferred from the open list', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }))

    store.closeMissingItems('harlan-zw/example', [], at(3))

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })

  it('records nothing on a contributor pull request, even after READY', () => {
    const store = setup()
    const opened = observe(store, 1, { headSha: 'head-a', author: 'contributor' })
    expect(store.approvePullRequest({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      revisionId: opened.revisionId,
      kind: 'review',
      at: at(1),
    })._tag).toBe('Approved')
    review(store, 'review-a', 2, opened)
    observe(store, 3, { headSha: 'head-b', author: 'contributor' })

    expect(close(store, 4, { headSha: 'head-b', author: 'contributor' })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })

  it('records nothing on a pull request the service neither opened nor reviewed', () => {
    const store = setup()
    observe(store, 1, { headSha: 'head-a' })

    expect(close(store, 2, { headSha: 'head-a' })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })
})

describe('merged untouched', () => {
  it('records a merge of the service head that opened the pull request, once', () => {
    const store = setup()
    store.setRepositoryWritesEnabled('harlan-zw/example', true)
    store.recordPollObservation({
      observedAt: at(1),
      subject: issueItem({ author: 'harlan-zw' }),
    })
    const triage = store.claimNextIssueTriageTask('triage', at(2), 600_000)
    if (triage === null)
      throw new Error('Expected Issue triage.')
    store.completeWorkerTask({
      taskId: triage.id,
      workerId: 'triage',
      fence: triage.state.fence,
      at: at(3),
      evidence: JSON.stringify({ _tag: 'READY_TO_IMPLEMENT' }),
    })
    const task = store.claimNextIssueWorkTask('implementer', at(4), 600_000)
    if (task === null)
      throw new Error('Expected Issue work.')
    const staged = store.stagePublication({
      taskId: task.id,
      workerId: 'implementer',
      fence: task.state.fence,
      at: at(5),
      publication: {
        _tag: 'OpenPullRequest',
        taskKind: 'issue_work',
        issueNumber: 12,
        pullRequestTitle: 'fix: repair the issue',
        pullRequestBody: 'Closes #12.',
        diagram: null,
        commitSha: 'service-head',
        baseSha: 'base123',
        baseRef: 'main',
        expectedHeadSha: 'base123',
        headRef: 'fix/issue-12',
        artifactRef: 'refs/artifact',
        patchDigest: 'digest',
        changedFiles: 1,
      },
    })
    expect(staged._tag).toBe('Staged')
    const command = store.claimNextPublication('publisher', at(6), 600_000)
    if (command === null)
      throw new Error('Expected the Publication command.')
    expect(store.completePublication({
      commandId: command.id,
      workerId: 'publisher',
      fence: command.fence,
      at: at(7),
      evidence: 'Opened pull request #24.',
      pullRequestNumber: 24,
    })).toBe(true)
    observe(store, 8, {
      headSha: 'service-head',
      headRef: 'fix/issue-12',
      author: 'harlan-github-agent[bot]',
      controllerOwned: true,
    })

    expect(close(store, 9, {
      headSha: 'service-head',
      headRef: 'fix/issue-12',
      mergedAt: at(9),
      author: 'harlan-github-agent[bot]',
      controllerOwned: true,
    })).toBe(true)
    expect(close(store, 10, {
      headSha: 'service-head',
      headRef: 'fix/issue-12',
      mergedAt: at(9),
      author: 'harlan-github-agent[bot]',
      controllerOwned: true,
    })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([
      expect.objectContaining({
        _tag: 'MergedUntouched',
        headSha: 'service-head',
        occurredAt: at(9),
        openedBy: 'issue_work',
        reviewRun: null,
      }),
    ])
    expect(store.listImplicitSignals({
      kinds: ['MergedUntouched'],
      limitPerKind: 5,
      origin: 'ServiceOpened',
    })).toHaveLength(1)
    expect(store.listPaybackSignals({
      from: at(0),
      to: at(60),
    })).toEqual([
      { kind: 'MergedUntouched', openedBy: 'issue_work', reviewed: false },
    ])
    expect(store.listPaybackSignals({
      from: at(10),
      to: at(60),
    })).toEqual([])
  })

  it('records no merge as untouched when a later head shares the first head\'s GitHub time', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }), blocked)
    observe(store, 3, {
      headSha: 'head-b',
      updatedAt: at(1),
    })

    expect(close(store, 4, {
      headSha: 'head-b',
      mergedAt: at(4),
    })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })

  it('records no merge as untouched after a head the service did not publish', () => {
    const store = setup()
    review(store, 'review-a', 2, observe(store, 1, { headSha: 'head-a' }), blocked)
    observe(store, 3, { headSha: 'head-b' })

    expect(close(store, 4, {
      headSha: 'head-b',
      mergedAt: at(4),
    })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([])
  })
})

describe('logged finding picked up', () => {
  it('records the pickup with the Review run that logged the finding', () => {
    const store = openJournalStore(':memory:', true)
    stores.push(store)
    const mapping = repositoryMapping({ ownership: 'maintained' })
    store.syncRepositories([mapping], at(0))
    store.setRepositoryWritesEnabled(mapping.github, true)
    const finding = {
      _tag: 'Logged' as const,
      impact: 40,
      summary: 'The parser drops buffered bytes.',
      nextAction: 'Preserve buffered bytes between chunks.',
      details: {
        fingerprint: 'f'.repeat(64),
        identity: 'buffered bytes',
        location: { path: 'src/parser.ts', line: 42 },
        proof: 'A split sequence loses bytes.',
        scope: 'change' as const,
      },
    }
    const pullRequest = pullRequestItem({
      mergeState: 'clean',
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
    })
    const observation = store.recordObservation({
      externalId: 'open',
      observedAt: at(1),
      source: 'poll',
      subject: pullRequest,
    })
    if (observation._tag !== 'Inserted')
      throw new Error('Expected a pull request.')
    const task = store.claimNextAdversarialReviewTask('reviewer', at(2), 60_000)
    if (task === null)
      throw new Error('Expected Review.')
    store.recordReviewRun({
      id: 'review',
      repository: mapping.github,
      pullRequestNumber: pullRequest.number,
      revisionId: observation.revisionId,
      headSha: pullRequest.headSha,
      provider: 'codex',
      sessionId: 'session',
      model: 'model',
      agentVersion: 'version',
      skillDigest: 'c'.repeat(64),
      startedAt: at(2),
      completedAt: at(2),
      gates: passed,
      findings: [finding],
    })
    store.completeWorkerTask({
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at: at(2),
      evidence: 'review',
    })
    const body = store.decorateLoggedFindings(terminalComment({
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      gates: passed,
      findings: [finding],
      confidence: 95,
      reportedChecks: [],
      repository: mapping.github,
    }), 'review')
    store.recordReviewPublication({
      id: 'publication',
      reviewRunId: 'review',
      body,
      at: at(2),
      result: { _tag: 'Published', githubCommentId: 42, url: 'https://github.com/harlan-zw/example/pull/24#issuecomment-42' },
    })
    const request = {
      _tag: 'Findings' as const,
      repository: mapping.github,
      pullRequestNumber: pullRequest.number,
      headSha: pullRequest.headSha,
      commentId: 42,
      requestedBy: 'harlan-zw',
      commentAuthor: 'harlan-github-agent[bot]',
      fingerprints: [finding.details.fingerprint],
      before: body,
      requestId: 'delivery',
      at: at(3),
    }

    expect(store.requestLoggedFindingPickup(request)).toBe(true)
    expect(store.requestLoggedFindingPickup({
      ...request,
      requestId: 'redelivery',
      at: at(4),
    })).toBe(true)

    expect(store.listImplicitSignals(ALL)).toEqual([
      expect.objectContaining({
        _tag: 'LoggedFindingPickedUp',
        headSha: pullRequest.headSha,
        occurredAt: at(3),
        reviewRun: expect.objectContaining({ id: 'review' }),
        finding,
      }),
    ])
  })
})

describe('revert of a merged pull request', () => {
  const REVERTED = {
    kinds: ['Reverted'],
    limitPerKind: 10,
    origin: 'Any',
  } as const
  const mergeCommit = 'c'.repeat(40)

  /** Pull request 24 merges at minute 3 after one Review of its head. */
  function mergedTarget(store: Store, overrides: Partial<GitHubPullRequestItem> = {}): void {
    review(store, 'review-24', 2, observe(store, 1, { number: 24, headSha: 'head-24', ...overrides }))
    if (!close(store, 3, {
      number: 24,
      headSha: 'head-24',
      mergedAt: at(3),
      mergeCommitSha: mergeCommit,
      ...overrides,
    })) {
      throw new Error('Expected a confirmed merge.')
    }
  }

  /** Pull request 30 opens at minute 4 and closes at the given minute. */
  function revert(store: Store, minute: number, overrides: Partial<GitHubPullRequestItem>): void {
    const pullRequest = {
      number: 30,
      headSha: 'head-30',
      title: 'Revert "Fix the broken thing"',
      body: 'Reverts harlan-zw/example#24',
      ...overrides,
    }
    observe(store, 4, { ...pullRequest, mergedAt: null })
    if (!close(store, minute, pullRequest))
      throw new Error('Expected a confirmed close.')
  }

  it('records one signal on the reviewed pull request that a merged revert names', () => {
    const store = setup()
    mergedTarget(store)
    revert(store, 5, {
      mergedAt: at(5),
    })

    expect(store.listImplicitSignals(REVERTED)).toEqual([
      expect.objectContaining({
        _tag: 'Reverted',
        pullRequestNumber: 24,
        headSha: 'head-24',
        revertedBy: 30,
        occurredAt: at(5),
        openedBy: null,
        reviewRun: expect.objectContaining({ id: 'review-24', headSha: 'head-24' }),
      }),
    ])
  })

  it('finds the pull request from the merge commit that a git revert names', () => {
    const store = setup()
    mergedTarget(store)
    revert(store, 5, {
      mergedAt: at(5),
      title: 'fix: revert the broken thing',
      body: `This reverts commit ${mergeCommit}.`,
    })

    expect(store.listImplicitSignals(REVERTED).map(signal => signal.pullRequestNumber)).toEqual([24])
  })

  it('records the signal once when a second revert or a repeat confirmation names the same pull request', () => {
    const store = setup()
    mergedTarget(store)
    revert(store, 5, {
      mergedAt: at(5),
    })
    revert(store, 6, {
      number: 31,
      headSha: 'head-31',
      mergedAt: at(6),
    })
    expect(close(store, 7, {
      number: 30,
      headSha: 'head-30',
      title: 'Revert "Fix the broken thing"',
      body: 'Reverts harlan-zw/example#24',
      mergedAt: at(5),
    })).toBe(true)

    expect(store.listImplicitSignals(REVERTED)).toEqual([
      expect.objectContaining({
        revertedBy: 30,
        occurredAt: at(5),
      }),
    ])
  })

  it('records the signal when the reverted merge is confirmed after its revert', () => {
    const store = setup()
    // GitHub's read of pull request 24 failed while the revert's merge was confirmed.
    review(store, 'review-24', 2, observe(store, 1, { number: 24, headSha: 'head-24' }))
    revert(store, 5, {
      mergedAt: at(5),
    })
    expect(store.listImplicitSignals(REVERTED)).toEqual([])

    expect(close(store, 6, {
      number: 24,
      headSha: 'head-24',
      mergedAt: at(3),
      mergeCommitSha: mergeCommit,
    })).toBe(true)

    expect(store.listImplicitSignals(REVERTED)).toEqual([
      expect.objectContaining({
        pullRequestNumber: 24,
        revertedBy: 30,
        occurredAt: at(5),
        reviewRun: expect.objectContaining({ id: 'review-24' }),
      }),
    ])
  })

  it('names no Review run when no run answered the merged head', () => {
    const store = setup()
    review(store, 'review-24', 2, observe(store, 1, { number: 24, headSha: 'head-a' }))
    observe(store, 2, { number: 24, headSha: 'head-24' })
    expect(close(store, 3, {
      number: 24,
      headSha: 'head-24',
      mergedAt: at(3),
    })).toBe(true)
    revert(store, 5, {
      mergedAt: at(5),
    })

    expect(store.listImplicitSignals(REVERTED)).toEqual([
      expect.objectContaining({ pullRequestNumber: 24, reviewRun: null }),
    ])
  })

  it.each([
    [
      'the revert closed without a merge',
      (store: Store) => {
        mergedTarget(store)
        revert(store, 5, { mergedAt: null })
      },
    ],
    [
      'the named pull request is still open',
      (store: Store) => {
        review(store, 'review-24', 2, observe(store, 1, { number: 24, headSha: 'head-24' }))
        revert(store, 5, {
          mergedAt: at(5),
        })
      },
    ],
    [
      'the revert names itself',
      (store: Store) => {
        mergedTarget(store)
        revert(store, 5, {
          mergedAt: at(5),
          body: 'Reverts harlan-zw/example#30',
        })
      },
    ],
    [
      'the service never reviewed or opened the named pull request',
      (store: Store) => {
        observe(store, 1, { number: 24, headSha: 'head-24' })
        expect(close(store, 3, {
          number: 24,
          headSha: 'head-24',
          mergedAt: at(3),
        })).toBe(true)
        revert(store, 5, {
          mergedAt: at(5),
        })
      },
    ],
  ])('records nothing when %s', (_case, arrange) => {
    const store = setup()
    arrange(store)

    expect(store.listImplicitSignals(REVERTED)).toEqual([])
  })
})

describe('listImplicitSignals', () => {
  it('returns the newest signals of each requested kind, newest first', () => {
    const store = setup()
    for (const number of [24, 25, 26]) {
      review(store, `review-${number}`, number, observe(store, number, { number, headSha: `head-${number}` }))
      observe(store, number + 10, { number, headSha: `next-${number}` })
    }
    expect(close(store, 40, { number: 26, headSha: 'next-26' })).toBe(true)

    expect(store.listImplicitSignals({
      kinds: ['HumanCommit'],
      limitPerKind: 2,
      origin: 'Any',
    }).map(signal => signal.pullRequestNumber)).toEqual([26, 25])
    expect(store.listImplicitSignals({
      kinds: ['HumanCommit', 'ClosedUnmerged'],
      limitPerKind: 1,
      origin: 'Any',
    }).map(signal => signal._tag)).toEqual(['ClosedUnmerged', 'HumanCommit'])
    expect(store.listImplicitSignals({
      kinds: ['HumanCommit', 'ClosedUnmerged'],
      limitPerKind: 5,
      origin: 'ServiceOpened',
    })).toEqual([])
  })
})
