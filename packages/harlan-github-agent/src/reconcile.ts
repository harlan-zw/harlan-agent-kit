import type { ApprovalController } from './approval-controller.ts'
import type { GitHubSource } from './github.ts'
import type { Result } from './result.ts'
import type { JournalStore, RecordObservationResult } from './store.ts'
import type { RepositoryMapping } from './types.ts'
import { isEligibleGitHubSubjectAuthor } from './github.ts'
import { err, ok } from './result.ts'

export interface ReconciliationSummary {
  repository: string
  inserted: number
  duplicates: number
  closed: number
  stale: number
  subjects: number
}

export interface ReconciliationError {
  repository: string
  message: string
}

export interface ReconciliationDependencies {
  approvals?: ApprovalController
  /** False on a read-only deployment: no GitHub writes. Defaults to true. */
  mutationsEnabled?: boolean
  recoverRunnerIncidents?: (repository: RepositoryMapping, signal: AbortSignal) => Promise<Result<number, string>>
  github: Pick<GitHubSource, 'getIssue' | 'getPullRequest' | 'listOpenItems'>
  store: JournalStore
  now: () => Date
  signal?: AbortSignal
}

function countResults(results: RecordObservationResult[]): Pick<ReconciliationSummary, 'inserted' | 'duplicates' | 'stale'> {
  return {
    inserted: results.filter(result => result._tag === 'Inserted').length,
    duplicates: results.filter(result => result._tag === 'Duplicate').length,
    stale: results.filter(result => result._tag === 'Stale').length,
  }
}

