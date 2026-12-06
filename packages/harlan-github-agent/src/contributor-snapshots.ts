import type { Result } from './result.ts'
import { Buffer } from 'node:buffer'
import { isRecord } from './repository-handoff-types.ts'
import { err, ok } from './result.ts'

export interface ContributorAccount {
  id: number
  login: string
}

export function isContributorLogin(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(value)
}

interface ContributorItem {
  account: ContributorAccount
  number: number
  title: string
  body: string
}

export type ContributorCandidate = ContributorItem & (
  | { kind: 'issue', defaultBranch: string }
  | { kind: 'pull_request', base: string, head: string }
)

export type ContributorSnapshot
  = | { kind: 'issue', base: string, files: Array<{ path: string, text: string }> }
    | { kind: 'pull_request', base: string, head: string, files: Array<{ path: string, patch: string }>, omittedFiles: string[] }

export interface PublicContributorSource {
  account: (login: string, signal: AbortSignal) => Promise<Result<ContributorAccount, string>>
  candidates: (signal: AbortSignal) => Promise<Result<ContributorCandidate[], string>>
  snapshot: (candidate: ContributorCandidate, signal: AbortSignal) => Promise<Result<ContributorSnapshot, string>>
}

const snapshotBytes = 24_000
const docPaths = ['README.md', 'package.json']

function sha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{40}$/.test(value)
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function account(value: unknown): ContributorAccount | undefined {
  return isRecord(value) && value.type === 'User' && positiveInteger(value.id) && isContributorLogin(value.login)
    ? { id: value.id, login: value.login }
    : undefined
}

