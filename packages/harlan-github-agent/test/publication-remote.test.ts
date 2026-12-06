import type { GitHubPullRequestPublisher } from '../src/github.ts'
import type { ClaimedPublicationCommand } from '../src/types.ts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPublicationScheduler } from '../src/publication-scheduler.ts'
import { err, ok } from '../src/result.ts'
import { createGitPublicationRemote } from '../src/worktree.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

const temporaryDirectories: string[] = []

afterEach(() => {
  temporaryDirectories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }))
})

function git(checkout: string, ...args: string[]): string {
  return execFileSync('git', [
    '-c',
    'credential.helper=',
    '-c',
    'core.hooksPath=/dev/null',
    '-C',
    checkout,
    ...args,
  ], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    },
  }).trim()
}

/** The change identity the controller signs: exact NUL records and full blob names. */
function contentDigest(checkout: string, from: string, to: string): string {
  const output = execFileSync('git', [
    '-c',
    'credential.helper=',
    '-c',
    'core.hooksPath=/dev/null',
    '-C',
    checkout,
    'diff',
    '--raw',
    '-z',
    '--no-abbrev',
    '--no-renames',
    from,
    to,
  ], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    },
  })
  return createHash('sha256').update(output).digest('hex')
}

function fixture(changedPath = 'base.txt'): { bare: string, checkout: string, command: Extract<ClaimedPublicationCommand, { _tag: 'UpdatePullRequest' }>, expectedHeadSha: string, root: string } {
  const root = mkdtempSync(join(tmpdir(), 'harlan-publication-'))
  temporaryDirectories.push(root)
  const bare = join(root, 'remote.git')
  const checkout = join(root, 'checkout')
  execFileSync('git', ['init', '--bare', bare])
  execFileSync('git', ['clone', bare, checkout])
  git(checkout, 'config', 'user.name', 'Test Agent')
  git(checkout, 'config', 'user.email', 'agent@example.com')
  git(checkout, 'checkout', '-b', 'fix/conflict')
  writeFileSync(join(checkout, 'file.txt'), 'base\n')
  git(checkout, 'add', 'file.txt')
  git(checkout, 'commit', '-m', 'base')
  git(checkout, 'push', 'origin', 'fix/conflict')
  const expectedHeadSha = git(checkout, 'rev-parse', 'HEAD')
  git(checkout, 'checkout', '-b', 'main')
  mkdirSync(join(checkout, changedPath, '..'), { recursive: true })
  writeFileSync(join(checkout, changedPath), 'base change\n')
  git(checkout, 'add', changedPath)
  git(checkout, 'commit', '-m', 'base change')
  const baseSha = git(checkout, 'rev-parse', 'HEAD')
  git(checkout, 'push', 'origin', 'main')
  git(checkout, 'checkout', 'fix/conflict')
  git(checkout, 'merge', '--no-ff', 'main', '-m', 'chore: resolve merge conflicts')
  const commitSha = git(checkout, 'rev-parse', 'HEAD')
  const artifactRef = 'refs/harlan-github-agent/publications/task-1'
  const controller = join(root, 'repositories', 'harlan-zw__example.git')
  mkdirSync(join(root, 'repositories'))
  execFileSync('git', [
    'clone',
    '--bare',
    checkout,
    controller,
  ])
  git(controller, 'update-ref', artifactRef, commitSha)
  const patchDigest = contentDigest(controller, expectedHeadSha, commitSha)
  return {
    bare,
    checkout,
    expectedHeadSha,
    root,
    command: {
      _tag: 'UpdatePullRequest',
      id: 'publication-1',
      taskId: 'task-1',
      taskKind: 'resolve_conflict',
      repository: 'harlan-zw/example',
      pullRequestNumber: 1,
      commitSha,
      baseSha,
      baseRef: 'main',
      expectedHeadSha,
      headRef: 'fix/conflict',
      artifactRef,
      patchDigest,
      changedFiles: 1,
      outcomeUnknown: false,
      workerId: 'publisher-1',
      fence: 1,
      leaseExpiresAt: '2026-08-13T01:00:00.000Z',
      repositoryMapping: repositoryMapping({ checkout }),
    },
  }
}

