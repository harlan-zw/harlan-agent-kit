import type { ExistingReviewLabelFailure, ExistingReviewLabelSource, GitHubAgentSource, PublishedReviewStatus, ReviewPublicationSource, ReviewStatusIdentitySource } from './github-agent-source.ts'
import type { NativeReviewMirror } from './native-review.ts'
import type { Result } from './result.ts'
import type { ReviewCheckRunMirror } from './review-check-run.ts'
import type { JournalStore } from './store.ts'
import type { ClaimedAdversarialReviewTask, ClaimedReviewFixTask, ClaimedReviewStatusCommand, ReviewDesiredOutcome, ReviewGates, ReviewStatusTaskPhase } from './types.ts'
import { reviewVerdictLabel } from './agent-label.ts'
import { nativeReviewBody } from './native-review.ts'
import { repairRoundLabel } from './repair-rounds.ts'
import { err, ok } from './result.ts'
import { REVIEW_CANCEL_CONTROL } from './review-cancel.ts'
import { mirrorReviewCheckRun, reviewCheckRunUpdate } from './review-check-run.ts'
import { aboveFooter, AUTOMATED_REVIEW_MARKER, automatedDisclosure, commitLink, statusLine, workflowStateLine } from './review-comment.ts'

export interface ReviewStatusController {
  publish: (task: ClaimedAdversarialReviewTask, phase: 'snapshot' | 'review' | 'terminal', body: string, signal: AbortSignal) => Promise<Result<PublishedReviewStatus, string>>
  stageTerminal?: (task: ClaimedAdversarialReviewTask, body: string, desiredOutcome: ReviewDesiredOutcome, reviewRunId?: string, gates?: ReviewGates) => Result<{ commandId: string }, string>
  publishRepair: (task: ClaimedReviewFixTask, signal: AbortSignal) => Promise<Result<void, string>>
}

export interface ReviewStatusControllerOptions {
  /** Mirrors each Review publication onto the Review check run. Absent leaves the check run unwritten. */
  nativeReviews?: NativeReviewMirror
  checkRuns?: ReviewCheckRunMirror
  commentControls?: (repository: string) => boolean
  loggedFindings?: Pick<JournalStore, 'decorateLoggedFindings'>
  loggedFindingControls?: (repository: string) => boolean
  github: Pick<GitHubAgentSource, 'getPullRequestReviewSnapshot'> & ReviewStatusIdentitySource & ReviewPublicationSource & ExistingReviewLabelSource
  leaseMilliseconds: number
  now: () => Date
  store: Pick<JournalStore, 'authorizeReviewStatus' | 'claimReviewStatus' | 'completeReviewStatus' | 'deferReviewStatus' | 'recordReviewStatusReceipt' | 'stageReviewStatus' | 'supersedeReviewStatus'>
  workerId: string
}

export interface ReviewStatusPublicationOptions {
  nativeReviews?: NativeReviewMirror
  checkRuns?: ReviewCheckRunMirror
  github: Pick<GitHubAgentSource, 'getPullRequestReviewSnapshot'> & ReviewStatusIdentitySource & ReviewPublicationSource & ExistingReviewLabelSource
  now: () => Date
  store: Pick<JournalStore, 'authorizeReviewStatus' | 'completeReviewStatus' | 'deferReviewStatus' | 'recordReviewStatusReceipt' | 'supersedeReviewStatus'>
}

function authorizeWrite(options: ReviewStatusPublicationOptions, command: ClaimedReviewStatusCommand, baseSha?: string, trustedPolicySha?: string): Result<void, string> {
  return options.store.authorizeReviewStatus({
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    ...(baseSha === undefined ? {} : { baseSha }),
    ...(trustedPolicySha === undefined ? {} : { trustedPolicySha }),
  })
    ? ok(undefined)
    : err('The Review publication lost its current authority before the GitHub write.')
}

