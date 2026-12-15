import type { Octokit } from 'octokit'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { UploadUserAsset } from './github-user-assets.ts'
import type { PublicTextGuard, PublicTextTarget } from './public-text.ts'
import type { Result } from './result.ts'
import type { GitHubIssueItem, GitHubItem, GitHubPullRequestItem, PullRequestDiagram, RepositoryMapping, RoutineName } from './types.ts'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { approvalLabels, hasAutoMergeLabel } from './approval-labels.ts'
import { isControllerOwned, pullRequestPurpose } from './baseline-repair-state.ts'
import { candidateFingerprintMarker, hasRoutineIssueLabel } from './candidate-issue-controller.ts'
import { githubAccountBody } from './github-account.ts'
import { createAuthenticatedClient } from './github-auth.ts'
import { currentBaseSha } from './github-base.ts'
import { FOLLOW_UP_ISSUE_LABEL, hasFollowUpIssueLabel } from './github-comment-format.ts'
import { createGitHubResponseCache } from './github-response-cache.ts'
import { AUTOMATED_ISSUE_TRIAGE_MARKER } from './issue-triage.ts'
import { publicBody, publicFields } from './public-text.ts'
import { err, ok } from './result.ts'
import { isRoutineTrackingIssue } from './routine-report-controller.ts'
import { ROUTINE_SPEC_PATH } from './routine-spec.ts'

export interface GitHubReadError {
  /** Only a 404 on the pull request itself, never its base branch or token. */
  missingPullRequest?: true
  repository: string
  message: string
  status?: number
}

/**
 * Guards a title and a body in one write, so an accepted item reports its hits once.
 *
 * GitHub renders the title apart from the body, so each is guarded alone. A
 * withheld body keeps its own marker lines, and the title stays the title.
 * `itemNumber` reads the number GitHub gave a new issue or pull request, so
 * its Incident names it.
 */
function publicTitledBody<T>(guard: PublicTextGuard, target: PublicTextTarget, input: { title: string, body: string }, write: (fields: { title: string, body: string }) => Promise<T>, itemNumber?: (written: T) => number): Promise<T> {
  // A GitHub title occupies one line.
  return publicFields(guard, target, {
    title: input.title.replaceAll(/[\r\n]/g, ' '),
    body: input.body,
  }).send(write, itemNumber)
}

/** A listed Item whose complete detail is unavailable, never a closure. */
export interface GitHubUnavailableItem {
  kind: 'unavailable'
  itemKind: 'pull_request'
  number: number
  error: GitHubReadError
}

export type GitHubOpenItemObservation = GitHubItem | GitHubUnavailableItem

export interface GitHubSource {
  isBranchProtected: (repository: RepositoryMapping, branch: string, signal?: AbortSignal) => Promise<Result<boolean, GitHubReadError>>
  hasOpenPullRequestForBranch: (repository: RepositoryMapping, headRef: string, signal?: AbortSignal) => Promise<Result<boolean, GitHubReadError>>
  getIssue: (repository: RepositoryMapping, number: number, signal?: AbortSignal) => Promise<Result<GitHubIssueItem, GitHubReadError>>
  getPullRequest: (repository: RepositoryMapping, number: number, signal?: AbortSignal) => Promise<Result<GitHubPullRequestItem, GitHubReadError>>
  listOpenItems: (repository: RepositoryMapping, signal?: AbortSignal) => Promise<Result<GitHubOpenItemObservation[], GitHubReadError>>
  /** Reads the Routine spec from the default branch, with the commit it came from. */
  readRoutineSpec: (repository: RepositoryMapping, signal?: AbortSignal) => Promise<Result<RoutineSpecSource, GitHubReadError>>
}

/**
 * One repository's Routine spec as GitHub holds it.
 *
 * `Absent` is the normal answer. Most repositories declare no Routines, and a
 * missing file is not a fault.
 */
export type RoutineSpecSource
  = | { _tag: 'Absent', specSha: string }
    | { _tag: 'Present', specSha: string, text: string }

export interface GitHubSourceOptions {
  tokens: GitHubTokenProvider
  issueCutoff: string
  /** The login the controller posts as, which depends on how the repository authenticates. */
  actorLogin: (repository: RepositoryMapping) => string
  /** Verifies the issue number and current text against a local publication receipt. */
  isPublishedFollowUpIssue?: (repository: RepositoryMapping, issue: { number: number, title: string, body: string | null }) => boolean
  createClient?: (token: string) => Octokit
  userAgent?: string
}

export interface PublishedPullRequest {
  number: number
  url: string
  diagram: PullRequestDiagramOutcome
}

/** What became of the diagram a publication carried. */
export type PullRequestDiagramOutcome
  = | { _tag: 'None' }
    | { _tag: 'Attached', url: string }
    | { _tag: 'Skipped', reason: string }

