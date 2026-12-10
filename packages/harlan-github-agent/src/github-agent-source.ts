import type { Octokit } from 'octokit'
import type { ArtifactFile } from './actions-artifact.ts'
import type { AgentLabelState } from './agent-label.ts'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { JobWorkflowContext } from './job-workflow-context.ts'
import type { PublicTextGuard } from './public-text.ts'
import type { Result } from './result.ts'
import type { GitHubPullRequestItem, GitHubRepositoryAccess, RepositoryMapping } from './types.ts'
import { readArtifactText } from './actions-artifact.ts'
import { AGENT_LABELS, agentLabelStateName, planAgentLabels } from './agent-label.ts'
import { githubAccountBody } from './github-account.ts'
import { createAuthenticatedClient } from './github-auth.ts'
import { currentBaseChecks, currentBaseSha } from './github-base.ts'
import { AGENT_ACTOR_LOGIN } from './github-comment-format.ts'
import { createGitHubResponseCache } from './github-response-cache.ts'
import { issueContentDigestFromGitHub } from './github.ts'
import { AUTOMATED_ISSUE_TRIAGE_MARKER } from './issue-triage.ts'
import { collectJobWorkflowContext } from './job-workflow-context.ts'
import { publicBody } from './public-text.ts'
import { err, ok } from './result.ts'
import { jobExecutionContext } from './worker-github-evidence.ts'

/** One changed file, with the numbers GitHub returns beside its name. */
export interface PullRequestFile {
  path: string
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions: number
  deletions: number
  previousFilename: string | null
}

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
  contentDigest: string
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

export interface DefaultBranchSource {
  getDefaultBranchSnapshot: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<{ baseSha: string, baseChecks: GitHubChecksSnapshot }, string>>
}

/** Synchronous, so no await separates current authority from the GitHub write. */
export type ReviewPublicationAuthority = () => Result<void, string>

/** A caller cancellation, or a deadline created when the queued write starts. */
export type LabelWriteSignal = AbortSignal | (() => AbortSignal)

export interface RunnerLostRecoverySource extends DefaultBranchSource {
  /** Complete open PR identities, including authors outside the work policy. */
  getOpenPullRequestCheckSources: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<Array<Pick<GitHubPullRequestItem, 'number' | 'headSha' | 'baseSha' | 'baseRef'>>, string>>
  /** Head checks answer for that commit. Base checks retain the existing ancestor fallback. */
  getCommitChecks: (repository: RepositoryMapping, sha: string, role: 'head' | 'base', signal: AbortSignal) => Promise<GitHubChecksSnapshot>
}

export interface GitHubAgentSource {
  consumeApprovalLabel: (repository: RepositoryMapping, subjectKind: 'issue' | 'pull_request', itemNumber: number, label: string, signal: AbortSignal) => Promise<Result<void, string>>
  ensureApprovalLabel: (repository: RepositoryMapping, label: string, signal: AbortSignal) => Promise<Result<void, string>>
  /** Finds the open pull request whose head is `headRef`, if one exists. */
  findOpenPullRequestForBranch: (repository: RepositoryMapping, headRef: string, signal: AbortSignal) => Promise<Result<OpenPullRequestReference | null, string>>
  /**
   * Reads one failed Actions job: its run, its failed step, and its log tail.
   *
   * For a GitHub Actions check run, the check run id is also the job id. An
   * expired log answers `Err`, and the caller says so instead of guessing.
   */
  getFailedJobContext: (repository: RepositoryMapping, jobId: number, signal: AbortSignal) => Promise<Result<FailedJobContext, string>>
  /** Stamps the item with the label its workflow state reached. */
  stampAgentLabel: (repository: RepositoryMapping, itemNumber: number, state: AgentLabelState, signal: LabelWriteSignal, authorize?: ReviewPublicationAuthority) => Promise<Result<void, string>>
  clearRunningLabel: (repository: RepositoryMapping, itemNumber: number, signal: LabelWriteSignal) => Promise<Result<void, string>>
  listRunningLabelledItems: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<number[], string>>
  getIssueTriageSnapshot: (repository: RepositoryMapping, issueNumber: number, signal: AbortSignal) => Promise<Result<IssueTriageSnapshot, string>>
  getPullRequestTemplate: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<PullRequestTemplate, string>>
  /** Every file one open pull request changes, which decides whether new work stacks on it. */
  listPullRequestFiles: (repository: RepositoryMapping, pullRequestNumber: number, signal: AbortSignal) => Promise<Result<PullRequestFile[], string>>
  upsertIssueTriageComment: (repository: RepositoryMapping, issueNumber: number, commentId: number | null, body: string, signal: AbortSignal) => Promise<Result<PublishedReviewStatus, string>>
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

function errorStatus(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined
}

export function createGitHubAgentSource(options: GitHubAgentSourceOptions): GitHubAgentSource & RunnerLostRecoverySource {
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
      ]).then(([issue, comments]) => {
        const actorLogin = options.actorLogin(repository)
        const controllerLogin = actorLogin.toLowerCase()
        return ok({
          body: issue.data.body ?? '',
          comments: comments.flatMap(comment => comment.body === undefined || comment.body === null
            || (comment.user?.login.toLowerCase() === controllerLogin && comment.body.includes(AUTOMATED_ISSUE_TRIAGE_MARKER))
            ? []
            : [comment.body]),
          contentDigest: issueContentDigestFromGitHub(issue.data, comments, actorLogin),
          state: issue.data.state === 'closed'
            ? 'closed' as const
            : 'open' as const,
          title: issue.data.title,
          updatedAt: issue.data.updated_at,
        })
      }).catch((error: unknown) => err(message(error)))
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

  }
}