/** Files one failure with the store that answers for it: defer or retire. */
function settleUnpublished(
  options: ReviewStatusPublicationOptions,
  command: ClaimedReviewStatusCommand,
  failure: ExistingReviewLabelFailure,
): void {
  const input = {
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    reason: failure.message,
  }
  if (failure._tag === 'Transient')
    options.store.deferReviewStatus(input)
  else
    options.store.supersedeReviewStatus(input)
}

/** Restores one outcome label for a trusted review comment this service must not edit. */
async function publishExistingReviewLabel(
  options: ReviewStatusPublicationOptions,
  command: ClaimedReviewStatusCommand,
  baseRef: string,
  signal: AbortSignal,
): Promise<Result<PublishedReviewStatus, string>> {
  // The read re-validates the state, head, and base branch, so the heavier review
  // snapshot would spend GitHub calls re-reading the same truth.
  const existing = command.commentId === null
    ? err({ _tag: 'Permanent' as const, message: 'The existing review has no comment identifier.' })
    : await options.github.readExistingReviewLabel(
        command.repositoryMapping,
        command.pullRequestNumber,
        command.commentId,
        command.expectedHeadSha,
        baseRef,
        signal,
      )
  if (existing._tag === 'Err') {
    settleUnpublished(options, command, existing.error)
    return err(existing.error.message)
  }
  const authorization = authorizeWrite(options, command)
  if (authorization._tag === 'Err')
    return authorization
  const stamped = await options.github.stampAgentLabel(
    command.repositoryMapping,
    command.pullRequestNumber,
    existing.value.label === 'PENDING' ? reviewVerdictLabel('PENDING') : existing.value.label,
    signal,
    () => authorizeWrite(options, command),
  )
  if (stamped._tag === 'Err') {
    options.store.deferReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason: stamped.error,
    })
    return stamped
  }
  const labelConfirmed = options.store.recordReviewStatusReceipt({
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    sink: 'outcome_label',
  })
  if (!labelConfirmed)
    return err('GitHub accepted the Review label, but its receipt lost the Publication lease.')
  const completed = options.store.completeReviewStatus({
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    commentId: existing.value.commentId,
    url: existing.value.url,
  })
  return completed
    ? ok(existing.value)
    : err('GitHub accepted the review comment, but the local review changed. Refresh before retrying.')
}