export interface GitHubPullRequestPublisher {
  ensurePullRequest: (input: {
    repository: RepositoryMapping
    /** The branch the pull request merges into. A stack names another pull request's head branch. */
    baseRef: string
    headRef: string
    expectedHeadSha: string
    title: string
    body: string
    labels?: Array<{ name: string, color: string, description: string }>
    /** A drawn picture to upload and place in the body before the AI disclosure. */
    diagram?: PullRequestDiagram
    /** Rechecks local and remote authority immediately before creating a new pull request. */
    beforeCreate?: () => Promise<Result<void, string>>
  }, signal?: AbortSignal) => Promise<Result<PublishedPullRequest, GitHubReadError>>
}

export interface GitHubPullRequestPublisherOptions extends Pick<GitHubSourceOptions, 'tokens' | 'userAgent'> {
  createClient?: (token: string) => Octokit
  /** Uploads one image for a description. Absent means every diagram is skipped with a reason. */
  uploadAsset?: UploadUserAsset
}

/** A publisher that writes bodies. Every body it writes passes through `publicText`. */
export interface GitHubBodyPublisherOptions extends GitHubPullRequestPublisherOptions {
  publicText: PublicTextGuard
}

const disclosureLine = /^>\s*🤖 AI disclosure:/

/**
 * The body with its picture where a reviewer looks first.
 *
 * The pr skill puts a diagram after the why and before the AI disclosure, and
 * every controller body ends with that disclosure, so the image goes right
 * above it. A body without the line gets the image at the end.
 */
export function withPullRequestDiagram(body: string, diagram: { alt: string, url: string }): string {
  const image = `![${diagram.alt.replaceAll(/[\r\n]+/g, ' ').replaceAll(']', ')')}](${diagram.url})`
  const lines = body.trimEnd().split(/\r?\n/)
  const disclosure = lines.findIndex(line => disclosureLine.test(line))
  if (disclosure === -1)
    return `${lines.join('\n')}\n\n${image}`
  return [
    ...lines.slice(0, disclosure),
    image,
    '',
    ...lines.slice(disclosure),
  ].join('\n').replaceAll(/\n{3,}/g, '\n\n')
}

function repositoryParts(repository: string): { owner: string, repo: string } {
  const [owner, repo] = repository.split('/')
  if (owner === undefined || repo === undefined)
    throw new Error(`Invalid repository mapping: ${repository}.`)
  return { owner, repo }
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error))
    return undefined
  return typeof error.status === 'number'
    ? error.status
    : undefined
}

export function isAutomatedGitHubActor(
  actor: { login: string, type?: string | undefined },
  allowedPullRequestAuthors: readonly string[] = [],
): boolean {
  const login = actor.login.toLowerCase()
  if (allowedPullRequestAuthors.some(author => author.toLowerCase() === login))
    return false
  return actor.type === 'Bot' || login.includes('bot') || login.startsWith('app/')
}

export function isEligibleGitHubSubjectAuthor(
  actor: { login: string, type?: string | undefined },
  subject:
    | { kind: 'issue', routineFiled: boolean }
    | { kind: 'pull_request', allowedAuthors: readonly string[] },
): boolean {
  if (subject.kind === 'issue')
    return subject.routineFiled || !isAutomatedGitHubActor(actor)
  return !isAutomatedGitHubActor(actor, subject.allowedAuthors)
}

/**
 * A follow-up label permits discovery. Only a matching receipt permits automatic work.
 */
