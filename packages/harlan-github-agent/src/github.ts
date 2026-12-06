import type { Octokit } from 'octokit'
import type { AutoMergeMethod } from './auto-merge.ts'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { UploadUserAsset } from './github-user-assets.ts'
import type { PublicTextGuard, PublicTextTarget } from './public-text.ts'
import type { Result } from './result.ts'
import type { GitHubIssueItem, GitHubItem, GitHubPullRequestItem, PullRequestDiagram, RepositoryMapping, RoutineName } from './types.ts'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { approvalLabels } from './approval-labels.ts'
import { hasAutoMergeLabel } from './auto-merge.ts'
import { isControllerOwned, pullRequestPurpose } from './baseline-repair-state.ts'
import { candidateFingerprintMarker, hasRoutineIssueLabel } from './candidate-issue-controller.ts'
import { FOLLOW_UP_ISSUE_LABEL, hasFollowUpIssueLabel } from './follow-up-issue.ts'
import { githubAccountBody } from './github-account.ts'
import { createAuthenticatedClient } from './github-auth.ts'
import { currentBaseSha } from './github-base.ts'
import { createGitHubResponseCache } from './github-response-cache.ts'
import { AUTOMATED_ISSUE_TRIAGE_MARKER } from './issue-triage-comment.ts'
import { publicBody, publicFields } from './public-text.ts'
import { err, ok } from './result.ts'
import { priorAutomatedReviewForHead } from './review-comment.ts'
import { findingDiscussions, inlineReviewComment } from './review-finding-threads.ts'
import { parsePullRequestCommand } from './review-rerun.ts'
import { isRoutineTrackingIssue } from './routine-report-controller.ts'
import { ROUTINE_SPEC_PATH } from './routine-spec.ts'