export async function reconcileRepository(repository: RepositoryMapping, dependencies: ReconciliationDependencies): Promise<Result<ReconciliationSummary, ReconciliationError>> {
  const observedAt = dependencies.now().toISOString()
  // Repository writes are per-repository; mutations are per-deployment. A
  // read-only deployment owns neither, whatever a repository row claims.
  const writesEnabled = dependencies.store.mayWriteRepository(repository.github) && dependencies.mutationsEnabled !== false
  dependencies.store.recordPollAttempt(repository.github, observedAt)
  const result = await dependencies.github.listOpenItems(repository, dependencies.signal)
  if (result._tag === 'Err') {
    if (dependencies.signal?.aborted !== true)
      dependencies.store.recordPollFailure(repository.github, observedAt, result.error.message)
    return err({ repository: repository.github, message: result.error.message })
  }

  const unavailableObservations = result.value.filter(subject => subject.kind === 'unavailable')
  const unavailableRead = unavailableObservations[0]
  if (unavailableRead !== undefined) {
    if (dependencies.signal?.aborted === true)
      return err({ repository: repository.github, message: unavailableRead.error.message })
    dependencies.store.recordPollFailure(repository.github, observedAt, unavailableRead.error.message, unavailableRead.error.status)
  }
  const eligibleItems = result.value.filter(subject => subject.kind !== 'unavailable').filter(subject => isEligibleGitHubSubjectAuthor(
    { login: subject.author },
    subject.kind === 'issue'
      ? { kind: 'issue', routineFiled: subject.routineFiled }
      : { kind: 'pull_request', allowedAuthors: repository.writablePullRequestAuthors },
  ))
  const seenIssues = new Set(eligibleItems.flatMap(subject => subject.kind === 'issue'
    ? [subject.number]
    : []))
  const unlistedIssueNumbers = dependencies.store.listOpenIssueNumbers(repository.github)
    .filter(number => !seenIssues.has(number))
  const dismissedIssueNumbers = new Set(unlistedIssueNumbers
    .filter(number => dependencies.store.isItemDismissed(repository.github, 'issue', number)))
  const missingIssueNumbers = unlistedIssueNumbers.filter(number => !dismissedIssueNumbers.has(number))
  const seenPullRequests = new Set([
    ...eligibleItems.flatMap(subject => subject.kind === 'pull_request'
      ? [subject.number]
      : []),
    ...unavailableObservations.map(subject => subject.number),
  ])
  const retry = dependencies.store.pollPullRequestRetries(repository.github, Date.parse(observedAt))
  for (const subject of eligibleItems) {
    if (subject.kind === 'pull_request')
      retry.clear(subject.number)
  }
  const missingPullRequestNumbers = dependencies.store.listOpenPullRequestNumbers(repository.github)
    .filter(number => !seenPullRequests.has(number) && !retry.pending.has(number))
  const unverifiedClosedPullRequestNumbers = dependencies.store.listUnverifiedClosedPullRequestNumbers(repository.github)
    .filter(number => !seenPullRequests.has(number))
  const completionPullRequestNumbers = writesEnabled
    ? dependencies.store.listUnverifiedCompletionPullRequestNumbers(repository).filter(number => !seenPullRequests.has(number))
    : []
  const finalPullRequestNumbers = [
    ...new Set([
      ...missingPullRequestNumbers,
      ...unverifiedClosedPullRequestNumbers,
      ...completionPullRequestNumbers,
    ]),
  ]
  const [finalIssueReads, finalPullRequestReads] = await Promise.all([
    Promise.all(missingIssueNumbers.map(number => dependencies.github.getIssue(repository, number, dependencies.signal))),
    Promise.all(finalPullRequestNumbers.map(number => dependencies.github.getPullRequest(repository, number, dependencies.signal))),
  ])
  const missingPullRequests = new Set(missingPullRequestNumbers)
  // A successful listing and an exact 404 isolate this failure to one
  // previously open pull request. Never exempt a closure or completion probe.
  const deferred = new Set<number>()
  for (const [index, read] of finalPullRequestReads.entries()) {
    const number = finalPullRequestNumbers[index]
    if (number !== undefined && missingPullRequests.has(number) && read._tag === 'Err'
      && read.error.missingPullRequest && !dependencies.signal?.aborted) {
      retry.defer(number)
      deferred.add(index)
    }
  }
  const failedFinalRead = finalIssueReads.find(read => read._tag === 'Err')
    ?? finalPullRequestReads.find((read, index) => read._tag === 'Err' && !deferred.has(index))
  if (failedFinalRead?._tag === 'Err') {
    if (dependencies.signal?.aborted === true)
      return err({ repository: repository.github, message: failedFinalRead.error.message })
    dependencies.store.recordPollFailure(repository.github, observedAt, failedFinalRead.error.message, failedFinalRead.error.status)
  }
  // An unavailable exact read says nothing about closure. Protect its Item
  // while independent observations and confirmed closures continue.
  const unavailableItems = [
    ...Array.from(retry.pending, number => ({ kind: 'pull_request' as const, number })),
    ...unavailableObservations.map(subject => ({ kind: subject.itemKind, number: subject.number })),
    ...[...dismissedIssueNumbers].map(number => ({ kind: 'issue' as const, number })),
    ...missingIssueNumbers.flatMap((number, index) => finalIssueReads[index]?._tag === 'Err'
      ? [
          { kind: 'issue' as const, number },
        ]
      : []),
    ...finalPullRequestNumbers.flatMap((number, index) => finalPullRequestReads[index]?._tag === 'Err'
      ? [
          { kind: 'pull_request' as const, number },
        ]
      : []),
  ]
  const finalIssues = finalIssueReads.flatMap(read => read._tag === 'Ok'
    ? [read.value]
    : [])
  const finalPullRequests = finalPullRequestReads.flatMap(read => read._tag === 'Ok'
    ? [read.value]
    : [])
  const observedItems = [
    ...eligibleItems,
    ...finalIssues,
    ...finalPullRequests,
  ]
  const eligibleWrites = eligibleItems.map(subject => dependencies.store.recordPollObservation({
    observedAt,
    subject,
  }))
  const finalIssueWrites = finalIssues.map(subject => dependencies.store.recordPollObservation({
    observedAt,
    subject,
  }))
  const finalPullRequestWrites = finalPullRequests.map(subject => dependencies.store.recordPollObservation({
    observedAt,
    subject,
  }))
  const writes = [
    ...eligibleWrites,
    ...finalIssueWrites,
    ...finalPullRequestWrites,
  ]
  const conflict = writes.find(write => write._tag === 'Conflict')
  if (conflict?._tag === 'Conflict') {
    const message = `GitHub state hash collision: ${conflict.existingRevisionId} and ${conflict.receivedRevisionId}.`
    dependencies.store.recordPollFailure(repository.github, observedAt, message)
    return err({ repository: repository.github, message })
  }
  const closureVerificationFailed = finalPullRequests.some((pullRequest, index) => {
    const write = finalPullRequestWrites[index]
    if (pullRequest.state !== 'closed' || write === undefined || write._tag === 'Stale' || write._tag === 'Conflict')
      return false
    return !dependencies.store.recordVerifiedPullRequestClosure({
      repository: repository.github,
      pullRequestNumber: pullRequest.number,
      revisionId: write.revisionId,
      headSha: pullRequest.headSha,
      baseSha: pullRequest.baseSha,
      disposition: pullRequest.mergedAt === null
        ? { _tag: 'Closed' }
        : { _tag: 'Merged' },
      at: observedAt,
    })
  })
  if (closureVerificationFailed) {
    const message = 'The final pull request state could not be saved.'
    dependencies.store.recordPollFailure(repository.github, observedAt, message)
    return err({ repository: repository.github, message })
  }

  if (writesEnabled && dependencies.approvals !== undefined) {
    const approvals = await Promise.all(eligibleItems.map((subject, index) => {
      const write = writes[index]
      if (write === undefined || write._tag === 'Conflict' || write._tag === 'Stale')
        return Promise.resolve(ok(undefined))
      return dependencies.approvals?.reconcile(repository, subject, write.revisionId, dependencies.signal ?? AbortSignal.timeout(30_000)) ?? Promise.resolve(ok(undefined))
    }))
    const failed = approvals.find(approval => approval._tag === 'Err')
    if (failed?._tag === 'Err') {
      if (dependencies.signal?.aborted !== true)
        dependencies.store.recordPollFailure(repository.github, observedAt, failed.error)
      return err({ repository: repository.github, message: failed.error })
    }
  }

  const missingIssues = new Set(missingIssueNumbers)
  const closed = finalIssues.filter((issue, index) => {
    const write = finalIssueWrites[index]
    return missingIssues.has(issue.number)
      && issue.state === 'closed'
      && (write?._tag === 'Inserted' || write?._tag === 'Duplicate')
  }).length + finalPullRequests.filter((pullRequest, index) => {
    const write = finalPullRequestWrites[index]
    return missingPullRequests.has(pullRequest.number)
      && pullRequest.state === 'closed'
      && (write?._tag === 'Inserted' || write?._tag === 'Duplicate')
  }).length + dependencies.store.closeMissingItems(
    repository.github,
    [
      ...observedItems.map(subject => ({ kind: subject.kind, number: subject.number })),
      ...unavailableItems,
    ],
    observedAt,
  )
  if (failedFinalRead?._tag === 'Err')
    return err({ repository: repository.github, message: failedFinalRead.error.message })
  if (unavailableRead !== undefined)
    return err({ repository: repository.github, message: unavailableRead.error.message })
  dependencies.store.recordPollSuccess(repository.github, observedAt)
  if (writesEnabled && dependencies.recoverRunnerIncidents !== undefined) {
    const recovery = await dependencies.recoverRunnerIncidents(repository, dependencies.signal ?? AbortSignal.timeout(30_000))
    if (recovery._tag === 'Err')
      return err({ repository: repository.github, message: recovery.error })
  }
  return ok({
    repository: repository.github,
    subjects: eligibleItems.length,
    closed,
    ...countResults(writes.slice(0, eligibleItems.length)),
  })
}

export function reconcileAllRepositories(repositories: RepositoryMapping[], dependencies: ReconciliationDependencies & {
  runCompletion?: (repository: RepositoryMapping) => Promise<void>
}): Promise<Array<Result<ReconciliationSummary, ReconciliationError>>> {
  return Promise.all(repositories
    .filter(repository => repository.enabled)
    .map(async (repository) => {
      const result = await reconcileRepository(repository, dependencies)
      // Completion already has its own confirmed merge evidence.
      await dependencies.runCompletion?.(repository)
      return result
    }))
}
