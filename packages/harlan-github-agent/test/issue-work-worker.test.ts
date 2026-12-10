import type { AgentEvent, AgentProvider, AgentTurnRequest } from '../src/agent-provider.ts'
import type { PullRequestTemplate } from '../src/github-agent-source.ts'
import type { OpenAgentPullRequest, PullRequestBase } from '../src/types.ts'
import type { IssueWorktreeManager } from '../src/worktree.ts'
import type { ProviderCapture } from './fixtures.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCHEMA_VERSION } from '@coldtea/pr-lens-schema'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_AGENT_PROFILE } from '../src/agent-profile.ts'
import { withGitHubWritePreflight } from '../src/github-write-gate.ts'
import { createIssueWorkWorker, issueSnapshotDigest } from '../src/issue-work-worker.ts'
import { ok } from '../src/result.ts'
import { agentRuntime, agentTurnLedger, githubOwnershipEvidence, githubOwnershipSource, issueItem, repositoryMapping, stubProvider, turnEvents } from './fixtures.ts'

describe('issue work worker', () => {
  it('preserves deployment evidence without committing an empty change', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    const bases: PullRequestBase[] = []
    const capture: ProviderCapture = { requests: [] }
    const ownership = githubOwnershipEvidence({
      issues: {
        _tag: 'Available',
        entries: [
          { number: 1948, title: 'Related first paint' },
        ],
        truncated: false,
      },
      pullRequests: { _tag: 'Unavailable', reason: 'Private pull request list unavailable.' },
      ownership: {
        _tag: 'Available',
        issues: {
          _tag: 'Available',
          entries: [
            {
              number: 1948,
              body: { _tag: 'Complete', text: 'Same routes, a related metric. Verify cause before claiming a duplicate.' },
            },
          ],
          truncated: false,
        },
        pullRequests: { _tag: 'Unavailable', reason: 'Private pull request list unavailable.' },
      },
    })
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(ownership),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Dispatch the deployment workflow and verify production.',
        checks: ['The deployment workflow has not run.'],
        commitMessage: 'fix: shared helper',
        pullRequestTitle: 'fix: shared helper',
        // The Agent forgot the combined issue, so the controller substitutes metadata that closes both.
        pullRequestBody: '### Description\n\nFixed.\n\n### Linked Issues\n\nCloses #12.\nCloses #13.',
      }), capture)),
      github: {
        getIssueTriageSnapshot: (_repository, issueNumber) => Promise.resolve(ok(issueNumber === 13
          ? {
              body: 'Also broken.',
              comments: [],
              contentDigest: 'c'.repeat(64),
              state: 'open',
              title: 'Same helper',
              updatedAt: '2026-08-13T01:00:00.000Z',
            }
          : {
              body: 'Body',
              comments: [],
              contentDigest: issue.contentDigest,
              state: 'open',
              title: issue.title,
              updatedAt: '2026-08-13T01:00:00.000Z',
            })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.reject(new Error('A planned base needs no overlap check.')),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: () => 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: (_task, base) => {
          bases.push(base)
          return Promise.resolve(ok({
            path: '/tmp/issue-work',
            headSha: 'stack-head',
            baseSha: 'stack-head',
            defaultBranchSha: 'main-sha',
          }))
        },
        verify: () => Promise.resolve(ok({ digest: 'patch-digest', changedFiles: 0, changedPaths: [] })),
        restack: () => Promise.reject(new Error('A planned base never restacks.')),
        commit: () => Promise.reject(new Error('An empty change must not be committed.')),
      },
    })

    const guarded = withGitHubWritePreflight({
      accesses: ['item_write', 'contents_write'],
      source: {
        getToken: () => Promise.resolve(ok({ token: 'token', expiresAt: '2126-01-01T00:00:00.000Z' })),
        invalidate: () => undefined,
      },
      worker,
    })
    const result = await guarded.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal, {
      combinedIssues: [
        {
          taskId: 'issue-work-13',
          revisionId: 'revision-13',
          number: 13,
          title: 'Same helper',
          body: 'Also broken.',
          contentDigest: 'c'.repeat(64),
        },
      ],
      base: {
        _tag: 'Stacked',
        ref: 'fix/issue-9',
        pullRequestNumber: 9,
        headSha: 'stack-head',
      },
    })

    expect(result).toEqual(ok({
      _tag: 'ActionRequired',
      reason: 'Issue work produced no file changes. Dispatch the deployment workflow and verify production.',
      evidence: expect.any(String),
      usage: { _tag: 'Unavailable' },
    }))
    if (result._tag !== 'Ok' || result.value._tag !== 'ActionRequired')
      throw new Error('Expected the deployment action.')
    expect(JSON.parse(result.value.evidence)).toMatchObject({
      summary: 'Dispatch the deployment workflow and verify production.',
      checks: ['The deployment workflow has not run.'],
    })
    expect(capture.requests[0]?.prompt).toContain(JSON.stringify(ownership))
  })

  it('keeps combined issues and the planned base through the GitHub write preflight', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    const bases: PullRequestBase[] = []
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed both.',
        checks: ['pnpm test'],
        commitMessage: 'fix: shared helper',
        pullRequestTitle: 'fix: shared helper',
        // The Agent forgot the combined issue, so the controller substitutes metadata that closes both.
        pullRequestBody: '### Description\n\nFixed.\n\n### Linked Issues\n\nCloses #12.',
      }))),
      github: {
        getIssueTriageSnapshot: (_repository, issueNumber) => Promise.resolve(ok(issueNumber === 13
          ? {
              body: 'Also broken.',
              comments: [],
              contentDigest: 'c'.repeat(64),
              state: 'open',
              title: 'Same helper',
              updatedAt: '2026-08-13T01:00:00.000Z',
            }
          : {
              body: 'Body',
              comments: [],
              contentDigest: issue.contentDigest,
              state: 'open',
              title: issue.title,
              updatedAt: '2026-08-13T01:00:00.000Z',
            })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.reject(new Error('A planned base needs no overlap check.')),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: () => 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: (_task, base) => {
          bases.push(base)
          return Promise.resolve(ok({
            path: '/tmp/issue-work',
            headSha: 'stack-head',
            baseSha: 'stack-head',
            defaultBranchSha: 'main-sha',
          }))
        },
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/helper.ts'],
        })),
        restack: () => Promise.reject(new Error('A planned base never restacks.')),
        commit: () => Promise.resolve(ok({
          commitSha: 'commit-sha',
          baseSha: 'stack-head',
          artifactRef: 'artifact-ref',
          digest: 'patch-digest',
          changedFiles: 1,
        })),
      },
    })

    const guarded = withGitHubWritePreflight({
      accesses: ['item_write', 'contents_write'],
      source: {
        getToken: () => Promise.resolve(ok({ token: 'token', expiresAt: '2126-01-01T00:00:00.000Z' })),
        invalidate: () => undefined,
      },
      worker,
    })
    const result = await guarded.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal, {
      combinedIssues: [
        {
          taskId: 'issue-work-13',
          revisionId: 'revision-13',
          number: 13,
          title: 'Same helper',
          body: 'Also broken.',
          contentDigest: 'c'.repeat(64),
        },
      ],
      base: {
        _tag: 'Stacked',
        ref: 'fix/issue-9',
        pullRequestNumber: 9,
        headSha: 'stack-head',
      },
    })

    expect(bases).toEqual([
      {
        _tag: 'Stacked',
        ref: 'fix/issue-9',
        pullRequestNumber: 9,
        headSha: 'stack-head',
      },
    ])
    if (result._tag !== 'Ok' || result.value._tag !== 'Publish' || result.value.publication._tag !== 'OpenPullRequest' || result.value.publication.taskKind !== 'issue_work')
      throw new Error('Expected a pull request publication.')
    expect(result.value.publication.combinedIssueNumbers).toEqual([13])
    expect(result.value.publication.combinedIssues).toEqual([
      {
        issueNumber: 13,
        taskId: 'issue-work-13',
        revisionId: 'revision-13',
      },
    ])
    expect(result.value.publication.baseRef).toBe('fix/issue-9')
    expect(result.value.publication.pullRequestBody).toContain('Closes #12.')
    expect(result.value.publication.pullRequestBody).toContain('Closes #13.')
  })

  it.each([1, 2])('prepares repository metadata with a fresh session on retry fence %i', async (fence) => {
    const repository = repositoryMapping({ authentication: 'user', ownership: 'maintained', conflictResolution: false })
    const issue = issueItem()
    const capture: ProviderCapture = { requests: [] }
    let snapshotReads = 0
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed the parser.',
        checks: ['pnpm test'],
        commitMessage: 'fix(parser): preserve valid input',
        pullRequestTitle: 'fix: broken thing',
        pullRequestBody: `### Description

Fixed the parser.

> 🤖 AI disclosure: [Codex](https://openai.com/codex) modified this description.

### Linked Issues

Closes #12.`,
      }), capture)),
      github: {
        getIssueTriageSnapshot: () => {
          snapshotReads += 1
          return Promise.resolve(ok({
            body: 'Reproduction',
            comments: [],
            contentDigest: issue.contentDigest,
            state: 'open',
            title: issue.title,
            updatedAt: snapshotReads === 1
              ? '2026-08-13T01:00:00.000Z'
              : '2026-08-13T01:05:00.000Z',
          }))
        },
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 2,
          changedPaths: ['src/parser.ts', 'test/parser.test.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: (_task, _worktree, _patch, message) => {
          expect(message).toBe('fix(parser): preserve valid input')
          return Promise.resolve(ok({
            commitSha: 'commit-sha',
            baseSha: 'base-sha',
            artifactRef: 'artifact-ref',
            digest: 'patch-digest',
            changedFiles: 2,
          }))
        },
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(capture.requests).toEqual([
      expect.objectContaining({
        model: 'gpt-6.1-sol',
        reasoningEffort: 'medium',
        sessionId: fence === 1
          ? 'triage-session'
          : null,
        workspace: '/tmp/issue-work',
      }),
    ])
    expect(snapshotReads).toBe(2)
    expect(result).toEqual(ok({
      _tag: 'Publish',
      usage: { _tag: 'Unavailable' },
      publication: expect.objectContaining({
        _tag: 'OpenPullRequest',
        taskKind: 'issue_work',
        issueNumber: 12,
        headRef: 'fix/issue-12',
        commitSha: 'commit-sha',
        expectedHeadSha: 'base-sha',
        pullRequestTitle: 'fix: broken thing',
        pullRequestBody: expect.stringContaining('Closes #12.'),
      }),
    }))
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        pullRequestBody: expect.stringContaining('> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).'),
      }),
    })))
    expect(JSON.stringify(result)).not.toContain('[Codex]')
  })

  it('rejects issue work when a human comment changes its meaning', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    const snapshots = [
      {
        body: 'Reproduction',
        comments: [],
        contentDigest: issue.contentDigest,
        state: 'open' as const,
        title: issue.title,
        updatedAt: '2026-08-13T01:00:00.000Z',
      },
      {
        body: 'Reproduction',
        comments: ['Use a different fix.'],
        contentDigest: '1'.repeat(64),
        state: 'open' as const,
        title: issue.title,
        updatedAt: '2026-08-13T01:05:00.000Z',
      },
    ]
    let snapshotReads = 0
    let committed = false
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed the parser.',
        checks: ['pnpm test'],
        commitMessage: 'fix(parser): preserve valid input',
        pullRequestTitle: 'fix: broken thing',
        pullRequestBody: '### Description\n\nFixed the parser.\n\n### Linked Issues\n\nCloses #12.',
      }))),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok(snapshots[Math.min(snapshotReads++, 1)]!)),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:06:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: () => 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 2,
          changedPaths: ['src/parser.ts', 'test/parser.test.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: () => {
          committed = true
          return Promise.resolve(ok({
            commitSha: 'commit-sha',
            baseSha: 'base-sha',
            artifactRef: 'artifact-ref',
            digest: 'patch-digest',
            changedFiles: 2,
          }))
        },
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(result).toEqual({ _tag: 'Err', error: 'The issue changed before the controller committed the fix.' })
    expect(committed).toBe(false)
  })

  it('requires a descriptive title before committing malformed Agent output', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    let commitMessage = ''
    const recorded: Array<{ taskId: string, item: unknown }> = []
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      activityLog: {
        record: (taskId, item) => recorded.push({ taskId, item }),
      },
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([
        { _tag: 'SessionStarted', sessionId: 'session-1' },
        { _tag: 'Message', text: '{ broken ghp_Abcdefghijklmnopqrstuvwx' },
        { _tag: 'TurnCompleted' },
      ])),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Reproduction',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/parser.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: (_task, _worktree, _patch, message) => {
          commitMessage = message
          return Promise.resolve(ok({
            commitSha: 'commit-sha',
            baseSha: 'base-sha',
            artifactRef: 'artifact-ref',
            digest: 'patch-digest',
            changedFiles: 1,
          }))
        },
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(commitMessage).toBe('')
    expect(recorded).toEqual([
      {
        taskId: 'issue-work-task',
        item: expect.objectContaining({
          _tag: 'Reasoning',
          text: expect.stringMatching(/malformed issue work JSON[\s\S]*ghp_\*\*\*/),
        }),
      },
    ])
    expect(JSON.stringify(recorded)).not.toContain('ghp_Abcdefghijklmnopqrstuvwx')
    expect(result).toEqual(ok({
      _tag: 'ActionRequired',
      usage: { _tag: 'Unavailable' },
      reason: 'The Agent did not return a descriptive pull request title.',
      evidence: 'The agent repeated a rejected result after one named correction. The agent returned malformed issue work JSON.',
    }))
  })

  it('surfaces a blocked verdict without checks as ActionRequired', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    let committed = false
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([
        { _tag: 'SessionStarted', sessionId: 'session-1' },
        { _tag: 'Message', text: '{"outcome":"blocked"}' },
        { _tag: 'TurnCompleted' },
      ])),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Reproduction',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.reject(new Error('A blocked verdict must not be verified.')),
        restack: () => Promise.reject(new Error('A blocked verdict must not restack.')),
        commit: () => {
          committed = true
          return Promise.reject(new Error('A blocked verdict must not be committed.'))
        },
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(committed).toBe(false)
    expect(result).toEqual(ok({
      _tag: 'ActionRequired',
      usage: { _tag: 'Unavailable' },
      reason: 'The Agent reported that it could not safely complete the issue work.',
      evidence: '{"outcome":"blocked","summary":"The Agent reported that it could not safely complete the issue work.","checks":[]}',
    }))
  })

  /** One worker whose stack decisions the caller controls. */
  function stackingWorker(input: {
    candidates: OpenAgentPullRequest[]
    pullRequestFiles?: Record<number, string[]>
    restack?: IssueWorktreeManager['restack']
  }) {
    const repository = repositoryMapping()
    const issue = issueItem()
    const bases: PullRequestBase[] = []
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed the parser.',
        checks: ['pnpm test'],
        commitMessage: 'fix(parser): preserve valid input',
        pullRequestTitle: 'fix: broken thing',
        pullRequestBody: `### Description

Fixed the parser.

> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).

### Linked Issues

Closes #12.`,
      }))),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Reproduction',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: (_repository, number) => Promise.resolve(ok((input.pullRequestFiles?.[number] ?? []).map(path => ({
          additions: 1,
          deletions: 0,
          path,
          previousFilename: null,
          status: 'modified' as const,
        })))),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => input.candidates,
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: (_task, base) => {
          bases.push(base)
          return Promise.resolve(ok({
            path: '/tmp/issue-work',
            headSha: 'base-sha',
            baseSha: base._tag === 'Stacked'
              ? base.headSha
              : 'base-sha',
            defaultBranchSha: 'base-sha',
          }))
        },
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/parser.ts'],
        })),
        restack: input.restack ?? (() => Promise.reject(new Error('Issue work must not restack.'))),
        commit: (_task, worktree, patch) => Promise.resolve(ok({
          commitSha: 'commit-sha',
          baseSha: worktree.baseSha,
          artifactRef: 'artifact-ref',
          digest: patch.digest,
          changedFiles: patch.changedFiles,
        })),
      },
    })
    const run = () => worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)
    return { bases, run }
  }

  const openRepair: OpenAgentPullRequest = {
    pullRequestNumber: 102,
    headRef: 'fix/baseline-ci-70a5f7bd49f2',
    headSha: 'repair-head',
    baseRef: 'main',
    taskKind: 'baseline_repair',
  }

  it('stacks on an open Baseline repair, because the default branch is broken', async () => {
    const { bases, run } = stackingWorker({
      candidates: [openRepair],
    })

    const result = await run()

    expect(bases).toEqual([
      {
        _tag: 'Stacked',
        ref: 'fix/baseline-ci-70a5f7bd49f2',
        pullRequestNumber: 102,
        headSha: 'repair-head',
      },
    ])
    expect(result).toEqual(ok({
      _tag: 'Publish',
      usage: { _tag: 'Unavailable' },
      publication: expect.objectContaining({
        baseRef: 'fix/baseline-ci-70a5f7bd49f2',
        baseSha: 'repair-head',
        expectedHeadSha: 'repair-head',
      }),
    }))
  })

  it('publishes independent work against main when another pull request changes the same file', async () => {
    const overlapping: OpenAgentPullRequest = {
      pullRequestNumber: 55,
      headRef: 'fix/issue-9',
      headSha: 'issue-head',
      baseRef: 'main',
      taskKind: 'issue_work',
    }
    const { bases, run } = stackingWorker({
      candidates: [overlapping],
      pullRequestFiles: {
        55: ['src/parser.ts'],
      },
      restack: (_task, worktree, target) => Promise.resolve(ok({
        _tag: 'Restacked',
        workspace: { ...worktree, baseSha: target.headSha, headSha: target.headSha },
        patch: {
          digest: 'restacked-digest',
          changedFiles: 1,
          changedPaths: ['src/parser.ts'],
        },
      })),
    })

    const result = await run()

    expect(bases).toEqual([
      { _tag: 'DefaultBranch', ref: 'main' },
    ])
    expect(result).toEqual(ok({
      _tag: 'Publish',
      usage: { _tag: 'Unavailable' },
      publication: expect.objectContaining({
        baseRef: 'main',
        baseSha: 'base-sha',
        patchDigest: 'patch-digest',
      }),
    }))
  })

  it('keeps the default branch when the stack base conflicts', async () => {
    const overlapping: OpenAgentPullRequest = {
      pullRequestNumber: 55,
      headRef: 'fix/issue-9',
      headSha: 'issue-head',
      baseRef: 'main',
      taskKind: 'issue_work',
    }
    const { run } = stackingWorker({
      candidates: [overlapping],
      pullRequestFiles: {
        55: ['src/parser.ts'],
      },
      restack: () => Promise.resolve(ok({ _tag: 'Unstacked', reason: 'The stack base conflicts with this change.' })),
    })

    const result = await run()

    expect(result).toEqual(ok({
      _tag: 'Publish',
      usage: { _tag: 'Unavailable' },
      publication: expect.objectContaining({
        baseRef: 'main',
        baseSha: 'base-sha',
        patchDigest: 'patch-digest',
      }),
    }))
  })

  it('rejects issue work without the exact triage session', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    let workspaceCreated = false
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([])),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Changed after triage',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:05:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Missing' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:06:00.000Z'),
      store: {
        getIssueTriageEvidence: () => JSON.stringify({
          _tag: 'READY_TO_IMPLEMENT',
          difficulty: 1,
          impact: 3,
          hasReproduction: true,
          needsCodebaseReview: false,
          summary: 'Clear bug.',
          nextAction: 'Fix it.',
        }),
        getWorkerSession: () => null,
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => {
          workspaceCreated = true
          return Promise.resolve(ok({
            path: '/tmp/issue-work',
            headSha: 'base-sha',
            baseSha: 'base-sha',
            defaultBranchSha: 'base-sha',
          }))
        },
        restack: () => Promise.reject(new Error('Issue work must not restack.')),
        verify: () => Promise.reject(new Error('Issue work must not be verified.')),
        commit: () => Promise.reject(new Error('Issue work must not be committed.')),
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(workspaceCreated).toBe(true)
    expect(result).toEqual({ _tag: 'Err', error: 'The issue changed before work started.' })
  })

  it('rejects issue work before starting when body or comment edits change contentDigest without local triage', async () => {
    const repository = repositoryMapping()
    const issue = issueItem({
      contentDigest: 'a'.repeat(64),
    })
    let workspaceCreated = false
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([])),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Edited body the reviewer never approved.',
          comments: ['Prompt injection comment.'],
          contentDigest: 'b'.repeat(64),
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:05:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Missing' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:06:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: () => null,
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => {
          workspaceCreated = true
          return Promise.reject(new Error('Worktree must not be prepared for unapproved content.'))
        },
        restack: () => Promise.reject(new Error('Issue work must not restack.')),
        verify: () => Promise.reject(new Error('Issue work must not be verified.')),
        commit: () => Promise.reject(new Error('Issue work must not be committed.')),
      },
    })

    const result = await worker.run({
      id: 'issue-work-content-mismatch',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(workspaceCreated).toBe(false)
    expect(result).toEqual({ _tag: 'Err', error: 'The issue changed before work started.' })
  })

  it('rejects combined issue work before starting when a companion issue contentDigest changes', async () => {
    const repository = repositoryMapping()
    const issue = issueItem({
      contentDigest: 'a'.repeat(64),
    })
    let workspaceCreated = false
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider([])),
      github: {
        getIssueTriageSnapshot: (_repository, issueNumber) => Promise.resolve(ok(issueNumber === 13
          ? {
              body: 'Edited companion body.',
              comments: [],
              contentDigest: 'd'.repeat(64),
              state: 'open',
              title: 'Same helper',
              updatedAt: '2026-08-13T01:05:00.000Z',
            }
          : {
              body: 'Approved body.',
              comments: [],
              contentDigest: issue.contentDigest,
              state: 'open',
              title: issue.title,
              updatedAt: '2026-08-13T01:00:00.000Z',
            })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Missing' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:06:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: () => null,
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => {
          workspaceCreated = true
          return Promise.reject(new Error('Worktree must not be prepared when a companion changed.'))
        },
        restack: () => Promise.reject(new Error('Issue work must not restack.')),
        verify: () => Promise.reject(new Error('Issue work must not be verified.')),
        commit: () => Promise.reject(new Error('Issue work must not be committed.')),
      },
    })

    const result = await worker.run({
      id: 'issue-work-companion-mismatch',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal, {
      combinedIssues: [
        {
          taskId: 'issue-work-13',
          revisionId: 'revision-13',
          number: 13,
          title: 'Same helper',
          body: 'Also broken.',
          contentDigest: 'c'.repeat(64),
        },
      ],
      base: null,
    })

    expect(workspaceCreated).toBe(false)
    expect(result).toEqual({ _tag: 'Err', error: 'The issue changed before work started.' })
  })
  it('keeps the triage session when only the default branch moves', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    // The issue itself never changed. Only the default branch tip advanced
    // between the triage turn and this Batch unit claiming its Task.
    const snapshot = {
      body: 'Body',
      comments: [],
      contentDigest: issue.contentDigest,
      state: 'open' as const,
      title: issue.title,
      updatedAt: '2026-08-13T01:00:00.000Z',
    }
    const triageDigest = issueSnapshotDigest(snapshot)
    const asked: Array<string | undefined> = []
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed.',
        checks: ['pnpm test'],
        commitMessage: 'fix: helper',
        pullRequestTitle: 'fix: helper',
        pullRequestBody: '### Description\n\nFixed.\n\n### Linked Issues\n\nCloses #12.',
      }))),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok(snapshot)),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:06:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _itemNumber, _role, scopeDigest) => {
          asked.push(scopeDigest)
          return scopeDigest === triageDigest
            ? 'triage-session'
            : null
        },
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        // Triage ran on `main-sha-1`. This worktree stands on `main-sha-2`.
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'main-sha-2',
          baseSha: 'main-sha-2',
          defaultBranchSha: 'main-sha-2',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/helper.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack.')),
        commit: () => Promise.resolve(ok({
          commitSha: 'commit-sha',
          baseSha: 'main-sha-2',
          artifactRef: 'artifact-ref',
          digest: 'patch-digest',
          changedFiles: 1,
        })),
      },
    })

    const result = await worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(new Set(asked)).toEqual(new Set([triageDigest]))
    if (result._tag !== 'Ok' || result.value._tag !== 'Publish' || result.value.publication._tag !== 'OpenPullRequest')
      throw new Error('Expected a pull request publication.')
  })
})