describe('controller pull request Review handoff', () => {
  function command(taskKind: 'issue_work' | 'baseline_repair' | 'review_fix'): Extract<ClaimedPublicationCommand, { _tag: 'OpenPullRequest' }> {
    const common = {
      id: 'publication-1',
      taskId: 'task-1',
      repository: 'harlan-zw/example',
      repositoryMapping: repositoryMapping(),
      commitSha: 'b'.repeat(40),
      baseSha: 'a'.repeat(40),
      baseRef: 'main',
      expectedHeadSha: 'a'.repeat(40),
      headRef: 'fix/issue-12',
      artifactRef: 'refs/harlan-github-agent/publications/task-1',
      patchDigest: 'c'.repeat(64),
      changedFiles: 1,
      outcomeUnknown: false,
      workerId: 'publisher-1',
      fence: 1,
      leaseExpiresAt: '2126-01-01T00:00:00Z',
      pullRequestTitle: 'fix: correct a defect',
      pullRequestBody: 'Corrects a defect.',
    }
    return taskKind === 'issue_work'
      ? {
          ...common,
          _tag: 'OpenPullRequest',
          taskKind,
          issueNumber: 12,
          diagram: null,
        }
      : {
          ...common,
          _tag: 'OpenPullRequest',
          taskKind,
          pullRequestNumber: 24,
        }
  }

  function publisher(requests: Parameters<GitHubPullRequestPublisher['ensurePullRequest']>[0][]) {
    return createGitPublicationRemote({
      root: '/unused',
      tokens: {
        getToken: async () => { throw new Error('Finalization cannot push a branch.') },
        invalidate: () => undefined,
      },
      github: {
        getPullRequest: async () => { throw new Error('Finalization uses the publication adapter.') },
        hasOpenPullRequestForBranch: async () => { throw new Error('The branch is already published.') },
        isBranchProtected: async () => { throw new Error('Authority is checked before finalization.') },
      },
      pullRequests: {
        ensurePullRequest: async (input) => {
          requests.push(input)
          return ok({
            number: 31,
            url: 'https://github.com/harlan-zw/example/pull/31',
            diagram: { _tag: 'None' },
          })
        },
      },
    })
  }

  it.each([
    [
      'issue_work',
      ['harlan-agent-review'],
    ],
    [
      'baseline_repair',
      ['harlan-agent-review', 'harlan-agent-baseline-repair'],
    ],
    [
      'review_fix',
      ['harlan-agent-review'],
    ],
  ] as const)('requests Review for a controller-published %s pull request', async (taskKind, labels) => {
    const requests: Parameters<GitHubPullRequestPublisher['ensurePullRequest']>[0][] = []
    const publication = command(taskKind)

    const result = await publisher(requests).finalize(publication, new AbortController().signal)

    expect(result).toEqual(ok({ evidence: 'Opened pull request #31: https://github.com/harlan-zw/example/pull/31.', pullRequestNumber: 31 }))
    expect(requests.map(input => ({
      head: input.expectedHeadSha,
      labels: input.labels?.map(label => label.name),
    })))
      .toEqual([
        { head: publication.commitSha, labels },
      ])
  })

  it('respects disabled repository Review while retaining the Baseline repair label', async () => {
    const requests: Parameters<GitHubPullRequestPublisher['ensurePullRequest']>[0][] = []
    const publication = command('baseline_repair')

    await publisher(requests).finalize({
      ...publication,
      repositoryMapping: { ...publication.repositoryMapping, pullRequestReview: false },
    }, new AbortController().signal)

    expect(requests.flatMap(input => input.labels?.map(label => label.name) ?? [])).toEqual(['harlan-agent-baseline-repair'])
  })

  it.each(['review_fix', 'resolve_conflict'] as const)('does not grant a new Review when %s updates an existing pull request', async (taskKind) => {
    const requests: Parameters<GitHubPullRequestPublisher['ensurePullRequest']>[0][] = []
    const publication = {
      ...command('review_fix'),
      _tag: 'UpdatePullRequest' as const,
      taskKind,
      pullRequestNumber: 24,
    }

    expect(await publisher(requests).finalize(publication, new AbortController().signal)).toEqual(ok({ evidence: `Published ${publication.commitSha}.` }))
    expect(requests).toEqual([])
  })
})

