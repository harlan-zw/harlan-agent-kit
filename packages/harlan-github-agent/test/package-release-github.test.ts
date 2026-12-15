import type { RepositoryMapping } from '../src/types.ts'
import { Buffer } from 'node:buffer'
import { DatabaseSync } from 'node:sqlite'
import { Octokit } from 'octokit'
import { expect, it, vi } from 'vitest'
import { createGitHubRateLimitGate } from '../src/github-rate-limit.ts'
import { createGitHubResponseCache } from '../src/github-response-cache.ts'
import { reconcilePackageReleases } from '../src/package-release-controller.ts'
import { createPackageReleaseSource } from '../src/package-release-github.ts'
import { createPackageReleaseStore } from '../src/package-release-store.ts'
import { repositoryMapping, testPublicText } from './fixtures.ts'

const sha = 'a'.repeat(40)
const mergeSha = 'b'.repeat(40)
const mapping = {
  ...repositoryMapping(),
  writablePullRequestAuthors: ['harlan-github-agent[bot]'],
  release: {
    manifest: 'package.json',
    versionFiles: ['package.json'],
    tagPrefix: 'v',
    workflow: 'release.yml',
    checks: ['test'],
    credential: { _tag: 'Repository' as const },
  },
}
const plan = {
  _tag: 'Available' as const,
  headSha: 'f'.repeat(40),
  bump: 'patch' as const,
  packageName: 'example',
  version: '1.0.1',
  previousVersion: '1.0.0',
  previousTag: 'v1.0.0',
  sourceSha: sha,
  mergeSha,
}
const record = {
  repository: mapping.github,
  pullRequestNumber: 24,
  commentId: 99,
  body: '',
  policy: '',
  plan,
  state: { _tag: 'Queued' as const, requestedBy: 'harlan-zw' },
}

it('stops a release comment retry when Pause arrives during authentication refresh', async () => {
  const database = new DatabaseSync(':memory:')
  const store = createPackageReleaseStore(database)
  const signal = new AbortController().signal
  let allowed = true
  let tokenCalls = 0
  let rejected = false
  const requests: Array<{ method: string, allowed: boolean }> = []
  const tokens = {
    getToken: async () => {
      if (++tokenCalls === 2)
        allowed = false
      return {
        _tag: 'Ok' as const,
        value: { token: 'test', expiresAt: '2099-01-01' },
      }
    },
    invalidate: () => {},
  }
  const run = () => reconcilePackageReleases({
    logger: {
      error: () => undefined,
    },
    repository: mapping,
    webhookReady: true,
    store,
    signal,
    now: () => 1000,
    mayPublish: () => allowed,
    source: assertLease => ({
      ...createPackageReleaseSource({
        publicText: testPublicText,
        repository: mapping,
        actors: {
          repository: { login: 'harlan-github-agent[bot]', tokens },
          user: { login: 'unused', tokens },
        },
        assertLease,
        signal,
        now: () => new Date(),
        template: async () => '',
        createClient: clientOptions => new Octokit({
          ...clientOptions,
          retry: { enabled: false },
          throttle: { enabled: false },
          request: {
            fetch: async (input: string | URL | Request, init?: RequestInit) => {
              const method = new Request(input, init).method
              requests.push({ method, allowed })
              if (method === 'GET')
                return Response.json([])
              if (!rejected) {
                rejected = true
                return Response.json({ message: 'Bad credentials' }, { status: 401 })
              }
              return Response.json({ id: 99 })
            },
          },
        }),
      }),
      candidates: async () => [24],
      inspect: async () => plan,
    }),
  })
  try {
    expect(await run()).toEqual({ _tag: 'Paused' })
    expect(requests).toEqual([
      { method: 'GET', allowed: true },
      { method: 'POST', allowed: true },
    ])
    expect(store.listPackageReleases(mapping.github)).toEqual([])
    allowed = true
    expect(await run()).toEqual({ _tag: 'Completed' })
    expect(requests.filter(request => !request.allowed)).toEqual([])
    expect(store.listPackageReleases(mapping.github)[0]?.commentId).toBe(99)
    expect(store.claimPackageReleaseLease(mapping.github, 1000)).not.toBeNull()
  }
  finally {
    database.close()
  }
})

it('stops the Octokit request when Pause arrives during credential acquisition', async () => {
  const database = new DatabaseSync(':memory:')
  const store = createPackageReleaseStore(database)
  const signal = new AbortController().signal
  let allowed = true
  const requests = vi.fn(async () => Response.json([]))
  const tokens = {
    getToken: async () => {
      allowed = false
      return {
        _tag: 'Ok' as const,
        value: { token: 'test', expiresAt: '2099-01-01' },
      }
    },
    invalidate: () => {},
  }
  try {
    const result = await reconcilePackageReleases({
      logger: {
        error: () => undefined,
      },
      repository: mapping,
      webhookReady: true,
      store,
      signal,
      now: () => 1000,
      mayPublish: () => allowed,
      source: assertLease => createPackageReleaseSource({
        publicText: testPublicText,
        repository: mapping,
        actors: {
          repository: { login: 'harlan-github-agent[bot]', tokens },
          user: { login: 'unused', tokens },
        },
        assertLease,
        signal,
        now: () => new Date(),
        template: async () => '',
        createClient: clientOptions => new Octokit({
          ...clientOptions,
          retry: { enabled: false },
          throttle: { enabled: false },
          request: { fetch: requests },
        }),
      }),
    })
    expect(result).toEqual({ _tag: 'Paused' })
    expect(requests).not.toHaveBeenCalled()
    expect(store.listPackageReleases(mapping.github)).toEqual([])
    expect(store.claimPackageReleaseLease(mapping.github, 1000)).not.toBeNull()
  }
  finally {
    database.close()
  }
})