/** Publishes one already fenced command. Terminal commands may outlive their Agent Task. */
export async function publishClaimedReviewStatus(
  options: ReviewStatusPublicationOptions,
  command: ClaimedReviewStatusCommand,
  replacePriorReview: boolean,
  signal: AbortSignal,
): Promise<Result<PublishedReviewStatus, string>> {
  if (command.expectedBaseRef === null) {
    const reason = 'The review has no recorded base branch. Run a new Review.'
    options.store.supersedeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason,
    })
    return err(reason)
  }
  if (command.taskKind === 'existing_review')
    return publishExistingReviewLabel(options, command, command.expectedBaseRef, signal)

  const current = command.phase === 'terminal'
    ? await options.github.getPullRequestReviewSnapshot(command.repositoryMapping, command.pullRequestNumber, signal)
        .then(result => result._tag === 'Err'
          ? result
          : ok({
              state: result.value.pullRequest.state,
              headSha: result.value.pullRequest.headSha,
              baseRef: result.value.pullRequest.baseRef,
              baseSha: result.value.pullRequest.baseSha,
              ...(result.value.pullRequest.trustedPolicySha === undefined ? {} : { trustedPolicySha: result.value.pullRequest.trustedPolicySha }),
            }))
    : await options.github.getPullRequestStatusIdentity(command.repositoryMapping, command.pullRequestNumber, signal)
  if (current._tag === 'Err') {
    options.store.deferReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason: current.error,
    })
    return current
  }
  if (
    current.value.state !== 'open'
    || current.value.headSha !== command.expectedHeadSha
    || current.value.baseRef !== command.expectedBaseRef
  ) {
    const reason = 'The pull request changed before the review comment was posted.'
    options.store.supersedeReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason,
    })
    return err(reason)
  }

  const baseSha = 'baseSha' in current.value && typeof current.value.baseSha === 'string' ? current.value.baseSha : undefined
  const trustedPolicySha = current.value.trustedPolicySha
  const authorization = authorizeWrite(options, command, baseSha, trustedPolicySha)
  if (authorization._tag === 'Err')
    return authorization
  const published = await options.github.upsertReviewStatus(
    command.repositoryMapping,
    command.pullRequestNumber,
    command.commentId,
    command.body,
    replacePriorReview,
    signal,
    () => authorizeWrite(options, command, baseSha, trustedPolicySha),
  )
  if (published._tag === 'Err') {
    options.store.deferReviewStatus({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason: published.error,
    })
    return published
  }
  const commentConfirmed = options.store.recordReviewStatusReceipt({
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    sink: 'comment',
    commentId: published.value.commentId,
    url: published.value.url,
  })
  if (!commentConfirmed)
    return err('GitHub accepted the review comment, but its receipt lost the Publication lease.')

  const label = command.phase !== 'terminal'
    ? null
    : command.desiredOutcome === 'READY' || command.desiredOutcome === 'BLOCKED' || command.desiredOutcome === 'PENDING' || command.desiredOutcome === 'WAITING'
      ? reviewVerdictLabel(command.desiredOutcome)
      : null
  if (label !== null) {
    const labelAuthorization = authorizeWrite(options, command, baseSha, trustedPolicySha)
    if (labelAuthorization._tag === 'Err')
      return labelAuthorization
    const stamped = await options.github.stampAgentLabel(
      command.repositoryMapping,
      command.pullRequestNumber,
      label,
      signal,
      () => authorizeWrite(options, command, baseSha, trustedPolicySha),
    )
    if (stamped._tag === 'Err') {
      options.store.deferReviewStatus({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: options.now().toISOString(),
        reason: stamped.error,
      })
      return stamped
    }
    const labelConfirmed = options.store.recordReviewStatusReceipt({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      sink: 'outcome_label',
    })
    if (!labelConfirmed)
      return err('GitHub accepted the Review label, but its receipt lost the Publication lease.')
  }

  // The check run mirrors the comment, so it writes last and gates nothing.
  // Its failure reaches a person through the mirror's report instead.
  const checkRun = options.checkRuns === undefined ? null : reviewCheckRunUpdate(command, options.now().toISOString())
  if (options.checkRuns !== undefined && checkRun !== null) {
    const checkRunAuthority = authorizeWrite(options, command, baseSha, trustedPolicySha)
    if (checkRunAuthority._tag === 'Err')
      return checkRunAuthority
    const mirrored = await mirrorReviewCheckRun(
      options.checkRuns,
      command.repositoryMapping,
      command.expectedHeadSha,
      checkRun,
      signal,
      () => authorizeWrite(options, command, baseSha, trustedPolicySha),
    )
    if (mirrored._tag === 'Written') {
      const checkRunConfirmed = options.store.recordReviewStatusReceipt({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: options.now().toISOString(),
        sink: 'check_run',
      })
      if (!checkRunConfirmed)
        return err('GitHub accepted the Review check run, but its receipt lost the Publication lease.')
    }
  }
  // Completing the Publication atomically queues its finding thread sync.
  if (options.nativeReviews !== undefined && command.phase === 'terminal'
    && command.taskKind === 'adversarial_review' && command.reviewRunId !== null) {
    const authority = authorizeWrite(options, command, baseSha, trustedPolicySha)
    if (authority._tag === 'Err')
      return authority
    const result = await options.nativeReviews.publisher.upsertNativeReview(
      command.repositoryMapping,
      command.pullRequestNumber,
      command.expectedHeadSha,
      nativeReviewBody({
        headSha: command.expectedHeadSha,
        outcome: command.desiredOutcome,
        commentUrl: published.value.url,
        findings: options.nativeReviews.readFindings(command.reviewRunId),
      }),
      signal,
      () => authorizeWrite(options, command, baseSha, trustedPolicySha),
    )
    options.nativeReviews.report(command.repository, result)
  }
  const completed = options.store.completeReviewStatus({
    commandId: command.id,
    workerId: command.workerId,
    fence: command.fence,
    at: options.now().toISOString(),
    commentId: published.value.commentId,
    url: published.value.url,
  })
  return completed
    ? ok(published.value)
    : err('GitHub accepted the review comment, but the local review changed. Refresh before retrying.')
}