describe('dependency update Auto merge label on publication', () => {
  const manifest = (h3: string) => `${JSON.stringify({
    name: 'example',
    dependencies: { h3 },
  }, null, 2)}\n`
  // The padding takes a real lockfile past execFile's 1 MiB output limit.
  const lockfile = (h3: string) => `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      h3:\n        specifier: ^${h3}\n        version: ${h3}\n# ${'x'.repeat(1_200_000)}\n`

  /** A controller repository holding one base commit and the published Issue work commit. */
  function published(files: Record<string, string>, combinedIssueNumbers: readonly number[]): { root: string, command: Extract<ClaimedPublicationCommand, { _tag: 'OpenPullRequest' }> } {
    const root = mkdtempSync(join(tmpdir(), 'harlan-dependency-label-'))
    temporaryDirectories.push(root)
    const checkout = join(root, 'checkout')
    git(root, 'init', '-b', 'main', checkout)
    git(checkout, 'config', 'user.name', 'Test Agent')
    git(checkout, 'config', 'user.email', 'agent@example.com')
    writeFileSync(join(checkout, 'package.json'), manifest('^2.1.0'))
    writeFileSync(join(checkout, 'pnpm-lock.yaml'), lockfile('2.1.0'))
    git(checkout, 'add', '-A')
    git(checkout, 'commit', '-m', 'base')
    const baseSha = git(checkout, 'rev-parse', 'HEAD')
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(checkout, path, '..'), { recursive: true })
      writeFileSync(join(checkout, path), content)
    }
    git(checkout, 'add', '-A')
    git(checkout, 'commit', '-m', 'chore(deps): update dependencies')
    const commitSha = git(checkout, 'rev-parse', 'HEAD')
    mkdirSync(join(root, 'repositories'))
    execFileSync('git', [
      'clone',
      '--quiet',
      '--bare',
      checkout,
      join(root, 'repositories', 'harlan-zw__example.git'),
    ])
    return {
      root,
      command: {
        _tag: 'OpenPullRequest',
        taskKind: 'issue_work',
        issueNumber: 12,
        ...(combinedIssueNumbers.length === 0
          ? {}
          : { combinedIssueNumbers }),
        diagram: null,
        id: 'publication-1',
        taskId: 'task-1',
        repository: 'harlan-zw/example',
        repositoryMapping: repositoryMapping(),
        commitSha,
        baseSha,
        baseRef: 'main',
        expectedHeadSha: baseSha,
        headRef: 'fix/issue-12',
        artifactRef: 'refs/harlan-github-agent/publications/task-1',
        patchDigest: 'c'.repeat(64),
        changedFiles: Object.keys(files).length,
        outcomeUnknown: false,
        workerId: 'publisher-1',
        fence: 1,
        leaseExpiresAt: '2126-01-01T00:00:00Z',
        pullRequestTitle: 'chore(deps): update dependencies',
        pullRequestBody: 'Updates dependencies.',
      },
    }
  }

  it.each([
    [
      'a clean update',
      ['dependency-updates'],
      {
        'package.json': manifest('^2.3.0'),
        'pnpm-lock.yaml': lockfile('2.3.0'),
      },
      true,
      ' Auto merge label added. Every changed file is a package manifest or lockfile, and every version stays inside its major.',
    ],
    [
      'a migration',
      ['dependency-updates'],
      {
        'package.json': manifest('^2.3.0'),
        'src/module.ts': 'export {}\n',
      },
      false,
      ' Auto merge label not added. src/module.ts is not a package manifest or lockfile.',
    ],
    [
      'a major update',
      ['dependency-updates'],
      {
        'package.json': manifest('^3.0.0'),
      },
      false,
      ' Auto merge label not added. package.json: h3 moves from ^2.1.0 to ^3.0.0, a new major version.',
    ],
    [
      'a lockfile major',
      ['dependency-updates'],
      {
        'pnpm-lock.yaml': lockfile('3.0.0'),
      },
      false,
      ' Auto merge label not added. pnpm-lock.yaml importer .: h3 moves from 2.1.0 to 3.0.0, a new major version.',
    ],
    [
      'another Routine',
      ['seo-review'],
      {
        'package.json': manifest('^2.3.0'),
      },
      false,
      '',
    ],
    [
      'a Batch with another Routine\'s issue',
      ['dependency-updates', 'seo-review'],
      {
        'package.json': manifest('^2.3.0'),
      },
      false,
      ' Auto merge label not added. The pull request closes an issue the dependency-updates Routine did not file.',
    ],
  ] as const)('decides the label for %s from the published commit', async (_case, routines, files, labelled, evidence) => {
    // Issue 12 is the primary issue. A Batch adds issues 13 onward.
    const { root, command } = published(files, routines.slice(1).map((_, index) => 13 + index))
    const requests: Parameters<GitHubPullRequestPublisher['ensurePullRequest']>[0][] = []
    const remote = createGitPublicationRemote({
      root,
      tokens: {
        getToken: async () => { throw new Error('Finalization cannot push a branch.') },
        invalidate: () => undefined,
      },
      github: {
        getPullRequest: async () => { throw new Error('Finalization uses the publication adapter.') },
        hasOpenPullRequestForBranch: async () => { throw new Error('The branch is already published.') },
        isBranchProtected: async () => { throw new Error('Authority is checked before finalization.') },
      },
      pullRequests: {
        ensurePullRequest: async (input) => {
          requests.push(input)
          return ok({
            number: 31,
            url: 'https://github.com/harlan-zw/example/pull/31',
            diagram: { _tag: 'None' },
          })
        },
      },
      routineIssueSource: (_repository, issueNumber) => {
        const routineName = routines[issueNumber - 12]
        return routineName === undefined
          ? null
          : {
              routineName,
              target: 'package.json',
              fingerprint: `${routineName}:${issueNumber}`,
              claim: 'Update dependencies.',
            }
      },
    })

    const result = await remote.finalize(command, new AbortController().signal)

    expect(result).toEqual(ok({ evidence: `Opened pull request #31: https://github.com/harlan-zw/example/pull/31.${evidence}`, pullRequestNumber: 31 }))
    expect(requests.flatMap(input => input.labels?.map(label => label.name) ?? []))
      .toEqual(labelled
        ? ['harlan-agent-review', 'harlan-agent-auto-merge']
        : ['harlan-agent-review'])
  })
})