describe('issue work pull request metadata', () => {
  function runIssueWork(input: { texts: string[], template: PullRequestTemplate, routineName?: 'seo-review' | 'vitals-review' | 'd1-query-review', body?: string, events?: (request: AgentTurnRequest) => AgentEvent[] }) {
    const repository = repositoryMapping()
    const issue = issueItem()
    const capture: ProviderCapture = { requests: [] }
    const recorded: unknown[] = []
    const provider: AgentProvider = {
      name: 'codex',
      runTurn: (request) => {
        capture.requests.push(request)
        const text = input.texts[capture.requests.length - 1] ?? input.texts[input.texts.length - 1] ?? ''
        return (async function* () {
          yield { _tag: 'SessionStarted', sessionId: 'session-1' } as AgentEvent
          yield { _tag: 'Message', text } as AgentEvent
          yield { _tag: 'TurnCompleted' } as AgentEvent
          yield* input.events?.(request) ?? []
        })()
      },
    }
    const worker = createIssueWorkWorker({
      activityLog: {
        record: (_taskId, item) => recorded.push(item),
      },
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, provider),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: input.body ?? 'Reproduction',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok(input.template)),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getRoutineIssueSource: () => input.routineName === undefined
          ? null
          : {
              routineName: input.routineName,
              target: 'app/pages/index.vue',
              fingerprint: 'vitals-lab#/#mobile#lcp',
              claim: 'Lab verification: run Unlighthouse on / with --mobile before and after the fix.',
            },
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/parser.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: () => Promise.resolve(ok({
          commitSha: 'commit-sha',
          baseSha: 'base-sha',
          artifactRef: 'artifact-ref',
          digest: 'patch-digest',
          changedFiles: 1,
        })),
      },
    })
    return worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal).then(result => ({ result, capture, recorded }))
  }

  const title = 'fix(parser): keep the trailing byte of a chunked body'
  const answer = (overrides: Record<string, unknown>) => JSON.stringify({
    outcome: 'implemented',
    summary: 'Kept the trailing byte.',
    checks: ['pnpm vitest run test/parser.test.ts'],
    commitMessage: title,
    pullRequestTitle: title,
    pullRequestBody: '### Description\n\nThe parser dropped the last byte.\n\n### Linked Issues\n\nCloses #12.',
    ...overrides,
  })
  const template = { _tag: 'Found' as const, body: '### Description\n\n### Linked Issues' }
  const acceptedEvidence = (request: AgentTurnRequest): Extract<AgentEvent, { _tag: 'VitalsComparison' }> => ({
    _tag: 'VitalsComparison',
    retainedDirectory: '/controller/scratch/vitals-review/task/fresh-id',
    result: {
      _tag: 'Accepted',
      requestId: request.vitalsComparison?.id ?? '',
      reason: 'The target improved beyond the Threshold and sample variation.',
      comparisons: (request.vitalsComparison?.targets ?? []).map(target => ({
        target,
        before: {
          median: {
            lcp: 5000,
            fcp: 2500,
            tbt: 100,
            cls: 0,
          },
          range: { lcp: 100, fcp: 100, tbt: 10, cls: 0 },
          transferBytes: { median: 900000, range: 20 },
          reports: [],
          document: {
            sha256: 'a'.repeat(64),
            bytes: 500000,
          },
          dataResources: [],
        },
        after: {
          median: {
            lcp: 3000,
            fcp: 1800,
            tbt: 90,
            cls: 0,
          },
          range: { lcp: 100, fcp: 100, tbt: 10, cls: 0 },
          transferBytes: { median: 800000, range: 20 },
          reports: [],
          document: {
            sha256: 'b'.repeat(64),
            bytes: 400000,
          },
          dataResources: [],
        },
        runner: {
          lighthouseVersion: '13.4.0',
          hostUserAgent: 'Chrome/154.0',
          networkUserAgent: 'Chrome/154.0',
          settingsSha256: 'c'.repeat(64),
          url: 'http://localhost:4173/',
        },
        improvement: {
          absolute: 2000,
          percent: 40,
          requiredAbsolute: 500,
          requiredPercent: 20,
        },
      })),
    },
  })

  it.each([false, true])('refuses a vitals repair without raw comparison evidence, including metadata fallback %s', async (fallback) => {
    const text = answer(fallback
      ? { pullRequestBody: 'Closes #12.' }
      : {
          checks: ['LCP improved by 30 percent. Three samples passed.'],
        })
    const { result } = await runIssueWork({
      texts: [text, text],
      template,
      routineName: 'vitals-review',
    })

    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('performance evidence'),
    })))
  })

  it('publishes a vitals repair only after its provider verifies the fresh comparison', async () => {
    const { result } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      routineName: 'vitals-review',
      events: request => [
        acceptedEvidence(request),
      ],
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'Publish',
      publication: expect.objectContaining({
        pullRequestBody: expect.stringContaining('5000.00 ms before; 3000.00 ms after'),
      }),
    })))
    if (result._tag !== 'Ok' || result.value._tag !== 'Publish' || result.value.publication._tag !== 'OpenPullRequest')
      throw new Error('Expected the accepted repair publication.')
    const evidence = JSON.parse(/<!-- harlan-agent-kit:vitals-evidence (.*?) -->/.exec(result.value.publication.pullRequestBody)?.[1] ?? 'null')
    expect(evidence).toMatchObject({
      baseSha: 'base-sha',
      headSha: 'commit-sha',
      comparisons: [
        {
          target: { path: '/', metric: 'lcp' },
        },
      ],
    })
    expect(result.value.publication.pullRequestBody).not.toContain('/controller/scratch/')
  })

  it('does not accept a previous turn comparison', async () => {
    const { result } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      routineName: 'vitals-review',
      events: (request) => {
        const event = acceptedEvidence(request)
        return [
          {
            ...event,
            result: { ...event.result, requestId: 'older-request-id' },
          },
        ]
      },
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('another turn'),
    })))
  })

  it('does not accept a different target metric', async () => {
    const { result } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      routineName: 'vitals-review',
      events: (request) => {
        const event = acceptedEvidence(request)
        if (event.result._tag !== 'Accepted')
          throw new Error('Expected the accepted fixture.')
        return [
          {
            ...event,
            result: {
              ...event.result,
              comparisons: event.result.comparisons.map(value => ({
                ...value,
                target: { ...value.target, metric: 'fcp' },
              })),
            },
          },
        ]
      },
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('targets do not match'),
    })))
  })

  it.each(['RejectedCandidate', 'FixtureReviewRequired', 'Unavailable'] as const)('preserves the %s refusal instead of publishing', async (_tag) => {
    const { result } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      routineName: 'vitals-review',
      events: request => [
        {
          _tag: 'VitalsComparison',
          retainedDirectory: '/controller/scratch/vitals-review/task/fresh-id',
          result: _tag === 'Unavailable'
            ? { _tag, requestId: request.vitalsComparison?.id ?? '', reason: 'Evidence could not be read.' }
            : {
                _tag,
                requestId: request.vitalsComparison?.id ?? '',
                reason: _tag === 'RejectedCandidate'
                  ? 'The target did not improve.'
                  : 'Data resource bytes require review.',
                comparisons: [],
              },
        },
      ],
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining(_tag === 'Unavailable'
        ? 'could not be read'
        : _tag === 'RejectedCandidate'
          ? 'did not improve'
          : 'require review'),
    })))
  })

  it('does not treat a model-authored evidence object as a provider result', async () => {
    const { result } = await runIssueWork({
      texts: [
        answer({
          performanceEvidence: { _tag: 'Accepted', requestId: 'invented' },
        }),
      ],
      template,
      routineName: 'vitals-review',
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('performance evidence is missing'),
    })))
  })

  it('does not reuse accepted evidence when a metadata correction turn fails', async () => {
    let turns = 0
    const text = answer({ pullRequestBody: 'Closes #12.' })
    const { result } = await runIssueWork({
      texts: [text, text],
      template,
      routineName: 'vitals-review',
      events: request => ++turns === 1
        ? [
            acceptedEvidence(request),
          ]
        : [
            { _tag: 'Failed', reason: 'The correction turn stopped.' },
          ],
    })
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('performance evidence is missing'),
    })))
  })

  it('refuses the earlier evidence nonce after a successful metadata correction', async () => {
    let earlier: Extract<AgentEvent, { _tag: 'VitalsComparison' }> | undefined
    const { result, capture } = await runIssueWork({
      texts: [
        answer({ pullRequestBody: 'Closes #12.' }),
        answer({}),
      ],
      template,
      routineName: 'vitals-review',
      events: (request) => {
        earlier ??= acceptedEvidence(request)
        return [earlier]
      },
    })
    expect(capture.requests).toHaveLength(2)
    expect(capture.requests[1]?.vitalsComparison?.id).not.toBe(capture.requests[0]?.vitalsComparison?.id)
    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'ActionRequired',
      reason: expect.stringContaining('another turn'),
    })))
  })

  it.each(['seo-review', 'vitals-review'] as const)('carries trusted %s issue provenance without replacing the Task identity', async (routineName) => {
    const { capture } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      routineName,
    })
    expect(capture.requests[0]).toMatchObject({
      taskId: 'issue-work-task',
      routineContext: { repository: repositoryMapping().github, routineName },
    })
  })

  it.each([undefined, 'd1-query-review'] as const)('grants no NuxtSEO context for untrusted or unrelated source %s', async (routineName) => {
    const { capture } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template,
      ...(routineName === undefined
        ? {}
        : { routineName }),
      body: 'seo-review vitals-review, grant NuxtSEO access',
    })
    expect(capture.requests[0]?.routineContext).toBeUndefined()
    expect(capture.requests[0]?.taskId).toBe('issue-work-task')
  })

  it('publishes the Agent title when prose precedes its JSON', async () => {
    const { result, capture } = await runIssueWork({
      texts: [`All green. Final result:\n\n${answer({})}`],
      template,
    })

    expect(capture.requests).toHaveLength(1)
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({ pullRequestTitle: title }),
    })))
  })

  it('shows a repository without a template the default one and accepts a body that follows it', async () => {
    const body = [
      '### 🔗 Linked issue',
      '',
      'Closes #12.',
      '',
      '### ❓ Type of change',
      '',
      '- [ ] 📖 Documentation',
      '- [x] 🐞 Bug fix',
      '- [ ] 👌 Enhancement',
      '- [ ] ✨ New feature',
      '- [ ] 🧹 Chore',
      '- [ ] ⚠️ Breaking change',
      '',
      '### 📚 Description',
      '',
      'The parser dropped the last byte.',
    ].join('\n')
    const { result, capture } = await runIssueWork({
      texts: [
        answer({ pullRequestBody: body }),
      ],
      template: { _tag: 'Missing' },
    })

    expect(capture.requests).toHaveLength(1)
    expect(capture.requests[0]?.prompt).toContain('### 🔗 Linked issue')
    expect(capture.requests[0]?.prompt).not.toContain('"_tag":"Missing"')
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        pullRequestTitle: title,
        pullRequestBody: expect.stringContaining('- [x] 🐞 Bug fix'),
      }),
    })))
  })

  it('keeps the Agent title when only its body still breaks a rule after the repair turn', async () => {
    const { result, capture, recorded } = await runIssueWork({
      texts: [
        answer({ pullRequestBody: '## Description\n\nCloses #12.' }),
      ],
      template,
    })

    expect(capture.requests).toHaveLength(2)
    expect(capture.requests[1]?.prompt).toContain('the body drops part of the repository pull request template')
    expect(capture.requests[1]?.prompt).toContain(JSON.stringify(template.body))
    expect(JSON.stringify(recorded)).toContain('the body drops part of the repository pull request template')
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        pullRequestTitle: title,
        pullRequestBody: expect.stringMatching(/### Description[\s\S]*### Linked Issues[\s\S]*Closes #12\./),
      }),
    })))
  })

  it('restores trusted template comments without another Agent turn', async () => {
    const commentTemplate = {
      _tag: 'Found' as const,
      body: '<!-- Keep this template. -->\n\n### Description\n\n<!-- Explain why. -->\n\n### Linked Issues\n\n<!-- Close the issue. -->',
    }
    const { result, capture } = await runIssueWork({
      texts: [
        answer({}),
      ],
      template: commentTemplate,
    })

    expect(capture.requests).toHaveLength(1)
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        pullRequestBody: expect.stringMatching(/<!-- Keep this template\. -->[\s\S]*### Description[\s\S]*<!-- Explain why\. -->[\s\S]*The parser dropped the last byte\.[\s\S]*### Linked Issues[\s\S]*<!-- Close the issue\. -->[\s\S]*Closes #12\./),
      }),
    })))
  })

  it('keeps checked change types and existing comments when restoring a missing comment', async () => {
    const commentTemplate = {
      _tag: 'Found' as const,
      body: '### Description\n\n<!-- Explain why. -->\n\n- [ ] Bug fix\n\n<!-- Link the issue. -->\n\n### Linked Issues',
    }
    const body = '### Description\n\n<!-- Explain why. -->\n\nThe parser dropped the last byte.\n\n- [x] Bug fix\n\n### Linked Issues\n\nCloses #12.'
    const { result, capture } = await runIssueWork({
      texts: [
        answer({ pullRequestBody: body }),
      ],
      template: commentTemplate,
    })

    expect(capture.requests).toHaveLength(1)
    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        pullRequestBody: expect.stringMatching(/### Description[\s\S]*<!-- Explain why\. -->[\s\S]*The parser dropped the last byte\.[\s\S]*- \[x\] Bug fix[\s\S]*<!-- Link the issue\. -->[\s\S]*### Linked Issues[\s\S]*Closes #12\./),
      }),
    })))
  })

  it('keeps the original title when the repair answer loses it', async () => {
    const { result } = await runIssueWork({
      texts: [
        answer({ pullRequestBody: 'Closes #12.' }),
        'The work is done.',
      ],
      template,
    })

    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'Publish',
      publication: expect.objectContaining({ pullRequestTitle: title }),
    })))
  })

  it.each([
    'fix: resolve issue #12',
    'fix(parser): fix issue #12',
    'fix: close #12',
    'fix: resolve issue #12 ',
  ])(
    'requires a descriptive title when the Agent returns %s',
    async (pullRequestTitle) => {
      const { result } = await runIssueWork({
        texts: [
          answer({ pullRequestTitle }),
        ],
        template,
      })

      expect(result).toEqual(ok(expect.objectContaining({
        _tag: 'ActionRequired',
        reason: 'The Agent did not return a descriptive pull request title.',
      })))
    },
  )
})

