import type { Octokit } from 'octokit'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { GitHubResponseCache } from './github-response-cache.ts'
import type { PackageReleaseSource } from './package-release-controller.ts'
import type { PackageReleaseOffer } from './package-release.ts'
import type { PublicTextGuard } from './public-text.ts'
import type { GitHubRepositoryAccess, RepositoryMapping, StoredReviewForHead } from './types.ts'
import { Buffer } from 'node:buffer'
import { parse } from 'yaml'
import { createAuthenticatedClient } from './github-auth.ts'
import { createGitHubResponseCache } from './github-response-cache.ts'
import { PACKAGE_RELEASE_MARKER, planPackageRelease, planPackageReleaseBeforeMerge, RELEASE_NOTE_DISCLOSURE, RELEASE_NOTE_MARKER, stableVersion } from './package-release.ts'
import { publicBody } from './public-text.ts'

interface Manifest { name?: string, version: string, private?: boolean, [key: string]: unknown }

const releaseTitle = /^(?:feat|fix|perf)(?:\([^\n]*\))?:|^[a-z]+(?:\([^\n]*\))?!:/i

/** Bounds the untrusted text a Release note draft receives. A patch release rarely holds more. */
const MAXIMUM_RELEASE_NOTE_PULL_REQUESTS = 20
const MAXIMUM_RELEASE_NOTE_BODY = 4000

function stableVersionAtLeast(value: string | undefined, required: string): boolean {
  const current = stableVersion(value ?? '')
  const minimum = stableVersion(required)
  if (current === null || minimum === null)
    return false
  for (const index of [0, 1, 2] as const) {
    if (current[index] !== minimum[index])
      return current[index] > minimum[index]
  }
  return true
}

/**
 * True when one check run passed, as GitHub reads a required check.
 *
 * GitHub passes a job that `if:` skipped. A docs-only commit in a repository
 * with a `changes` job skips every other job, and nuxt-modules/robots skips
 * `ci / test-redis` on every commit. Success alone held each such release at
 * the check gate forever.
 */
function checkRunPassed(check: { status: string, conclusion: string | null }): boolean {
  return check.status === 'completed' && (check.conclusion === 'success' || check.conclusion === 'skipped')
}

function hasReleasePatch(file: { filename: string, patch?: string }): boolean {
  // GitHub omits large generated lockfile patches. Classification uses commit
  // messages, and the public API removal check needs source patches only.
  return file.patch !== undefined || /(?:^|\/)pnpm-lock\.yaml$/.test(file.filename)
}

/** One GitHub identity: the login it writes as, and the credential that proves it. */
export interface PackageReleaseActor {
  login: string
  tokens: GitHubTokenProvider
}