it('revalidates release candidates across passes and observes changed pull requests', async () => {
  const cache = createGitHubResponseCache()
  const seen: Array<string | null> = []
  const responses = [
    Response.json([
      { number: 24, title: 'fix: handle input', draft: false },
    ], {
      headers: { etag: '"open-1"' },
    }),
    Response.json([], {
      headers: { etag: '"closed-1"' },
    }),
    new Response(null, { status: 304 }),
    new Response(null, { status: 304 }),
    Response.json([
      { number: 25, title: 'feat: add input', draft: false },
    ], {
      headers: { etag: '"open-2"' },
    }),
    new Response(null, { status: 304 }),
  ]
  const tokens = {
    getToken: async () => ({
      _tag: 'Ok' as const,
      value: { token: 'test', expiresAt: '2099-01-01' },
    }),
    invalidate: () => {},
  }
  const source = () => createPackageReleaseSource({
    publicText: testPublicText,
    repository: mapping,
    actors: {
      repository: { login: 'harlan-github-agent[bot]', tokens },
      user: { login: 'unused', tokens },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    responseCache: cache,
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      retry: { enabled: false },
      throttle: { enabled: false },
      request: {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          seen.push(new Request(input, init).headers.get('if-none-match'))
          const response = responses.shift()
          if (response === undefined)
            throw new Error('Unexpected request')
          return response
        },
      },
    }),
  })
  expect(await source().candidates()).toEqual([24])
  expect(await source().candidates()).toEqual([24])
  expect(await source().candidates()).toEqual([25])
  expect(seen).toEqual([
    null,
    null,
    '"open-1"',
    '"closed-1"',
    '"open-1"',
    '"closed-1"',
  ])
})

it('reports release rate limits for the selected account and holds later requests', async () => {
  const now = () => new Date('2026-10-10T16:00:00.000Z')
  const gate = createGitHubRateLimitGate({ now })
  const tokens = gate.guard({
    getToken: async () => ({
      _tag: 'Ok',
      value: { token: 'user-token', expiresAt: '2099-01-01' },
    }),
    invalidate: () => {},
  }, () => ({ _tag: 'User', login: 'harlan-zw' }))
  let requests = 0
  const source = createPackageReleaseSource({
    publicText: testPublicText,
    repository: {
      ...mapping,
      release: {
        ...mapping.release,
        credential: { _tag: 'User' },
      },
    },
    actors: {
      repository: { login: 'unused', tokens },
      user: { login: 'harlan-zw', tokens },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now,
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      retry: { enabled: false },
      throttle: { enabled: false },
      request: {
        fetch: async () => {
          requests += 1
          return Response.json({ message: 'API rate limit exceeded.' }, {
            status: 403,
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Date.parse('2026-10-10T16:06:45.000Z') / 1000),
            },
          })
        },
      },
    }),
  })
  await expect(source.comment(24, 'status')).rejects.toThrow('API rate limit exceeded.')
  expect(gate.read()).toEqual([
    {
      quota: { _tag: 'User', login: 'harlan-zw' },
      kind: 'Primary',
      retryAt: '2026-10-10T16:06:45.000Z',
    },
  ])
  await expect(source.comment(24, 'status')).rejects.toThrow('Requests pause until 2026-10-10T16:06:45.000Z.')
  expect(requests).toBe(1)
})