function serviceFiledIssue(repository: RepositoryMapping, issue: GitHubIssue, comments: GitHubIssueComment[], labels: readonly string[], options: GitHubSourceOptions): boolean {
  if (!hasFollowUpIssueLabel(labels))
    return hasRoutineIssueLabel(labels)
  const actor = options.actorLogin(repository).toLowerCase()
  return issue.user?.login.toLowerCase() === actor
    && comments.every(comment => comment.user?.login.toLowerCase() === actor && comment.body?.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
    && options.isPublishedFollowUpIssue?.(repository, { number: issue.number, title: issue.title, body: issue.body ?? null }) === true
}

export function isIssueAtOrAfterCutoff(createdAt: string, cutoff: string): boolean {
  return Date.parse(createdAt) >= Date.parse(`${cutoff}T00:00:00.000Z`)
}

function labelNames(labels: Array<string | { name?: string }>): string[] {
  return labels.flatMap(label => typeof label === 'string'
    ? [label]
    : label.name === undefined
      ? []
      : [label.name])
}

type GitHubIssue = Awaited<ReturnType<Octokit['rest']['issues']['get']>>['data']
type GitHubIssueComment = Awaited<ReturnType<Octokit['rest']['issues']['listComments']>>['data'][number]

function issueContentDigest(input: {
  body: string
  comments: readonly { id: number, author: string, body: string, updatedAt: string }[]
  labels: readonly string[]
  title: string
}): string {
  return createHash('sha256').update(JSON.stringify({
    title: input.title,
    body: input.body,
    comments: [...input.comments].sort((left, right) => left.id - right.id),
    labels: [...input.labels].map(label => label.toLowerCase()).sort(),
  })).digest('hex')
}

export function issueHumanComments(
  comments: readonly Pick<GitHubIssueComment, 'id' | 'user' | 'body' | 'updated_at'>[],
  actorLogin: string,
): Array<{ id: number, author: string, body: string, updatedAt: string }> {
  const controllerLogin = actorLogin.toLowerCase()
  return comments.flatMap(comment =>
    comment.body === undefined || comment.body === null
    || (comment.user?.login.toLowerCase() === controllerLogin && comment.body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
      ? []
      : [
          {
            id: comment.id,
            author: comment.user?.login ?? 'ghost',
            body: comment.body,
            updatedAt: comment.updated_at,
          },
        ])
}

export function issueContentDigestFromGitHub(
  issue: Pick<GitHubIssue, 'title' | 'body' | 'labels'>,
  comments: readonly Pick<GitHubIssueComment, 'id' | 'user' | 'body' | 'updated_at'>[],
  actorLogin: string,
  labels: readonly string[] = labelNames(issue.labels),
): string {
  return issueContentDigest({
    title: issue.title,
    body: issue.body ?? '',
    comments: issueHumanComments(comments, actorLogin),
    labels: labels.filter(label => !label.toLowerCase().startsWith('harlan-agent-')),
  })
}

function issueItem(
  repository: RepositoryMapping,
  issue: GitHubIssue,
  comments: GitHubIssueComment[],
  labels: string[],
  routineFiled: boolean,
  routineTracking: boolean,
  actorLogin: string,
): GitHubIssueItem {
  const controllerLogin = actorLogin.toLowerCase()
  return {
    kind: 'issue',
    closureReason: issue.state_reason ?? null,
    closureDetail: comments.filter(comment => comment.user?.login.toLowerCase() !== controllerLogin
      && repository.writablePullRequestAuthors.includes(comment.user?.login ?? '')).at(-1)?.body ?? null,
    approvalLabels: approvalLabels(labels),
    contentDigest: issueContentDigestFromGitHub(issue, comments, actorLogin, labels),
    repository: repository.github,
    number: issue.number,
    state: issue.state === 'closed'
      ? 'closed'
      : 'open',
    title: issue.title,
    author: issue.user?.login ?? 'ghost',
    url: issue.html_url,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    routineFiled,
    routineTracking,
  }
}

function pullRequestItem(
  repository: RepositoryMapping,
  pull: Awaited<ReturnType<Octokit['rest']['pulls']['get']>>['data'],
  liveBaseSha: string,
  actorLogin: string,
): GitHubPullRequestItem {
  const labels = labelNames(pull.labels)
  return {
    kind: 'pull_request',
    approvalLabels: approvalLabels(labels),
    autoMerge: hasAutoMergeLabel(labels),
    repository: repository.github,
    number: pull.number,
    state: pull.state === 'closed'
      ? 'closed'
      : 'open',
    mergedAt: pull.merged_at,
    mergeCommitSha: pull.merge_commit_sha,
    title: pull.title,
    body: pull.body ?? '',
    author: pull.user?.login ?? 'ghost',
    url: pull.html_url,
    createdAt: pull.created_at,
    updatedAt: pull.updated_at,
    draft: pull.draft ?? false,
    baseSha: liveBaseSha,
    baseRef: pull.base.ref,
    headSha: pull.head.sha,
    headRepository: pull.head.repo?.full_name ?? '',
    headRef: pull.head.ref,
    maintainerCanModify: pull.maintainer_can_modify ?? false,
    mergeState: pull.mergeable === false
      ? 'conflicting'
      : pull.mergeable === true
        ? 'clean'
        : 'unknown',
    purpose: pullRequestPurpose({
      actorLogin,
      authorLogin: pull.user?.login ?? 'ghost',
      body: pull.body ?? '',
      headRef: pull.head.ref,
      headRepository: pull.head.repo?.full_name ?? '',
      labels,
      repository: repository.github,
    }),
    controllerOwned: isControllerOwned(pull.user?.login ?? 'ghost', actorLogin),
  }
}

async function mapConcurrent<Input, Output>(
  values: Input[],
  concurrency: number,
  transform: (value: Input) => Promise<Output>,
): Promise<Output[]> {
  const output: Array<Output | undefined> = Array.from({ length: values.length })
  let nextIndex = 0

  await Promise.all(Array.from({
    length: Math.min(concurrency, values.length),
  }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      const value = values[index]
      if (value !== undefined)
        output[index] = await transform(value)
    }
  }))
  if (output.includes(undefined))
    throw new Error('Concurrent mapping completed without every result.')
  return output as Output[]
}