/** All remote writes stay in the controller, with a fresh lease and repository credential. */
export function createPackageReleaseSource(options: {
  repository: RepositoryMapping
  /**
   * `repository` is the credential discovery chose. `user` is Harlan's own.
   * The release policy picks one. Discovery never does, so an App installed
   * later cannot take over a release that must speak for Harlan.
   */
  actors: { repository: PackageReleaseActor, user: PackageReleaseActor }
  /** Every body this source writes passes through it. */
  publicText: PublicTextGuard
  assertLease: () => void
  review: (number: number, sha: string) => StoredReviewForHead
  template: () => Promise<string>
  signal: AbortSignal
  now: () => Date
  fetch?: typeof globalThis.fetch
  createClient?: Parameters<typeof createAuthenticatedClient>[0]['createClient']
  responseCache?: GitHubResponseCache
}): PackageReleaseSource {
  const { repository, signal, assertLease } = options
  const config = repository.release
  if (config === undefined)
    throw new Error('Package releases are disabled.')
  const actor = config.credential._tag === 'User'
    ? options.actors.user
    : options.actors.repository
  const [owner = '', repo = ''] = repository.github.split('/')
  const scope = { owner, repo }
  const request = { signal, timeout: 30_000 }
  const responseCache = options.responseCache ?? createGitHubResponseCache()
  const client = async (access: GitHubRepositoryAccess): Promise<Octokit> => {
    assertLease()
    const result = await actor.tokens.getToken(repository.github, access, signal)
    if (result._tag === 'Err')
      throw new Error(result.error.message)
    const octokit = createAuthenticatedClient({
      tokens: actor.tokens,
      repository: repository.github,
      access,
      token: result.value.token,
      userAgent: 'harlan-github-agent',
      signal,
      responseCache,
      assertRequest: assertLease,
      ...(options.createClient === undefined
        ? {}
        : { createClient: options.createClient }),
    })
    octokit.hook.before('request', (requestOptions) => {
      requestOptions.request = {
        ...requestOptions.request,
        ...request,
      }
    })
    return octokit
  }
  const getRef = async (ref: string): Promise<string | null> => {
    const api = await client('read')
    return api.rest.git.getRef({ ...scope, ref }).then(result => result.data.object.sha).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
        return null
      throw error
    })
  }
  const sourceSha = async (): Promise<string> => {
    const sha = await getRef(`heads/${repository.defaultBranch}`)
    if (sha === null)
      throw new Error('The default branch is missing.')
    return sha
  }
  const content = async (path: string, ref: string): Promise<string> => {
    const api = await client('read')
    const { data } = await api.rest.repos.getContent({ ...scope, path, ref })
    if (Array.isArray(data) || data.type !== 'file' || !('content' in data))
      throw new Error(`Release file ${path} is unavailable.`)
    return Buffer.from(data.content, 'base64').toString('utf8')
  }
  const manifest = async (path: string, sha: string): Promise<Manifest> => {
    const value: unknown = JSON.parse(await content(path, sha))
    if (typeof value !== 'object' || value === null || !('version' in value)
      || typeof value.version !== 'string' || stableVersion(value.version) === null) {
      throw new Error(`Release file ${path} needs a stable version.`)
    }
    return value as Manifest
  }
  const releaseFiles = async (files: Array<{ filename: string, patch?: string, previous_filename?: string }>, before: string, after: string) => Promise.all(files.map(async (file) => {
    const patch = file.patch ?? ''
    if (file.previous_filename !== undefined || !/\.[cm]?[jt]sx?$/.test(file.filename) || !/^-(?!-).*\bexport\b/m.test(patch))
      return { filename: file.filename, patch }
    const read = (path: string, ref: string) => content(path, ref).catch((error: unknown) => {
      // Removed or renamed exports need manual compatibility review.
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
        return null
      throw error
    })
    const [oldSource, newSource] = await Promise.all([
      read(file.previous_filename ?? file.filename, before),
      read(file.filename, after),
    ])
    return {
      filename: file.filename,
      patch,
      ...(oldSource === null || newSource === null
        ? {}
        : {
            source: { before: oldSource, after: newSource },
          }),
    }
  }))
  const registry = async (name: string): Promise<{ 'versions': Record<string, { version: string, gitHead?: string }>, 'dist-tags': Record<string, string> } | null> => {
    const response = await (options.fetch ?? globalThis.fetch)(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(30_000),
      ]),
    })
    if (response.status === 404)
      return null
    if (!response.ok)
      throw new Error(`npm could not read ${name}: HTTP ${response.status}.`)
    const value = await response.json() as { 'versions'?: unknown, 'dist-tags'?: unknown }
    if (typeof value.versions !== 'object' || value.versions === null || typeof value['dist-tags'] !== 'object' || value['dist-tags'] === null)
      throw new Error('npm returned an invalid package record.')
    return value as { 'versions': Record<string, { version: string, gitHead?: string }>, 'dist-tags': Record<string, string> }
  }
  const checkRunsPassed = async (sha: string, defaultBranch = false): Promise<boolean> => {
    const api = await client('checks_read')
    const checks = await api.paginate(api.rest.checks.listForRef, {
      ...scope,
      ref: sha,
      per_page: 100,
      filter: defaultBranch || config.checks === 'all'
        ? 'all'
        : 'latest',
    })
    // A passing pull request check on the same SHA is not default branch CI evidence.
    const runs = defaultBranch
      ? await api.paginate(api.rest.actions.listWorkflowRunsForRepo, {
          ...scope,
          head_sha: sha,
          event: 'push',
          branch: repository.defaultBranch,
          per_page: 100,
        })
      : []
    const pushRuns = runs.filter(run => run.head_sha === sha && run.event === 'push'
      && run.head_branch === repository.defaultBranch)
    const latestRuns = pushRuns.filter(run => !pushRuns.some(other => other.workflow_id === run.workflow_id && other.id > run.id))
    const suites = new Set(latestRuns.map(run => run.check_suite_id))
    // Tag workflows can reuse check names. Keep the newest attempt within each check suite.
    const latest = checks.filter(check => !checks.some(other => other.name === check.name
      && other.check_suite?.id === check.check_suite?.id && other.id > check.id))
    if (config.checks === 'all') {
      const relevant = latest.filter(check => (!defaultBranch || suites.has(check.check_suite?.id)) && check.app?.slug === 'github-actions')
      const pushPassed = latestRuns.length > 0 && latestRuns.every(run => run.status === 'completed' && run.conclusion === 'success')
      return relevant.length > 0 && (!defaultBranch || pushPassed)
        && relevant.every(checkRunPassed)
    }
    const passedSuites = new Set(latestRuns.filter(run => run.status === 'completed' && run.conclusion === 'success').map(run => run.check_suite_id))
    return config.checks.every(name => latest.some(check => (!defaultBranch || passedSuites.has(check.check_suite?.id)) && check.name === name && check.app?.slug === 'github-actions'
      && checkRunPassed(check)))
  }
  const blocked = (reason: string) => ({ _tag: 'Blocked' as const, reason })
  const inspect = async (number: number): Promise<PackageReleaseOffer> => {
    const unavailable = (reason: string): PackageReleaseOffer => ({ _tag: 'Unavailable', reason })
    if (!repository.writablePullRequestAuthors.some(author => author.toLowerCase() === actor.login.toLowerCase()))
      return unavailable('Release preparation requires a trusted publishing author.')
    const api = await client('read')
    const pull = (await api.rest.pulls.get({ ...scope, pull_number: number })).data
    if (pull.base.ref !== repository.defaultBranch || pull.draft || (!pull.merged && pull.state !== 'open'))
      return unavailable('The pull request must be open or merged into the default branch.')
    if (!releaseTitle.test(pull.title))
      return unavailable('This pull request does not need a package release.')
    const sha = await sourceSha()
    const pkg = await manifest(config.manifest, sha)
    if (pkg.private || typeof pkg.name !== 'string' || !/^(?:@[\w.-]+\/)?[\w.-]+$/.test(pkg.name))
      return unavailable('The configured package is not a public npm package.')
    const npm = await registry(pkg.name)
    if (npm === null)
      return unavailable('The package has no published stable release.')
    const version = npm['dist-tags'].latest
    if (version === undefined || stableVersion(version) === null)
      return unavailable('The package has no stable latest release.')
    const tag = `${config.tagPrefix}${version}`
    const previousSha = await getRef(`tags/${tag}`)
    if (previousSha === null)
      return unavailable('The published version has no matching Git tag.')
    const range = (await api.rest.repos.compareCommits({ ...scope, base: tag, head: sha })).data
    const workflowText = await content(`.github/workflows/${config.workflow}`, sha).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
        return null
      throw error
    })
    if (workflowText === null)
      return unavailable('The release workflow is missing from the default branch.')
    const workflow: unknown = parse(workflowText)
    const triggers = typeof workflow === 'object' && workflow !== null && 'on' in workflow
      ? workflow.on
      : null
    if (typeof triggers !== 'object' || triggers === null || !('push' in triggers))
      return unavailable('The release workflow must publish from a tag push.')
    const push = triggers.push
    if (typeof push !== 'object' || push === null || !('tags' in push) || !Array.isArray(push.tags)
      || !push.tags.some(pattern => pattern === `${config.tagPrefix}*` || pattern === '*' || pattern === '**')) {
      return unavailable('The release workflow must match the configured tag prefix.')
    }
    const common = {
      title: pull.title,
      body: pull.body ?? '',
      headSha: pull.head.sha,
      previousTag: tag,
      previousVersion: version,
      currentVersion: pkg.version,
      packageName: pkg.name,
      commits: range.commits.map(commit => commit.commit.message),
      files: await releaseFiles(range.files ?? [], tag, sha),
      complete: ['ahead', 'identical'].includes(range.status) && range.total_commits === range.commits.length
        && range.commits.length < 250 && range.files !== undefined && range.files.length < 300
        && range.files.every(hasReleasePatch),
    }
    if (!pull.merged) {
      const [commits, files] = await Promise.all([
        api.paginate(api.rest.pulls.listCommits, { ...scope, pull_number: number, per_page: 100 }),
        api.paginate(api.rest.pulls.listFiles, { ...scope, pull_number: number, per_page: 100 }),
      ])
      // Re-read after the unpinned pull request APIs. Never bind a new diff to an old head.
      const current = (await api.rest.pulls.get({ ...scope, pull_number: number })).data
      if (current.head.sha !== pull.head.sha || current.base.sha !== pull.base.sha
        || current.base.ref !== pull.base.ref || current.title !== pull.title || current.body !== pull.body
        || current.state !== pull.state || current.draft !== pull.draft || current.merged !== pull.merged) {
        return unavailable('The pull request changed while reading its release range.')
      }
      return planPackageReleaseBeforeMerge({
        ...common,
        commits: [
          ...common.commits,
          ...commits.map(commit => commit.commit.message),
        ],
        files: [
          ...common.files,
          ...await releaseFiles(files, pull.base.sha, pull.head.sha),
        ],
        complete: common.complete && commits.length === pull.commits && commits.length < 250
          && files.length === pull.changed_files && files.length < 300 && files.every(hasReleasePatch),
      })
    }
    return planPackageRelease({
      ...common,
      merged: true,
      sourceIncluded: pull.merge_commit_sha !== null && range.commits.some(commit => commit.sha === pull.merge_commit_sha),
      sourceSha: sha,
      mergeSha: pull.merge_commit_sha ?? '',
    })
  }

  const comment: PackageReleaseSource['comment'] = async (number, bodyText, commentId) => {
    const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: number, writer: 'release comment' }, bodyText)
    const body = outgoing.text
    const api = await client('item_write')
    // Search on recovery too. A lost create response must not post another comment.
    // A deleted comment falls back to the search, so the pass recreates it instead of failing forever.
    const stored = commentId === undefined
      ? null
      : await api.rest.issues.getComment({ ...scope, comment_id: commentId }).then(result => result.data).catch((error: unknown) => {
          if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
            return null
          throw error
        })
    const comments = stored === null
      ? await api.paginate(api.rest.issues.listComments, { ...scope, issue_number: number, per_page: 100 })
      : [stored]
    const existing = comments.find(comment => comment.user?.login.toLowerCase() === actor.login.toLowerCase()
      && comment.issue_url.endsWith(`/issues/${number}`) && comment.body?.startsWith(PACKAGE_RELEASE_MARKER))
    if (stored !== null && existing === undefined)
      throw new Error('The release comment no longer belongs to this Task.')
    // The controller stores the body GitHub holds, because a tick on this
    // comment must match it exactly. The draft text lives with the note.
    if (existing !== undefined) {
      if (existing.body !== body)
        await outgoing.send(sent => api.rest.issues.updateComment({ ...scope, comment_id: existing.id, body: sent }))
      return { id: existing.id, body }
    }
    return { id: (await outgoing.send(sent => api.rest.issues.createComment({ ...scope, issue_number: number, body: sent }))).data.id, body }
  }
  return {
    inspect,
    comment,
    async candidates() {
      const api = await client('read')
      const numbers: number[] = []
      const cutoff = options.now().getTime() - 7 * 86_400_000
      const open = await api.paginate(api.rest.pulls.list, {
        ...scope,
        state: 'open',
        base: repository.defaultBranch,
        per_page: 100,
      })
      numbers.push(...open.filter(pull => !pull.draft && releaseTitle.test(pull.title)).map(pull => pull.number))
      for await (const response of api.paginate.iterator(api.rest.pulls.list, {
        ...scope,
        state: 'closed',
        base: repository.defaultBranch,
        sort: 'updated',
        direction: 'desc',
        per_page: 100,
      })) {
        for (const pull of response.data) {
          if (Date.parse(pull.updated_at) < cutoff)
            return numbers
          if (pull.merged_at !== null && releaseTitle.test(pull.title))
            numbers.push(pull.number)
        }
      }
      return numbers
    },
    async prepare(record) {
      const plan = record.plan
      if (await sourceSha() !== plan.sourceSha)
        return blocked('The default branch advanced. Request a release from its latest merged pull request.')
      if (!await checkRunsPassed(plan.sourceSha, true))
        return null
      const current = await manifest(config.manifest, plan.sourceSha)
      const tag = `${config.tagPrefix}${plan.version}`
      if (current.version === plan.version)
        return { _tag: 'Publishing', tag, sha: plan.sourceSha }
      if (!repository.writablePullRequestAuthors.some(author => author.toLowerCase() === actor.login.toLowerCase()))
        return blocked(`Add ${actor.login} to writable_pr_authors before enabling release preparation.`)
      const files = await Promise.all(config.versionFiles.map(async (path) => {
        const value = await manifest(path, plan.sourceSha)
        if (value.version !== plan.previousVersion)
          throw new Error(`Release file ${path} has a different version.`)
        return {
          path,
          mode: '100644' as const,
          type: 'blob' as const,
          content: `${JSON.stringify({ ...value, version: plan.version }, null, 2)}\n`,
        }
      }))
      if (config.changelog !== undefined) {
        const reader = await client('read')
        const range = (await reader.rest.repos.compareCommits({ ...scope, base: plan.previousTag, head: plan.sourceSha })).data
        const changes = range.commits.map(commit => `- ${commit.commit.message.split('\n')[0]?.replace(/[[\]<>]/g, '')} ([${commit.sha.slice(0, 7)}](https://github.com/${repository.github}/commit/${commit.sha}))`).join('\n')
        const section = `## ${plan.version}\n\n[Compare changes](https://github.com/${repository.github}/compare/${plan.previousTag}...${tag})\n\n${changes}\n\n`
        files.push({
          path: config.changelog,
          mode: '100644',
          type: 'blob',
          content: `${section}${await content(config.changelog, plan.sourceSha)}`,
        })
      }
      const api = await client('contents_write')
      const base = (await api.rest.git.getCommit({ ...scope, commit_sha: plan.sourceSha })).data
      const tree = (await api.rest.git.createTree({ ...scope, base_tree: base.tree.sha, tree: files })).data
      const branch = `release/${record.pullRequestNumber}-${plan.version}`
      let headSha = await getRef(`heads/${branch}`)
      if (headSha === null) {
        const commit = (await api.rest.git.createCommit({
          ...scope,
          tree: tree.sha,
          parents: [plan.sourceSha],
          message: `chore(release): prepare ${tag}`,
        })).data
        if (await sourceSha() !== plan.sourceSha)
          return blocked('The default branch advanced. Request a release from its latest merged pull request.')
        await api.rest.git.createRef({ ...scope, ref: `refs/heads/${branch}`, sha: commit.sha })
        headSha = commit.sha
      }
      else {
        const commit = (await api.rest.git.getCommit({ ...scope, commit_sha: headSha })).data
        if (commit.tree.sha !== tree.sha || commit.parents.length !== 1 || commit.parents[0]?.sha !== plan.sourceSha)
          return blocked('The release branch changed outside this Task.')
      }
      const description = `Release ${plan.packageName}@${plan.version}, requested on #${record.pullRequestNumber}.`
      const template = (await options.template()).replace(/^- \[ \] 🧹 Chore$/m, '- [x] 🧹 Chore').replace(/^> 🤖 AI disclosure:.*$/gm, '').trimEnd()
      const body = `${template}\n\n${description}\n\n> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).`
      const writer = await client('item_write')
      const existing = (await writer.rest.pulls.list({
        ...scope,
        state: 'all',
        head: `${owner}:${branch}`,
        base: repository.defaultBranch,
      })).data
      const pull = existing[0] ?? (await publicBody(options.publicText, { repository: repository.github, itemNumber: null, writer: 'pull request description' }, body).send(sent => writer.rest.pulls.create({
        ...scope,
        head: branch,
        base: repository.defaultBranch,
        title: `chore(release): prepare ${tag}`,
        body: sent,
      }), created => created.data.number)).data
      return {
        _tag: 'Prepared',
        pullRequestNumber: pull.number,
        headSha,
        branch,
      }
    },
    async merge(record) {
      const api = await client('read')
      const pull = (await api.rest.pulls.get({ ...scope, pull_number: record.state.pullRequestNumber })).data
      if (pull.head.sha !== record.state.headSha || pull.base.ref !== repository.defaultBranch)
        return blocked('The release pull request changed outside this Task.')
      if (pull.merged) {
        if (pull.merge_commit_sha === null)
          throw new Error('The release merge commit is unavailable.')
        // A human merge can include a newer base. Verify the exact published tree before tagging.
        const merged = (await api.rest.git.getCommit({ ...scope, commit_sha: pull.merge_commit_sha })).data
        const prepared = (await api.rest.git.getCommit({ ...scope, commit_sha: record.state.headSha })).data
        if (merged.tree.sha !== prepared.tree.sha)
          return blocked('The release merge includes unverified changes.')
        return { _tag: 'Publishing', tag: `${config.tagPrefix}${record.plan.version}`, sha: pull.merge_commit_sha }
      }
      if (pull.state === 'closed')
        return blocked('The release pull request was closed without merging.')
      if (await sourceSha() !== record.plan.sourceSha)
        return blocked('The default branch advanced. Request a release from its latest merged pull request.')
      if (!repository.pullRequestReview)
        return null
      const review = options.review(pull.number, record.state.headSha)
      if (review._tag !== 'Current' || review.run.outcome._tag !== 'Ready'
        || (review.run.outcome.confidence ?? 0) < 90 || review.run.baseRef !== repository.defaultBranch
        || Object.values(review.run.gates).some(gate => gate._tag !== 'Passed')) {
        return null
      }
      if (!await checkRunsPassed(record.state.headSha) || pull.mergeable_state !== 'clean')
        return null
      if (await sourceSha() !== record.plan.sourceSha)
        return blocked('The default branch advanced. Request a release from its latest merged pull request.')
      const writer = await client('pull_request_merge')
      const merged = (await writer.rest.pulls.merge({
        ...scope,
        pull_number: pull.number,
        sha: record.state.headSha,
        merge_method: 'squash',
      })).data
      if (!merged.merged)
        throw new Error('GitHub did not merge the release pull request.')
      // Re-read on the next pass to verify the merge tree, including any concurrent base movement.
      return null
    },
    async publish(record) {
      const { sha, tag } = record.state
      if (!await checkRunsPassed(sha, true))
        return null
      const existing = await getRef(`tags/${tag}`)
      if (existing !== null && existing !== sha)
        return blocked('The release tag already points to a different commit.')
      if (existing === null) {
        // The pinned commit must remain on the default branch, even after a fast-forward.
        const reader = await client('read')
        const range = (await reader.rest.repos.compareCommits({ ...scope, base: sha, head: await sourceSha() })).data
        if (!['ahead', 'identical'].includes(range.status))
          return blocked('The release commit left the default branch.')
        const writer = await client('contents_write')
        await writer.rest.git.createRef({ ...scope, ref: `refs/tags/${tag}`, sha })
      }
      const reader = await client('checks_read')
      const runs = (await reader.rest.actions.listWorkflowRuns({
        ...scope,
        workflow_id: config.workflow,
        head_sha: sha,
        event: 'push',
        per_page: 100,
      })).data.workflow_runs.filter(run => run.head_branch === tag).sort((a, b) => b.id - a.id)
      const run = runs[0]
      if (run === undefined || run.status !== 'completed')
        return null
      if (run.conclusion !== 'success')
        return blocked(`Release workflow failed: ${run.html_url}. Review that workflow before requesting recovery.`)
      for (const path of config.versionFiles.filter(path => path.endsWith('package.json'))) {
        const pkg = await manifest(path, sha)
        if (pkg.private)
          continue
        if (typeof pkg.name !== 'string')
          throw new TypeError('A public release package has no npm name.')
        const npm = await registry(pkg.name)
        // A later release can move latest before this receipt reconciles.
        // Verify the pinned version without moving any npm tag backwards.
        if (npm === null || npm.versions[record.plan.version]?.version !== record.plan.version || !stableVersionAtLeast(npm['dist-tags'].latest, record.plan.version))
          return null
      }
      const github = await client('read')
      const release = await github.rest.repos.getReleaseByTag({ ...scope, tag })
      if (release.data.draft || release.data.prerelease)
        throw new Error('The GitHub release is not a published stable release.')
      return release.data.html_url
    },
    async applyReleaseNote({ tag, text }) {
      const reader = await client('read')
      const release = (await reader.rest.repos.getReleaseByTag({ ...scope, tag })).data
      // The marker makes a retry after a lost response add nothing.
      if (release.body?.includes(RELEASE_NOTE_MARKER))
        return release.html_url
      const existing = release.body ?? ''
      const suffix = `\n\n${existing}`
      const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: null, writer: 'GitHub release' }, `${text}\n\n${RELEASE_NOTE_DISCLOSURE}\n${RELEASE_NOTE_MARKER}${suffix}`)
      // Approval covers the draft only. Refuse a conflict before requesting write access.
      // The controller settles 409 refusals and shows their reason for a maintainer decision.
      if (!outgoing.text.endsWith(suffix))
        throw Object.assign(new Error('Adding this draft would change existing release notes. A maintainer must decide how to handle those notes.'), { status: 409 })
      const writer = await client('contents_write')
      await outgoing.send(body => writer.rest.repos.updateRelease({ ...scope, release_id: release.id, body }))
      return release.html_url
    },
    async releaseNoteContext(record) {
      const api = await client('read')
      const range = (await api.rest.repos.compareCommits({ ...scope, base: record.plan.previousTag, head: record.state.sha })).data
      // Squash merges name their pull request at the end of the subject.
      const numbers = [
        ...new Set(range.commits.flatMap((commit) => {
          const number = /\(#(\d+)\)$/.exec(commit.commit.message.split('\n')[0]?.trim() ?? '')?.[1]
          return number === undefined
            ? []
            : [
                Number(number),
              ]
        })),
      ].slice(0, MAXIMUM_RELEASE_NOTE_PULL_REQUESTS)
      const pulls = await Promise.all(numbers.map(number => api.rest.pulls.get({ ...scope, pull_number: number }).then(result => result.data).catch((error: unknown) => {
        // A subject can name an issue instead of a pull request. It adds no draft evidence.
        if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404)
          return null
        throw error
      })))
      return pulls.flatMap(pull => pull === null || pull.merged_at === null || /^chore\(release\)/i.test(pull.title)
        ? []
        : [
            {
              number: pull.number,
              title: pull.title,
              body: (pull.body ?? '').slice(0, MAXIMUM_RELEASE_NOTE_BODY),
            },
          ])
    },
  }
}