function fixture(repository: RepositoryMapping = mapping, files = [
  { filename: 'src/index.ts', patch: '+return []' },
] as Array<{ filename: string, patch?: string }>) {
  const writes: Array<{ path: string, body: Record<string, unknown> }> = []
  const refs = new Map<string, string>([
    ['heads/main', sha],
    ['tags/v1.0.0', mergeSha],
  ])
  const sources = new Map<string, string>()
  let releaseMergeableState = 'clean'
  let merged = false
  let changedTree = false
  let published = false
  let latestVersion: string | undefined
  let workflowConclusion: string | null = null
  let rangeSha = mergeSha
  let commentBody = ''
  let sourceOpen = false
  let manifestVersion = '1.0.0'
  let sourceError: number | undefined
  let sourceTitle = 'fix: handle input'
  let mainChecks = true
  let extraCheckConclusion = 'success'
  let checkEvent = 'push'
  let checkBranch = 'main'
  let sourceHead = 'f'.repeat(40)
  const fetcher: typeof fetch = async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    const path = decodeURIComponent(url.pathname).replace(`/repos/${mapping.github}`, '')
    if (req.method !== 'GET')
      writes.push({ path, body: await req.json() as Record<string, unknown> })
    let data: unknown
    if (path.startsWith('/git/ref/')) {
      const value = refs.get(path.slice('/git/ref/'.length))
      if (value === undefined)
        return Response.json({ message: 'Not Found' }, { status: 404 })
      data = {
        object: { sha: value },
      }
    }
    else if (path === '/pulls/25' && req.method === 'GET') {
      data = {
        number: 25,
        merged,
        merge_commit_sha: merged
          ? 'd'.repeat(40)
          : null,
        state: merged ? 'closed' : 'open',
        base: { ref: 'main' },
        head: {
          sha: 'c'.repeat(40),
        },
        mergeable_state: releaseMergeableState,
      }
    }
    else if (path === '/pulls/25/merge') {
      merged = true
      data = {
        merged: true,
        sha: 'd'.repeat(40),
      }
    }
    else if (path === `/git/commits/${'c'.repeat(40)}`) {
      data = {
        tree: { sha: 'release-tree' },
        parents: [
          { sha },
        ],
      }
    }
    else if (path === `/git/commits/${'d'.repeat(40)}`) {
      data = {
        tree: {
          sha: changedTree ? 'unexpected-tree' : 'release-tree',
        },
      }
    }
    else if (path === '/pulls/24') {
      if (sourceError !== undefined)
        return Response.json({ message: 'Cannot read pull request' }, { status: sourceError })
      data = {
        merged: !sourceOpen,
        draft: false,
        state: sourceOpen ? 'open' : 'closed',
        commits: 1,
        changed_files: files.length,
        merge_commit_sha: sourceOpen ? null : mergeSha,
        base: { ref: 'main', sha },
        title: sourceTitle,
        body: '',
        head: { sha: sourceHead },
      }
    }
    else if (path === '/pulls/24/commits') {
      data = [
        {
          sha: sourceHead,
          commit: { message: sourceTitle },
        },
      ]
    }
    else if (path === '/pulls/24/files') {
      data = files
    }
    else if (path === '/actions/runs') {
      data = {
        total_count: 1,
        workflow_runs: [
          {
            id: 10,
            check_suite_id: 10,
            head_sha: url.searchParams.get('head_sha'),
            event: checkEvent,
            head_branch: checkBranch,
            status: mainChecks ? 'completed' : 'in_progress',
            conclusion: mainChecks ? 'success' : null,
          },
        ],
      }
    }
    else if (path.startsWith('/contents/')) {
      if (path === '/contents/src/index.ts') {
        const source = sources.get(url.searchParams.get('ref') ?? '')
        if (source === undefined)
          return Response.json({ message: 'Not Found' }, { status: 404 })
        data = {
          type: 'file',
          content: Buffer.from(source).toString('base64'),
        }
      }
      else {
        data = {
          type: 'file',
          content: Buffer.from(path.endsWith('.yml')
            ? 'on:\n  push:\n    tags: [\'v*\']\n'
            : JSON.stringify({
                name: 'example',
                version: url.searchParams.get('ref') === 'c'.repeat(40)
                  ? '1.0.1'
                  : manifestVersion,
              })).toString('base64'),
        }
      }
    }
    else if (path.startsWith('/compare/')) {
      data = {
        status: 'ahead',
        total_commits: 1,
        commits: [
          {
            sha: rangeSha,
            commit: { message: 'fix: handle input' },
          },
        ],
        files,
      }
    }
    else if (path.endsWith('/check-runs')) {
      const main = {
        id: 10,
        name: 'test',
        check_suite: { id: 10 },
        app: { slug: 'github-actions' },
        status: 'completed',
        conclusion: 'success',
      }
      const tag = {
        ...main,
        id: 20,
        check_suite: { id: 20 },
      }
      const extra = {
        ...main,
        id: 11,
        name: 'lint',
        conclusion: extraCheckConclusion,
      }
      const checkRuns = refs.has('tags/v1.0.1')
        ? url.searchParams.get('filter') === 'all'
          ? [tag, main, extra]
          : [tag]
        : [main, extra]
      data = { total_count: checkRuns.length, check_runs: checkRuns }
    }
    else if (path === `/git/commits/${sha}`) {
      data = {
        tree: { sha: 'base-tree' },
      }
    }
    else if (path === '/git/trees') {
      data = { sha: 'release-tree' }
    }
    else if (path === '/git/commits' && req.method === 'POST') {
      data = {
        sha: 'c'.repeat(40),
      }
    }
    else if (path === '/git/refs') {
      const body = writes.at(-1)!.body
      refs.set(String(body.ref).slice(5), String(body.sha))
      data = {}
    }
    else if (path === '/pulls' && req.method === 'GET') {
      data = sourceOpen && url.searchParams.get('state') === 'open'
        ? [
            { number: 24, title: sourceTitle, draft: false },
          ]
        : []
    }
    else if (path === '/pulls' && req.method === 'POST') {
      data = { number: 25 }
    }
    else if (path.includes('/actions/workflows/')) {
      data = {
        workflow_runs: workflowConclusion === null
          ? []
          : [
              {
                id: 1,
                head_branch: 'v1.0.1',
                status: 'completed',
                conclusion: workflowConclusion,
                html_url: 'https://github.com/run/1',
              },
            ],
      }
    }
    else if (path === '/releases/tags/v1.0.1') {
      data = { draft: false, prerelease: false, html_url: 'https://github.com/release/v1.0.1' }
    }
    else if (path === '/issues/comments/100') {
      if (req.method === 'PATCH')
        commentBody = String(writes.at(-1)!.body.body)
      data = {
        id: 100,
        body: commentBody,
        user: { login: 'harlan-github-agent[bot]' },
        issue_url: `https://api.github.com/repos/${mapping.github}/issues/24`,
      }
    }
    else if (path === '/issues/comments/99') {
      return Response.json({ message: 'Not Found' }, { status: 404 })
    }
    else if (path === '/issues/24/comments' && req.method === 'POST') {
      commentBody = String(writes.at(-1)!.body.body)
      data = { id: 100 }
    }
    else if (path === '/issues/24/comments') {
      data = commentBody === ''
        ? []
        : [
            {
              id: 100,
              body: commentBody,
              user: { login: 'harlan-github-agent[bot]' },
              issue_url: `https://api.github.com/repos/${mapping.github}/issues/24`,
            },
          ]
    }
    else {
      throw new Error(`Unexpected ${req.method} ${path}`)
    }
    const response = Response.json(data)
    Object.defineProperty(response, 'url', { value: req.url })
    return response
  }
  const source = createPackageReleaseSource({
    publicText: testPublicText,
    repository,
    actors: {
      repository: {
        login: 'harlan-github-agent[bot]',
        tokens: {
          getToken: async () => ({
            _tag: 'Ok',
            value: { token: 'test', expiresAt: '2099-01-01' },
          }),
          invalidate: () => {},
        },
      },
      user: {
        login: 'harlan-zw',
        tokens: {
          getToken: async () => ({
            _tag: 'Err',
            error: { repository: mapping.github, message: 'The user credential is not used here.' },
          }),
          invalidate: () => {},
        },
      },
    },
    template: async () => '### 📚 Description',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      request: { fetch: fetcher },
      retry: { enabled: false },
      throttle: { enabled: false },
    }),
    fetch: async () => Response.json({
      'versions': {
        '1.0.0': { version: '1.0.0' },
        ...(published
          ? {
              '1.0.1': { version: '1.0.1' },
            }
          : {}),
      },
      'dist-tags': { latest: latestVersion ?? (published ? '1.0.1' : '1.0.0') },
    }),
  })
  return {
    source,
    writes,
    refs,
    sources,
    setManifestVersion: (version: string) => { manifestVersion = version },
    setSourceError: (status: number) => { sourceError = status },
    openSource: (title = 'fix: handle input') => {
      sourceOpen = true
      sourceTitle = title
    },
    mergeSource: () => {
      sourceOpen = false
    },
    changeSourceHead: () => {
      sourceHead = 'e'.repeat(40)
    },
    setMainChecks: (passed: boolean, event = 'push', branch = 'main') => {
      mainChecks = passed
      checkEvent = event
      checkBranch = branch
    },
    setExtraCheck: (conclusion: string) => {
      extraCheckConclusion = conclusion
    },
    setReleaseMergeableState: (state: string) => {
      releaseMergeableState = state
    },
    changeMergeTree: () => {
      changedTree = true
    },
    markMerged: () => {
      merged = true
    },
    publish: () => {
      published = true
    },
    setLatestVersion: (version: string) => {
      latestVersion = version
    },
    workflowDone: (conclusion = 'success') => {
      workflowConclusion = conclusion
    },
    removeSource: () => {
      rangeSha = 'f'.repeat(40)
    },
  }
}