export function createGitHubSource(options: GitHubSourceOptions): GitHubSource {
  const responseCache = createGitHubResponseCache()
  const client = async (repository: string, signal?: AbortSignal): Promise<Result<Octokit, GitHubReadError>> => {
    const token = await options.tokens.getToken(repository, 'read', signal)
    if (token._tag === 'Err')
      return err(token.error)
    return ok(options.createClient?.(token.value.token) ?? createAuthenticatedClient({
      access: 'read',
      responseCache,
      repository,
      signal,
      token: token.value.token,
      tokens: options.tokens,
      userAgent: options.userAgent ?? 'harlan-github-agent/0.0.0',
    }))
  }

  return {
    readRoutineSpec: async (repository, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const request = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      // The spec is read at the default branch commit and never at a pull
      // request head. A pull request that could change the schedule could
      // schedule local agent work, so its head is never consulted.
      return currentBaseSha(octokit.value, owner, repo, repository.defaultBranch, signal)
        .then(async (specSha): Promise<Result<RoutineSpecSource, GitHubReadError>> => {
          const content = await octokit.value.rest.repos.getContent({
            owner,
            repo,
            path: ROUTINE_SPEC_PATH,
            ref: specSha,
            ...request,
          }).catch((error: unknown) => {
            if (errorStatus(error) === 404)
              return null
            throw error
          })
          if (content === null)
            return ok({ _tag: 'Absent', specSha })
          const data = content.data as { type?: string, content?: string, encoding?: string }
          if (data.type !== 'file' || typeof data.content !== 'string')
            return err({ repository: repository.github, message: `${ROUTINE_SPEC_PATH} is not a file.` })
          return ok({
            _tag: 'Present',
            specSha,
            text: Buffer.from(data.content, data.encoding === 'base64'
              ? 'base64'
              : 'utf8').toString('utf8'),
          })
        })
        .catch((error: unknown): Result<RoutineSpecSource, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
    isBranchProtected: async (repository, branch, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      return octokit.value.rest.repos.getBranch({
        owner,
        repo,
        branch,
        ...(signal === undefined
          ? {}
          : {
              request: { signal },
            }),
      })
        .then(response => ok(response.data.protected))
        .catch((error: unknown): Result<boolean, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
    hasOpenPullRequestForBranch: async (repository, headRef, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      return octokit.value.rest.pulls.list({
        owner,
        repo,
        state: 'open',
        head: `${owner}:${headRef}`,
        per_page: 1,
        ...(signal === undefined
          ? {}
          : {
              request: { signal },
            }),
      })
        .then(response => ok(response.data.length > 0))
        .catch((error: unknown): Result<boolean, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
    getIssue: async (repository, number, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const request = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      return Promise.all([
        octokit.value.rest.issues.get({
          owner,
          repo,
          issue_number: number,
          ...request,
        }),
        octokit.value.paginate(octokit.value.rest.issues.listComments, {
          owner,
          repo,
          issue_number: number,
          per_page: 100,
          ...request,
        }),
      ]).then(([response, comments]) => {
        const labels = labelNames(response.data.labels)
        return ok(issueItem(
          repository,
          response.data,
          comments,
          labels,
          serviceFiledIssue(repository, response.data, comments, labels, options),
          isRoutineTrackingIssue({
            repository: repository.github,
            account: repository.githubAccount,
            title: response.data.title,
            body: response.data.body,
            labels,
          }),
          options.actorLogin(repository),
        ))
      }).catch((error: unknown): Result<GitHubIssueItem, GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub request failed.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
    },
    getPullRequest: async (repository, number, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      return octokit.value.rest.pulls.get({
        owner,
        repo,
        pull_number: number,
        ...(signal === undefined
          ? {}
          : {
              request: { signal },
            }),
      })
        .then(async (response) => {
          // A closed stacked pull request may outlive its deleted base branch.
          const baseSha = response.data.state === 'closed'
            ? response.data.base.sha
            : await currentBaseSha(octokit.value, owner, repo, response.data.base.ref, signal)
          return ok(pullRequestItem(repository, response.data, baseSha, options.actorLogin(repository)))
        }, (error: unknown) => {
          if (errorStatus(error) !== 404)
            throw error
          return err({
            repository: repository.github,
            status: 404,
            missingPullRequest: true as const,
            message: error instanceof Error
              ? error.message
              : 'GitHub did not return the pull request.',
          })
        })
        .catch((error: unknown): Result<GitHubPullRequestItem, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
    listOpenItems: async (repository, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const requestOptions = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit

      const request = Promise.all([
        octokit.value.paginate(octokit.value.rest.issues.listForRepo, {
          owner,
          repo,
          state: 'open',
          per_page: 100,
          ...requestOptions,
        }),
        octokit.value.paginate(octokit.value.rest.pulls.list, {
          owner,
          repo,
          state: 'open',
          per_page: 100,
          ...requestOptions,
        }),
      ]).then(async ([issueRows, pullRows]) => {
        const baseShas = new Map<string, Promise<string>>()
        const baseShaFor = (branch: string): Promise<string> => {
          const existing = baseShas.get(branch)
          if (existing !== undefined)
            return existing
          const requested = currentBaseSha(octokit.value, owner, repo, branch, signal)
          baseShas.set(branch, requested)
          return requested
        }
        const eligibleIssueRows = issueRows
          .filter(issue => issue.pull_request === undefined)
          .flatMap((issue) => {
            // Labels permit discovery before comments and receipts are checked.
            const labels = labelNames(issue.labels)
            const discoverable = hasRoutineIssueLabel(labels) || hasFollowUpIssueLabel(labels)
            const routineTracking = isRoutineTrackingIssue({
              account: repository.githubAccount,
              repository: repository.github,
              title: issue.title,
              body: issue.body,
              labels,
            })
            if (!isEligibleGitHubSubjectAuthor({
              login: issue.user?.login ?? 'ghost',
              type: issue.user?.type,
            }, { kind: 'issue', routineFiled: discoverable })) {
              return []
            }
            if (!isIssueAtOrAfterCutoff(issue.created_at, options.issueCutoff))
              return []
            return [
              { issue, labels, routineTracking },
            ]
          })
        const issueSnapshots = await mapConcurrent(eligibleIssueRows, 4, async ({ issue, labels, routineTracking }) => {
          const comments = await octokit.value.paginate(octokit.value.rest.issues.listComments, {
            owner,
            repo,
            issue_number: issue.number,
            per_page: 100,
            ...requestOptions,
          })
          return issueItem(repository, issue, comments, labels, serviceFiledIssue(repository, issue, comments, labels, options), routineTracking, options.actorLogin(repository))
        })
        const issues: GitHubItem[] = issueSnapshots.filter(issue => isEligibleGitHubSubjectAuthor({ login: issue.author }, issue))

        const eligiblePullRows = pullRows.filter(pull => isEligibleGitHubSubjectAuthor({
          login: pull.user?.login ?? 'ghost',
          type: pull.user?.type,
        }, { kind: 'pull_request', allowedAuthors: repository.writablePullRequestAuthors }))
        const pullRequests = await mapConcurrent(eligiblePullRows, 4, (pull): Promise<GitHubOpenItemObservation> => octokit.value.rest.pulls.get({
          owner,
          repo,
          pull_number: pull.number,
          ...requestOptions,
        }).then(async (response): Promise<GitHubItem> => {
          const detail = response.data
          const baseSha = await baseShaFor(detail.base.ref)
          return pullRequestItem(repository, detail, baseSha, options.actorLogin(repository))
        }).catch((error: unknown): GitHubUnavailableItem => {
          // GitHub can list an open pull request while its exact read is
          // unavailable. Retain that identity without trusting partial data.
          if (signal?.aborted === true || errorStatus(error) !== 404)
            throw error
          return {
            kind: 'unavailable',
            itemKind: 'pull_request',
            number: pull.number,
            error: {
              repository: repository.github,
              status: 404,
              message: error instanceof Error
                ? error.message
                : 'GitHub request failed.',
            },
          }
        }))

        return [
          ...issues,
          ...pullRequests,
        ]
      })

      return request
        .then((subjects): Result<GitHubOpenItemObservation[], GitHubReadError> => ok(subjects))
        .catch((error: unknown): Result<GitHubOpenItemObservation[], GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
  }
}

/** Files the issue one Candidate proposes, so the Item pipeline can act on it. */
/** One issue that carries a hidden marker, with what proves who filed it. */
export interface MarkedIssue {
  number: number
  url: string
  title: string
  body: string | null
  authorLogin: string
  labels: string[]
}

export interface GitHubIssuePublisher {
  updateIssue: (input: { repository: RepositoryMapping, issueNumber: number, title: string, body: string }, signal?: AbortSignal) => Promise<Result<void, GitHubReadError>>
  createIssue: (input: {
    repository: RepositoryMapping
    title: string
    body: string
    labels?: readonly string[]
  }, signal?: AbortSignal, authorize?: () => Result<void, string>) => Promise<Result<{ number: number, url: string }, GitHubReadError>>
  /**
   * Finds the issue whose body carries a Candidate's fingerprint marker.
   *
   * A create whose reply was lost still files its issue, so every pass checks
   * before writing again.
   */
  findOpenIssueByFingerprint: (input: {
    repository: RepositoryMapping
    fingerprint: string
  }, signal?: AbortSignal) => Promise<Result<{ number: number, url: string } | null, GitHubReadError>>
  /** Finds the open issue whose body carries one exact hidden marker, after a create whose reply was lost. */
  findOpenIssueByMarker: (input: {
    repository: RepositoryMapping
    marker: string
  }, signal?: AbortSignal) => Promise<Result<{ number: number, url: string } | null, GitHubReadError>>
  /**
   * Lists the open follow-up-labelled issues whose body carries one exact hidden marker.
   *
   * Anyone can copy a marker into an issue. So each result carries its author,
   * labels, title, and body, for the caller to prove the controller filed it.
   */
  findFollowUpIssues: (input: {
    repository: RepositoryMapping
    marker: string
  }, signal?: AbortSignal) => Promise<Result<MarkedIssue[], GitHubReadError>>
  /** Finds a Routine log or one exact daily check-in, including closed issues. */
  findRoutineTrackingIssue: (input: {
    repository: RepositoryMapping
    routineName: RoutineName
    runId?: string
  }, signal?: AbortSignal) => Promise<Result<{ number: number, url: string } | null, GitHubReadError>>
  /** Finds one prior report comment after an unknown write result. */
  findIssueCommentByMarker: (input: {
    repository: RepositoryMapping
    issueNumber: number
    marker: string
  }, signal?: AbortSignal) => Promise<Result<{ id: number } | null, GitHubReadError>>
  /** Writes one comment, which is how a Routine run reports what it did. */
  createComment: (input: {
    repository: RepositoryMapping
    issueNumber: number
    body: string
  }, signal?: AbortSignal) => Promise<Result<{ id: number }, GitHubReadError>>
}

export function createGitHubIssuePublisher(options: GitHubBodyPublisherOptions): GitHubIssuePublisher {
  const itemWriteClient = async (repository: string, signal?: AbortSignal, assertRequest?: () => void) => {
    const credential = await options.tokens.getToken(repository, 'item_write', signal)
    if (credential._tag === 'Err')
      return credential
    const client = options.createClient?.(credential.value.token)
      ?? createAuthenticatedClient({
        access: 'item_write',
        repository,
        signal,
        token: credential.value.token,
        tokens: options.tokens,
        userAgent: options.userAgent ?? 'harlan-github-agent/0.0.0',
        ...(assertRequest === undefined
          ? {}
          : { assertRequest }),
      })
    return ok(client)
  }

  const findOpenIssueByMarker: GitHubIssuePublisher['findOpenIssueByMarker'] = async (input, signal) => {
    const { owner, repo } = repositoryParts(input.repository.github)
    const octokit = await itemWriteClient(input.repository.github, signal)
    if (octokit._tag === 'Err')
      return octokit
    const requestOptions = signal === undefined
      ? {}
      : {
          request: { signal },
        }
    return octokit.value.paginate(octokit.value.rest.issues.listForRepo, {
      owner,
      repo,
      state: 'open',
      per_page: 100,
      ...requestOptions,
    })
      .then((rows): Result<{ number: number, url: string } | null, GitHubReadError> => {
        const row = rows.find(row =>
          row.state === 'open' && row.pull_request === undefined && typeof row.body === 'string' && row.body.includes(input.marker))
        return ok(row === undefined
          ? null
          : { number: row.number, url: row.html_url })
      })
      .catch((error: unknown): Result<{ number: number, url: string } | null, GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: input.repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub request failed.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
  }

  const findFollowUpIssues: GitHubIssuePublisher['findFollowUpIssues'] = async (input, signal) => {
    const { owner, repo } = repositoryParts(input.repository.github)
    const octokit = await itemWriteClient(input.repository.github, signal)
    if (octokit._tag === 'Err')
      return octokit
    return octokit.value.paginate(octokit.value.rest.issues.listForRepo, {
      owner,
      repo,
      state: 'open',
      labels: FOLLOW_UP_ISSUE_LABEL,
      per_page: 100,
      ...(signal === undefined
        ? {}
        : {
            request: { signal },
          }),
    })
      .then((rows): Result<MarkedIssue[], GitHubReadError> => ok(rows
        .filter(row => row.state === 'open' && row.pull_request === undefined && typeof row.body === 'string' && row.body.includes(input.marker))
        .map(row => ({
          number: row.number,
          url: row.html_url,
          title: row.title,
          body: row.body ?? null,
          authorLogin: row.user?.login ?? 'ghost',
          labels: labelNames(row.labels),
        }))))
      .catch((error: unknown): Result<MarkedIssue[], GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: input.repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub request failed.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
  }

  return {
    findFollowUpIssues,
    async updateIssue(input, signal) {
      const { owner, repo } = repositoryParts(input.repository.github)
      const client = await itemWriteClient(input.repository.github, signal)
      if (client._tag === 'Err')
        return client
      return publicTitledBody(options.publicText, { repository: input.repository.github, itemNumber: input.issueNumber, writer: 'issue' }, {
        title: input.title,
        body: githubAccountBody(input.body, input.repository.githubAccount),
      }, fields => client.value.rest.issues.update({
        owner,
        repo,
        issue_number: input.issueNumber,
        ...fields,
        ...(signal === undefined
          ? {}
          : {
              request: { signal },
            }),
      })).then(() => ok(undefined)).catch((error: unknown): Result<void, GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: input.repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub refused the report update.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
    },
    async createIssue(input, signal, authorize) {
      const assertRequest = () => {
        signal?.throwIfAborted()
        const authority = authorize?.()
        if (authority?._tag === 'Err')
          throw new Error(authority.error)
      }
      const { owner, repo } = repositoryParts(input.repository.github)
      const octokit = await itemWriteClient(input.repository.github, signal, assertRequest)
      if (octokit._tag === 'Err')
        return octokit
      const request = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      return publicTitledBody(options.publicText, { repository: input.repository.github, itemNumber: null, writer: 'issue' }, {
        title: input.title,
        body: githubAccountBody(input.body, input.repository.githubAccount),
      }, (fields) => {
        assertRequest()
        return octokit.value.rest.issues.create({
          owner,
          repo,
          ...fields,
          ...(input.labels === undefined
            ? {}
            : {
                labels: [...input.labels],
              }),
          ...request,
        })
      }, response => response.data.number).then(response => ok({ number: response.data.number, url: response.data.html_url })).catch((error: unknown): Result<{ number: number, url: string }, GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: input.repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub refused the issue.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
    },
    async createComment(input, signal) {
      const octokit = await itemWriteClient(input.repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(input.repository.github)
      return publicBody(options.publicText, { repository: input.repository.github, itemNumber: input.issueNumber, writer: 'comment' }, githubAccountBody(input.body, input.repository.githubAccount))
        .send(body => octokit.value.rest.issues.createComment({
          owner,
          repo,
          issue_number: input.issueNumber,
          body,
          ...(signal === undefined
            ? {}
            : {
                request: { signal },
              }),
        }))
        .then(response => ok({ id: response.data.id }))
        .catch((error: unknown): Result<{ id: number }, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: input.repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub refused the comment.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },

    findOpenIssueByFingerprint: async (input, signal) => findOpenIssueByMarker({
      repository: input.repository,
      marker: candidateFingerprintMarker(input.fingerprint),
    }, signal),
    findOpenIssueByMarker,
    async findRoutineTrackingIssue(input, signal) {
      const { owner, repo } = repositoryParts(input.repository.github)
      const octokit = await itemWriteClient(input.repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const requestOptions = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      return octokit.value.paginate(octokit.value.rest.issues.listForRepo, {
        owner,
        repo,
        state: 'all',
        per_page: 100,
        ...requestOptions,
      })
        .then((rows): Result<{ number: number, url: string } | null, GitHubReadError> => {
          const row = rows.find(row => row.pull_request === undefined && isRoutineTrackingIssue({
            account: input.repository.githubAccount,
            repository: input.repository.github,
            title: row.title,
            body: row.body,
            labels: labelNames(row.labels),
          }) && row.labels.some(label => (typeof label === 'string'
            ? label
            : label.name) === `routine:${input.routineName}`)
          && (input.runId === undefined
            ? !row.body?.startsWith('<!-- routine-run:')
            : row.body?.startsWith(`<!-- routine-run: ${input.runId} -->\n`)))
          return ok(row === undefined
            ? null
            : { number: row.number, url: row.html_url })
        })
        .catch((error: unknown): Result<{ number: number, url: string } | null, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: input.repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
    async findIssueCommentByMarker(input, signal) {
      const { owner, repo } = repositoryParts(input.repository.github)
      const octokit = await itemWriteClient(input.repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const requestOptions = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      return octokit.value.paginate(octokit.value.rest.issues.listComments, {
        owner,
        repo,
        issue_number: input.issueNumber,
        per_page: 100,
        ...requestOptions,
      })
        .then((rows): Result<{ id: number } | null, GitHubReadError> => {
          const row = rows.find(row => typeof row.body === 'string' && row.body.includes(input.marker))
          return ok(row === undefined
            ? null
            : { id: row.id })
        })
        .catch((error: unknown): Result<{ id: number } | null, GitHubReadError> => {
          const status = errorStatus(error)
          return err({
            repository: input.repository.github,
            message: error instanceof Error
              ? error.message
              : 'GitHub request failed.',
            ...(status === undefined
              ? {}
              : { status }),
          })
        })
    },
  }
}

export function createGitHubPullRequestPublisher(options: GitHubBodyPublisherOptions): GitHubPullRequestPublisher {
  return {
    async ensurePullRequest(input, signal) {
      const { owner, repo } = repositoryParts(input.repository.github)
      const credential = await options.tokens.getToken(input.repository.github, 'item_write', signal)
      if (credential._tag === 'Err')
        return credential
      const octokit = options.createClient?.(credential.value.token)
        ?? createAuthenticatedClient({
          access: 'item_write',
          repository: input.repository.github,
          signal,
          token: credential.value.token,
          tokens: options.tokens,
          userAgent: options.userAgent ?? 'harlan-github-agent/0.0.0',
        })
      const request = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      const applyLabels = async (pullRequestNumber: number): Promise<void> => {
        if (input.labels === undefined || input.labels.length === 0)
          return
        for (const label of input.labels) {
          await octokit.rest.issues.createLabel({
            owner,
            repo,
            ...label,
            ...request,
          })
            .catch((error: unknown) => {
              if (errorStatus(error) !== 422)
                throw error
            })
        }
        await octokit.rest.issues.addLabels({
          owner,
          repo,
          issue_number: pullRequestNumber,
          labels: input.labels.map(label => label.name),
          ...request,
        })
      }
      // The picture is worth an upload, never a refusal: a description without
      // it still says why the change exists, and the evidence names the reason.
      const attachDiagram = async (): Promise<{ body: string, diagram: PullRequestDiagramOutcome }> => {
        if (input.diagram === undefined) {
          return {
            body: input.body,
            diagram: { _tag: 'None' },
          }
        }
        if (options.uploadAsset === undefined) {
          return {
            body: input.body,
            diagram: { _tag: 'Skipped', reason: 'No asset uploader is configured.' },
          }
        }
        const picture = input.diagram
        const uploadAsset = options.uploadAsset
        // The repository read is part of the picture too, so a transient
        // failure there skips the picture exactly like a failed upload does.
        return octokit.rest.repos.get({ owner, repo, ...request })
          .then(repository => uploadAsset({
            repositoryId: repository.data.id,
            name: `pr-lens-${input.headRef.replaceAll(/[^\w.-]+/g, '-')}.svg`,
            contentType: 'image/svg+xml',
            body: picture.svg,
          }, signal))
          .then((uploaded): { body: string, diagram: PullRequestDiagramOutcome } => {
            return uploaded._tag === 'Err'
              ? {
                  body: input.body,
                  diagram: { _tag: 'Skipped', reason: uploaded.error },
                }
              : {
                  body: withPullRequestDiagram(input.body, { alt: picture.alt, url: uploaded.value }),
                  diagram: { _tag: 'Attached', url: uploaded.value },
                }
          })
          .catch((error: unknown): { body: string, diagram: PullRequestDiagramOutcome } => ({
            body: input.body,
            diagram: {
              _tag: 'Skipped',
              reason: `could not read the repository for the diagram upload: ${error instanceof Error
                ? error.message
                : 'GitHub request failed.'}`,
            },
          }))
      }
      return octokit.rest.pulls.list({
        owner,
        repo,
        state: 'open',
        head: `${owner}:${input.headRef}`,
        base: input.baseRef,
        per_page: 10,
        ...request,
      }).then(async (response): Promise<Result<PublishedPullRequest, GitHubReadError>> => {
        const existing = response.data.find(pull => pull.head.sha === input.expectedHeadSha)
        if (existing?.draft === true) {
          return err({
            repository: input.repository.github,
            message: `Pull request #${existing.number} is still draft.`,
          })
        }
        if (existing !== undefined) {
          await applyLabels(existing.number)
          return ok({
            number: existing.number,
            url: existing.html_url,
            diagram: { _tag: 'None' },
          })
        }
        if (response.data.length > 0) {
          return err({
            repository: input.repository.github,
            message: 'The pull request head changed before publication.',
          })
        }
        const attached = await attachDiagram()
        const authorized = await input.beforeCreate?.()
        if (authorized?._tag === 'Err') {
          return err({
            repository: input.repository.github,
            message: authorized.error,
          })
        }
        return publicTitledBody(options.publicText, { repository: input.repository.github, itemNumber: null, writer: 'pull request description' }, { title: input.title, body: attached.body }, fields => octokit.rest.pulls.create({
          owner,
          repo,
          head: input.headRef,
          base: input.baseRef,
          ...fields,
          draft: false,
          ...request,
        }), created => created.data.number).then(async (created): Promise<Result<PublishedPullRequest, GitHubReadError>> => {
          if (created.data.head.sha !== input.expectedHeadSha) {
            return err({
              repository: input.repository.github,
              message: 'The pull request head changed before publication.',
            })
          }
          await applyLabels(created.data.number)
          return ok({ number: created.data.number, url: created.data.html_url, diagram: attached.diagram })
        })
      }).catch((error: unknown): Result<PublishedPullRequest, GitHubReadError> => {
        const status = errorStatus(error)
        return err({
          repository: input.repository.github,
          message: error instanceof Error
            ? error.message
            : 'GitHub request failed.',
          ...(status === undefined
            ? {}
            : { status }),
        })
      })
    },
  }
}
