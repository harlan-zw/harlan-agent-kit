import type { GitHubAgentSource } from './github-agent-source.ts'
import type { Result } from './result.ts'
import type { JournalStore } from './store.ts'
import type { GitHubItem, GitHubPullRequestItem, RepositoryMapping } from './types.ts'
import { APPROVAL_LABELS } from './approval-labels.ts'
import { requiresConflictOnlyApproval } from './repository-policy.ts'
import { err, ok } from './result.ts'

export interface ApprovalController {
  reconcile: (repository: RepositoryMapping, subject: GitHubItem, revisionId: string, signal: AbortSignal) => Promise<Result<void, string>>
}

export interface ApprovalControllerOptions {
  github: Pick<GitHubAgentSource, 'consumeApprovalLabel' | 'ensureApprovalLabel'>
  now: () => Date
  store: Pick<JournalStore, 'approveIssue' | 'approvePullRequest' | 'hasPullRequestApproval' | 'isIssueApprovalPending'>
}

/**
 * Reconciles the surviving label-based Approval paths:
 * - outside issue approval (ensuring and consuming the shared approval label)
 * - head-bound fork conflict resolution approval (without starting local Review)
 */
export function createApprovalController(options: ApprovalControllerOptions): ApprovalController {
  return {
    async reconcile(repository, subject, revisionId, signal) {
      const trustedAuthor = repository.writablePullRequestAuthors.some(author => author.toLowerCase() === subject.author.toLowerCase())
      if (subject.kind === 'issue') {
        if (!repository.enabled || !repository.issueWork || trustedAuthor || !options.store.isIssueApprovalPending(repository.github, subject.number, revisionId))
          return ok(undefined)
        const label = APPROVAL_LABELS.review
        if (!subject.approvalLabels.includes('review'))
          return options.github.ensureApprovalLabel(repository, label, signal)
        const consumed = await options.github.consumeApprovalLabel(repository, 'issue', subject.number, label, signal)
        if (consumed._tag === 'Err')
          return consumed
        const approved = options.store.approveIssue({
          repository: repository.github,
          issueNumber: subject.number,
          revisionId,
          at: options.now().toISOString(),
        })
        if (approved._tag === 'Approved' || approved._tag === 'Duplicate' || approved.reason._tag === 'ApprovalNotRequired')
          return ok(undefined)
        return err(`Issue label Approval failed: ${approved.reason._tag}.`)
      }

      const pullRequest: GitHubPullRequestItem = subject
      const conflictApproval = requiresConflictOnlyApproval(repository, pullRequest)
      if (!repository.enabled || !conflictApproval)
        return ok(undefined)
      // The conflict Task already names the Approval label in its stop reason.
      if (!pullRequest.approvalLabels.includes('review'))
        return ok(undefined)
      if (options.store.hasPullRequestApproval(repository.github, pullRequest.number, revisionId, 'review'))
        return ok(undefined)

      const approved = options.store.approvePullRequest({
        repository: repository.github,
        pullRequestNumber: pullRequest.number,
        revisionId,
        kind: 'review',
        source: 'label',
        at: options.now().toISOString(),
      })
      if (approved._tag === 'Approved' || approved._tag === 'Duplicate' || approved.reason._tag === 'ApprovalNotRequired'
        || approved.reason._tag === 'RevisionMismatch') {
        return ok(undefined)
      }
      return err(`Conflict label Approval failed: ${approved.reason._tag}.`)
    },
  }
}