function item(value: Record<string, unknown>): ContributorItem | undefined {
  const author = account(value.user)
  if (author === undefined || !positiveInteger(value.number) || typeof value.title !== 'string' || value.state !== 'open'
    || (value.body !== null && typeof value.body !== 'string')) {
    return undefined
  }
  return {
    account: author,
    number: value.number,
    title: value.title,
    body: value.body ?? '',
  }
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (reader === undefined)
    throw new Error('GitHub returned an empty response.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done)
        break
      size += chunk.value.byteLength
      if (size > 2 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('GitHub response exceeds the pilot size limit.')
      }
      chunks.push(chunk.value)
    }
  }
  finally { reader.releaseLock() }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export function createPublicContributorSource(options: { repository: string, fetch: typeof globalThis.fetch }): PublicContributorSource {
  if (!/^[\w-]+\/[\w.-]+$/.test(options.repository))
    throw new Error('Expected one GitHub repository.')
  const root = `/repos/${options.repository}`
  // Credentials, redirects, repository URLs, and local files never enter this source.
  async function read(path: string, signal: AbortSignal): Promise<Result<unknown, string>> {
    try {
      const response = await options.fetch(new URL(path, 'https://api.github.com'), {
        headers: { 'accept': 'application/vnd.github+json', 'user-agent': 'harlan-github-agent' },
        redirect: 'error',
        signal,
      })
      if (!response.ok) {
        await response.body?.cancel()
        return err(`Public GitHub read failed (HTTP ${response.status}).`)
      }
      if (/rel="next"/.test(response.headers.get('link') ?? '') && path.includes('per_page=100')) {
        await response.body?.cancel()
        return err('The open item list exceeds the pilot limit.')
      }
      return ok(await boundedJson(response))
    }
    catch {
      return err(signal.aborted ? 'The public GitHub read was cancelled.' : 'The public GitHub response was unavailable.')
    }
  }

  async function publicRepository(signal: AbortSignal): Promise<Result<string, string>> {
    const result = await read(root, signal)
    if (result._tag === 'Err')
      return result
    const repo = result.value
    return isRecord(repo) && repo.private === false && repo.visibility === 'public' && repo.archived === false
      && typeof repo.full_name === 'string' && repo.full_name.toLowerCase() === options.repository.toLowerCase()
      && typeof repo.default_branch === 'string' && repo.default_branch !== ''
      ? ok(repo.default_branch)
      : err('Contributor analysis requires the configured repository to be public.')
  }

  return {
    async account(login, signal) {
      if (!isContributorLogin(login))
        return err('Enter a valid GitHub login.')
      const available = await publicRepository(signal)
      if (available._tag === 'Err')
        return available
      const result = await read(`/users/${encodeURIComponent(login)}`, signal)
      if (result._tag === 'Err')
        return result
      const user = account(result.value)
      return user !== undefined && user.login.toLowerCase() === login.toLowerCase()
        ? ok(user)
        : err('GitHub did not confirm the account.')
    },
    async candidates(signal) {
      const branch = await publicRepository(signal)
      if (branch._tag === 'Err')
        return branch
      const [issues, pulls] = await Promise.all([
        read(`${root}/issues?state=open&per_page=100&sort=updated&direction=desc`, signal),
        read(`${root}/pulls?state=open&per_page=100&sort=updated&direction=desc`, signal),
      ])
      if (issues._tag === 'Err')
        return issues
      if (pulls._tag === 'Err')
        return pulls
      if (!Array.isArray(issues.value) || !Array.isArray(pulls.value))
        return err('GitHub returned an invalid open item list.')
      return ok([
        ...issues.value.flatMap((value: unknown): ContributorCandidate[] => {
          if (!isRecord(value) || 'pull_request' in value)
            return []
          const issue = item(value)
          return issue === undefined
            ? []
            : [
                { ...issue, kind: 'issue', defaultBranch: branch.value },
              ]
        }),
        ...pulls.value.flatMap((value: unknown): ContributorCandidate[] => {
          if (!isRecord(value) || value.draft !== false || !isRecord(value.base) || !isRecord(value.head)
            || !sha(value.base.sha) || !sha(value.head.sha)) {
            return []
          }
          const pull = item(value)
          return pull === undefined
            ? []
            : [
                {
                  ...pull,
                  kind: 'pull_request',
                  base: value.base.sha,
                  head: value.head.sha,
                },
              ]
        }),
      ])
    },
    async snapshot(candidate, signal) {
      if (candidate.kind === 'pull_request') {
        if (!sha(candidate.base) || !sha(candidate.head))
          return err('The pull request lacks exact commit SHAs.')
        const comparison = await read(`${root}/compare/${candidate.base}...${candidate.head}`, signal)
        if (comparison._tag === 'Err')
          return comparison
        const data = comparison.value
        if (!isRecord(data) || !isRecord(data.base_commit) || data.base_commit.sha !== candidate.base
          || !isRecord(data.merge_base_commit) || !sha(data.merge_base_commit.sha)
          || !Array.isArray(data.files) || data.files.length === 0 || data.files.length > 8) {
          return err('The pull request exceeds the pilot scope or has no complete diff.')
        }
        const files: Array<{ path: string, patch: string }> = []
        const omittedFiles: string[] = []
        let bytes = 0
        for (const file of data.files as unknown[]) {
          if (!isRecord(file) || typeof file.filename !== 'string' || file.filename.length > 500)
            return err('GitHub returned an invalid changed file.')
          if (typeof file.patch !== 'string') {
            omittedFiles.push(file.filename)
            continue
          }
          if (!file.patch.startsWith('@@ '))
            return err('GitHub returned an invalid text patch.')
          const lines = file.patch.split('\n')
          const additions = lines.filter(line => line.startsWith('+')).length
          const deletions = lines.filter(line => line.startsWith('-')).length
          if (additions !== file.additions || deletions !== file.deletions)
            return err('The pull request includes an incomplete text patch.')
          bytes += Buffer.byteLength(file.filename) + Buffer.byteLength(file.patch)
          if (bytes > snapshotBytes)
            return err('The pull request exceeds the pilot diff size limit.')
          files.push({ path: file.filename, patch: file.patch })
        }
        return files.length === 0
          ? err('GitHub did not supply any complete text patches.')
          : ok({
              kind: 'pull_request',
              base: data.merge_base_commit.sha,
              head: candidate.head,
              files,
              omittedFiles,
            })
      }

      const commit = await read(`${root}/commits/${encodeURIComponent(candidate.defaultBranch)}`, signal)
      if (commit._tag === 'Err')
        return commit
      const revision = commit.value
      if (!isRecord(revision) || !sha(revision.sha)
        || !isRecord(revision.commit) || !isRecord(revision.commit.tree) || !sha(revision.commit.tree.sha)) {
        return err('GitHub did not resolve the default branch to an exact commit and tree.')
      }
      const tree = await read(`${root}/git/trees/${revision.commit.tree.sha}`, signal)
      if (tree._tag === 'Err')
        return tree
      if (!isRecord(tree.value) || tree.value.sha !== revision.commit.tree.sha
        || tree.value.truncated !== false || !Array.isArray(tree.value.tree)) {
        return err('GitHub did not return the complete tracked root tree.')
      }
      const files: Array<{ path: string, text: string }> = []
      let remaining = snapshotBytes
      for (const entry of tree.value.tree as unknown[]) {
        if (!isRecord(entry) || typeof entry.path !== 'string' || !docPaths.includes(entry.path)
          || entry.type !== 'blob' || !['100644', '100755'].includes(String(entry.mode)) || !sha(entry.sha)
          || typeof entry.size !== 'number' || entry.size < 0 || entry.size > Math.min(16_000, remaining)) {
          continue
        }
        const blob = await read(`${root}/git/blobs/${entry.sha}`, signal)
        if (blob._tag === 'Err')
          return blob
        if (!isRecord(blob.value) || blob.value.sha !== entry.sha || blob.value.encoding !== 'base64' || typeof blob.value.content !== 'string')
          return err('GitHub did not return the expected tracked file.')
        const bytes = Buffer.from(blob.value.content, 'base64')
        if (bytes.length !== entry.size || bytes.includes(0))
          return err('GitHub did not return complete text for the tracked file.')
        remaining -= bytes.length
        files.push({
          path: entry.path,
          text: bytes.toString('utf8'),
        })
      }
      return files.length === 0
        ? err('No tracked project documentation fits the pilot scope.')
        : ok({ kind: 'issue', base: revision.sha, files })
    },
  }
}