it.each(['1.0.0-beta.7', '2.3.4-rc.1+build.2'])('skips prerelease %s during stable release discovery', async (version) => {
  const task = fixture()
  task.setManifestVersion(version)
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'Unavailable' })
  expect(task.writes).toEqual([])
})

it.each(['1.0.0-beta.07', '1.0.0-', 'preview'])('reports malformed manifest version %s', async (version) => {
  const task = fixture()
  task.setManifestVersion(version)
  await expect(task.source.inspect(24)).rejects.toThrow('package.json')
})

it('distinguishes an inaccessible release pull request from a repository access error', async () => {
  const task = fixture()
  task.setSourceError(404)
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'MissingPullRequest' })
  task.setSourceError(403)
  await expect(task.source.inspect(24)).rejects.toMatchObject({ status: 403 })
})

it('reads the release range and prepares a version pull request without pushing main', async () => {
  const task = fixture()
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'Available', version: '1.0.1', bump: 'patch' })
  expect(await task.source.prepare(record)).toMatchObject({
    _tag: 'Prepared',
    pullRequestNumber: 25,
    headSha: 'c'.repeat(40),
  })
  expect(task.refs.get('heads/main')).toBe(sha)
  const tree = task.writes.find(write => write.path === '/git/trees')!.body.tree as Array<{ content: string }>
  expect(JSON.parse(tree[0]!.content)).toMatchObject({ name: 'example', version: '1.0.1' })
  expect(task.refs.get('heads/release/24-1.0.1')).toBe('c'.repeat(40))
})

it.each(['feat(nuxt)!: require Nuxt 4.6', 'refactor!: remove the old API'])('discovers breaking-change titles and explains their manual major release: %s', async (title) => {
  const task = fixture()
  task.openSource(title)
  expect(await task.source.candidates()).toEqual([24])
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'ManualMajor' })
  expect(task.writes).toEqual([])
})

it('keeps one manual release comment across restarts and replaces it when a patch becomes eligible', async () => {
  const task = fixture()
  const database = new DatabaseSync(':memory:')
  const run = () => reconcilePackageReleases({
    logger: {
      error: () => undefined,
    },
    repository: mapping,
    webhookReady: true,
    mayPublish: () => true,
    store: createPackageReleaseStore(database),
    source: () => task.source,
    now: () => Date.now(),
    signal: new AbortController().signal,
  })
  task.openSource('feat!: remove the old API')
  await run()
  await run()
  expect(task.writes).toEqual([
    {
      path: '/issues/24/comments',
      body: expect.objectContaining({
        body: expect.stringContaining('Run a manual major release.'),
      }),
    },
  ])
  task.openSource('fix: handle input')
  await run()
  expect(task.writes.at(-1)).toMatchObject({
    path: '/issues/comments/100',
    body: {
      body: expect.stringContaining('- [ ] Release patch after merge'),
    },
  })
  expect(task.writes.filter(write => write.path === '/issues/24/comments')).toHaveLength(1)
  database.close()
})

it('does not offer a release for a merge already outside the unreleased range', async () => {
  const task = fixture()
  task.removeSource()
  expect((await task.source.inspect(24))._tag).toBe('Unavailable')
  expect(task.writes).toEqual([])
})

