import type { RepositoryMemory } from '../src/agent-context.ts'
import type { ClaimedConflictResolutionTask, ClaimedIssueTriageTask } from '../src/types.ts'
import type { PreparedConflictWorktree } from '../src/worktree.ts'
import { describe, expect, it } from 'vitest'
import { batchPlanPrompt } from '../src/batch-worker.ts'
import { conflictResolutionPrompt } from '../src/conflict-worker.ts'
import { issuePrompt } from '../src/issue-triage-worker.ts'
import { getRoutine } from '../src/routines/index.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const memory: RepositoryMemory = {
  indexPath: '/home/harlan/.claude/projects/-home-harlan-pkg-example/memory/MEMORY.md',
}

function issueTriageTask(): ClaimedIssueTriageTask {
  const mapping = repositoryMapping()
  const issue = issueItem()
  return {
    id: 'issue-triage-task',
    kind: 'issue_triage',
    repository: mapping.github,
    issueNumber: issue.number,
    revisionId: 'revision-1',
    state: {
      _tag: 'Running',
      workerId: 'triage-worker',
      fence: 1,
      leaseExpiresAt: '2026-08-13T02:00:00.000Z',
    },
    updatedAt: '2026-08-13T01:00:00.000Z',
    repositoryMapping: mapping,
    issue,
  }
}

function conflictTask(): ClaimedConflictResolutionTask {
  const mapping = repositoryMapping()
  return {
    id: 'conflict-task',
    kind: 'resolve_conflict',
    repository: mapping.github,
    pullRequestNumber: 24,
    revisionId: 'revision-1',
    state: {
      _tag: 'Running',
      workerId: 'conflict-worker',
      fence: 1,
      leaseExpiresAt: '2026-08-13T02:00:00.000Z',
    },
    updatedAt: '2026-08-13T01:00:00.000Z',
    repositoryMapping: mapping,
    pullRequest: pullRequestItem({ baseSha: 'previous-base' }),
  }
}

const conflictWorktree: PreparedConflictWorktree = {
  path: '/tmp/conflict-worktree',
  headSha: 'head-sha',
  baseSha: 'current-base',
  conflictedFiles: ['src/a.ts'],
  writablePaths: ['src/a.ts'],
}

const batchIssues = [
  {
    taskId: 't1',
    issueNumber: 101,
    title: 'A',
    body: 'Body A',
    triageSummary: 'Summary A',
    relatedIssues: [],
    target: 'src/a.ts',
  },
]

/**
 * Every prompt builder that may receive the project memory index.
 *
 * A turn that judges existing work reads Harlan's recorded decisions, so it
 * never relitigates one. A turn that invents new work or runs without tools
 * gets none, so the list below states both answers.
 */
const withMemory = {
  issueTriage: (value: RepositoryMemory | null) => issuePrompt(
    issueTriageTask(),
    { body: 'Body', comments: [] },
    '/tmp/issue-worktree',
    value,
  ),
  conflictResolution: (value: RepositoryMemory | null) => conflictResolutionPrompt(conflictTask(), conflictWorktree, value),
  batchPlan: (value: RepositoryMemory | null) => batchPlanPrompt({
    repository: 'harlan-zw/example',
    issues: batchIssues,
    memory: value,
  }),
}

describe('project memory in Agent prompts', () => {
  for (const [name, build] of Object.entries(withMemory)) {
    it(`names the memory index for the ${name} turn`, () => {
      const prompt = build(memory)

      expect(prompt).toContain(memory.indexPath)
      expect(prompt).toContain('Read a linked file when its entry matters to your work.')
      expect(prompt).toContain('Check it against the code before you rely on it.')
    })

    it(`says nothing about memory for the ${name} turn without it`, () => {
      const prompt = build(null)

      expect(prompt).not.toContain('memory')
      expect(prompt).not.toContain('MEMORY.md')
    })
  }

  it('withholds memory from a Routine scan, which proposes new work', () => {
    const prompt = getRoutine('pr-triage').scanPrompt({
      mode: 'propose',
      name: 'pr-triage',
      priorCandidates: [],
      repository: 'harlan-zw/example',
    })

    expect(prompt).not.toContain('MEMORY.md')
    expect(prompt).toContain('These proposals were rejected before.')
  })
})
