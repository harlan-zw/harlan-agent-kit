import type { Octokit } from 'octokit'
import type { ArtifactFile } from './actions-artifact.ts'
import type { AgentLabelState } from './agent-label.ts'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { MediaReference } from './github-media.ts'
import type { JobWorkflowContext } from './job-workflow-context.ts'
import type { PullRequestFile } from './merge-risk.ts'
import type { NativeReviewPublisher } from './native-review.ts'
import type { PublicTextGuard } from './public-text.ts'
import type { Result } from './result.ts'
import type { ReviewCheckRunPublisher, ReviewCheckRunUpdate } from './review-check-run.ts'
import type { PriorAutomatedReview } from './review-comment.ts'
import type { FindingDiscussion, ReviewFindingCommentOutcome, ReviewFindingThread, ReviewFindingThreadSource } from './review-finding-threads.ts'
import type { GitHubPullRequestItem, GitHubRepositoryAccess, RepositoryMapping } from './types.ts'
import { readArtifactText } from './actions-artifact.ts'
import { AGENT_LABELS, agentLabelStateName, planAgentLabels, staleAgentLabels } from './agent-label.ts'
import { approvalLabels } from './approval-labels.ts'
import { hasAutoMergeLabel } from './auto-merge.ts'
import { isControllerOwned, pullRequestPurpose } from './baseline-repair-state.ts'
import { githubAccountBody } from './github-account.ts'
import { createAuthenticatedClient } from './github-auth.ts'
import { currentBaseChecks, currentBaseSha } from './github-base.ts'
import { renderedMediaReferences } from './github-media.ts'

import { createGitHubResponseCache } from './github-response-cache.ts'
import { AUTOMATED_ISSUE_TRIAGE_MARKER } from './issue-triage-comment.ts'
import { collectJobWorkflowContext } from './job-workflow-context.ts'
import { comparableCanonicalBody, normalizeLoggedFindingControls } from './logged-finding-pickup.ts'
import { writeNativeReview } from './native-review.ts'
import { isRedactedFormOf, publicBody, removalsByPosition, removalsBySource } from './public-text.ts'
import { err, ok } from './result.ts'
import { normalizeReviewControl } from './review-cancel.ts'
import { REVIEW_CHECK_RUN_NAME } from './review-check-run.ts'
import { AGENT_ACTOR_LOGIN, AUTOMATED_REVIEW_MARKER, automatedReviewHead, canonicalCommentOutcome, priorAutomatedReviewForHead } from './review-comment.ts'
import { findingDiscussions, inlineReviewComment, reviewFindingThreadFingerprint } from './review-finding-threads.ts'
import { jobExecutionContext } from './worker-github-evidence.ts'

/**
 * What the job steps say about a check run GitHub reports as failed.
 *
 * A self-hosted runner that restarts kills its container mid-job. GitHub then
 * reports the job as `failure`, no step reports failure, and every step after
 * the kill keeps a null conclusion. That shape is `RunnerLost`.
 *
 * The controller resolves this only for a failing GitHub Actions check run.
 * Every other check keeps `NotAsked`. `NotAsked` and `Unknown` both keep the
 * check failing, so a lookup the controller skipped or could not finish never
 * reads as a lost runner.
 */
export type CheckFailureEvidence
  = | { _tag: 'NotAsked' }
    | { _tag: 'Unknown', reason: string }
    | { _tag: 'StepFailed' }
    | { _tag: 'RunnerLost', incompleteSteps: number }

export interface GitHubCheck {
  conclusion: string | null
  /** What the job steps say, for a check run GitHub reports as failed. */
  failure: CheckFailureEvidence
  id: number
  name: string
  source: { _tag: 'CheckRun', appId: number | null } | { _tag: 'CommitStatus' }
  status: string
}

/** One GitHub Actions job step, reduced to the field that decides the class. */
export interface GitHubJobStep {
  conclusion: string | null
}

/**
 * Reads one failing GitHub Actions job as a real failure or a lost runner.
 *
 * A killed container leaves no failed step, because the kill lands between
 * steps. It leaves incomplete steps, because GitHub never gets their result.
 *
 * A container killed during a step is a different shape. That step reports
 * failure, and from here it is identical to a genuine failure. So one failed
 * step always means a genuine failure. Do not relax this rule: an OOM kill
 * inside a step was verified to look exactly like a broken build.
 *
 * A job with no failed step and no incomplete step is neither shape, so it
 * stays `Unknown` and keeps failing.
 */
export function classifyFailedJob(steps: GitHubJobStep[]): CheckFailureEvidence {
  if (steps.some(step => step.conclusion === 'failure'))
    return { _tag: 'StepFailed' }
  const incompleteSteps = steps.filter(step => step.conclusion === null).length
  return incompleteSteps === 0
    ? { _tag: 'Unknown', reason: 'The job reports no failed step and no incomplete step.' }
    : { _tag: 'RunnerLost', incompleteSteps }
}

function checkContext(check: GitHubCheck): string {
  return check.source._tag === 'CheckRun'
    ? `check:${check.source.appId ?? 'any'}:${check.name}`
    : `status:${check.name}`
}

export function currentGitHubChecks(checks: GitHubCheck[]): GitHubCheck[] {
  const current = new Map<string, GitHubCheck>()
  for (const check of checks) {
    const context = checkContext(check)
    const previous = current.get(context)
    if (previous === undefined || check.id > previous.id)
      current.set(context, check)
  }
  return [
    ...current.values(),
  ]
}

/**
 * Workflow run events whose check suites say nothing about the commit.
 *
 * `workflow_run`: GitHub attaches such a run to the default branch tip, not to
 * the commit whose workflow finished. A bundle-size comment job on `main`
 * therefore appears as a running base check every time any pull request's CI
 * ends, and the base gate read that as "the default branch has not passed"
 * while Repair waited.
 *
 * `schedule`: a cron run also lands on the default branch tip, and a stalled
 * one holds the base gate at PENDING while Repair waits: a queued cleanup
 * sweep on nuxtseo.com `main` held the gate for a day while its runner fleet
 * was down. GitHub reports an unfinished run with more statuses than the two
 * everyone remembers, and one more added later must not reopen the stall, so
 * only a run already reported `completed` counts as concluded. A concluded
 * cron run executed on the base commit tip and its result is real evidence, so
 * a failed one must keep the base red and queue a Baseline repair.
 *
 * `dynamic`: Dependabot's updater workflow runs with this event on the branch
 * tip. Its `Dependabot` check fails when an update was not possible, such as a
 * security update with no compatible version. That is a fact about the
 * dependency, not the commit, and a failed base would queue a pointless
 * Baseline repair.
 *
 * `workflow_dispatch` stays. A person starts it on purpose, often to rerun the
 * real checks, so its result is evidence about the commit.
 */
const DERIVED_RUN_EVENTS = new Set(['workflow_run', 'schedule', 'dynamic'])

/** The check suites of workflow runs that answer for a timer or another commit. */
export function derivedCheckSuiteIds(runs: ReadonlyArray<{ event: string, status?: string | null, check_suite_id?: number | null }>): Set<number> {
  return new Set(runs.flatMap(run => DERIVED_RUN_EVENTS.has(run.event)
    && typeof run.check_suite_id === 'number'
    && !(run.event === 'schedule' && run.status === 'completed')
    ? [run.check_suite_id]
    : []))
}

export function chronologicalPullRequestComments(entries: Array<{ body: string, createdAt: string }>): string[] {
  return [...entries]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map(entry => entry.body)
}

export type GitHubChecksSnapshot
  = | { _tag: 'Available', checks: GitHubCheck[] }
    | { _tag: 'Unavailable', reason: string }

/**
 * Which checks GitHub requires before it allows a merge into the base branch.
 *
 * `Declared` means a ruleset names the required checks. `None` means GitHub
 * answered and named none, so GitHub allows a merge whatever the checks say.
 * `Unavailable` means the request failed, so the answer is unknown.
 *
 * Classic branch protection needs admin access to read, so a repository that
 * uses it reports `None` here. `None` and `Unavailable` both keep the strict
 * CI Review gate, so an unreadable requirement never relaxes a review.
 */
export type RequiredChecks
  = | { _tag: 'Declared', contexts: string[] }
    | { _tag: 'None' }
    | { _tag: 'Unavailable', reason: string }

export interface PullRequestReviewSnapshot {
  /** Controller-only signed retrieval URLs. Never serialize into Agent prompts or evidence. */
  imageReferences?: MediaReference[]
  /** Raw image-bearing comments by the pull request author only. */
  authorComments?: string[]
  baseChecks: GitHubChecksSnapshot
  body: string
  checks: GitHubChecksSnapshot
  comments: string[]
  priorAutomatedReview: PriorAutomatedReview
  /** Replies people left on this service's finding threads. They stay out of `comments`. */
  findingDiscussions: FindingDiscussion[]
  pullRequest: GitHubPullRequestItem
  requiredChecks: RequiredChecks
  reviews: string[]
}

/**
 * Reads the required check contexts out of one branch rules response.
 *
 * The rules endpoint returns a wide union, so the contexts are parsed once
 * here and trusted as `string[]` from then on.
 */
export function requiredCheckContexts(rules: unknown): string[] {
  if (!Array.isArray(rules))
    return []
  const contexts = rules.flatMap((rule): string[] => {
    const parameters = (rule as { parameters?: { required_status_checks?: unknown } }).parameters
    if ((rule as { type?: unknown }).type !== 'required_status_checks' || !Array.isArray(parameters?.required_status_checks))
      return []
    return parameters.required_status_checks.flatMap((entry: unknown) => {
      const context = (entry as { context?: unknown }).context
      return typeof context === 'string' && context.length > 0
        ? [context]
        : []
    })
  })
  return [
    ...new Set(contexts),
  ]
}

export interface IssueTriageSnapshot {
  body: string
  comments: string[]
  state: 'open' | 'closed'
  title: string
  updatedAt: string
}