it('waits for both the tag workflow and npm, and never creates the tag twice', async () => {
  const task = fixture()
  const input = {
    ...record,
    state: {
      _tag: 'Publishing' as const,
      tag: 'v1.0.1',
      sha: 'c'.repeat(40),
    },
  }
  expect(await task.source.publish(input)).toBeNull()
  task.workflowDone()
  expect(await task.source.publish(input)).toBeNull()
  task.publish()
  expect(await task.source.publish(input)).toBe('https://github.com/release/v1.0.1')
  expect(task.writes.filter(write => write.path === '/git/refs')).toHaveLength(1)
})

it.each(['1.0.2', '1.1.0', '2.0.0'])('completes a published release after latest advances to %s', async (latest) => {
  const task = fixture()
  task.refs.set('tags/v1.0.1', sha)
  task.workflowDone()
  task.publish()
  task.setLatestVersion(latest)

  expect(await task.source.publish({
    ...record,
    state: { _tag: 'Publishing', tag: 'v1.0.1', sha },
  })).toBe('https://github.com/release/v1.0.1')
  expect(task.writes).toEqual([])
})

it.each(['1.0.0', '2.0.0-beta.1', 'invalid'])('waits when latest is %s instead of an equal or newer stable release', async (latest) => {
  const task = fixture()
  task.refs.set('tags/v1.0.1', sha)
  task.workflowDone()
  task.publish()
  task.setLatestVersion(latest)

  expect(await task.source.publish({
    ...record,
    state: { _tag: 'Publishing', tag: 'v1.0.1', sha },
  })).toBeNull()
  expect(task.writes).toEqual([])
})

it('waits for the pinned npm version even when latest advances', async () => {
  const task = fixture()
  task.refs.set('tags/v1.0.1', sha)
  task.workflowDone()
  task.setLatestVersion('2.0.0')

  expect(await task.source.publish({
    ...record,
    state: { _tag: 'Publishing', tag: 'v1.0.1', sha },
  })).toBeNull()
  expect(task.writes).toEqual([])
})

it('refuses a tag collision without writing or republishing', async () => {
  const task = fixture()
  task.refs.set('tags/v1.0.1', 'f'.repeat(40))
  expect(await task.source.publish({
    ...record,
    state: { _tag: 'Publishing', tag: 'v1.0.1', sha },
  })).toEqual({ _tag: 'Blocked', reason: 'The release tag already points to a different commit.' })
  expect(task.writes).toEqual([])
})

it.each(['failure', 'cancelled', 'timed_out'])('records a completed %s release workflow once and keeps its pinned version', async (conclusion) => {
  const task = fixture()
  task.workflowDone(conclusion)
  const database = new DatabaseSync(':memory:')
  const store = createPackageReleaseStore(database)
  store.saveReleaseOffer({
    repository: mapping.github,
    pullRequestNumber: 24,
    plan,
    commentId: 99,
    body: '',
    policy: JSON.stringify(mapping),
  })
  store.requestPackageRelease({
    repository: mapping.github,
    pullRequestNumber: 24,
    commentId: 99,
    before: '',
    selected: true,
    requestId: 'select',
    requestedBy: 'harlan-zw',
    commentAuthor: 'harlan-github-agent[bot]',
  })
  const source = {
    ...task.source,
    prepare: async () => ({
      _tag: 'Publishing' as const,
      tag: 'v1.0.1',
      sha: 'c'.repeat(40),
    }),
  }
  const run = () => reconcilePackageReleases({
    logger: {
      error: () => undefined,
    },
    webhookReady: true,
    repository: mapping,
    mayPublish: () => true,
    store: createPackageReleaseStore(database),
    source: () => source,
    now: () => 1000,
    signal: new AbortController().signal,
  })
  await run()
  expect(store.listPackageReleases(mapping.github)[0]).toMatchObject({
    plan: { version: '1.0.1' },
    state: { _tag: 'Blocked', reason: 'Release workflow failed: https://github.com/run/1. Review that workflow before requesting recovery.' },
  })
  const writes = [...task.writes]
  await run()
  expect(task.writes).toEqual(writes)
  expect(task.writes.filter(write => write.path === '/git/refs')).toHaveLength(1)
  database.close()
})

it('waits for a maintainer or Pulld merge without a local Review, then verifies the merged tree before allowing a tag', async () => {
  const task = fixture()
  const input = {
    ...record,
    state: {
      _tag: 'Prepared' as const,
      pullRequestNumber: 25,
      headSha: 'c'.repeat(40),
      branch: 'release/24-1.0.1',
    },
  }
  task.setReleaseMergeableState('clean')
  expect(await task.source.merge(input)).toBeNull()
  expect(task.writes).toEqual([])
  task.markMerged()
  expect(await task.source.merge(input)).toEqual({
    _tag: 'Publishing',
    tag: 'v1.0.1',
    sha: 'd'.repeat(40),
  })
  task.changeMergeTree()
  expect(await task.source.merge(input)).toEqual({ _tag: 'Blocked', reason: 'The release merge includes unverified changes.' })
})

it('offers and prepares releases when pr_review is disabled, waits for a maintainer merge, and verifies the merged tree', async () => {
  const task = fixture({ ...mapping, pullRequestReview: false })
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'Available', version: '1.0.1', bump: 'patch' })
  const input = {
    ...record,
    state: {
      _tag: 'Prepared' as const,
      pullRequestNumber: 25,
      headSha: 'c'.repeat(40),
      branch: 'release/24-1.0.1',
    },
  }
  expect(await task.source.merge(input)).toBeNull()
  expect(task.writes).toEqual([])
  task.markMerged()
  expect(await task.source.merge(input)).toEqual({
    _tag: 'Publishing',
    tag: 'v1.0.1',
    sha: 'd'.repeat(40),
  })
  task.changeMergeTree()
  expect(await task.source.merge(input)).toEqual({ _tag: 'Blocked', reason: 'The release merge includes unverified changes.' })
})

