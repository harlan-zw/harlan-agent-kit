import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { createConflictWorker } from '../src/conflict-worker.ts'
import { ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { runClaimedTask } from '../src/task-scheduler.ts'
import { agentRuntime, pullRequestItem, repositoryMapping, stubProvider, turnEvents } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
})

const at = (minutes: number) => new Date(Date.parse('2026-11-20T08:00:00.000Z') + minutes * 60_000).toISOString()
const renderCheck = 'pnpm vitest run test/render.test.ts'

const agentAnswer = {
  outcome: 'resolved_with_failures',
  summary: 'Merged. A test outside the merge still imports the removed helper.',
  checks: [
    { command: 'pnpm vitest run test/parser.test.ts', outcome: 'passed', details: 'Passed.' },
    { command: renderCheck, outcome: 'failed', details: 'test/render.test.ts imports a removed export.' },
  ],
  commitMessage: 'merge: reconcile the parser with main',
  unavailableCheck: { command: '', error: '' },
  failures: [
    {
      command: renderCheck,
      paths: ['test/render.test.ts'],
    },
  ],
}

/**
 * Runs the conflict Agent's answer through the real store and publishes its
 * merge commit so the failing check record lands against that pushed head.
 */
async function pushedMerge() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  const mapping = repositoryMapping()
  store.syncRepositories([mapping], at(0))
  store.setRepositoryWritesEnabled(mapping.github, true)
  const conflicting = pullRequestItem({
    headSha: 'head-before-merge',
    baseSha: 'base-1',
    mergeState: 'conflicting',
    updatedAt: at(1),
  })
  if (store.recordObservation({
    externalId: 'conflicting',
    observedAt: at(1),
    source: 'poll',
    subject: conflicting,
  })._tag !== 'Inserted') {
    throw new Error('Expected the conflicting pull request.')
  }
  const task = store.claimNextConflictTask('conflict-agent', at(2), 600_000)
  if (task === null)
    throw new Error('Expected the conflict Task.')

  const worker = createConflictWorker({
    github: {
      getPullRequest: () => Promise.resolve(ok(conflicting)),
      isBranchProtected: () => Promise.resolve(ok(false)),
    },
    now: () => new Date(at(3)),
    runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents(agentAnswer))),
    store,
    validateMapping: validated => Promise.resolve(ok(validated)),
    worktrees: {
      prepare: () => Promise.resolve(ok({
        _tag: 'Conflicted' as const,
        worktree: {
          path: '/tmp/worktree',
          headSha: 'head-before-merge',
          baseSha: 'base-1',
          conflictedFiles: ['src/parser.ts'],
          writablePaths: ['src/parser.ts'],
        },
      })),
      verify: () => Promise.resolve(ok({ digest: 'digest', changedFiles: 1 })),
      commit: () => Promise.resolve(ok({
        commitSha: 'merge-commit',
        baseSha: 'base-1',
        artifactRef: 'refs/harlan-github-agent/publications/merge',
        digest: 'digest',
        changedFiles: 1,
      })),
    },
  })
  expect(await runClaimedTask(task, {
    leaseMilliseconds: 600_000,
    now: () => new Date(at(3)),
    onError: (error) => {
      throw error
    },
    store,
    worker,
    workerId: task.state.workerId,
  })).toEqual({ _tag: 'Publishing' })

  const publication = store.claimNextPublication('publisher', at(4), 60_000)
  if (publication === null)
    throw new Error('Expected the conflict Publication.')
  expect(publication).toEqual(expect.objectContaining({ _tag: 'UpdatePullRequest', taskKind: 'resolve_conflict', commitSha: 'merge-commit' }))
  expect(store.completePublication({
    commandId: publication.id,
    workerId: publication.workerId,
    fence: publication.fence,
    at: at(5),
    evidence: 'Published merge-commit.',
  })).toBe(true)

  return { mapping, pullRequestNumber: conflicting.number, store }
}

describe('a conflict merge pushed with a failing check', () => {
  it('names the failing check on the pushed head and on no later head', async () => {
    const { mapping, pullRequestNumber, store } = await pushedMerge()

    expect(store.mergedWithFailingChecks(mapping.github, pullRequestNumber, 'merge-commit')).toEqual({
      _tag: 'MergedWithFailingChecks',
      commitSha: 'merge-commit',
      baseRef: 'main',
      failures: [
        {
          command: renderCheck,
          paths: ['test/render.test.ts'],
        },
      ],
    })
    expect(store.mergedWithFailingChecks(mapping.github, pullRequestNumber, 'repair-commit')).toBeNull()
  })
})