export type PullRequestTemplate
  = | { _tag: 'Found', body: string }
    | { _tag: 'Missing' }

export interface PublishedReviewStatus {
  commentId: number
  url: string
}

/**
 * `Missing` means a person deleted the comment, so there is nothing to correct.
 * `Changed` means somebody wrote it after the caller last read it.
 */
/**
 * Why a stored comment id names a comment this service must never edit.
 *
 * Neither reason changes on a later pass, so a caller retires the publication
 * that holds the id instead of asking GitHub the same question every pass.
 */
export type ForeignReviewCommentReason
  = | 'The stored automated review comment belongs to another pull request.'
    | 'The stored automated review comment belongs to another GitHub actor.'

export type EditedReviewStatus
  = | { _tag: 'Edited', commentId: number, url: string }
    | { _tag: 'Changed' }
    | { _tag: 'Missing' }
    | { _tag: 'Foreign', reason: ForeignReviewCommentReason }

/** One open pull request found by its head branch. */
export interface OpenPullRequestReference {
  number: number
  url: string
}

/**
 * What one failed GitHub Actions job can tell an Agent before it starts.
 *
 * Every Baseline repair session used to spend its first minutes finding the
 * run, and four found the log already expired. The controller reads it once.
 */
export interface FailedJobContext {
  runId: number
  jobName: string
  /** The name of the first failed step, or null when no step reports failure. */
  failedStep: string | null
  /** The last lines of the job log, oldest first. */
  logTail: string[]
  logTruncated?: boolean
  executionTruncated?: boolean
  execution?: Array<{ run: string, shell: string | null, workingDirectory: string | null }>
  workflow?: JobWorkflowContext
  /**
   * The artifacts the failed run uploaded, read with the controller's token.
   *
   * The worker GitHub CLI reads public repositories only, so GitHub answers it
   * 404 for a private repository's artifacts. Absent when nobody asked.
   */
  artifacts?: FailedRunArtifact[]
}

export type FailedRunArtifact
  = | { _tag: 'Read', name: string, files: ArtifactFile[] }
    | { _tag: 'Unavailable', name: string, reason: string }

export const FAILED_JOB_LOG_TAIL_LINES = 80
/** A failed run's artifacts the prompt carries, newest first. */
export const FAILED_RUN_ARTIFACT_LIMIT = 3
/** A larger archive is a build output, not failure evidence. */
export const FAILED_RUN_ARTIFACT_MAXIMUM_BYTES = 512 * 1024
/** Characters kept from the end of each artifact file. */
export const FAILED_RUN_ARTIFACT_FILE_CHARACTERS = 6_000

export interface ExistingReviewLabel extends PublishedReviewStatus {
  label: 'READY' | 'PENDING' | 'BLOCKED' | 'ADVERSARIAL_REVIEW_SKIPPED'
}

/**
 * Why the trusted comment stopped yielding its outcome label.
 *
 * `Permanent` says the comment no longer carries the review its command is
 * pinned to: it was deleted or edited past recognition, or the pull request
 * moved off the pinned head. No retry restores it, so the caller retires the
 * command instead of asking GitHub the same question every pass. `Transient`
 * covers transport trouble a retry can outlive.
 */
export type ExistingReviewLabelFailure
  = | { _tag: 'Permanent', message: string }
    | { _tag: 'Transient', message: string }

export interface DefaultBranchSource {
  getDefaultBranchSnapshot: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<{ baseSha: string, baseChecks: GitHubChecksSnapshot }, string>>
}

export interface ExistingReviewLabelSource {
  /** Reads the latest trusted review for the pinned head and base branch without editing its comment. */
  readExistingReviewLabel: (repository: RepositoryMapping, pullRequestNumber: number, commentId: number, headSha: string, baseRef: string, signal: AbortSignal) => Promise<Result<ExistingReviewLabel, ExistingReviewLabelFailure>>
}

/** Synchronous, so no await separates current authority from the GitHub write. */
export type ReviewPublicationAuthority = () => Result<void, string>

/** A caller cancellation, or a deadline created when the queued write starts. */
export type LabelWriteSignal = AbortSignal | (() => AbortSignal)

/** Review publishers must supply current authority to every mutation helper. */
export interface ReviewPublicationSource {
  stampAgentLabel: (repository: RepositoryMapping, itemNumber: number, state: AgentLabelState, signal: AbortSignal, authorize: ReviewPublicationAuthority) => Promise<Result<void, string>>
  upsertReviewStatus: (repository: RepositoryMapping, pullRequestNumber: number, commentId: number | null, body: string, replacePriorReview: boolean, signal: AbortSignal, authorize: ReviewPublicationAuthority) => Promise<Result<PublishedReviewStatus, string>>
}

export interface ReviewStatusIdentitySource {
  /** Reads only the fields needed to keep a Review progress write on its current pull request. */
  getPullRequestStatusIdentity: (repository: RepositoryMapping, pullRequestNumber: number, signal: AbortSignal) => Promise<Result<Pick<GitHubPullRequestItem, 'state' | 'headSha' | 'baseRef'>, string>>
}

export interface ReviewApprovalSource extends ReviewStatusIdentitySource {
  addApprovalLabel: (repository: RepositoryMapping, pullRequestNumber: number, label: string, signal: AbortSignal) => Promise<Result<void, string>>
}

export interface RunnerLostRecoverySource extends DefaultBranchSource {
  /** Complete open PR identities, including authors outside the work policy. */
  getOpenPullRequestCheckSources: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<Array<Pick<GitHubPullRequestItem, 'number' | 'headSha' | 'baseSha' | 'baseRef'>>, string>>
  /** Head checks answer for that commit. Base checks retain the existing ancestor fallback. */
  getCommitChecks: (repository: RepositoryMapping, sha: string, role: 'head' | 'base', signal: AbortSignal) => Promise<GitHubChecksSnapshot>
}

export interface GitHubAgentSource {
  /** Finds the open pull request whose head is `headRef`, if one exists. */
  findOpenPullRequestForBranch: (repository: RepositoryMapping, headRef: string, signal: AbortSignal) => Promise<Result<OpenPullRequestReference | null, string>>
  /**
   * Reads one failed Actions job: its run, its failed step, and its log tail.
   *
   * For a GitHub Actions check run, the check run id is also the job id. An
   * expired log answers `Err`, and the caller says so instead of guessing.
   */
  getFailedJobContext: (repository: RepositoryMapping, jobId: number, signal: AbortSignal) => Promise<Result<FailedJobContext, string>>
  consumeApprovalLabel: (repository: RepositoryMapping, subjectKind: 'issue' | 'pull_request', itemNumber: number, label: string, signal: AbortSignal) => Promise<Result<void, string>>
  ensureApprovalLabel: (repository: RepositoryMapping, label: string, signal: AbortSignal) => Promise<Result<void, string>>
  /**
   * Stamps the pull request with the verdict its Review reached.
   *
   * The canonical comment states the verdict, but a person choosing what to
   * review next reads the pull request list. Only labels show there.
   *
   * The write is skipped when the pull request already carries the label, so a
   * rerun that reaches the same verdict costs one read.
   */
  stampAgentLabel: (repository: RepositoryMapping, itemNumber: number, state: AgentLabelState, signal: LabelWriteSignal, authorize?: ReviewPublicationAuthority) => Promise<Result<void, string>>
  /**
   * Takes the verdict off a pull request no Review has answered for.
   *
   * Costs one read on a pull request carrying no verdict label, which is the
   * common case, and writes nothing there.
   */
  clearAgentLabels: (repository: RepositoryMapping, pullRequestNumber: number, signal: AbortSignal) => Promise<Result<void, string>>
  clearRunningLabel: (repository: RepositoryMapping, itemNumber: number, signal: LabelWriteSignal) => Promise<Result<void, string>>
  listRunningLabelledItems: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<number[], string>>
  getIssueTriageSnapshot: (repository: RepositoryMapping, issueNumber: number, signal: AbortSignal) => Promise<Result<IssueTriageSnapshot, string>>
  getPullRequestTemplate: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<PullRequestTemplate, string>>
  getPullRequestReviewSnapshot: (repository: RepositoryMapping, pullRequestNumber: number, signal: AbortSignal, representation?: 'markdown' | 'rendered') => Promise<Result<PullRequestReviewSnapshot, string>>
  /** Every file one open pull request changes, which decides whether new work stacks on it. */
  listPullRequestFiles: (repository: RepositoryMapping, pullRequestNumber: number, signal: AbortSignal) => Promise<Result<PullRequestFile[], string>>
  upsertIssueTriageComment: (repository: RepositoryMapping, issueNumber: number, commentId: number | null, body: string, signal: AbortSignal) => Promise<Result<PublishedReviewStatus, string>>
  /**
   * Rewrites one comment this service already posted, and only that.
   *
   * `upsertReviewStatus` opens a comment when the stored identifier is gone,
   * which is right for a review that owns its comment and wrong for a sweep
   * correcting an old one: deleting the comment would bring it straight back.
   * A missing comment is an outcome here, not a failure.
   *
   * The write is a compare and swap against `expectedBody`, but GitHub's REST
   * API applies no precondition at write time, so the swap is a client side
   * read then write. A sweep reads the Queue, then spends round trips reaching
   * this call, and an agent that claims the Task can publish its own progress
   * inside that window; this call would overwrite it without knowing. The read
   * back after the write reports `Changed` when the comment no longer holds
   * what was written, which catches a writer that landed after the edit, but
   * the window between the read and the write cannot be closed here.
   */
  editReviewStatus: (repository: RepositoryMapping, pullRequestNumber: number, commentId: number, expectedBody: string, body: string, signal: AbortSignal, authorize?: () => Result<void, string>) => Promise<Result<EditedReviewStatus, string>>
  upsertReviewStatus: (repository: RepositoryMapping, pullRequestNumber: number, commentId: number | null, body: string, replacePriorReview: boolean, signal: AbortSignal, authorize?: ReviewPublicationAuthority) => Promise<Result<PublishedReviewStatus, string>>
  /**
   * Mirrors one Review publication onto the Review check run for that head.
   *
   * The check run reports visibility, never a verdict: `success` for a READY
   * Review and `neutral` for every other outcome, so branch protection cannot
   * gate on this service's own opinion. `reviewCheckRunUpdate` decides what
   * one publication owes; this write lands it.
   */
  upsertReviewCheckRun: ReviewCheckRunPublisher['upsertReviewCheckRun']
}