it('does not merge when the default branch advances after preparation', async () => {
  const task = fixture()
  task.refs.set('heads/main', 'e'.repeat(40))
  expect(await task.source.merge({
    ...record,
    state: {
      _tag: 'Prepared',
      pullRequestNumber: 25,
      headSha: 'c'.repeat(40),
      branch: 'release/24-1.0.1',
    },
  }))
    .toMatchObject({ _tag: 'Blocked' })
  expect(task.writes).toEqual([])
})

it('recreates a deleted release comment so one pass still advances the record', async () => {
  const task = fixture()
  const store = createPackageReleaseStore(new DatabaseSync(':memory:'))
  store.saveReleaseOffer({
    repository: mapping.github,
    pullRequestNumber: 24,
    plan,
    commentId: 99,
    body: '',
    policy: JSON.stringify(mapping),
  })
  expect(store.requestPackageRelease({
    repository: mapping.github,
    pullRequestNumber: 24,
    commentId: 99,
    before: '',
    selected: true,
    requestId: 'select',
    requestedBy: 'harlan-zw',
    commentAuthor: 'harlan-github-agent[bot]',
  })).toBe(true)
  await reconcilePackageReleases({
    logger: {
      error: () => undefined,
    },
    webhookReady: true,
    repository: mapping,
    mayPublish: () => true,
    store,
    source: () => task.source,
    now: () => 1000,
    signal: new AbortController().signal,
  })
  expect(task.writes.some(write => write.path === '/issues/24/comments')).toBe(true)
  expect(store.listPackageReleases(mapping.github)[0]?.state).toEqual({
    _tag: 'Prepared',
    pullRequestNumber: 25,
    headSha: 'c'.repeat(40),
    branch: 'release/24-1.0.1',
  })
})

it.each(['fix: handle input', 'feat: add input'])('offers the matching selection on an open pull request: %s', async (title) => {
  const task = fixture()
  task.openSource(title)
  expect(await task.source.inspect(24)).toMatchObject({
    _tag: 'BeforeMerge',
    bump: title.startsWith('feat')
      ? 'minor'
      : 'patch',
    headSha: 'f'.repeat(40),
  })
  expect(task.writes).toEqual([])
})

it.each([false, true])('reads pinned source files before offering optional parameters, open: %s', async (open) => {
  const before = 'export function read(value: string) { return }'
  const after = 'export function read(value: string, options?: Headers) { return }'
  const task = fixture(mapping, [
    { filename: 'src/index.ts', patch: `-${before}\n+${after}` },
  ])
  task.sources.set('v1.0.0', before)
  task.sources.set(sha, after)
  task.sources.set('f'.repeat(40), after)
  if (open)
    task.openSource()
  expect(await task.source.inspect(24)).toMatchObject({
    _tag: open ? 'BeforeMerge' : 'Available',
    version: '1.0.1',
  })
  task.sources.delete('v1.0.0')
  expect(await task.source.inspect(24)).toMatchObject({ _tag: 'Unavailable', reason: 'A public API changed. Check compatibility before releasing.' })
  expect(task.writes).toEqual([])
})

it.each([false, true])('offers a release when GitHub omits a pnpm lockfile patch, open: %s', async (open) => {
  const task = fixture(mapping, [
    { filename: 'src/index.ts', patch: '+return []' },
    { filename: 'test/fixtures/nuxt5/pnpm-lock.yaml' },
  ])
  if (open)
    task.openSource()
  expect(await task.source.inspect(24)).toMatchObject({
    _tag: open ? 'BeforeMerge' : 'Available',
    bump: 'patch',
    version: '1.0.1',
  })
  expect(task.writes).toEqual([])
})

it.each([
  'src/index.ts',
  'package.json',
  'pnpm-workspace.yaml',
  'images/example.png',
])('refuses a release when GitHub omits the patch for %s', async (filename) => {
  const task = fixture(mapping, [
    { filename },
  ])
  expect(await task.source.inspect(24)).toEqual({ _tag: 'Unavailable', reason: 'The complete release range could not be read.' })
  task.openSource()
  expect(await task.source.inspect(24)).toEqual({ _tag: 'Unavailable', reason: 'The complete release range could not be read.' })
  expect(task.writes).toEqual([])
})

it.each(['pending', 'pull_request', 'other-branch'])('waits for default branch push checks, ignoring %s evidence', async (mode) => {
  const task = fixture()
  task.setMainChecks(mode !== 'pending', mode === 'pull_request'
    ? 'pull_request'
    : 'push', mode === 'other-branch'
    ? 'feature'
    : 'main')
  expect(await task.source.prepare(record)).toBeNull()
  expect(task.writes).toEqual([])
  task.setMainChecks(true)
  expect(await task.source.prepare(record)).toMatchObject({ _tag: 'Prepared' })
})

it('waits for every GitHub Actions check run under an inherited policy', async () => {
  const task = fixture({
    ...mapping,
    release: { ...mapping.release, checks: 'all' },
  })
  task.setExtraCheck('failure')
  expect(await task.source.prepare(record)).toBeNull()
  task.setExtraCheck('success')
  expect(await task.source.prepare(record)).toMatchObject({ _tag: 'Prepared' })
})