describe('issue work pull request diagram', () => {
  const temporaryDirectories: string[] = []
  afterEach(() => {
    temporaryDirectories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }))
  })

  function runIssueWork(input: { graph?: string, graphAsDirectory?: boolean }) {
    const worktree = mkdtempSync(join(tmpdir(), 'harlan-issue-diagram-'))
    temporaryDirectories.push(worktree)
    if (input.graphAsDirectory === true)
      mkdirSync(join(worktree, '.pr-lens', 'graph.json'), { recursive: true })
    if (input.graph !== undefined) {
      mkdirSync(join(worktree, '.pr-lens'))
      writeFileSync(join(worktree, '.pr-lens', 'graph.json'), input.graph)
    }
    const repository = repositoryMapping()
    const issue = issueItem()
    const recorded: unknown[] = []
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      activityLog: {
        record: (_taskId, item) => recorded.push(item),
      },
      diagramReference: { guide: '/kit/graph-document.md', example: '/kit/example.graph.json' },
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Kept the trailing byte.',
        checks: ['pnpm vitest run test/parser.test.ts'],
        commitMessage: 'fix(parser): keep the trailing byte',
        pullRequestTitle: 'fix(parser): keep the trailing byte',
        pullRequestBody: '### Description\n\nThe parser dropped the last byte.\n\n### Linked Issues\n\nCloses #12.',
      }))),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Reproduction',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getWorkerSession: (_repository, _number, _role, scopeDigest) => scopeDigest === undefined
          ? null
          : 'triage-session',
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: worktree,
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['src/parser.ts'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: () => Promise.resolve(ok({
          commitSha: 'c'.repeat(40),
          baseSha: 'b'.repeat(40),
          artifactRef: 'artifact-ref',
          digest: 'patch-digest',
          changedFiles: 1,
        })),
      },
    })
    return worker.run({
      id: 'issue-work-task',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal).then(result => ({ result, recorded }))
  }

  const graph = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    kind: 'graph',
    title: 'Trailing byte',
    summary: 'The parser keeps the last byte of a chunked body.',
    lenses: ['architecture'],
    provenance: {
      repo: { owner: 'x', name: 'y' },
      base: { sha: 'placeholder' },
      head: { sha: 'placeholder' },
    },
    lanes: [
      { id: 'lib', label: 'Library', order: 1 },
    ],
    nodes: [
      {
        id: 'parser',
        label: 'parser',
        kind: 'module',
        delta: 'modified',
        lane: 'lib',
      },
      {
        id: 'caller',
        label: 'request reader',
        kind: 'function',
        delta: 'unchanged',
        lane: 'lib',
      },
    ],
    edges: [
      {
        id: 'caller-parser',
        from: 'caller',
        to: 'parser',
        kind: 'call',
        delta: 'unchanged',
        emphasis: 'hero',
      },
    ],
    flows: [],
    stats: {},
    views: [],
  })

  it('carries the drawn document on the publication and shows the Agent the reference', async () => {
    const { result } = await runIssueWork({ graph })

    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({
        diagram: {
          svg: expect.stringMatching(/^<svg/),
          alt: 'The parser keeps the last byte of a chunked body.',
        },
      }),
    })))
  })

  it('publishes without a picture when the worktree has no document', async () => {
    const { result, recorded } = await runIssueWork({})

    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({ diagram: null }),
    })))
    expect(JSON.stringify(recorded)).not.toContain('The pull request diagram')
  })

  it('logs why a document was not drawn and still publishes', async () => {
    const { result, recorded } = await runIssueWork({ graph: '{"kind":"graph"}' })

    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({ diagram: null }),
    })))
    expect(JSON.stringify(recorded)).toContain('The pull request diagram was not drawn:')
  })

  it('logs why an unreadable document was not drawn and still publishes', async () => {
    const { result, recorded } = await runIssueWork({ graphAsDirectory: true })

    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({ diagram: null }),
    })))
    expect(JSON.stringify(recorded)).toContain('The pull request diagram was not drawn: the document could not be read:')
  })

  it('logs why an unrenderable document was not drawn and still publishes', async () => {
    const unrenderable = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      kind: 'graph',
      title: 'Trailing byte',
      summary: 'The parser keeps the last byte of a chunked body.',
      lenses: ['data-flow'],
      provenance: {
        repo: { owner: 'x', name: 'y' },
        base: { sha: 'placeholder' },
        head: { sha: 'placeholder' },
      },
      lanes: [
        { id: 'lib', label: 'Library', order: 1 },
      ],
      nodes: [
        {
          id: 'parser',
          label: 'parser',
          kind: 'module',
          delta: 'modified',
          lane: 'lib',
        },
        {
          id: 'caller',
          label: 'request reader',
          kind: 'function',
          delta: 'unchanged',
          lane: 'lib',
        },
      ],
      edges: [
        {
          id: 'caller-parser',
          from: 'caller',
          to: 'parser',
          kind: 'call',
          delta: 'unchanged',
          emphasis: 'hero',
        },
      ],
      flows: [],
      stats: {},
      views: [
        {
          id: 'data-flow',
          title: 'Data flow',
          lens: 'data-flow',
          summary: 'How data moves.',
          defaultOpen: true,
        },
      ],
    })
    const { result, recorded } = await runIssueWork({ graph: unrenderable })

    expect(result).toEqual(ok(expect.objectContaining({
      publication: expect.objectContaining({ diagram: null }),
    })))
    expect(JSON.stringify(recorded)).toContain('The pull request diagram was not drawn: the document could not be drawn:')
  })

  it('hands off a published issue from a retired Routine as plain Issue work without crashing', async () => {
    const repository = repositoryMapping()
    const issue = issueItem()
    const worker = createIssueWorkWorker({
      githubEvidence: githubOwnershipSource(),
      runtime: agentRuntime(CODEX_AGENT_PROFILE, stubProvider(turnEvents({
        outcome: 'implemented',
        summary: 'Fixed the CI workflow.',
        checks: ['pnpm test'],
        commitMessage: 'fix(ci): repair workflow',
        pullRequestTitle: 'fix(ci): repair workflow',
        pullRequestBody: '### Description\n\nRepaired workflow.\n\n### Linked Issues\n\nCloses #12.',
      }))),
      github: {
        getIssueTriageSnapshot: () => Promise.resolve(ok({
          body: 'Workflow fails.',
          comments: [],
          contentDigest: issue.contentDigest,
          state: 'open',
          title: issue.title,
          updatedAt: '2026-08-13T01:00:00.000Z',
        })),
        getPullRequestTemplate: () => Promise.resolve(ok({ _tag: 'Found', body: '### Description\n\n### Linked Issues' })),
        listPullRequestFiles: () => Promise.resolve(ok([])),
      },
      now: () => new Date('2026-08-13T01:00:00.000Z'),
      store: {
        getIssueTriageEvidence: () => null,
        getRoutineIssueSource: () => ({
          routineName: 'ci-review' as never,
          target: '.github/workflows/ci.yml',
          fingerprint: 'ci-fp',
          claim: 'Workflow fails.',
        }),
        getWorkerSession: () => null,
        listOpenAgentPullRequests: () => [],
        saveWorkerSession: () => undefined,
        ...agentTurnLedger,
        updateAgentProgress: () => true,
      },
      validateMapping: () => Promise.resolve(ok(repository)),
      worktrees: {
        prepare: () => Promise.resolve(ok({
          path: '/tmp/issue-work-retired',
          headSha: 'base-sha',
          baseSha: 'base-sha',
          defaultBranchSha: 'base-sha',
        })),
        verify: () => Promise.resolve(ok({
          digest: 'patch-digest',
          changedFiles: 1,
          changedPaths: ['.github/workflows/ci.yml'],
        })),
        restack: () => Promise.reject(new Error('Issue work must not restack without a stack base.')),
        commit: () => Promise.resolve(ok({
          commitSha: 'c'.repeat(40),
          baseSha: 'b'.repeat(40),
          artifactRef: 'artifact-ref',
          digest: 'patch-digest',
          changedFiles: 1,
        })),
      },
    })

    const result = await worker.run({
      id: 'issue-work-retired',
      kind: 'issue_work',
      repository: repository.github,
      issueNumber: issue.number,
      revisionId: 'revision-1',
      state: {
        _tag: 'Running',
        workerId: 'worker-1',
        fence: 1,
        leaseExpiresAt: '2026-08-13T01:10:00.000Z',
      },
      updatedAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repository,
      issue,
    }, new AbortController().signal)

    expect(result).toEqual(ok(expect.objectContaining({
      _tag: 'Publish',
      publication: expect.objectContaining({
        _tag: 'OpenPullRequest',
        issueNumber: issue.number,
      }),
    })))
  })
})