export interface GitHubAgentSourceOptions {
  /** The login the controller posts as, which depends on how the repository authenticates. */
  actorLogin: (repository: RepositoryMapping) => string
  createClient?: (token: string) => Octokit
  /** A former writer whose active marked comments remain canonical after an authentication change. */
  legacyActor?: {
    login: string
    tokens: GitHubTokenProvider
  }
  /**
   * This app's own GitHub App id. Check runs the app writes report the Review,
   * so reading them back as CI would make the Review gate on itself, and every
   * checks read drops them.
   */
  ownAppId: number
  /** Every body this source writes passes through it, so no template can publish a private detail. */
  publicText: PublicTextGuard
  tokens: GitHubTokenProvider
  userAgent?: string
}

function repositoryParts(repository: string): { owner: string, repo: string } {
  const [owner, repo] = repository.split('/')
  if (owner === undefined || repo === undefined)
    throw new Error(`Invalid repository mapping: ${repository}.`)
  return { owner, repo }
}

function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'GitHub request failed.'
}

function isMissingComment(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && (error as { status: unknown }).status === 404
}

/** GitHub's own app slug for Actions. Only its check run id is also a job id. */
const ACTIONS_APP_SLUG = 'github-actions'

/**
 * How many failing Actions jobs one checks read resolves.
 *
 * Each job costs one request. A runner outage turns every check red at once,
 * which is the moment the controller sits nearest its rate limit. So the read
 * is capped. A job past the cap keeps `NotAsked`, so it still reads as failed.
 */
const FAILED_JOB_LOOKUP_LIMIT = 12

/**
 * Asks GitHub what the steps of each failing job say.
 *
 * For a GitHub Actions check run, the check run id is also the job id.
 * Verified on 2026-08-19: check run 96051144474 carries a `details_url` ending
 * `/job/96051144474`. A third-party check run id is not a job id, so the caller
 * passes Actions jobs only.
 *
 * A lookup that fails returns `Unknown`, which keeps the check failing.
 */
async function resolveFailedJobs(
  octokit: Octokit,
  owner: string,
  repo: string,
  jobIds: number[],
  signal: AbortSignal,
): Promise<Map<number, CheckFailureEvidence>> {
  const resolved = await Promise.all(jobIds.slice(0, FAILED_JOB_LOOKUP_LIMIT).map(async (jobId): Promise<[number, CheckFailureEvidence]> => {
    const job = await octokit.rest.actions.getJobForWorkflowRun({
      owner,
      repo,
      job_id: jobId,
      request: { signal },
    })
      .then(response => ok(response.data.steps ?? []))
      .catch((error: unknown) => err(message(error)))
    return [
      jobId,
      job._tag === 'Err'
        ? { _tag: 'Unknown', reason: job.error }
        : classifyFailedJob(job.value),
    ]
  }))
  return new Map(resolved)
}

/** The label names in one GitHub answer, which mixes plain strings and objects. */
function labelNames(labels: unknown, context: string): Result<string[], string> {
  if (!Array.isArray(labels)) {
    return err(`GitHub ${context} returned invalid labels (${labels === null
      ? 'null'
      : typeof labels}).`)
  }
  const names: string[] = []
  for (const label of labels) {
    const name = typeof label === 'string'
      ? label
      : typeof label === 'object' && label !== null
        ? label.name
        : undefined
    if (typeof name !== 'string')
      return err(`GitHub ${context} returned an invalid label name.`)
    names.push(name)
  }
  return ok(names)
}

/** Valid write arrays prove the write before a fast Task can remove its stamp. */
async function confirmedLabelNames(value: unknown, context: string, read: () => Promise<unknown>): Promise<Result<string[], string>> {
  const parsed = labelNames(value, context)
  if (parsed._tag === 'Ok')
    return parsed
  return read().then((labels) => {
    const confirmation = labelNames(labels, `issues.get after ${context}`)
    return confirmation._tag === 'Err'
      ? err(`${parsed.error} ${confirmation.error}`)
      : confirmation
  }).catch((error: unknown) => err(`${parsed.error} Confirmation read failed: ${message(error)}`))
}

/** One login as GraphQL spells it: an App's slug without the REST `[bot]` suffix. */
function botLogin(login: string): string {
  return login.toLowerCase().replace(/\[bot\]$/, '')
}

const reviewThreadsQuery = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id isResolved comments(first: 1) { nodes { fullDatabaseId body author { login } } } }
      }
    }
  }
}`

const resolveReviewThreadMutation = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`

interface ReviewThreadsPage {
  pageInfo: { hasNextPage: boolean, endCursor: string | null }
  nodes: Array<{ id: string, isResolved: boolean, comments: { nodes: Array<{ fullDatabaseId: string | number | null, body: string, author: { login: string } | null } | null> | null } } | null> | null
}

interface ReviewThreadsResponse {
  repository: { pullRequest: { reviewThreads: ReviewThreadsPage } | null } | null
}

function errorStatus(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined
}