// nuxt-modules/robots reports `ci / test-redis` as skipped on every commit, and
// a docs-only commit skips every job behind its `changes` job. GitHub reads a
// skipped required check as passed, so a release must too.
it.each<{ checks: 'all' | string[] }>([
  { checks: 'all' },
  {
    checks: ['test', 'lint'],
  },
])('passes a skipped check run under checks $checks', async ({ checks }) => {
  const task = fixture({
    ...mapping,
    release: { ...mapping.release, checks },
  })
  task.setExtraCheck('skipped')
  expect(await task.source.prepare(record)).toMatchObject({ _tag: 'Prepared' })
})

it('releases a preselected pull request only after merge and passing default branch checks', async () => {
  const task = fixture()
  task.openSource()
  const db = new DatabaseSync(':memory:')
  const store = createPackageReleaseStore(db)
  const run = () => reconcilePackageReleases({
    logger: {
      error: () => undefined,
    },
    webhookReady: true,
    repository: mapping,
    mayPublish: () => true,
    store: createPackageReleaseStore(db),
    source: () => task.source,
    now: () => 1000,
    signal: new AbortController().signal,
  })
  store.queuePackageReleaseCommand({
    repository: mapping.github,
    pullRequestNumber: 24,
    commentId: 101,
    requestedBy: 'harlan-zw',
    bump: 'auto',
  })
  await run()
  await run()
  expect(store.listPackageReleases(mapping.github)[0]?.state._tag).toBe('AwaitingMerge')
  expect(task.refs.has('heads/release/24-1.0.1')).toBe(false)
  task.mergeSource()
  task.setMainChecks(false)
  await run()
  expect(store.listPackageReleases(mapping.github)[0]?.state._tag).toBe('Queued')
  expect(task.refs.has('heads/release/24-1.0.1')).toBe(false)
  task.setMainChecks(true)
  await run()
  expect(store.listPackageReleases(mapping.github)[0]?.state._tag).toBe('Prepared')
  expect(task.refs.has('heads/release/24-1.0.1')).toBe(true)
  db.close()
})

it('writes a maintained repository release with the user credential even when the App can reach it', async () => {
  const requests: Array<{ method: string, path: string, authorization: string | null }> = []
  const appTokens = {
    getToken: vi.fn(async () => ({
      _tag: 'Ok' as const,
      value: { token: 'app-token', expiresAt: '2099-01-01' },
    })),
    invalidate: () => {},
  }
  const repository = {
    ...repositoryMapping({ github: 'nuxt-modules/example', ownership: 'maintained', authentication: 'app' }),
    release: {
      ...mapping.release,
      credential: { _tag: 'User' as const },
    },
  }
  const source = createPackageReleaseSource({
    publicText: testPublicText,
    repository,
    actors: {
      repository: { login: 'harlan-github-agent[bot]', tokens: appTokens },
      user: {
        login: 'harlan-zw',
        tokens: {
          getToken: async () => ({
            _tag: 'Ok',
            value: { token: 'user-token', expiresAt: '2099-01-01' },
          }),
          invalidate: () => {},
        },
      },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      request: {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const req = new Request(input, init)
          requests.push({
            method: req.method,
            path: new URL(req.url).pathname,
            authorization: req.headers.get('authorization'),
          })
          const response = Response.json(req.method === 'GET'
            ? []
            : { id: 7 })
          Object.defineProperty(response, 'url', { value: req.url })
          return response
        },
      },
      retry: { enabled: false },
      throttle: { enabled: false },
    }),
  })
  expect(await source.comment(24, 'status')).toEqual({ id: 7, body: 'status' })
  expect(requests).toEqual([
    { method: 'GET', path: '/repos/nuxt-modules/example/issues/24/comments', authorization: 'token user-token' },
    { method: 'POST', path: '/repos/nuxt-modules/example/issues/24/comments', authorization: 'token user-token' },
  ])
  expect(appTokens.getToken).not.toHaveBeenCalled()
})

it('reads merged pull requests named in the published range for the release note draft', async () => {
  const tokens = {
    getToken: async () => ({
      _tag: 'Ok' as const,
      value: { token: 'test', expiresAt: '2099-01-01' },
    }),
    invalidate: () => {},
  }
  const paths: string[] = []
  const commit = (message: string) => ({
    sha: 'c'.repeat(40),
    commit: { message },
  })
  const pulls: Record<string, unknown> = {
    20: {
      number: 20,
      title: 'fix: handle input',
      body: `Handles empty input.${'x'.repeat(5000)}`,
      merged_at: '2026-11-17T00:00:00Z',
    },
    21: {
      number: 21,
      title: 'perf: cache reads',
      body: null,
      merged_at: '2026-11-17T00:00:00Z',
    },
    23: {
      number: 23,
      title: 'chore(release): prepare v1.0.1',
      body: 'Release.',
      merged_at: '2026-11-17T00:00:00Z',
    },
  }
  const source = createPackageReleaseSource({
    publicText: testPublicText,
    repository: mapping,
    actors: {
      repository: { login: 'harlan-github-agent[bot]', tokens },
      user: { login: 'unused', tokens },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      retry: { enabled: false },
      throttle: { enabled: false },
      request: {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const path = new URL(new Request(input, init).url).pathname
          paths.push(path)
          if (path.endsWith(`/compare/v1.0.0...${'d'.repeat(40)}`)) {
            return Response.json({
              commits: [
                commit('fix: handle input (#20)\n\nBody'),
                commit('perf: cache reads (#21)'),
                commit('docs: typo'),
                commit('fix: see issue (#22)'),
                commit('chore(release): prepare v1.0.1 (#23)'),
              ],
            })
          }
          const number = /\/pulls\/(\d+)$/.exec(path)?.[1]
          if (number !== undefined) {
            return number in pulls
              ? Response.json(pulls[number])
              : Response.json({ message: 'Not Found' }, { status: 404 })
          }
          throw new Error(`Unexpected request ${path}`)
        },
      },
    }),
  })
  const pullRequests = await source.releaseNoteContext({
    ...record,
    state: {
      _tag: 'Publishing',
      tag: 'v1.0.1',
      sha: 'd'.repeat(40),
    },
  })
  expect(pullRequests.map(pull => pull.number)).toEqual([20, 21])
  expect(pullRequests[0]?.body).toHaveLength(4000)
  expect(pullRequests[1]).toEqual({ number: 21, title: 'perf: cache reads', body: '' })
})