describe('git publication remote', () => {
  it.each(['retarget', 'resolved', 'author'] as const)('rejects selected Repair changed during final preparation: %s', async (mode) => {
    const { bare, checkout, command, root } = fixture()
    const controller = join(root, 'repositories', 'harlan-zw__example.git')
    git(checkout, 'reset', '--hard', command.expectedHeadSha)
    writeFileSync(join(checkout, 'repair.txt'), 'repair\n')
    git(checkout, 'add', 'repair.txt')
    git(checkout, 'commit', '-m', 'fix: repair')
    const commitSha = git(checkout, 'rev-parse', 'HEAD')
    git(controller, 'fetch', checkout, 'HEAD')
    git(controller, 'update-ref', command.artifactRef, commitSha)
    const repair = {
      ...command,
      taskKind: 'review_fix' as const,
      selectedFinding: true as const,
      commitSha,
      patchDigest: contentDigest(controller, command.expectedHeadSha, commitSha),
    }
    let baseRef = 'main'
    let resolved = false
    let authorized = false
    let claimed = false
    const remote = createGitPublicationRemote({
      root,
      remoteUrl: () => bare,
      github: {
        getPullRequest: async () => ok(pullRequestItem({
          headSha: repair.expectedHeadSha,
          headRef: repair.headRef,
          baseRef,
          mergeState: 'clean',
        })),
        isBranchProtected: async () => ok(false),
        hasOpenPullRequestForBranch: async () => ok(false),
      },
      tokens: {
        getToken: async () => {
          if (mode === 'resolved' && authorized)
            resolved = true
          return ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })
        },
        invalidate: () => undefined,
      },
    })
    const scheduler = createPublicationScheduler({
      intervalMilliseconds: 60_000,
      leaseMilliseconds: 60_000,
      now: () => new Date('2026-08-13T00:00:00.000Z'),
      onError: (error) => {
        throw error
      },
      workerId: 'publisher',
      store: {
        claimNextPublication: () => {
          if (claimed)
            return null
          claimed = true
          return repair
        },
        authorizePublication: () => {
          authorized = true
          return !resolved
        },
        heartbeatPublication: () => !resolved,
        completePublication: () => true,
        deferPublication: () => true,
        failPublication: () => 'Rejected',
        supersedePublication: () => true,
      },
      beforeAuthorize: async () => {
        if (mode === 'retarget')
          baseRef = 'next'
        if (mode === 'author')
          repair.repositoryMapping = { ...repair.repositoryMapping, writablePullRequestAuthors: [] }
        return ok(undefined)
      },
      publisher: remote,
    })
    await scheduler.runNow()
    await scheduler.stop()
    expect(git(bare, 'rev-parse', `refs/heads/${command.headRef}`)).toBe(command.expectedHeadSha)
  })

  it('rejects a rewound contributor branch without restoring withdrawn commits', async () => {
    const { bare, checkout, command, root } = fixture()
    const controller = join(root, 'repositories', 'harlan-zw__example.git')
    // The approved head has a parent, and Repair is a verified descendant.
    git(checkout, 'checkout', 'main')
    const expectedHeadSha = git(checkout, 'rev-parse', 'HEAD')
    git(bare, 'update-ref', `refs/heads/${command.headRef}`, expectedHeadSha)
    writeFileSync(join(checkout, 'repair.txt'), 'repair\n')
    git(checkout, 'add', 'repair.txt')
    git(checkout, 'commit', '-m', 'fix: repair')
    const commitSha = git(checkout, 'rev-parse', 'HEAD')
    git(controller, 'fetch', checkout, 'HEAD')
    git(controller, 'update-ref', command.artifactRef, commitSha)
    const repair = {
      ...command,
      taskKind: 'review_fix' as const,
      expectedHeadSha,
      commitSha,
      patchDigest: contentDigest(controller, expectedHeadSha, commitSha),
    }
    const remote = createGitPublicationRemote({
      root,
      remoteUrl: () => bare,
      github: {
        getPullRequest: async () => ok(pullRequestItem({ headSha: expectedHeadSha, headRef: repair.headRef, mergeState: 'clean' })),
        isBranchProtected: async () => ok(false),
        hasOpenPullRequestForBranch: async () => ok(false),
      },
      tokens: {
        getToken: async () => {
          // Credentials are acquired after artifact validation, before Git sends the update.
          git(bare, 'update-ref', `refs/heads/${repair.headRef}`, command.expectedHeadSha)
          return ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })
        },
        invalidate: () => undefined,
      },
    })
    expect((await remote.push(repair, new AbortController().signal))._tag).toBe('Err')
    expect(git(bare, 'rev-parse', `refs/heads/${command.headRef}`)).toBe(command.expectedHeadSha)
  })

  it.each([
    [
      'fork workflow merge',
      'contributor/example',
      '.github/workflows/ci.yml',
      'maintainer',
    ],
    [
      'fork source merge',
      'contributor/example',
      'base.txt',
      'app',
    ],
    [
      'owned workflow merge',
      'harlan-zw/example',
      '.github/workflows/ci.yml',
      'app',
    ],
  ])('publishes a %s with the permitted account', async (_scenario, headRepository, changedPath, account) => {
    const { bare, command, root } = fixture(changedPath)
    const conflict = { ...command, headRepository }
    const requested: string[] = []
    const provider = (name: string) => ({
      getToken: () => {
        requested.push(name)
        return name === account
          ? Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' }))
          : Promise.resolve(err({ repository: command.repository, message: 'This account cannot publish the change.' }))
      },
      invalidate: () => undefined,
    })
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok(pullRequestItem({
          number: 1,
          headSha: command.expectedHeadSha,
          headRepository,
          headRef: command.headRef,
          maintainerCanModify: true,
        }))),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: provider('app'),
      forkWorkflowTokens: provider('maintainer'),
    })
    const signal = new AbortController().signal

    expect(await remote.validateAuthority(conflict, signal)).toEqual(ok(undefined))
    expect(await remote.push(conflict, signal)).toEqual(ok(undefined))
    expect(git(bare, 'rev-parse', 'refs/heads/fix/conflict')).toBe(command.commitSha)
    expect(requested).toEqual([account, account])
  })

  it('refuses a fork workflow merge after the contributor disables maintainer edits', async () => {
    const { bare, command, root } = fixture('.github/workflows/ci.yml')
    const conflict = { ...command, headRepository: 'contributor/example' }
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok(pullRequestItem({
          number: 1,
          headSha: command.expectedHeadSha,
          headRepository: conflict.headRepository,
          headRef: command.headRef,
          maintainerCanModify: false,
        }))),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.reject(new Error('No write credential is permitted.')),
        invalidate: () => undefined,
      },
      forkWorkflowTokens: {
        getToken: () => Promise.reject(new Error('No maintainer credential is permitted.')),
        invalidate: () => undefined,
      },
    })

    expect(await remote.validateAuthority(conflict, new AbortController().signal))
      .toEqual(err('The pull request no longer authorizes publication.'))
    expect(git(bare, 'rev-parse', 'refs/heads/fix/conflict')).toBe(command.expectedHeadSha)
  })

  it.each([
    ['a source patch', 'base.txt', 'contents_write'],
    ['a workflow patch', '.github/workflows/ci.yml', 'workflows_write'],
  ])('requests the narrow token for %s', async (_scenario, changedPath, expectedAccess) => {
    const { bare, command, root } = fixture(changedPath)
    const requested: string[] = []
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.reject(new Error('Not needed.')),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.reject(new Error('Not needed.')),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: (_repository, access) => {
          requested.push(access)
          return Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' }))
        },
        invalidate: () => undefined,
      },
    })

    expect(await remote.push(command, new AbortController().signal)).toEqual(ok(undefined))
    expect(requested).toEqual([expectedAccess])
  })

  it('allows issue publication after the default branch advances', async () => {
    const { bare, command, expectedHeadSha, root } = fixture()
    const stacked: Extract<ClaimedPublicationCommand, { _tag: 'OpenPullRequest' }> = {
      ...command,
      _tag: 'OpenPullRequest',
      taskKind: 'issue_work',
      issueNumber: 30,
      headRef: 'fix/issue-30',
      // The tip of `fix/conflict`, which this pull request stacks on.
      baseRef: 'fix/conflict',
      baseSha: expectedHeadSha,
      pullRequestTitle: 'fix: broken thing',
      pullRequestBody: 'Closes #30.',
      diagram: null,
    }
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.reject(new Error('An OpenPullRequest reads no pull request by number.')),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    expect(await remote.validateAuthority(stacked, new AbortController().signal)).toEqual(ok(undefined))
    // A reviewed sibling may merge while this issue is being implemented.
    expect(await remote.validateAuthority({ ...stacked, baseRef: 'main' }, new AbortController().signal))
      .toEqual(ok(undefined))
  })

  it('refuses to rewrite a branch that already has an open pull request', async () => {
    const { bare, command, root } = fixture()
    const open: Extract<ClaimedPublicationCommand, { _tag: 'OpenPullRequest' }> = {
      ...command,
      _tag: 'OpenPullRequest',
      taskKind: 'baseline_repair',
      pullRequestTitle: 'fix(ci): repair the default branch',
      pullRequestBody: 'Repairs default branch CI.',
    }
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.reject(new Error('An OpenPullRequest reads no pull request by number.')),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(true)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    expect(await remote.validateAuthority(open, new AbortController().signal))
      .toEqual({ _tag: 'Err', error: 'An open pull request already uses this branch.' })
  })

  it('replaces its own leftover branch when it opens a pull request', async () => {
    const { bare, checkout, command, root } = fixture()
    const controller = join(root, 'repositories', 'harlan-zw__example.git')
    git(checkout, 'checkout', 'main')
    writeFileSync(join(checkout, 'stale.txt'), 'stale\n')
    git(checkout, 'add', 'stale.txt')
    git(checkout, 'commit', '-m', 'stale attempt')
    // A branch left behind by an attempt that never opened a pull request.
    const staleSha = git(checkout, 'rev-parse', 'HEAD')
    git(checkout, 'push', 'origin', `${staleSha}:refs/heads/fix/baseline-ci`)
    expect(git(bare, 'rev-parse', 'refs/heads/fix/baseline-ci')).toBe(staleSha)
    git(checkout, 'reset', '--hard', command.baseSha)
    writeFileSync(join(checkout, 'repair.txt'), 'repair\n')
    git(checkout, 'add', 'repair.txt')
    git(checkout, 'commit', '-m', 'fix(ci): repair the default branch')
    const repairSha = git(checkout, 'rev-parse', 'HEAD')
    git(controller, 'fetch', checkout, '+refs/heads/*:refs/remotes/checkout/*')
    const artifactRef = 'refs/harlan-github-agent/publications/baseline'
    git(controller, 'update-ref', artifactRef, repairSha)
    const open: Extract<ClaimedPublicationCommand, { _tag: 'OpenPullRequest' }> = {
      ...command,
      _tag: 'OpenPullRequest',
      taskKind: 'baseline_repair',
      pullRequestTitle: 'fix(ci): repair the default branch',
      pullRequestBody: 'Repairs default branch CI.',
      commitSha: repairSha,
      expectedHeadSha: command.baseSha,
      headRef: 'fix/baseline-ci',
      artifactRef,
      patchDigest: contentDigest(controller, command.baseSha, repairSha),
      changedFiles: 1,
    }
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.reject(new Error('An OpenPullRequest reads no pull request by number.')),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    expect(await remote.push(open, new AbortController().signal)).toEqual(ok(undefined))
    expect(git(bare, 'rev-parse', 'refs/heads/fix/baseline-ci')).toBe(repairSha)
  })

  it.each(['main', 'next'])('checks the live Repair base ref after staging: %s', async (baseRef) => {
    const { bare, checkout, command, root } = fixture()
    const repair = {
      ...command,
      repositoryMapping: { ...command.repositoryMapping, ownership: 'maintained' as const },
      taskKind: 'review_fix' as const,
    }
    git(checkout, 'checkout', 'main')
    writeFileSync(join(checkout, 'later.txt'), 'later base change\n')
    git(checkout, 'add', 'later.txt')
    git(checkout, 'commit', '-m', 'later base change')
    git(checkout, 'push', 'origin', 'main')
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok(pullRequestItem({
          repository: repair.repository,
          number: 1,
          baseSha: repair.baseSha,
          headSha: repair.expectedHeadSha,
          headRepository: repair.repository,
          headRef: repair.headRef,
          mergeState: 'clean',
          baseRef,
        }))),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    const authority = await remote.validateAuthority(repair, new AbortController().signal)
    expect(authority._tag).toBe(baseRef === 'main'
      ? 'Ok'
      : 'Err')
  })

  it('publishes an approved repair to a modifiable contributor branch', async () => {
    const { bare, command, root } = fixture()
    const headRepository = 'contributor/example'
    const repair = { ...command, taskKind: 'review_fix' as const, headRepository }
    const remotes: string[] = []
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok({
          ...pullRequestItem({
            author: 'contributor',
            repository: repair.repository,
            number: 1,
            baseSha: repair.baseSha,
            headSha: repair.expectedHeadSha,
            headRepository,
            headRef: repair.headRef,
            mergeState: 'clean',
          }),
          maintainerCanModify: true,
        })),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.reject(new Error('External branch protection is enforced by GitHub.')),
      },
      remoteUrl: (repository) => {
        remotes.push(repository)
        return bare
      },
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })
    const signal = new AbortController().signal

    expect(await remote.validateAuthority(repair, signal)).toEqual(ok(undefined))
    expect(await remote.getHeadSha(repair, signal)).toEqual(ok(repair.expectedHeadSha))
    expect(remotes).toContain(headRepository)
  })

  it('publishes conflict resolution to a modifiable contributor branch', async () => {
    const { bare, command, root } = fixture()
    const headRepository = 'contributor/example'
    const conflict = { ...command, headRepository }
    const remotes: string[] = []
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok({
          ...pullRequestItem({
            author: 'contributor',
            repository: conflict.repository,
            number: 1,
            baseSha: conflict.baseSha,
            headSha: conflict.expectedHeadSha,
            headRepository,
            headRef: conflict.headRef,
            mergeState: 'conflicting',
          }),
          maintainerCanModify: true,
        })),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.reject(new Error('External branch protection is enforced by GitHub.')),
      },
      remoteUrl: (repository) => {
        remotes.push(repository)
        return bare
      },
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })
    const signal = new AbortController().signal

    expect(await remote.validateAuthority(conflict, signal)).toEqual(ok(undefined))
    expect(await remote.getHeadSha(conflict, signal)).toEqual(ok(conflict.expectedHeadSha))
    expect(remotes).toContain(headRepository)
  })

  it('publishes the prepared descendant with an exact head lease', async () => {
    const { bare, command, expectedHeadSha, root } = fixture()
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok({
          kind: 'pull_request',
          approvalLabels: [],
          autoMerge: false,
          repository: command.repository,
          number: 1,
          state: 'open',
          mergedAt: null,
          title: 'Fix',
          author: 'harlan-zw',
          url: 'https://github.com/harlan-zw/example/pull/1',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-13T00:00:00.000Z',
          draft: false,
          baseSha: 'stale-pull-request-base-sha',
          headSha: command.expectedHeadSha,
          headRepository: command.repository,
          headRef: command.headRef,
          mergeState: 'conflicting',
          purpose: { _tag: 'Change' },
          priorAutomatedReview: { _tag: 'None' },
        })),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })
    const signal = new AbortController().signal

    expect(await remote.validateAuthority(command, signal)).toEqual(ok(undefined))
    expect(await remote.getHeadSha(command, signal)).toEqual(ok(expectedHeadSha))
    expect(await remote.push(command, signal)).toEqual(ok(undefined))
    expect(await remote.getHeadSha(command, signal)).toEqual(ok(command.commitSha))
  })

  it('rejects publication after another writer changes the branch', async () => {
    const { bare, checkout, command, root } = fixture()
    writeFileSync(join(checkout, 'other.txt'), 'other\n')
    git(checkout, 'add', 'other.txt')
    git(checkout, 'commit', '-m', 'competing change')
    git(checkout, 'push', 'origin', `HEAD:refs/heads/${command.headRef}`)
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.reject(new Error('Not needed.')),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.reject(new Error('Not needed.')),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    const result = await remote.push(command, new AbortController().signal)

    expect(result._tag).toBe('Err')
  })

  it('rejects publication after the base branch moves', async () => {
    const { bare, checkout, command, root } = fixture()
    git(checkout, 'checkout', 'main')
    writeFileSync(join(checkout, 'later.txt'), 'later base change\n')
    git(checkout, 'add', 'later.txt')
    git(checkout, 'commit', '-m', 'later base change')
    git(checkout, 'push', 'origin', 'main')
    const remote = createGitPublicationRemote({
      github: {
        getPullRequest: () => Promise.resolve(ok(pullRequestItem({
          repository: command.repository,
          number: 1,
          baseSha: 'stale-pull-request-base-sha',
          headSha: command.expectedHeadSha,
          headRepository: command.repository,
          headRef: command.headRef,
        }))),
        hasOpenPullRequestForBranch: () => Promise.resolve(ok(false)),
        isBranchProtected: () => Promise.resolve(ok(false)),
      },
      remoteUrl: () => bare,
      root,
      tokens: {
        getToken: () => Promise.resolve(ok({ token: 'unused', expiresAt: '2026-08-13T02:00:00.000Z' })),
        invalidate: () => undefined,
      },
    })

    expect(await remote.validateAuthority(command, new AbortController().signal)).toEqual({
      _tag: 'Err',
      error: 'The base branch changed before publication.',
    })
  })
})