function pullRequestItem(
  repository: RepositoryMapping,
  pull: Awaited<ReturnType<Octokit['rest']['pulls']['get']>>['data'],
  liveBaseSha: string,
  actorLogin: string,
): GitHubPullRequestItem {
  const labels = pull.labels.flatMap(label => label.name === undefined
    ? []
    : [label.name])
  return {
    kind: 'pull_request',
    // The poller reads the same labels. An empty list here let the manual
    // Review label survive every Review, and each new Revision then reviewed
    // the same head commit again as a fresh manual request.
    approvalLabels: approvalLabels(labels),
    autoMerge: hasAutoMergeLabel(labels),
    repository: repository.github,
    number: pull.number,
    state: pull.state === 'closed'
      ? 'closed'
      : 'open',
    mergedAt: pull.merged_at,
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

export function createGitHubAgentSource(options: GitHubAgentSourceOptions): GitHubAgentSource & RunnerLostRecoverySource & ExistingReviewLabelSource & ReviewFindingThreadSource & ReviewApprovalSource & NativeReviewPublisher {
  // Review snapshots reread every open pull request and its base branch on
  // each sweep. Revalidated reads answer 304 when nothing changed, and GitHub
  // charges no primary quota for a 304. All read-only access uses the cache.
  const responseCache = createGitHubResponseCache()
  const clientWith = async (tokens: GitHubTokenProvider, repository: string, access: GitHubRepositoryAccess, signal: AbortSignal): Promise<Result<Octokit, string>> => {
    const token = await tokens.getToken(repository, access, signal)
    return token._tag === 'Err'
      ? err(token.error.message)
      : ok(options.createClient?.(token.value.token) ?? createAuthenticatedClient({
          access,
          repository,
          responseCache,
          signal,
          token: token.value.token,
          tokens,
          userAgent: options.userAgent ?? 'harlan-github-agent/0.0.0',
        }))
  }
  const client = (repository: string, access: GitHubRepositoryAccess, signal: AbortSignal): Promise<Result<Octokit, string>> =>
    clientWith(options.tokens, repository, access, signal)

  const checksForRef = async (repository: RepositoryMapping, ref: string, signal: AbortSignal): Promise<GitHubChecksSnapshot> => {
    const { owner, repo } = repositoryParts(repository.github)
    const checksClient = await client(repository.github, 'checks_read', signal)
    return checksClient._tag === 'Err'
      ? Promise.resolve({ _tag: 'Unavailable', reason: checksClient.error })
      : Promise.all([
          checksClient.value.paginate(checksClient.value.rest.checks.listForRef, {
            owner,
            repo,
            ref,
            per_page: 100,
            request: { signal },
          }),
          checksClient.value.paginate(checksClient.value.rest.actions.listWorkflowRunsForRepo, {
            owner,
            repo,
            head_sha: ref,
            per_page: 100,
            request: { signal },
          }),
        ]).then(async ([allRuns, workflowRuns]): Promise<GitHubChecksSnapshot> => {
          const derivedSuites = derivedCheckSuiteIds(workflowRuns)
          const completedWorkflows = new Map(workflowRuns.flatMap(run => run.status === 'completed' && run.conclusion && run.check_suite_id
            ? [
                [run.check_suite_id, run.conclusion] as const,
              ]
            : []))
          // This app's own check runs report the Review, so reading them
          // as CI would make a Review gate on its own progress and stall.
          const runs = allRuns.filter(check => check.app?.slug === ACTIONS_APP_SLUG && check.app?.id !== options.ownAppId
            && (check.check_suite?.id === undefined || check.check_suite.id === null || !derivedSuites.has(check.check_suite.id)))
          const current = currentGitHubChecks(runs.map((check) => {
            // GitHub can leave jobs queued after their workflow has finished.
            const workflowConclusion = check.status !== 'completed' && check.check_suite?.id
              ? completedWorkflows.get(check.check_suite.id)
              : undefined
            return {
              id: check.id,
              failure: { _tag: 'NotAsked' as const },
              source: { _tag: 'CheckRun' as const, appId: check.app?.id ?? null },
              name: check.name,
              status: workflowConclusion ? 'completed' : check.status,
              conclusion: workflowConclusion || check.conclusion,
            }
          }))
          // Only a failing Actions check run can have lost its runner, and
          // only the `failure` conclusion can. GitHub reports a job a person
          // cancelled as `cancelled` with no failed step, which is the same
          // step shape for a different reason. Reading that one here would
          // report every cancelled job as a lost runner.
          const currentCheckRunIds = new Set(current.flatMap(check => check.source._tag === 'CheckRun'
            ? [check.id]
            : []))
          const failedActionsJobs = runs.flatMap(check => check.conclusion === 'failure'
            && check.app?.slug === ACTIONS_APP_SLUG
            && currentCheckRunIds.has(check.id)
            ? [check.id]
            : [])
          const evidence = await resolveFailedJobs(checksClient.value, owner, repo, failedActionsJobs, signal)
          return {
            _tag: 'Available',
            checks: current.map(check => ({ ...check, failure: evidence.get(check.id) ?? check.failure })),
          }
        }).catch((error: unknown): GitHubChecksSnapshot => ({
          _tag: 'Unavailable',
          reason: message(error),
        }))
  }

  // Approval, Running, and Review labels share one read and write sequence per Item.
  // Separate queues let a sweep remove a label while another writer confirms it.
  const itemLabelWrites = new Map<string, Promise<void>>()
  const serializeItemLabels = (repository: string, number: number, cancellation: LabelWriteSignal, write: (signal: AbortSignal) => Promise<Result<void, string>>): Promise<Result<void, string>> => {
    const key = `${repository.toLowerCase()}:${number}`
    const active = (itemLabelWrites.get(key) ?? Promise.resolve()).then(() => {
      const signal = typeof cancellation === 'function'
        ? cancellation()
        : cancellation
      return signal.aborted
        ? err(message(signal.reason))
        : write(signal)
    })
    // Each caller receives its failure. A failed write must release the queue.
    const settled = active.then(() => undefined, () => undefined)
    itemLabelWrites.set(key, settled)
    void settled.then(() => {
      if (itemLabelWrites.get(key) === settled)
        itemLabelWrites.delete(key)
    })
    return active
  }

  return {
    async findOpenPullRequestForBranch(repository, headRef, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.rest.pulls.list({
        owner,
        repo,
        state: 'open',
        head: `${owner}:${headRef}`,
        per_page: 1,
        request: { signal },
      })
        .then((response): Result<OpenPullRequestReference | null, string> => {
          const pull = response.data[0]
          return ok(pull === undefined
            ? null
            : { number: pull.number, url: pull.html_url })
        })
        .catch((error: unknown): Result<OpenPullRequestReference | null, string> => err(message(error)))
    },

    async getFailedJobContext(repository, jobId, signal) {
      const octokit = await client(repository.github, 'checks_read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return Promise.all([
        octokit.value.rest.actions.getJobForWorkflowRun({
          owner,
          repo,
          job_id: jobId,
          request: { signal },
        }),
        octokit.value.rest.actions.downloadJobLogsForWorkflowRun({
          owner,
          repo,
          job_id: jobId,
          request: { signal },
        }),
      ]).then(async ([job, log]): Promise<Result<FailedJobContext, string>> => {
        if (typeof log.data !== 'string')
          return err(`GitHub returned no log text for job ${jobId}.`)
        const lines = log.data.split(/\r?\n/)
        while (lines.length > 0 && lines[lines.length - 1]?.trim() === '')
          lines.pop()
        const workflow = await octokit.value.rest.actions.getWorkflowRun({
          owner,
          repo,
          run_id: job.data.run_id,
          request: { signal },
        })
          .then(async ({ data }): Promise<JobWorkflowContext> => {
            const contents = await client(repository.github, 'read', signal)
            if (contents._tag === 'Err')
              return { _tag: 'Unavailable', reason: contents.error }
            return collectJobWorkflowContext({
              path: data.path ?? '',
              ref: data.head_sha,
              jobName: job.data.name,
              readFile: async (path, ref) => contents.value.rest.repos.getContent({
                owner,
                repo,
                path,
                ref,
                request: { signal },
              })
                .then((response): Result<string, string> => {
                  const value = response.data
                  return !Array.isArray(value) && value.type === 'file' && value.encoding === 'base64' && value.content.length <= 90_000
                    ? ok(Buffer.from(value.content, 'base64').toString('utf8'))
                    : err('GitHub returned no bounded workflow file.')
                })
                .catch((error: unknown): Result<string, string> => err(message(error))),
            })
          })
          .catch((error: unknown): JobWorkflowContext => ({
            _tag: 'Unavailable',
            reason: message(error),
          }))
        const artifacts = await Promise.resolve()
          .then(() => octokit.value.rest.actions.listWorkflowRunArtifacts({
            owner,
            repo,
            run_id: job.data.run_id,
            per_page: FAILED_RUN_ARTIFACT_LIMIT,
            request: { signal },
          }))
          .then(({ data }) => Promise.all(data.artifacts.slice(0, FAILED_RUN_ARTIFACT_LIMIT).map(async (artifact): Promise<FailedRunArtifact> => {
            if (artifact.expired)
              return { _tag: 'Unavailable', name: artifact.name, reason: 'GitHub expired this artifact.' }
            if (artifact.size_in_bytes > FAILED_RUN_ARTIFACT_MAXIMUM_BYTES)
              return { _tag: 'Unavailable', name: artifact.name, reason: `The artifact holds ${artifact.size_in_bytes} bytes, above the ${FAILED_RUN_ARTIFACT_MAXIMUM_BYTES} byte limit.` }
            return octokit.value.rest.actions.downloadArtifact({
              owner,
              repo,
              artifact_id: artifact.id,
              archive_format: 'zip',
              request: { signal },
            })
              .then(({ data }): FailedRunArtifact => {
                const read = readArtifactText(Buffer.from(data as ArrayBuffer), FAILED_RUN_ARTIFACT_FILE_CHARACTERS)
                return read._tag === 'Read'
                  ? { _tag: 'Read', name: artifact.name, files: read.files }
                  : { _tag: 'Unavailable', name: artifact.name, reason: read.reason }
              })
              .catch((error: unknown): FailedRunArtifact => ({
                _tag: 'Unavailable',
                name: artifact.name,
                reason: message(error),
              }))
          })))
          // The job log is the primary evidence. A failed listing is named, not fatal.
          .catch((error: unknown): FailedRunArtifact[] => [
            {
              _tag: 'Unavailable',
              name: 'artifact list',
              reason: message(error),
            },
          ])
        return ok({
          runId: job.data.run_id,
          jobName: job.data.name,
          failedStep: job.data.steps?.find(step => step.conclusion === 'failure')?.name ?? null,
          logTail: lines.slice(-FAILED_JOB_LOG_TAIL_LINES),
          execution: jobExecutionContext(lines),
          logTruncated: lines.length > FAILED_JOB_LOG_TAIL_LINES,
          executionTruncated: lines.filter(line => line.includes('##[group]Run ')).length > 30,
          workflow,
          artifacts,
        })
      }).catch((error: unknown): Result<FailedJobContext, string> => err(message(error)))
    },

    async listPullRequestFiles(repository, pullRequestNumber, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.paginate(octokit.value.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: pullRequestNumber,
        per_page: 100,
        request: { signal },
      })
        // Merge risk reads the counts and the status beside the name, so this
        // keeps what GitHub already returned instead of fetching it twice.
        .then(files => ok(files.map((file): PullRequestFile => ({
          additions: file.additions,
          deletions: file.deletions,
          path: file.filename,
          previousFilename: file.previous_filename ?? null,
          status: file.status,
        }))))
        .catch((error: unknown): Result<PullRequestFile[], string> => err(message(error)))
    },

    async consumeApprovalLabel(repository, _subjectKind, itemNumber, label, signal) {
      return serializeItemLabels(repository.github, itemNumber, signal, async () => {
        const octokit = await client(repository.github, 'item_write', signal)
        if (octokit._tag === 'Err')
          return octokit
        const { owner, repo } = repositoryParts(repository.github)
        const request = {
          owner,
          repo,
          issue_number: itemNumber,
          request: { signal },
        }
        const removed = await octokit.value.rest.issues.removeLabel({ ...request, name: label })
          .then((): Result<void, string> => ok(undefined))
          .catch((error: unknown): Result<void, string> => err(message(error)))
        const current = await octokit.value.rest.issues.get(request)
          .then(response => labelNames(response.data.labels, 'issues.get'))
          .catch((error: unknown): Result<string[], string> => err(message(error)))
        if (current._tag === 'Err')
          return current
        if (current.value.some(value => value.toLowerCase() === label.toLowerCase())) {
          return removed._tag === 'Err'
            ? removed
            : err(`GitHub did not remove the ${label} label.`)
        }
        return ok(undefined)
      })
    },

    async clearAgentLabels(repository, pullRequestNumber, signal) {
      return serializeItemLabels(repository.github, pullRequestNumber, signal, async () => {
        const octokit = await client(repository.github, 'item_write', signal)
        if (octokit._tag === 'Err')
          return octokit
        const { owner, repo } = repositoryParts(repository.github)
        const request = {
          owner,
          repo,
          issue_number: pullRequestNumber,
          request: { signal },
        }
        const current = await octokit.value.rest.issues.get(request)
          .then(response => labelNames(response.data.labels, 'issues.get'))
          .catch((error: unknown): Result<string[], string> => err(message(error)))
        if (current._tag === 'Err')
          return current
        const stale = staleAgentLabels(current.value)
        if (stale.length === 0)
          return ok(undefined)
        // A label another writer already removed answers this call.
        const removals = await Promise.all(stale.map(label =>
          octokit.value.rest.issues.removeLabel({ ...request, name: label })
            .then((): Result<void, string> => ok(undefined))
            .catch((error: unknown): Result<void, string> => errorStatus(error) === 404
              ? ok(undefined)
              : err(message(error)))))
        const failed = removals.find(removal => removal._tag === 'Err')
        return failed ?? ok(undefined)
      })
    },

    /** Every open Item GitHub still shows the Running label on. */
    async listRunningLabelledItems(repository, signal) {
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.paginate(octokit.value.rest.issues.listForRepo, {
        owner,
        repo,
        state: 'open',
        labels: AGENT_LABELS.RUNNING.name,
        per_page: 100,
        request: { signal },
      })
        .then((items): Result<number[], string> => ok(items.map(item => item.number)))
        .catch((error: unknown): Result<number[], string> => err(message(error)))
    },

    /**
     * Takes the Running label off, and leaves every other label alone.
     *
     * A settled Review stamps its verdict just before the Task settles, so a
     * blanket clear here would wipe the verdict it had just written.
     */
    async clearRunningLabel(repository, itemNumber, cancellation) {
      return serializeItemLabels(repository.github, itemNumber, cancellation, async (signal) => {
        const octokit = await client(repository.github, 'item_write', signal)
        if (octokit._tag === 'Err')
          return octokit
        const { owner, repo } = repositoryParts(repository.github)
        const request = {
          owner,
          repo,
          issue_number: itemNumber,
          request: { signal },
        }
        // A label another writer already removed answers this call.
        return octokit.value.rest.issues.removeLabel({ ...request, name: AGENT_LABELS.RUNNING.name })
          .then((): Result<void, string> => ok(undefined))
          .catch((error: unknown): Result<void, string> => errorStatus(error) === 404
            ? ok(undefined)
            : err(message(error)))
      })
    },

    async readExistingReviewLabel(repository, pullRequestNumber, commentId, headSha, baseRef, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return err({ _tag: 'Transient', message: octokit.error })
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.paginate(octokit.value.rest.issues.listComments, {
        owner,
        repo,
        issue_number: pullRequestNumber,
        per_page: 100,
        request: { signal },
      }).then(async (comments): Promise<Result<ExistingReviewLabel, ExistingReviewLabelFailure>> => {
        const prior = priorAutomatedReviewForHead(comments.flatMap(comment =>
          comment.body == null || comment.user?.login === undefined
            ? []
            : [
                {
                  authorAssociation: comment.author_association,
                  authorLogin: comment.user.login,
                  body: comment.body,
                  url: comment.html_url,
                },
              ]), headSha, options.actorLogin(repository))
        const comment = comments.find(comment => comment.id === commentId)
        if (prior._tag !== 'Found' || prior.state !== 'complete' || comment?.html_url !== prior.url)
          return err({ _tag: 'Permanent', message: 'The completed review changed before its label was restored.' })
        const body = comment.body ?? ''
        const current = canonicalCommentOutcome(body)
        const outcome = current === 'READY' || current === 'BLOCKED' || current === 'SKIPPED'
          ? current
          : body.match(/^\*\*(PASS|PENDING|BLOCKED)\b/m)?.[1]
        const label = outcome === 'PASS' || outcome === 'READY'
          ? 'READY'
          : outcome === 'SKIPPED'
            ? 'ADVERSARIAL_REVIEW_SKIPPED'
            : outcome === 'PENDING' || outcome === 'BLOCKED'
              ? outcome
              : null
        if (label === null)
          return err({ _tag: 'Permanent', message: 'The completed review has no recognized outcome.' })
        // Read the head and base branch after the comments, immediately before the label write.
        const pull = await octokit.value.rest.pulls.get({
          owner,
          repo,
          pull_number: pullRequestNumber,
          request: { signal },
        })
        if (pull.data.state !== 'open' || pull.data.head.sha !== headSha || pull.data.base.ref !== baseRef)
          return err({ _tag: 'Permanent', message: 'The pull request changed before its review label was restored.' })
        return ok({ commentId: comment.id, url: comment.html_url, label })
      }).catch((error: unknown): Result<ExistingReviewLabel, ExistingReviewLabelFailure> => err({
        _tag: 'Transient',
        message: message(error),
      }))
    },

    async stampAgentLabel(repository, itemNumber, state, cancellation, authorize) {
      return serializeItemLabels(repository.github, itemNumber, cancellation, async (signal) => {
        const octokit = await client(repository.github, 'item_write', signal)
        if (octokit._tag === 'Err')
          return octokit
        const { owner, repo } = repositoryParts(repository.github)
        const request = {
          owner,
          repo,
          issue_number: itemNumber,
          request: { signal },
        }
        const current = await octokit.value.rest.issues.get(request)
          .then(response => labelNames(response.data.labels, 'issues.get'))
          .catch((error: unknown): Result<string[], string> => err(message(error)))
        if (current._tag === 'Err')
          return current
        const plan = planAgentLabels(state, current.value)
        if (plan.add === null && plan.remove.length === 0)
          return ok(undefined)
        // Every label write answers with the labels GitHub then held, so the last
        // write confirms this call. A fresh read does not: the Running label is
        // taken off the moment a Task settles, and a Task that settles at once
        // reported a failed write for a write that had landed.
        let held = current.value
        if (plan.add !== null) {
          const creationAuthority = authorize?.()
          if (creationAuthority?._tag === 'Err')
            return creationAuthority
          const created = await octokit.value.rest.issues.createLabel({
            owner,
            repo,
            name: plan.add.name,
            color: plan.add.color,
            description: plan.add.description,
            request: { signal },
          })
            .then((): Result<void, string> => ok(undefined))
            .catch((error: unknown): Result<void, string> => errorStatus(error) === 422
              ? ok(undefined)
              : err(message(error)))
          if (created._tag === 'Err')
            return created
          const additionAuthority = authorize?.()
          if (additionAuthority?._tag === 'Err')
            return additionAuthority
          const added = await octokit.value.rest.issues.addLabels({
            ...request,
            labels: [plan.add.name],
          })
            .then(response => confirmedLabelNames(response.data, 'addLabels', () => octokit.value.rest.issues.get(request).then(current => current.data.labels)))
            .catch((error: unknown): Result<string[], string> => err(message(error)))
          if (added._tag === 'Err')
            return added
          held = added.value
        }
        // One at a time, so the last answer names every label GitHub still holds.
        for (const label of plan.remove) {
          const removalAuthority = authorize?.()
          if (removalAuthority?._tag === 'Err')
            return removalAuthority
          // A label another writer already removed answers this call.
          const removed = await octokit.value.rest.issues.removeLabel({ ...request, name: label })
            .then(response => confirmedLabelNames(response.data, 'removeLabel', () => octokit.value.rest.issues.get(request).then(current => current.data.labels)))
            .catch((error: unknown): Result<string[], string> => errorStatus(error) === 404
              ? ok(held.filter(value => value.toLowerCase() !== label.toLowerCase()))
              : err(message(error)))
          if (removed._tag === 'Err')
            return removed
          held = removed.value
        }
        const settled = planAgentLabels(state, held)
        return settled.add === null && settled.remove.length === 0
          ? ok(undefined)
          : err(`GitHub did not stamp the ${agentLabelStateName(state)} label. GitHub answered with ${held.length === 0
              ? 'no labels'
              : held.join(', ')}.`)
      })
    },

    async addApprovalLabel(repository, pullRequestNumber, label, signal) {
      return serializeItemLabels(repository.github, pullRequestNumber, signal, async () => {
        const octokit = await client(repository.github, 'item_write', signal)
        if (octokit._tag === 'Err')
          return octokit
        const { owner, repo } = repositoryParts(repository.github)
        const request = {
          owner,
          repo,
          issue_number: pullRequestNumber,
          request: { signal },
        }
        return octokit.value.rest.issues.addLabels({
          ...request,
          labels: [label],
        })
          .then(({ data }) => confirmedLabelNames(data, 'addLabels', () => octokit.value.rest.issues.get(request).then(current => current.data.labels)))
          .then(confirmed => confirmed._tag === 'Err'
            ? confirmed
            : confirmed.value.some(value => value.toLowerCase() === label.toLowerCase())
              ? ok(undefined)
              : err(`GitHub did not confirm the ${label} label.`))
          .catch((error: unknown) => err(message(error)))
      })
    },

    async ensureApprovalLabel(repository, label, signal) {
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const requestOptions = {
        request: { signal },
      }
      const existing = await octokit.value.rest.issues.getLabel({
        owner,
        repo,
        name: label,
        ...requestOptions,
      })
        .then((): Result<void, string> => ok(undefined))
        .catch((error: unknown): Result<void, string> => errorStatus(error) === 404
          ? err('missing')
          : err(message(error)))
      if (existing._tag === 'Ok')
        return existing
      if (existing.error !== 'missing')
        return existing
      return octokit.value.rest.issues.createLabel({
        owner,
        repo,
        name: label,
        color: '8250df',
        description: 'Approve automated work for the current issue state or pull request head commit.',
        ...requestOptions,
      }).then(() => ok(undefined)).catch(async (error: unknown): Promise<Result<void, string>> => {
        if (errorStatus(error) !== 422)
          return err(message(error))
        return octokit.value.rest.issues.getLabel({
          owner,
          repo,
          name: label,
          ...requestOptions,
        })
          .then(() => ok(undefined))
          .catch((confirmationError: unknown): Result<void, string> => err(message(confirmationError)))
      })
    },

    async getIssueTriageSnapshot(repository, issueNumber, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return Promise.all([
        octokit.value.rest.issues.get({
          owner,
          repo,
          issue_number: issueNumber,
          request: { signal },
        }),
        octokit.value.paginate(octokit.value.rest.issues.listComments, {
          owner,
          repo,
          issue_number: issueNumber,
          per_page: 100,
          request: { signal },
        }),
      ]).then(([issue, comments]) => ok({
        body: issue.data.body ?? '',
        comments: comments.flatMap(comment => comment.body === undefined || comment.body === null
          || (comment.user?.login.toLowerCase() === options.actorLogin(repository).toLowerCase() && comment.body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
          ? []
          : [comment.body]),
        state: issue.data.state === 'closed'
          ? 'closed' as const
          : 'open' as const,
        title: issue.data.title,
        updatedAt: issue.data.updated_at,
      })).catch((error: unknown) => err(message(error)))
    },

    async getPullRequestTemplate(repository, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const profile = await octokit.value.rest.repos.getCommunityProfileMetrics({
        owner,
        repo,
        request: { signal },
      })
        .then(response => ok(response.data.files?.pull_request_template?.url ?? null))
        .catch((error: unknown): Result<string | null, string> => err(message(error)))
      if (profile._tag === 'Err')
        return profile
      if (profile.value === null)
        return ok({ _tag: 'Missing' })
      return octokit.value.request({
        method: 'GET',
        url: profile.value,
        headers: { accept: 'application/vnd.github.raw+json' },
        request: { signal },
      }).then((response): Result<PullRequestTemplate, string> => typeof response.data === 'string'
        ? ok({ _tag: 'Found', body: response.data })
        : err('GitHub returned an invalid pull request template.')).catch((error: unknown): Result<PullRequestTemplate, string> => err(message(error)))
    },

    async upsertIssueTriageComment(repository, issueNumber, commentId, bodyText, signal) {
      const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: issueNumber, writer: 'automated triage' }, githubAccountBody(bodyText, repository.githubAccount))
      const body = outgoing.text
      if (!body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
        return err('The automated issue triage comment is missing its marker.')
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const requestOptions = {
        request: { signal },
      }
      return octokit.value.paginate(octokit.value.rest.issues.listComments, {
        owner,
        repo,
        issue_number: issueNumber,
        per_page: 100,
        ...requestOptions,
      }).then(async (comments) => {
        const stored = comments.find(comment => comment.id === commentId)
        const migrating = repository.githubAccount !== undefined && stored?.body?.includes(AUTOMATED_ISSUE_TRIAGE_MARKER)
          && [
            AGENT_ACTOR_LOGIN,
            AGENT_ACTOR_LOGIN.replace('[bot]', ''),
          ].includes(stored.user?.login.toLowerCase() ?? '')
        const existing = commentId === null || migrating
          ? comments
            .filter(comment => comment.user?.login.toLowerCase() === options.actorLogin(repository).toLowerCase() && comment.body?.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
            .sort((left, right) => right.id - left.id)[0]
          : comments.find(comment => comment.id === commentId)
        if (existing !== undefined && existing.user?.login.toLowerCase() !== options.actorLogin(repository).toLowerCase())
          return err('The stored issue triage comment belongs to another GitHub actor.')
        if (existing !== undefined && existing.body === body && existing.html_url !== undefined)
          return ok({ commentId: existing.id, url: existing.html_url })
        const writtenId = await outgoing.send(async sent => (existing === undefined
          ? await octokit.value.rest.issues.createComment({
              owner,
              repo,
              issue_number: issueNumber,
              body: sent,
              ...requestOptions,
            })
          : await octokit.value.rest.issues.updateComment({
              owner,
              repo,
              comment_id: existing.id,
              body: sent,
              ...requestOptions,
            })).data.id)
        const confirmed = await octokit.value.rest.issues.getComment({
          owner,
          repo,
          comment_id: writtenId,
          ...requestOptions,
        })
        if (
          confirmed.data.user?.login.toLowerCase() !== options.actorLogin(repository).toLowerCase()
          || confirmed.data.body !== body
          || !confirmed.data.body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER)
        ) {
          return err('GitHub did not confirm the marked issue triage comment.')
        }
        return ok({ commentId: confirmed.data.id, url: confirmed.data.html_url })
      }).catch((error: unknown) => err(message(error)))
    },

    async getPullRequestStatusIdentity(repository, pullRequestNumber, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.rest.pulls.get({
        owner,
        repo,
        pull_number: pullRequestNumber,
        request: { signal },
      })
        .then(({ data }) => ok({ state: data.state, headSha: data.head.sha, baseRef: data.base.ref }))
        .catch((error: unknown) => err(message(error)))
    },

    async getDefaultBranchSnapshot(repository, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return currentBaseSha(octokit.value, owner, repo, repository.defaultBranch, signal)
        .then(async (baseSha) => {
          const baseChecks = await currentBaseChecks(baseSha, ref => checksForRef(repository, ref, signal), (sha, count) => octokit.value.rest.repos.listCommits({
            owner,
            repo,
            sha,
            per_page: count,
            request: { signal },
          })
            .then(response => response.data.map(commit => commit.sha)))
          return ok({ baseSha, baseChecks })
        })
        .catch((error: unknown) => err(message(error)))
    },

    async getOpenPullRequestCheckSources(repository, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      return octokit.value.paginate(octokit.value.rest.pulls.list, {
        owner,
        repo,
        state: 'open',
        per_page: 100,
        request: { signal },
      })
        .then(async (pulls) => {
          const bases = new Map<string, string>()
          for (const pull of pulls) {
            if (!bases.has(pull.base.ref))
              bases.set(pull.base.ref, await currentBaseSha(octokit.value, owner, repo, pull.base.ref, signal))
          }
          return ok(pulls.map(pull => ({
            number: pull.number,
            headSha: pull.head.sha,
            baseSha: bases.get(pull.base.ref)!,
            baseRef: pull.base.ref,
          })))
        })
        .catch((error: unknown) => err(message(error)))
    },

    async getCommitChecks(repository, sha, role, signal) {
      if (role === 'head')
        return checksForRef(repository, sha, signal)
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return { _tag: 'Unavailable', reason: octokit.error }
      const { owner, repo } = repositoryParts(repository.github)
      return currentBaseChecks(sha, ref => checksForRef(repository, ref, signal), (base, count) => octokit.value.rest.repos.listCommits({
        owner,
        repo,
        sha: base,
        per_page: count,
        request: { signal },
      })
        .then(response => response.data.map(commit => commit.sha)))
        .catch((error: unknown) => ({
          _tag: 'Unavailable' as const,
          reason: message(error),
        }))
    },

    async getPullRequestReviewSnapshot(repository, pullRequestNumber, signal, representation = 'markdown') {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      // Controller reads need fresh Markdown and checks. Only Agents need expiring image grants.
      const headers = {
        accept: representation === 'rendered'
          ? 'application/vnd.github.full+json'
          : 'application/vnd.github+json',
      }
      const request = {
        owner,
        repo,
        pull_number: pullRequestNumber,
        request: { signal },
        headers,
      }
      return Promise.all([
        octokit.value.rest.pulls.get(request),
        octokit.value.paginate(octokit.value.rest.issues.listComments, {
          owner,
          repo,
          issue_number: pullRequestNumber,
          per_page: 100,
          request: { signal },
          headers,
        }),
        octokit.value.paginate(octokit.value.rest.pulls.listReviews, { ...request, per_page: 100 }),
        octokit.value.paginate(octokit.value.rest.pulls.listReviewComments, { ...request, per_page: 100 }),
      ]).then(async ([pull, issueComments, reviews, reviewComments]) => {
        const checksFor = (ref: string): Promise<GitHubChecksSnapshot> => checksForRef(repository, ref, signal)
        const liveBaseSha = await currentBaseSha(octokit.value, owner, repo, pull.data.merged_at === null
          ? pull.data.base.ref
          : repository.defaultBranch, signal)
        const baseCommits = (sha: string, count: number): Promise<string[]> => octokit.value.rest.repos
          .listCommits({
            owner,
            repo,
            sha,
            per_page: count,
            request: { signal },
          })
          .then(response => response.data.map(commit => commit.sha))
        const [checks, baseChecks] = await Promise.all([
          checksFor(pull.data.head.sha),
          currentBaseChecks(liveBaseSha, checksFor, baseCommits),
        ])
        const discussions = findingDiscussions(reviewComments.map(inlineReviewComment), options.actorLogin(repository))
        const discussed = new Set(discussions.flatMap(discussion => discussion.replies.map(reply => reply.commentId)))
        return ok({
          baseChecks,
          body: pull.data.body ?? '',
          imageReferences: representation === 'markdown'
            ? []
            : [
                ...renderedMediaReferences(pull.data.body ?? '', 'body_html' in pull.data && typeof pull.data.body_html === 'string'
                  ? pull.data.body_html
                  : undefined),
                ...[
                  ...issueComments,
                  ...reviewComments,
                ].flatMap(comment => typeof pull.data.user?.login === 'string' && comment.user?.login.toLowerCase() === pull.data.user.login.toLowerCase() && typeof comment.body === 'string'
                  ? renderedMediaReferences(comment.body, comment.body_html)
                  : []),
              ],
          authorComments: [
            ...issueComments,
            ...reviewComments,
          ].flatMap(comment => typeof pull.data.user?.login === 'string' && comment.user?.login.toLowerCase() === pull.data.user.login.toLowerCase() && typeof comment.body === 'string'
            ? [comment.body]
            : []),
          checks,
          comments: chronologicalPullRequestComments([
            ...issueComments.flatMap(comment => comment.body === undefined || comment.body === null
              || (comment.user?.login.toLowerCase() === options.actorLogin(repository).toLowerCase() && comment.body.includes(AUTOMATED_REVIEW_MARKER))
              ? []
              : [
                  { body: comment.body, createdAt: comment.created_at },
                ]),
            ...reviewComments.flatMap(comment => comment.body === undefined
              || discussed.has(comment.id)
              || (comment.user?.login.toLowerCase() === options.actorLogin(repository).toLowerCase() && comment.body.includes(AUTOMATED_REVIEW_MARKER))
              ? []
              : [
                  { body: comment.body, createdAt: comment.created_at },
                ]),
          ]),
          priorAutomatedReview: priorAutomatedReviewForHead(issueComments.flatMap(comment =>
            comment.body === undefined || comment.body === null || comment.user?.login === undefined
              ? []
              : [
                  {
                    authorAssociation: comment.author_association,
                    authorLogin: comment.user.login,
                    body: comment.body,
                    url: comment.html_url,
                  },
                ]), pull.data.head.sha, options.actorLogin(repository), liveBaseSha),
          findingDiscussions: discussions,
          pullRequest: pullRequestItem(repository, pull.data, liveBaseSha, options.actorLogin(repository)),
          requiredChecks: { _tag: 'None' as const },
          // An inline comment opens a review with an empty body, which says nothing.
          reviews: chronologicalPullRequestComments(reviews.flatMap(review => review.body === undefined || review.body === null || review.body.trim() === ''
            ? []
            : [
                { body: review.body, createdAt: review.submitted_at ?? '' },
              ])),
        })
      }).catch((error: unknown) => err(message(error)))
    },

    async editReviewStatus(repository, pullRequestNumber, commentId, expectedBodyText, bodyText, signal, authorize) {
      const sourceBody = githubAccountBody(bodyText, repository.githubAccount)
      // The Journal keeps the text before redaction. GitHub holds it redacted
      // under an earlier or the current deny list, or whole when it was written
      // before redaction began. `isRedactedFormOf` accepts each of those, and
      // no newer body that differs only on a line the guard removed.
      const expectedBody = githubAccountBody(expectedBodyText, repository.githubAccount)
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const requestOptions = {
        request: { signal },
      }
      const actor = options.actorLogin(repository).toLowerCase()
      return octokit.value.rest.issues.getComment({
        owner,
        repo,
        comment_id: commentId,
        ...requestOptions,
      })
        .then(async (existing) => {
          const priorPublished = comparableCanonicalBody(normalizeReviewControl(existing.data.body ?? ''))
          const priorSource = comparableCanonicalBody(normalizeReviewControl(expectedBody))
          const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: pullRequestNumber, writer: 'automated review' }, sourceBody, removalsBySource(priorPublished, priorSource))
          const body = outgoing.text
          if (existing.data.issue_url !== undefined && !existing.data.issue_url.endsWith(`/${pullRequestNumber}`))
            return ok({ _tag: 'Foreign' as const, reason: 'The stored automated review comment belongs to another pull request.' as const })
          const legacyActor = repository.githubAccount === undefined
            ? options.legacyActor
            : undefined
          const existingHead = automatedReviewHead(existing.data.body ?? '')?.toLowerCase()
          const expectedHead = automatedReviewHead(expectedBody)?.toLowerCase()
          const nextHead = automatedReviewHead(body)?.toLowerCase()
          const legacyOwned = legacyActor !== undefined
            && existing.data.user?.login.toLowerCase() === legacyActor.login.toLowerCase()
            && existing.data.body?.includes(AUTOMATED_REVIEW_MARKER)
            && expectedBody.includes(AUTOMATED_REVIEW_MARKER)
            && body.includes(AUTOMATED_REVIEW_MARKER)
            && existingHead !== undefined
            && existingHead === expectedHead
            && existingHead === nextHead
          if (existing.data.user?.login.toLowerCase() !== actor && !legacyOwned)
            return ok({ _tag: 'Foreign' as const, reason: 'The stored automated review comment belongs to another GitHub actor.' as const })
          if ((existing.data.body === body || (expectedBody === sourceBody
            && comparableCanonicalBody(existing.data.body ?? '') === comparableCanonicalBody(body)))
          && existing.data.html_url !== undefined) {
            return ok({ _tag: 'Edited' as const, commentId: existing.data.id, url: existing.data.html_url })
          }
          if (!isRedactedFormOf(priorPublished, priorSource, options.publicText.details))
            return ok({ _tag: 'Changed' as const })
          const writer = legacyOwned && legacyActor !== undefined
            ? await clientWith(legacyActor.tokens, repository.github, 'item_write', signal)
            : octokit
          if (writer._tag === 'Err')
            return writer
          const authority = authorize?.()
          if (authority?._tag === 'Err')
            return authority
          await outgoing.send(sent => writer.value.rest.issues.updateComment({
            owner,
            repo,
            comment_id: commentId,
            body: sent,
            ...requestOptions,
          }))
          // The compare and swap above is a client side read then write, so a
          // concurrent writer can land between the two. Reading back is the
          // only way to see that the written body no longer holds.
          const confirmed = await writer.value.rest.issues.getComment({
            owner,
            repo,
            comment_id: commentId,
            ...requestOptions,
          })
          const writerLogin = legacyOwned && legacyActor !== undefined
            ? legacyActor.login.toLowerCase()
            : actor
          if (confirmed.data.user?.login.toLowerCase() !== writerLogin)
            return err('GitHub did not confirm the edited automated review comment.')
          if (confirmed.data.body !== body)
            return ok({ _tag: 'Changed' as const })
          return ok({ _tag: 'Edited' as const, commentId: confirmed.data.id, url: confirmed.data.html_url })
        })
        .catch((error: unknown) => isMissingComment(error)
          ? ok({ _tag: 'Missing' as const })
          : err(message(error)))
    },

    async upsertReviewStatus(repository, pullRequestNumber, commentId, bodyText, replacePriorReview, signal, authorize) {
      const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: pullRequestNumber, writer: 'automated review' }, githubAccountBody(bodyText, repository.githubAccount))
      const body = outgoing.text
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const requestOptions = {
        request: { signal },
      }
      return octokit.value.paginate(octokit.value.rest.issues.listComments, {
        owner,
        repo,
        issue_number: pullRequestNumber,
        per_page: 100,
        ...requestOptions,
      }).then(async (comments) => {
        const headSha = automatedReviewHead(body)
        if (headSha === undefined)
          return err('The automated review comment is missing its head commit marker.')
        const actor = options.actorLogin(repository).toLowerCase()
        const priorReview = priorAutomatedReviewForHead(comments.flatMap(comment =>
          comment.body === undefined || comment.body === null || comment.user?.login === undefined
            ? []
            : [
                {
                  authorAssociation: comment.author_association,
                  authorLogin: comment.user.login,
                  body: comment.body,
                  url: comment.html_url,
                },
              ]), headSha, options.actorLogin(repository))
        const legacyActor = options.legacyActor
        const adoptablePrior = priorReview._tag === 'Found'
          && repository.githubAccount === undefined
          && legacyActor !== undefined
          && priorReview.authorLogin.toLowerCase() === legacyActor.login.toLowerCase()
          && (priorReview.state === 'active' || replacePriorReview)
          ? comments.findLast(comment =>
              comment.html_url === priorReview.url
              && comment.user?.login.toLowerCase() === legacyActor.login.toLowerCase()
              && comment.body?.includes(AUTOMATED_REVIEW_MARKER)
              && automatedReviewHead(comment.body)?.toLowerCase() === headSha.toLowerCase())
          : undefined
        if (priorReview._tag === 'Found' && priorReview.authorLogin.toLowerCase() !== actor && adoptablePrior === undefined && !replacePriorReview)
          return err(`The current head commit already has an automated review by @${priorReview.authorLogin}: ${priorReview.url}`)
        const stored = comments.find(comment => comment.id === commentId)
        const migrating = repository.githubAccount !== undefined && stored?.body?.includes(AUTOMATED_REVIEW_MARKER)
          && [
            AGENT_ACTOR_LOGIN,
            AGENT_ACTOR_LOGIN.replace('[bot]', ''),
          ].includes(stored.user?.login.toLowerCase() ?? '')
        if (migrating && stored !== undefined && normalizeReviewControl(stored.body ?? '') !== stored.body)
          return err('Review cancellation is pending.')
        const existing = commentId === null || migrating
          ? adoptablePrior ?? comments
            .filter(comment => comment.user?.login.toLowerCase() === actor && comment.body?.includes(AUTOMATED_REVIEW_MARKER))
            .sort((left, right) => right.id - left.id)[0]
          : comments.find(comment => comment.id === commentId)
        const adopted = existing !== undefined && existing.id === adoptablePrior?.id
        if (existing !== undefined && existing.user?.login.toLowerCase() !== actor && !adopted)
          return err('The stored automated review comment belongs to another GitHub actor.')
        if (existing?.body !== undefined && existing.body !== null
          && automatedReviewHead(existing.body) === headSha
          && normalizeReviewControl(existing.body) !== existing.body) {
          return err('Review cancellation is pending.')
        }
        if (existing !== undefined && existing.body === body && existing.html_url !== undefined)
          return ok({ commentId: existing.id, url: existing.html_url })
        const writer = adopted && legacyActor !== undefined
          ? await clientWith(legacyActor.tokens, repository.github, 'item_write', signal)
          : octokit
        if (writer._tag === 'Err')
          return writer
        const authorization = authorize?.()
        if (authorization?._tag === 'Err')
          return authorization
        const writtenId = await outgoing.send(async sent => (existing === undefined
          ? await writer.value.rest.issues.createComment({
              owner,
              repo,
              issue_number: pullRequestNumber,
              body: sent,
              ...requestOptions,
            })
          : await writer.value.rest.issues.updateComment({
              owner,
              repo,
              comment_id: existing.id,
              body: sent,
              ...requestOptions,
            })).data.id)
        const confirmed = await writer.value.rest.issues.getComment({
          owner,
          repo,
          comment_id: writtenId,
          ...requestOptions,
        })
        const writerLogin = adopted && legacyActor !== undefined
          ? legacyActor.login.toLowerCase()
          : actor
        if (
          confirmed.data.user?.login.toLowerCase() !== writerLogin
          || confirmed.data.body !== body
          || !confirmed.data.body.includes(AUTOMATED_REVIEW_MARKER)
        ) {
          return err('GitHub did not confirm the marked automated review comment.')
        }
        return ok({ commentId: confirmed.data.id, url: confirmed.data.html_url })
      }).catch((error: unknown) => err(message(error)))
    },

    async listReviewFindingThreads(repository, pullRequestNumber, signal) {
      const octokit = await client(repository.github, 'read', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      // GraphQL names an App by its slug, while REST adds `[bot]`.
      const actor = botLogin(options.actorLogin(repository))
      const threads: ReviewFindingThread[] = []
      let after: string | null = null
      do {
        const page: Result<ReviewThreadsPage, string> = await octokit.value.graphql<ReviewThreadsResponse>(reviewThreadsQuery, {
          owner,
          repo,
          number: pullRequestNumber,
          after,
          request: { signal },
        })
          .then(response => response.repository?.pullRequest?.reviewThreads
            ? ok(response.repository.pullRequest.reviewThreads)
            : err(`GitHub returned no review threads for pull request #${pullRequestNumber}.`))
          .catch((error: unknown): Result<ReviewThreadsPage, string> => err(message(error)))
        if (page._tag === 'Err')
          return page
        for (const node of page.value.nodes ?? []) {
          const first = node?.comments.nodes?.[0]
          if (node === null || node === undefined || first === null || first === undefined || first.author === null || botLogin(first.author.login) !== actor)
            continue
          const fingerprint = reviewFindingThreadFingerprint(first.body)
          if (fingerprint !== null) {
            const id = Number(first.fullDatabaseId)
            const comment = Number.isSafeInteger(id) && id > 0
              ? { id, body: first.body }
              : undefined
            threads.push({
              threadId: node.id,
              fingerprint,
              resolved: node.isResolved,
              ...(comment === undefined
                ? {}
                : { comment }),
            })
          }
        }
        after = page.value.pageInfo.hasNextPage ? page.value.pageInfo.endCursor : null
      } while (after !== null)
      return ok(threads)
    },

    async postReviewFindingComment(repository, pullRequestNumber, comment, signal, authorize) {
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      // A refused line and its file fallback are one body, so `send` reports it once.
      const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: pullRequestNumber, writer: 'review comment' }, githubAccountBody(comment.body, repository.githubAccount))
      const request = {
        owner,
        repo,
        pull_number: pullRequestNumber,
        commit_id: comment.headSha,
        path: comment.path,
        request: { signal },
      }
      // GitHub refuses a line outside the diff with 422, and a file outside
      // the diff the same way. A line it refuses falls back to the file.
      const post = (line: number | null): Promise<Result<ReviewFindingCommentOutcome, string>> => {
        const authorized = authorize()
        if (authorized._tag === 'Err')
          return Promise.resolve(authorized)
        return outgoing.send(body => octokit.value.rest.pulls.createReviewComment(line === null
          ? { ...request, body, subject_type: 'file' }
          : {
              ...request,
              body,
              line,
              side: 'RIGHT',
            }))
          .then(({ data }): Result<ReviewFindingCommentOutcome, string> => ok({
            _tag: 'Posted',
            ...(typeof data.body === 'string'
              ? {
                  comment: { id: data.id, body: data.body },
                }
              : {}),
          }))
          .catch((error: unknown): Result<ReviewFindingCommentOutcome, string> => errorStatus(error) === 422
            ? ok({ _tag: 'OutsideDiff' })
            : err(message(error)))
      }
      const onLine = await post(comment.line)
      if (onLine._tag === 'Err' || onLine.value._tag === 'Posted' || comment.line === null || comment.lineOnly)
        return onLine
      return post(null)
    },

    async editReviewFindingComment(repository, comment, bodyText, signal, authorize, pullRequestNumber) {
      // The finding thread sync calls this on every pass. `send` reports only
      // the write, never a body GitHub already holds. A line GitHub shows
      // removed stays removed, whatever the deny list says now.
      const outgoing = publicBody(options.publicText, { repository: repository.github, itemNumber: pullRequestNumber, writer: 'review comment' }, githubAccountBody(bodyText, repository.githubAccount), removalsByPosition(comment.body))
      const body = outgoing.text
      if (normalizeLoggedFindingControls(comment.body) === body)
        return ok(comment)
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      const request = {
        owner,
        repo,
        comment_id: comment.id,
        request: { signal },
      }
      return octokit.value.rest.pulls.getReviewComment(request).then((current) => {
        if (current.data.body !== comment.body || botLogin(current.data.user?.login ?? '') !== botLogin(options.actorLogin(repository)))
          return err('The finding comment changed before it could be updated.')
        const authority = authorize()
        if (authority._tag === 'Err')
          return authority
        return outgoing.send(sent => octokit.value.rest.pulls.updateReviewComment({ ...request, body: sent }))
          .then(({ data }) => data.body === body
            ? ok({ id: data.id, body: data.body })
            : err('GitHub did not confirm the finding comment.'))
      }).catch((error: unknown) => err(message(error)))
    },

    async resolveReviewFindingThread(repository, threadId, signal, authorize) {
      const octokit = await client(repository.github, 'review_thread_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const authorized = authorize()
      if (authorized._tag === 'Err')
        return authorized
      return octokit.value.graphql<{ resolveReviewThread: { thread: { id: string, isResolved: boolean } | null } | null }>(resolveReviewThreadMutation, {
        threadId,
        request: { signal },
      })
        .then(({ resolveReviewThread }): Result<void, string> => resolveReviewThread?.thread?.id === threadId && resolveReviewThread.thread.isResolved
          ? ok(undefined)
          : err('GitHub did not confirm the review thread was resolved.'))
        .catch((error: unknown): Result<void, string> => err(message(error)))
    },

    async upsertNativeReview(repository, pullRequestNumber, headSha, bodyText, signal, authorize) {
      // Native reviews use the App or an explicit automation account, never Harlan's user token.
      if (repository.authentication !== 'app' && repository.githubAccount === undefined)
        return ok(undefined)
      const octokit = await client(repository.github, 'item_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const body = publicBody(options.publicText, { repository: repository.github, itemNumber: pullRequestNumber, writer: 'review' }, githubAccountBody(bodyText, repository.githubAccount))
      return writeNativeReview(octokit.value, {
        repository: repository.github,
        pullRequestNumber,
        actorLogin: options.actorLogin(repository),
        headSha,
        body,
      }, signal, authorize)
    },

    async upsertReviewCheckRun(repository, headSha, update, signal, authorize) {
      // The Review check run belongs to the App bot's identity, which the
      // read side then filters by app id. A user credential would create a
      // check run this service can never recognise as its own, so a
      // user-token repository publishes its comment alone.
      if (repository.authentication !== 'app')
        return ok(undefined)
      const octokit = await client(repository.github, 'check_write', signal)
      if (octokit._tag === 'Err')
        return octokit
      const { owner, repo } = repositoryParts(repository.github)
      // One publication at a time per head: two first publications that both
      // read "no check run yet" would both create one, and the loser stays in
      // progress forever. The whole read-then-write section sits behind the
      // gate, so the second publication sees the first one's check run.
      const gateKey = `${repository.github.toLowerCase()}:${headSha.toLowerCase()}`
      const queued = (checkRunWriteGates.get(gateKey) ?? Promise.resolve())
        .then(() => writeReviewCheckRun(octokit.value, owner, repo, headSha, update, options.ownAppId, signal, authorize, options.publicText, repository.github))
      const tail = queued.then(() => undefined, () => undefined)
      checkRunWriteGates.set(gateKey, tail)
      // One publication at a time per head, and the entry leaves when the
      // head goes quiet, so the map never grows past the busy heads.
      void tail.then(() => {
        if (checkRunWriteGates.get(gateKey) === tail)
          checkRunWriteGates.delete(gateKey)
      })
      return queued
    },
  }
}