export interface GitHubReadError {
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

interface GitHubPullRequestComment {
  author: string
  commentId: number
  /** A rerun command on the conversation, or a reply on a finding thread beside the code. */
  pullRequestNumber: number
  updatedAt: string
}

export type GitHubReviewRerunRequest = GitHubPullRequestComment & (
  | { origin: 'Command' | 'FindingReply' | 'Stop' }
  | { origin: 'ChangeRequest', instruction: string }
)

export interface GitHubSource {
  isBranchProtected: (repository: RepositoryMapping, branch: string, signal?: AbortSignal) => Promise<Result<boolean, GitHubReadError>>
  hasOpenPullRequestForBranch: (repository: RepositoryMapping, headRef: string, signal?: AbortSignal) => Promise<Result<boolean, GitHubReadError>>
  getIssue: (repository: RepositoryMapping, number: number, signal?: AbortSignal) => Promise<Result<GitHubIssueItem, GitHubReadError>>
  getPullRequest: (repository: RepositoryMapping, number: number, signal?: AbortSignal) => Promise<Result<GitHubPullRequestItem, GitHubReadError>>
  listOpenItems: (repository: RepositoryMapping, signal?: AbortSignal) => Promise<Result<GitHubOpenItemObservation[], GitHubReadError>>
  listReviewRerunRequests: (repository: RepositoryMapping, signal?: AbortSignal) => Promise<Result<GitHubReviewRerunRequest[], GitHubReadError>>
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
    contentDigest: issueContentDigest({
      title: issue.title,
      body: issue.body ?? '',
      comments: comments.flatMap(comment =>
        comment.user?.login === undefined || comment.body === undefined || comment.body === null
        || (comment.user.login.toLowerCase() === controllerLogin && comment.body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
          ? []
          : [
              {
                id: comment.id,
                author: comment.user.login,
                body: comment.body,
                updatedAt: comment.updated_at,
              },
            ]),
      labels: labels.filter(label => !label.toLowerCase().startsWith('harlan-agent-')),
    }),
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
    priorAutomatedReview: { _tag: 'None' },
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
    listReviewRerunRequests: async (repository, signal) => {
      const { owner, repo } = repositoryParts(repository.github)
      const octokit = await client(repository.github, signal)
      if (octokit._tag === 'Err')
        return octokit
      const request = {
        owner,
        repo,
        sort: 'updated' as const,
        direction: 'desc' as const,
        per_page: 100,
        ...(signal === undefined
          ? {}
          : {
              request: { signal },
            }),
      }
      return Promise.all([
        octokit.value.rest.issues.listCommentsForRepo(request),
        octokit.value.rest.pulls.listReviewCommentsForRepo(request),
      ]).then(([issueComments, reviewComments]) => ok([
        ...issueComments.data.flatMap((comment): GitHubReviewRerunRequest[] => {
          const body = comment.body ?? ''
          const author = comment.user?.login
          const command = parsePullRequestCommand(body)
          const pullRequestNumber = Number(comment.issue_url.split('/').at(-1))
          return author === undefined || !Number.isSafeInteger(pullRequestNumber) || command === null
            ? []
            : [
                {
                  author,
                  commentId: comment.id,
                  ...(command._tag === 'Change'
                    ? { origin: 'ChangeRequest' as const, instruction: command.instruction }
                    : {
                        origin: command._tag === 'Stop'
                          ? 'Stop' as const
                          : 'Command' as const,
                      }),
                  pullRequestNumber,
                  updatedAt: comment.updated_at,
                },
              ]
        }),
        // A reply whose thread root fell off this page is missed until the
        // root reappears; the next Review still reads it from its snapshot.
        ...Object.values(Object.groupBy(reviewComments.data, comment => comment.pull_request_url)).flatMap((comments) => {
          const pullRequestNumber = Number(comments?.[0]?.pull_request_url.split('/').at(-1))
          return comments === undefined || !Number.isSafeInteger(pullRequestNumber)
            ? []
            : findingDiscussions(comments.map(inlineReviewComment), options.actorLogin(repository)).flatMap(discussion => discussion.replies.map((reply): GitHubReviewRerunRequest => ({
                author: reply.author,
                commentId: reply.commentId,
                origin: 'FindingReply',
                pullRequestNumber,
                updatedAt: reply.updatedAt,
              })))
        }),
      ])).catch((error: unknown): Result<GitHubReviewRerunRequest[], GitHubReadError> => {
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
        const pullRequests = await mapConcurrent(eligiblePullRows, 4, (pull): Promise<GitHubOpenItemObservation> => Promise.allSettled([
          octokit.value.rest.pulls.get({
            owner,
            repo,
            pull_number: pull.number,
            ...requestOptions,
          }).then(response => response.data),
          octokit.value.paginate(octokit.value.rest.issues.listComments, {
            owner,
            repo,
            issue_number: pull.number,
            per_page: 100,
            ...requestOptions,
          }),
        ]).then(async ([detailRead, commentsRead]): Promise<GitHubItem> => {
          // A faster 404 must not hide a concurrent authorization or server
          // failure. Both parallel reads must settle before quarantine.
          const failedRead = [detailRead, commentsRead].find(read => read.status === 'rejected' && errorStatus(read.reason) !== 404)
          if (failedRead?.status === 'rejected')
            throw failedRead.reason
          if (detailRead.status === 'rejected')
            throw detailRead.reason
          if (commentsRead.status === 'rejected')
            throw commentsRead.reason
          const detail = detailRead.value
          const comments = commentsRead.value
          const baseSha = await baseShaFor(detail.base.ref)
          return {
            ...pullRequestItem(repository, detail, baseSha, options.actorLogin(repository)),
            priorAutomatedReview: priorAutomatedReviewForHead(comments.flatMap(comment =>
              comment.body === undefined || comment.body === null || comment.user?.login === undefined
                ? []
                : [
                    {
                      authorAssociation: comment.author_association,
                      authorLogin: comment.user.login,
                      body: comment.body,
                      url: comment.html_url,
                    },
                  ]), detail.head.sha, options.actorLogin(repository), baseSha),
          }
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

/**
 * What happened when the controller asked GitHub to merge a pull request.
 *
 * `AutoMergeEnabled` means GitHub owns the merge from here and will perform it
 * when its own branch protection is satisfied. `Merged` means GitHub had
 * nothing left to wait for, so the merge happened in this call.
 */
export type MergeHandoff
  = | { _tag: 'AutoMergeEnabled' }
    | { _tag: 'Merged', sha: string }
    | { _tag: 'RepositoryAutoMergeDisabled' }

export interface GitHubPullRequestMerger {
  /** Moves a stack to the default branch only after its exact parent merged there. */
  retargetMergedParent: (input: {
    repository: RepositoryMapping
    number: number
    expectedHeadSha: string
    expectedBaseRef: string
    /** Synchronous current authority, checked immediately before each GitHub mutation. */
    authorize: (autoMerge: boolean) => Result<void, string>
  }, signal?: AbortSignal) => Promise<Result<boolean, GitHubReadError>>
  merge: (input: {
    repository: RepositoryMapping
    number: number
    expectedHeadSha: string
    method: AutoMergeMethod
    /** Synchronous current authority, checked again before a fallback merge. */
    authorize: (autoMerge: boolean) => Result<void, string>
  }, signal?: AbortSignal) => Promise<Result<MergeHandoff, GitHubReadError>>
}

/**
 * GitHub refuses to enable auto-merge on a pull request that has nothing left
 * to wait for. The message differs by API version, so match on the shape of the
 * complaint rather than one exact sentence.
 */
function refusedBecauseNothingToWaitFor(message: string): boolean {
  return /\bclean status\b/i.test(message)
    || /\bnot in the correct state\b/i.test(message)
    || /\bcannot be enabled\b/i.test(message)
}

function graphqlMergeMethod(method: AutoMergeMethod): 'MERGE' | 'REBASE' | 'SQUASH' {
  return method === 'rebase'
    ? 'REBASE'
    : method === 'squash'
      ? 'SQUASH'
      : 'MERGE'
}

const enableAutoMergeMutation = `
  mutation EnableAutoMerge($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!, $expectedHeadOid: GitObjectID!) {
    enablePullRequestAutoMerge(input: {
      pullRequestId: $pullRequestId,
      mergeMethod: $mergeMethod,
      expectedHeadOid: $expectedHeadOid
    }) {
      pullRequest { number }
    }
  }
`

function autoMergePullRequestRefusal(
  repository: RepositoryMapping,
  expectedHeadSha: string,
  expectedBaseRef: string,
  pullRequest: Awaited<ReturnType<Octokit['rest']['pulls']['get']>>['data'],
): string | null {
  if (pullRequest.head.sha !== expectedHeadSha)
    return 'The head commit moved before the merge was handed to GitHub.'
  if (pullRequest.base.ref !== expectedBaseRef)
    return 'The pull request no longer targets the default branch.'
  if (!repository.enabled || repository.ownership !== 'owned'
    || pullRequest.state !== 'open' || pullRequest.draft || pullRequest.merged_at !== null
    || pullRequest.head.repo?.full_name.toLowerCase() !== repository.github.toLowerCase()
    || pullRequest.base.repo.full_name.toLowerCase() !== repository.github.toLowerCase()
    || !repository.writablePullRequestAuthors.some(author => author.toLowerCase() === pullRequest.user?.login.toLowerCase())) {
    return 'The pull request no longer permits Auto merge.'
  }
  return null
}

export function createGitHubPullRequestMerger(options: GitHubPullRequestPublisherOptions): GitHubPullRequestMerger {
  return {
    async retargetMergedParent(input, signal) {
      const mapping = input.repository
      if (!mapping.enabled || mapping.ownership !== 'owned' || input.expectedBaseRef === mapping.defaultBranch)
        return ok(false)
      const credential = await options.tokens.getToken(mapping.github, 'pull_request_merge', signal)
      if (credential._tag === 'Err')
        return credential
      const octokit = options.createClient?.(credential.value.token) ?? createAuthenticatedClient({
        access: 'pull_request_merge',
        repository: mapping.github,
        signal,
        token: credential.value.token,
        tokens: options.tokens,
        userAgent: options.userAgent ?? 'harlan-github-agent/0.0.0',
      })
      const { owner, repo } = repositoryParts(mapping.github)
      const request = signal === undefined
        ? {}
        : {
            request: { signal },
          }
      const failure = (error: unknown): Result<never, GitHubReadError> => err({
        repository: mapping.github,
        message: error instanceof Error
          ? error.message
          : 'GitHub could not retarget the stack.',
      })
      const current = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: input.number,
        ...request,
      })
        .then(response => ok(response.data))
        .catch(failure)
      if (current._tag === 'Err')
        return current
      const pullRequest = current.value
      if (autoMergePullRequestRefusal(mapping, input.expectedHeadSha, input.expectedBaseRef, pullRequest) !== null)
        return ok(false)
      const parents = await octokit.rest.pulls.list({
        owner,
        repo,
        head: `${owner}:${input.expectedBaseRef}`,
        state: 'all',
        per_page: 100,
        ...request,
      })
        .then(response => ok(response.data))
        .catch(failure)
      if (parents._tag === 'Err')
        return parents
      const integrated = parents.value.some(parent => parent.merged_at !== null
        && parent.base.ref === mapping.defaultBranch && parent.head.sha === pullRequest.base.sha
        && parent.head.repo?.full_name.toLowerCase() === mapping.github.toLowerCase())
      if (!integrated)
        return ok(false)
      const latest = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: input.number,
        ...request,
      })
        .then(response => ok(response.data))
        .catch(failure)
      if (latest._tag === 'Err')
        return latest
      if (autoMergePullRequestRefusal(mapping, input.expectedHeadSha, input.expectedBaseRef, latest.value) !== null
        || latest.value.base.sha !== pullRequest.base.sha) {
        return ok(false)
      }
      // GitHub stores this idempotent change. A restart resumes from the live base ref.
      const authorization = input.authorize(hasAutoMergeLabel(labelNames(latest.value.labels)))
      if (authorization._tag === 'Err')
        return err({ repository: mapping.github, message: authorization.error })
      return octokit.rest.pulls.update({
        owner,
        repo,
        pull_number: input.number,
        base: mapping.defaultBranch,
        ...request,
      })
        .then(response => response.data.base.ref === mapping.defaultBranch
          ? ok(true)
          : err({ repository: mapping.github, message: 'GitHub did not confirm the new stack base.' }))
        .catch(failure)
    },
    async merge(input, signal) {
      const { owner, repo } = repositoryParts(input.repository.github)
      const credential = await options.tokens.getToken(input.repository.github, 'pull_request_merge', signal)
      if (credential._tag === 'Err')
        return credential
      const octokit = options.createClient?.(credential.value.token)
        ?? createAuthenticatedClient({
          access: 'pull_request_merge',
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
      const failure = (error: unknown): Result<never, GitHubReadError> => {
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
      }

      /**
       * Merges in this call, pinned to the reviewed head SHA.
       *
       * Only reached when GitHub says auto-merge has nothing to wait for, which
       * means the pull request already satisfies every requirement GitHub knows
       * about. GitHub rejects the call when `sha` is not the current head, so a
       * head that moved after the review can still never be merged here.
       */
      const mergeNow = async (): Promise<Result<MergeHandoff, GitHubReadError>> => {
        const latest = await octokit.rest.pulls.get({
          owner,
          repo,
          pull_number: input.number,
          ...request,
        })
          .then(response => ok(response.data))
          .catch(failure)
        if (latest._tag === 'Err')
          return latest
        const refusal = autoMergePullRequestRefusal(input.repository, input.expectedHeadSha, input.repository.defaultBranch, latest.value)
        if (refusal !== null)
          return err({ repository: input.repository.github, message: refusal })
        const authorization = input.authorize(hasAutoMergeLabel(labelNames(latest.value.labels)))
        if (authorization._tag === 'Err')
          return err({ repository: input.repository.github, message: authorization.error })
        return octokit.rest.pulls.merge({
          owner,
          repo,
          pull_number: input.number,
          sha: input.expectedHeadSha,
          merge_method: input.method,
          ...request,
        })
          .then((response): Result<MergeHandoff, GitHubReadError> => response.data.merged
            ? ok({ _tag: 'Merged', sha: response.data.sha })
            : err({ repository: input.repository.github, message: response.data.message }))
          .catch(failure)
      }

      const pullRequest = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: input.number,
        ...request,
      })
        .then(response => ok(response.data))
        .catch(failure)
      if (pullRequest._tag === 'Err')
        return pullRequest
      const refusal = autoMergePullRequestRefusal(input.repository, input.expectedHeadSha, input.repository.defaultBranch, pullRequest.value)
      if (refusal !== null)
        return err({ repository: input.repository.github, message: refusal })

      // GitHub owns the merge decision from here. `expectedHeadOid` makes GitHub
      // cancel its own auto-merge when a new commit lands, so a review can never
      // merge a commit it did not read.
      const autoMerge = hasAutoMergeLabel(labelNames(pullRequest.value.labels))
      const authorization = input.authorize(autoMerge)
      if (authorization._tag === 'Err')
        return err({ repository: input.repository.github, message: authorization.error })
      return octokit.graphql(enableAutoMergeMutation, {
        pullRequestId: pullRequest.value.node_id,
        mergeMethod: graphqlMergeMethod(input.method),
        expectedHeadOid: input.expectedHeadSha,
        ...request,
      })
        .then((): Result<MergeHandoff, GitHubReadError> => ok({ _tag: 'AutoMergeEnabled' }))
        .catch((error: unknown) => {
          const message = error instanceof Error
            ? error.message
            : 'GitHub request failed.'
          if (/(?:^|\n\s*-\s*)Auto merge is not allowed for this repository\.?$/i.test(message.trim()))
            return ok({ _tag: 'RepositoryAutoMergeDisabled' })
          return refusedBecauseNothingToWaitFor(message)
            ? mergeNow()
            : failure(error)
        })
    },
  }
}