const removedLine = '_One line removed: it named a private path or host._'

it('refuses an approved draft when guarding the update would change existing release notes', async () => {
  const tokens = {
    getToken: async () => ({
      _tag: 'Ok' as const,
      value: { token: 'test', expiresAt: '2099-01-01' },
    }),
    invalidate: () => {},
  }
  const original = '### Bug Fixes\n\n- document ~/notes/example.md\n'
  let body = original
  const report = vi.fn()
  const writes: string[] = []
  const source = createPackageReleaseSource({
    publicText: {
      details: {
        paths: ['~/notes'],
        hosts: [],
      },
      report,
    },
    repository: mapping,
    actors: {
      repository: { login: 'harlan-github-agent[bot]', tokens },
      user: { login: 'unused', tokens },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      retry: { enabled: false },
      throttle: { enabled: false },
      request: {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init)
          if (request.method === 'GET')
            return Response.json({ id: 7, body, html_url: 'https://github.com/harlan-zw/example/releases/tag/v1.0.1' })
          body = (await request.json() as { body: string }).body
          writes.push(body)
          return Response.json({ id: 7 })
        },
      },
    }),
  })

  await expect(source.applyReleaseNote({ tag: 'v1.0.1', text: 'Empty input no longer throws.' })).rejects.toMatchObject({
    status: 409,
    message: 'Adding this draft would change existing release notes. A maintainer must decide how to handle those notes.',
  })
  expect(body).toBe(original)
  expect(writes).toEqual([])
  expect(report).not.toHaveBeenCalled()
})

it.each([
  ['<a href="https://notes.localhost/\nacquisition.pdf">evidence</a>\n\nPublic conclusion.', `${removedLine}\n${removedLine}\n\nPublic conclusion.`],
  ['~/no<span title="&quot; > context\nmore context"></span>tes/acquisition.pdf', `${removedLine}\n${removedLine}`],
  ['Empty input no longer throws.', 'Empty input no longer throws.'],
  ['See [notes](https://fixture-user:fixture-password@notes.localhost/docs/acquisition(final)/internal.pdf).', removedLine],
  ['See `~/notes/acquisition(final)[internal].pdf`.', removedLine],
  // An approved draft still passes the guard when it is applied, so no part of a private URL survives.
  ['See https://notes.localhost/acquisition(final)internal for details.', removedLine],
])('adds a guarded draft above the generated release notes once: %s', async (text, expected) => {
  const tokens = {
    getToken: async () => ({
      _tag: 'Ok' as const,
      value: { token: 'test', expiresAt: '2099-01-01' },
    }),
    invalidate: () => {},
  }
  const original = '### Bug Fixes\n\n- handle input\n\n'
  let body = original
  const writes: Array<{ path: string, body: unknown }> = []
  const source = createPackageReleaseSource({
    publicText: {
      details: {
        paths: ['~/notes'],
        hosts: ['notes.localhost'],
      },
      report: () => {},
    },
    repository: mapping,
    actors: {
      repository: { login: 'harlan-github-agent[bot]', tokens },
      user: { login: 'unused', tokens },
    },
    template: async () => '',
    assertLease: () => {},
    signal: new AbortController().signal,
    now: () => new Date(),
    createClient: clientOptions => new Octokit({
      ...clientOptions,
      retry: { enabled: false },
      throttle: { enabled: false },
      request: {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init)
          const path = new URL(request.url).pathname
          if (request.method === 'GET' && path.endsWith('/releases/tags/v1.0.1')) {
            return Response.json({
              id: 7,
              body,
              html_url: 'https://github.com/harlan-zw/example/releases/tag/v1.0.1',
              draft: false,
              prerelease: false,
            })
          }
          if (request.method === 'PATCH' && path.endsWith('/releases/7')) {
            const update = await request.json() as { body: string }
            writes.push({ path, body: update.body })
            body = update.body
            return Response.json({ id: 7 })
          }
          throw new Error(`Unexpected request ${request.method} ${path}`)
        },
      },
    }),
  })
  expect(await source.applyReleaseNote({ tag: 'v1.0.1', text })).toBe('https://github.com/harlan-zw/example/releases/tag/v1.0.1')
  expect(await source.applyReleaseNote({ tag: 'v1.0.1', text })).toBe('https://github.com/harlan-zw/example/releases/tag/v1.0.1')
  expect(writes).toHaveLength(1)
  expect(body.startsWith(`${expected}\n\n> Release notes prepared by [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit).`)).toBe(true)
  expect(body.endsWith(original)).toBe(true)
  for (const fragment of [
    'notes.localhost',
    'fixture-',
    'acquisition',
    'internal',
    '~/notes',
  ])
    expect(body).not.toContain(fragment)
})