/** Chains Review check run writes for one head, so the map never grows past the busy heads. */
const checkRunWriteGates = new Map<string, Promise<void>>()

async function writeReviewCheckRun(
  octokit: Octokit,
  owner: string,
  repo: string,
  headSha: string,
  update: ReviewCheckRunUpdate,
  ownAppId: number,
  signal: AbortSignal,
  authorize: ReviewPublicationAuthority | undefined,
  publicText: PublicTextGuard,
  repository: string,
): Promise<Result<void, string>> {
  const requestOptions = {
    request: { signal },
  }
  const listed = await octokit.paginate(octokit.rest.checks.listForRef, {
    owner,
    repo,
    ref: headSha,
    app_id: ownAppId,
    per_page: 100,
    ...requestOptions,
  })
    .then(runs => ok(
      runs
        .filter(check => check.app?.id === ownAppId && check.name === REVIEW_CHECK_RUN_NAME)
        // A race before the gate existed can leave two check runs for one head.
        // The newest carries the Review; an older one is a stranded duplicate.
        .sort((left, right) => right.id - left.id),
    ))
    .catch((error: unknown): Result<Array<{ id: number, status: string }>, string> => err(message(error)))
  if (listed._tag === 'Err')
    return listed
  const authorization = authorize?.()
  if (authorization?._tag === 'Err')
    return authorization
  // The name plus the app id is the identity, so a foreign check run that
  // borrows the name never takes this service's write.
  const title = publicBody(publicText, { repository, itemNumber: null, writer: 'automated review' }, update.title)
  const output = { title: title.text, summary: 'The review comment on this pull request carries the detail.' }
  const payload = update._tag === 'Running'
    ? { status: 'in_progress' as const, output }
    : {
        status: 'completed' as const,
        conclusion: update.conclusion,
        completed_at: update.completedAt,
        output,
      }
  const newest = listed.value[0]
  const written = await title.send(async () => newest === undefined
    ? octokit.rest.checks.create({
        owner,
        repo,
        head_sha: headSha,
        name: REVIEW_CHECK_RUN_NAME,
        ...payload,
        ...requestOptions,
      })
    : octokit.rest.checks.update({
        owner,
        repo,
        check_run_id: newest.id,
        ...payload,
        ...requestOptions,
      }))
    .then(response => typeof response.data?.id === 'number'
      ? ok(undefined)
      : err('GitHub did not confirm the Review check run write.'))
    .catch((error: unknown): Result<void, string> => err(message(error)))
  if (written._tag === 'Err')
    return written
  // Only a completing publication closes strays, because only it arrives with
  // a timestamp. That still guarantees every head that settles leaves no
  // check run in progress behind it.
  if (update._tag !== 'Completed')
    return ok(undefined)
  for (const stray of listed.value.slice(1)) {
    if (stray.status === 'completed')
      continue
    const closed = await title.send(() => octokit.rest.checks.update({
      owner,
      repo,
      check_run_id: stray.id,
      status: 'completed',
      conclusion: 'neutral',
      completed_at: update.completedAt,
      output,
      ...requestOptions,
    }))
      .then((): Result<void, string> => ok(undefined))
      .catch((error: unknown): Result<void, string> => err(message(error)))
    if (closed._tag === 'Err')
      return closed
  }
  return ok(undefined)
}