/**
 * The canonical comment while a Repair runs.
 *
 * It holds still for the whole round, like the Review comment. Declarative,
 * and about the Repair rather than the reader: an imperative line reads as an
 * instruction to whoever opened the pull request. Live progress belongs to the
 * Dashboard.
 */
export function repairProgressComment(task: Pick<ClaimedReviewFixTask, 'pullRequest' | 'repository' | 'rounds'>): string {
  return [
    AUTOMATED_REVIEW_MARKER,
    `<!-- reviewed-sha: ${task.pullRequest.headSha} -->`,
    workflowStateLine({ _tag: 'Repair', headSha: task.pullRequest.headSha }),
    statusLine('work', 'Repair', repairRoundLabel(task.rounds)),
    '',
    `Repair is fixing the issues found in ${commitLink(task.repository, task.pullRequest.headSha)}. A new review checks its commit.`,
    '',
    automatedDisclosure({ kind: 'repair' }),
  ].join('\n')
}

export function createReviewStatusController(options: ReviewStatusControllerOptions): ReviewStatusController {
  async function publishStatus(
    task: ClaimedAdversarialReviewTask | ClaimedReviewFixTask,
    taskPhase: ReviewStatusTaskPhase,
    body: string,
    replacePriorReview: boolean,
    signal: AbortSignal,
  ): Promise<Result<PublishedReviewStatus, string>> {
    // The control sits above the footer, so the disclosure stays last.
    if (options.commentControls?.(task.repository) && taskPhase.phase !== 'terminal')
      body = aboveFooter(body, REVIEW_CANCEL_CONTROL)
    const at = options.now().toISOString()
    const staged = options.store.stageReviewStatus({
      ...taskPhase,
      taskId: task.id,
      workerId: task.state.workerId,
      fence: task.state.fence,
      at,
      revisionId: task.revisionId,
      expectedHeadSha: task.pullRequest.headSha,
      body,
    })
    if (staged._tag === 'Rejected')
      return err(staged.reason)
    if (staged._tag === 'Published')
      return ok({ commentId: staged.commentId, url: staged.url })
    const command = options.store.claimReviewStatus(staged.commandId, options.workerId, at, options.leaseMilliseconds)
    if (command === null)
      return err('The review comment could not be queued.')
    return publishClaimedReviewStatus(options, command, replacePriorReview, signal)
  }

  return {
    publish(task, phase, body, signal) {
      return publishStatus(
        task,
        { taskKind: 'adversarial_review', phase },
        body,
        task.rerun._tag === 'Requested',
        signal,
      )
    },
    stageTerminal(task, body, desiredOutcome, reviewRunId, gates) {
      if (options.loggedFindingControls?.(task.repository) && reviewRunId !== undefined && options.loggedFindings !== undefined)
        body = options.loggedFindings.decorateLoggedFindings(body, reviewRunId)
      const staged = options.store.stageReviewStatus({
        taskKind: 'adversarial_review',
        phase: 'terminal',
        taskId: task.id,
        workerId: task.state.workerId,
        fence: task.state.fence,
        at: options.now().toISOString(),
        revisionId: task.revisionId,
        expectedHeadSha: task.pullRequest.headSha,
        body,
        desiredOutcome,
        ...(reviewRunId === undefined ? {} : { reviewRunId }),
        ...(gates === undefined ? {} : { gates }),
      })
      return staged._tag === 'Rejected' ? err(staged.reason) : ok({ commandId: staged.commandId })
    },
    async publishRepair(task, signal) {
      const published = await publishStatus(
        task,
        { taskKind: 'review_fix', phase: 'repair' },
        repairProgressComment(task),
        true,
        signal,
      )
      return published._tag === 'Err' ? published : ok(undefined)
    },
  }
}
