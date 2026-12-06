import type { DirectionAssessment, DirectionMode } from 'pulld'
import type { AgentProviderName, AgentTokenUsage } from './agent-provider.ts'
import type { AutoMergePolicy } from './auto-merge.ts'
import type { PullRequestPurpose } from './baseline-repair-state.ts'
import type { DesktopBroker } from './desktop-broker.ts'
import type { FindingScope } from './finding-scope.ts'
import type { GitHubRateLimitHold } from './github-rate-limit.ts'
import type { AgentSlotLimits, HostCapacity } from './host-capacity.ts'
import type { ReservationObservation } from './merge-reservation-observation.ts'
import type { MergeRisk, MergeRiskPolicy } from './merge-risk.ts'
import type { PackageReleaseConfig, PackageReleaseDefaults } from './package-release.ts'
import type { PaybackPricing } from './payback.ts'
import type { PulldBridgeStatus } from './pulld-bridge-status.ts'
import type { ReviewPlanSummary } from './pulld-review-bridge.ts'
import type { RepairRecoveryCandidate } from './repair-recovery.ts'
import type { PriorAutomatedReview } from './review-comment.ts'
import type { CustomPresetConfig, ReviewPolicy } from './risk-profile.ts'
import type { RoutineName } from './routines/index.ts'
import type { CompletionTask } from './take-ownership-store.ts'
import type { TrustedContributor } from './trusted-contributors.ts'

export type RepositoryOwnership = 'owned' | 'maintained' | 'external'
export type AgentSessionsCodexMode = 'restricted' | 'full_access'

export type CompletionSmokeAssertion
  = | { _tag: 'Revision', header: string }
    | { _tag: 'BodyText', text: string }

export interface CompletionSmokeCheck {
  path: string
  assertions: [CompletionSmokeAssertion, ...CompletionSmokeAssertion[]]
}

export type TakeOwnershipConfig
  = | { _tag: 'Disabled' }
    | {
      _tag: 'Enabled'
      productionUrl: string
      requiredWorkflows: string[]
      smokePaths: string[]
      smokeChecks?: CompletionSmokeCheck[]
    }

export type RepositoryAuthentication = 'app' | 'user'

/**
 * Which pull requests Auto merge may take in one repository.
 *
 * `Labelled` is the default: only a pull request carrying the
 * `harlan-agent-auto-merge` label, at or above the repository's own minimum
 * confidence, or the service-wide one when the repository names none. `Every` takes every trusted-author pull request at or above the
 * repository's own minimum confidence. It suits a repository where a wrong
 * merge costs little, such as a demo site, and never a repository Harlan would
 * want to read first.
 */
export type RepositoryAutoMergeScope
  = | { _tag: 'Labelled', minimumConfidence: number | null }
    | { _tag: 'Every', minimumConfidence: number }
    /**
     * Auto merge covers a pull request the Merge risk calls Contained.
     *
     * The label still works alongside it. `labelOverridesRisk` decides whether
     * a Sensitive verdict beats a label a person left on a pull request that
     * has since grown.
     */
    | { _tag: 'Contained', minimumConfidence: number, policy: MergeRiskPolicy, labelOverridesRisk: boolean }

export interface GitHubAccount {
  login: string
  tokenPath: string
  name: string
  url: string
  instructions: string
}

export interface RepositoryMapping {
  /** A dedicated controller account. Its credential never falls back to the App or owner. */
  githubAccount?: GitHubAccount
  /** Explicit authority for stable patch and minor package releases. */
  /** Explicit undefined disables inherited release defaults. */
  release?: PackageReleaseConfig | undefined
  github: string
  checkout: string
  enabled: boolean
  /** Higher values claim available agent capacity first. Defaults to zero. */
  priority?: number
  /** A dedicated repository poll interval. Omit to use the service interval. */
  pollIntervalSeconds?: number
  /** Overrides global Reasoning effort for this repository. An explicit pinned effort still wins. */
  reasoningEffort?: RoleReasoningEfforts
  /**
   * `app` uses the GitHub App installation. `user` uses Harlan's own token, for
   * a repository he maintains in an organization that cannot install the App.
   */
  authentication: RepositoryAuthentication
  ownership: RepositoryOwnership
  defaultBranch: string
  writablePullRequestAuthors: string[]
  writablePullRequestHeadPrefixes: string[]
  issueWork: boolean
  /** New issue work stops when this repository reaches the limit. */
  maxOpenPullRequests: number | null
  pullRequestReview: boolean
  conflictResolution: boolean
  takeOwnership: TakeOwnershipConfig
  /** Which pull requests Auto merge may take here. Labelled unless the configuration widens it. */
  autoMerge: RepositoryAutoMergeScope
  /** Resolved review preset and risk policy for this repository. Defaults to `balanced`. */
  reviewPolicy: ReviewPolicy
}

export interface ExternalRepositoryWatch {
  github: string
  issues: 'all' | number[]
}

export type WebhookConfig
  = | { _tag: 'Disabled' }
    | { _tag: 'Enabled', host: string, port: number, secretPath: string }

/** The Jev classification service, reached through the Cloudflare AI endpoint. */
export type ClassificationConfig
  = | { _tag: 'Disabled' }
    | {
      _tag: 'Enabled'
      accountId: string
      tokenPath: string
      gatewayId?: string
      model: string
      /** The confidence an Issue triage route needs before it bypasses the Agent turn. Null never bypasses. */
      issueTriageBand: number | null
      issueDiscussion: IssueDiscussionRoute
    }

/**
 * The Discussion route trial, independent of the Issue triage band.
 *
 * `Shadow` asks the classification for every issue state and records what it
 * answered, while Agent triage still runs. `Live` also skips Agent triage for
 * a discussion at or above the band that needs no code read.
 */
export type IssueDiscussionRoute
  = | { _tag: 'Off' }
    | { _tag: 'Shadow', band: number }
    | { _tag: 'Live', band: number }

/**
 * What may start work on this machine.
 *
 * `github` covers everything a GitHub observation starts: review, repair,
 * conflicts, issue triage, and issue work. `routine` covers everything a clock
 * starts.
 *
 * Two machines running disjoint triggers need no lock and no protocol, because
 * no Task is ever visible to both. That is what lets an always-on machine run
 * the scheduled work while the desktop keeps the interactive work.
 */
export type ServiceTrigger = 'github' | 'routine'

export interface AgentConfig {
  agent: {
    provider: AgentProviderName
    /**
     * The share of each Agent provider's published window unattended work never
     * spends, per provider.
     *
     * Overnight Routines and unattended reviews can drain a subscription week
     * before the workday starts. This keeps the last share for Harlan's own
     * terminal, which the service cannot see and must not compete with.
     */
    reservePercent: Record<AgentProviderName, number>
    /** Agent providers automatic selection walks, in preference order. */
    order: readonly AgentProviderName[]
    /**
     * How many Agents may hold a Task at once, or null to keep the provider's
     * own default.
     *
     * One pool serves every Task kind, so this number is the whole service's
     * throughput. Four left eleven Reviews and eighteen Issue work Tasks
     * waiting on a 24 core host at 6GB of an 18GB cap. Raise it against memory,
     * not against core count: each Agent runs a whole coding session.
     */
    maximumActiveAgents: number | null
    /**
     * Memory one Agent is assumed to need, in whole GiB.
     *
     * The service divides its memory by this number and never starts more
     * Agents than the result. Lower it to grant more slots on the same host.
     */
    memoryPerAgentGiB: number
    /** Memory the service leaves to the host, in whole GiB, before it counts slots. */
    hostReserveGiB: number
    /**
     * Reasoning effort overrides per Agent provider and role.
     *
     * A listed role replaces that provider's own per-role default. An absent
     * provider or role keeps the default. A pinned Agent selection with an
     * explicit Reasoning effort still wins over this.
     */
    reasoningEffort: RoleReasoningEfforts
  }
  github: {
    appId: number
    privateKeyPath: string
    allowedOwners: string[]
  }
  server: {
    host: string
    port: number
    allowedOrigin: string
    /** One explicitly configured public browser authority behind the trusted ingress. */
    browserOrigins?: readonly string[]
    publicTerminalSessions?: boolean
    /** Enable only after the public ingress denies desktop session routes. */
    agentSessions?: boolean
    /** Codex CLI permissions for Agent sessions. Full access remains inside the host's terminal sandbox. */
    agentSessionsCodexMode: AgentSessionsCodexMode
    /** HTTPS or loopback HTTP origins allowed to frame the dashboard. Empty keeps framing denied. */
    frameAncestors: readonly string[]
  }
  /** Which triggers this machine answers. Defaults to every trigger. */
  triggers: readonly ServiceTrigger[]
  /**
   * The GitHub webhook listener.
   *
   * It runs on its own port carrying one route, so exposing it through a tunnel
   * cannot reach the control API on the dashboard port.
   */
  webhook: WebhookConfig
  /** The Jev classification service, reached through Cloudflare. Off unless the configuration turns it on. */
  classification: ClassificationConfig
  /** One owned public repository may opt in to private contributor analysis. */
  contributorAnalysisRepository?: string
  storage: {
    path: string
  }
  trustedCheckoutRoots: string[]
  mutationsEnabled: boolean
  autoMerge: AutoMergePolicy
  /** Dated model rates and Harlan's hourly value, for Payback. */
  payback: PaybackPricing
  /** New issue work stops when open pull requests reach this limit. */
  maxOpenPullRequests: number
  /** Whether Ready Routine-filed issues are planned as Batches before Issue work starts. */
  issueBatches: boolean
  /**
   * Records each prose-only pull request head that Review still runs on, so a
   * trial can count what the path rule alone would skip. Review is unchanged.
   */
  pathRuleShadow: boolean
  /** When the service installs an available update by itself. Absent waits for a person. */
  serviceUpdate?: ServiceUpdateSchedule
  pollIntervalSeconds: number
  issueCutoff: string
  externalRepositories: ExternalRepositoryWatch[]
  releaseDefaults?: PackageReleaseDefaults
  /** Optional named custom presets declared at the top level of config.yml. */
  presets?: Record<string, CustomPresetConfig>
  /** Optional service-wide ReviewPolicy inherited by repositories without their own preset or triangle. */
  reviewPolicy?: ReviewPolicy
  repositories: RepositoryMapping[]
}

export interface ValidatedRepositoryMapping extends RepositoryMapping {
  checkout: string
}

export interface ValidatedAgentConfig extends Omit<AgentConfig, 'repositories' | 'trustedCheckoutRoots'> {
  trustedCheckoutRoots: string[]
  repositories: ValidatedRepositoryMapping[]
}

export type ItemKind = 'issue' | 'pull_request'

interface GitHubItemBase {
  repository: string
  number: number
  state: 'open' | 'closed'
  title: string
  author: string
  url: string
  createdAt: string
  updatedAt: string
}

export interface GitHubIssueItem extends GitHubItemBase {
  kind: 'issue'
  /** Older Observations have no recorded closure reason. */
  closureReason?: string | null
  closureDetail?: string | null
  approvalLabels: PullRequestApprovalKind[]
  /** Title, body, non-controller comments, and human labels at observation time. */
  contentDigest: string
  /**
   * True when this service filed the issue: a Routine's Candidate proposal,
   * or an unchanged follow-up verified against its publication receipt.
   *
   * An allowlist that lists only human authors would otherwise drop the issue
   * again before triage ever read it, because the agent filed it. The name
   * predates follow-up issues and is kept, because stored Revisions carry it.
   */
  routineFiled: boolean
  /** True when this is a Routine run log, including one filed by another controller. */
  routineTracking: boolean
}

export interface GitHubPullRequestItem extends GitHubItemBase {
  /** Controller-read intent. Older stored observations can omit the description. */
  body?: string
  kind: 'pull_request'
  approvalLabels: PullRequestApprovalKind[]
  /** True when the Auto merge label lets the controller merge this pull request. */
  autoMerge: boolean
  mergedAt: string | null
  /** Available after merge. Older journal entries may omit it. */
  mergeCommitSha?: string | null
  draft: boolean
  baseSha: string
  /**
   * The branch this pull request merges into.
   *
   * A pull request based on another pull request's head is a stack. Baseline
   * repair only ever applies to the default branch, so it needs to tell the
   * two apart. Absent on Revisions observed before the controller recorded it.
   */
  baseRef?: string
  headSha: string
  headRepository: string
  headRef: string
  maintainerCanModify?: boolean
  mergeState: 'clean' | 'conflicting' | 'unknown'
  /** Why this pull request exists, derived from marked GitHub state. */
  purpose: PullRequestPurpose
  /**
   * True when the controller opened this pull request.
   *
   * The open pull request throttle asks how much automated work is already
   * waiting on Harlan. Only a pull request the controller opened answers that,
   * so the author is compared to the repository actor once here, at the
   * observation boundary, where the actor is known. Absent on Revisions
   * observed before the controller recorded it.
   */
  controllerOwned?: boolean
  priorAutomatedReview: PriorAutomatedReview
}

export type GitHubItem = GitHubIssueItem | GitHubPullRequestItem

export type PullRequestStatus
  = | { _tag: 'Unknown' }
    | { _tag: 'Open' }
    | { _tag: 'Closed' }
    | { _tag: 'Merged', mergedAt: string }

export type PullRequestApprovalKind = 'review'

export type PullRequestApprovalState
  = | { _tag: 'NotRequired' }
    | { _tag: 'ReviewRequired' }
    | { _tag: 'ReviewApproved', approvedAt: string }

export type PullRequestApprovalRejection
  = | { _tag: 'ItemNotFound' }
    | { _tag: 'RevisionMismatch' }
    | { _tag: 'ApprovalNotRequired' }

export type PullRequestApprovalResult
  = | { _tag: 'Approved', approval: PullRequestApprovalState }
    | { _tag: 'Duplicate', approval: PullRequestApprovalState }
    | { _tag: 'Rejected', reason: PullRequestApprovalRejection }

/** The work one issue Approval unlocks. Triage runs first; work follows on its own when triage says ready. */
export type IssueApprovalWork = 'issue_triage' | 'issue_work'

export type IssueApprovalResult
  = | { _tag: 'Approved', work: IssueApprovalWork, taskId: string }
    | { _tag: 'Duplicate', work: IssueApprovalWork, taskId: string }
    | { _tag: 'Rejected', reason: { _tag: 'ItemNotFound' | 'RevisionMismatch' | 'ApprovalNotRequired' | 'NotAuthorized' | 'NothingToStart' } }

export type IssueTriageRerunResult
  = | { _tag: 'Queued' | 'AlreadyQueued', taskId: string }
    | { _tag: 'Rejected', reason: { _tag: 'ItemNotFound' | 'RevisionMismatch' | 'Dismissed' | 'NotAuthorized' | 'ApprovalRequired' | 'WorkActive' } }

export type ReviewRerunSource = 'dashboard' | 'github_comment' | 'github_check_run' | 'repair_dispute'

export type ReviewRerunRejection
  = | { _tag: 'ItemNotFound' }
    | { _tag: 'RevisionMismatch' }
    | { _tag: 'AuthorNotAllowed' }
    | { _tag: 'ReviewNotReady' }
    | { _tag: 'ReviewStopped' }
    | { _tag: 'DisputeCapReached' }

export type ReviewRerunResult
  = | { _tag: 'Queued', taskId: string }
    | { _tag: 'AlreadyQueued', taskId: string }
    | { _tag: 'Duplicate', taskId: string }
    | { _tag: 'Rejected', reason: ReviewRerunRejection }

interface ItemSummaryBase {
  revisionId: string
  observedAt: string
  /** True while a Dismissal keeps every planner off this Item. */
  dismissed: boolean
}

/** Outcome of dismissing or restoring one Item. */
export type ItemDismissalResult
  = | { _tag: 'Dismissed' }
    | { _tag: 'Restored' }
    | { _tag: 'Duplicate' }
    | { _tag: 'Rejected', reason: { _tag: 'ItemNotFound' } }

type PullRequestItemSummary = GitHubPullRequestItem & ItemSummaryBase & {
  approval: PullRequestApprovalState
  /** The Pull request triage decision for this exact Revision, when one is recorded. */
  triage?: { outcome: 'ReviewRequired' | 'ReviewSkipped' | 'ReviewRequiredAfterFailure', reason: string }
}

export type ItemSummary
  = | GitHubIssueItem & ItemSummaryBase
    | PullRequestItemSummary

export interface ReviewEvidence {
  label: string
  sha256: string
}

export type ReviewGateState
  = | { _tag: 'Passed', evidence: ReviewEvidence[] }
    | { _tag: 'Pending', reason: string, evidence: ReviewEvidence[] }
    | { _tag: 'Failed', reason: string, evidence: ReviewEvidence[] }

export interface ReviewGates {
  merge: ReviewGateState
  review: ReviewGateState
  ci: ReviewGateState
}

export type ReviewFinding
  = | { _tag: 'Fixed', summary: string }
    | {
      _tag: 'Logged'
      impact: number
      summary: string
      /** Older stored Review runs may have no proposed action. */
      nextAction?: string
      details: {
        fingerprint: string
        identity: string
        location: { path: string, line: number | null }
        proof: string
        /**
         * Whether this pull request added the finding's line, computed by the
         * controller from the reviewed diff. Absent means unknown, which
         * covers every run recorded before it existed.
         */
        scope?: FindingScope
      }
    }
    | {
      _tag: 'Open'
      /** Absent on Review runs recorded before impact scoring. */
      impact?: number
      summary: string
      nextAction: string
      /** Current Reviews choose Repair or recommend a person Dismiss the Item. */
      resolution?: 'Repair' | 'Dismissal'
      /**
       * Exact repair input added by current Review Agents.
       *
       * Optional because the journal can contain Review runs written before
       * structured repair handoff existed.
       */
      details?: {
        fingerprint: string
        /** Raw identity behind the fingerprint, so a later Review reuses it instead of coining new wording. */
        identity?: string
        location: { path: string, line: number | null }
        proof: string
        regressionTest: string | null
      }
    }

export type ReviewOutcome
  = | { _tag: 'Ready', confidence?: number | undefined }
    | { _tag: 'Pending', confidence?: number | undefined }
    | { _tag: 'Blocked', confidence?: number | undefined }

/** How a Review outcome is spelled where a person reads it, in the canonical comment heading and on the pull request label. */
export type ReviewOutcomeName = Uppercase<ReviewOutcome['_tag']>

export type ReviewPublicationResult
  = | { _tag: 'Published', githubCommentId: number, url: string }
    | { _tag: 'Failed', reason: string }

export interface ReviewPublication {
  id: string
  reviewRunId: string
  body: string
  bodySha256: string
  at: string
  result: ReviewPublicationResult
}

/** One explicit human judgment about one Review run. */
export type AgentFeedback
  = | { _tag: 'Useful', reason: string | null, updatedAt: string }
    | { _tag: 'Noisy', reason: string, updatedAt: string }
    | { _tag: 'Wrong', reason: string, updatedAt: string }
    | { _tag: 'WrongDirection', reason: string, updatedAt: string }

export type AgentFeedbackInput
  = | { _tag: 'Useful', reason: string | null }
    | { _tag: 'Noisy', reason: string }
    | { _tag: 'Wrong', reason: string }
    | { _tag: 'WrongDirection', reason: string }

/** One Agent feedback signal with the Review evidence needed to improve a skill. */
export interface AgentFeedbackSignal {
  reviewRunId: string
  repository: string
  pullRequestNumber: number
  headSha: string
  completedAt: string
  durationMs: number
  reviewRunsForHead: number
  usage: AgentTokenUsage
  outcome: ReviewOutcome
  findings: ReviewFinding[]
  feedback: AgentFeedback
}

export type RecordAgentFeedbackResult
  = | { _tag: 'Recorded', feedback: AgentFeedback }
    | { _tag: 'Rejected', reason: { _tag: 'ReviewRunNotFound' } }

export type ReviewGatePublication
  = | { _tag: 'Unpublished' }
    | { _tag: 'Published', publicationId: string }

export interface ReviewRun {
  gatePublication: ReviewGatePublication
  /** The target branch whose diff this Review covered. */
  baseRef: string | null
  id: string
  repository: string
  pullRequestNumber: number
  revisionId: string
  headSha: string
  provider: AgentProviderName | 'claude'
  sessionId: string
  model: string
  agentVersion: string
  skillDigest: string
  startedAt: string
  completedAt: string
  usage: AgentTokenUsage
  gates: ReviewGates
  outcome: ReviewOutcome
  findings: ReviewFinding[]
  feedback: AgentFeedback | null
  publications: ReviewPublication[]
  /**
   * What this Review concluded about merging without a person.
   *
   * It sits on the Review run rather than on the Review outcome, because an
   * outcome is derived from the Review gates without judgement and Merge risk
   * is not a gate. Absent or null covers every run recorded before this
   * existed, and every repository that never asked for it. A reader must treat
   * both as no verdict, never as a Contained one.
   */
  mergeRisk?: MergeRiskRecord | null
  /**
   * The Reasoning effort this Review answered at.
   *
   * Absent or null covers every run recorded before the Reasoning effort band
   * existed, and every provider that names no effort.
   */
  reasoningEffort?: CodexReasoningEffort | null
  /**
   * What this Review exercised, in one clause the Agent wrote.
   *
   * Only the Review knows it, so the canonical comment reads
   * `Checked: … Not checked: …`. Absent or null covers every run recorded
   * before the field existed, and the comment falls back to a plain line.
   */
  checked?: string | null
  /** The largest part this Review did not exercise. Null when it skipped nothing. */
  notChecked?: string | null
  /** Practical direction verdict from Pulld Stage 1, separate from bug findings and Merge risk. */
  direction?: DirectionAssessment | null
  /** Whether Direction ran in shadow or live mode for this run. */
  directionMode?: DirectionMode | null
  /** Stage 0 pull request gate summary recorded by Pulld. */
  plan?: ReviewPlanSummary | null
}

/**
 * The two independent answers and what they combined to.
 *
 * All three are kept, because a wrong verdict has to be attributable. A drifting
 * Agent claim and a mis-set repository policy need different fixes.
 */
export interface MergeRiskRecord {
  floor: MergeRisk
  claim: MergeRisk
  combined: MergeRisk
}

/** One explicit answer for every successfully completed Review Task. */
/**
 * What this service already holds for one head commit, from a worker's view.
 *
 * `Current` was recorded under the repository's current policy and may be
 * resumed. `Stale` covers an old policy or target branch: the planner queued a fresh Review to
 * replace it, so neither it nor its comment on GitHub may stand in. `None`
 * means this service never reviewed the head, so a complete comment from
 * another actor may.
 */
export type StoredReviewForHead
  = | { _tag: 'Current', run: ReviewRun }
    | { _tag: 'Stale' }
    | { _tag: 'None' }

export type ReviewResolution
  = | { _tag: 'Reviewed', reviewRunId: string }
    | { _tag: 'ReviewSkipped', reason: string }
    | { _tag: 'WaitingForBaselineRepair', taskId: string }
    | { _tag: 'ExistingReview', url: string }
    | { _tag: 'UnknownNeedsReconciliation', reason: string }

export type ReviewDesiredOutcome = 'READY' | 'PENDING' | 'BLOCKED' | 'WAITING' | 'EXISTING' | 'SKIPPED'

export interface RecordReviewRunInput extends Omit<ReviewRun, 'baseRef' | 'feedback' | 'gatePublication' | 'mergeRisk' | 'outcome' | 'publications' | 'usage'> {
  /** Absent for a repository that never asked for Merge risk. */
  mergeRisk?: MergeRiskRecord | null
  confidence?: number
  /** Trusted repository policy used by this Review. */
  policyDigest?: string
  /** Omitted callers are stored explicitly as unavailable. */
  usage?: AgentTokenUsage
}

export interface RecordReviewPublicationInput {
  id: string
  reviewRunId: string
  body: string
  at: string
  result: ReviewPublicationResult
}

export type RecordReviewRunRejection
  = | { _tag: 'InvalidConfidence' }
    | { _tag: 'InvalidEvidenceDigest', label: string }
    | { _tag: 'OpenFindingRequiresBlocked' }
    | { _tag: 'ReviewApprovalRequired' }
    | { _tag: 'RevisionMismatch' }

export type RecordReviewRunResult
  = | { _tag: 'Inserted', reviewRunId: string }
    | { _tag: 'Duplicate', reviewRunId: string }
    | { _tag: 'Conflict', reviewRunId: string }
    | { _tag: 'Rejected', reason: RecordReviewRunRejection }

/** One published controller-gate refresh for an existing Agent report. */
export interface SupersedeReviewRunInput extends RecordReviewRunInput {
  /** The Review run whose moving controller gates were refreshed. */
  supersedesReviewRunId: string
  /** The matching GitHub comment write, stored in the same transaction. */
  publication: Omit<RecordReviewPublicationInput, 'reviewRunId' | 'result'> & {
    result: Extract<ReviewPublicationResult, { _tag: 'Published' }>
  }
}

export type SupersedeReviewRunRejection
  = | { _tag: 'InvalidConfidence' }
    | { _tag: 'InvalidEvidenceDigest', label: string }
    | { _tag: 'OpenFindingRequiresBlocked' }
    | { _tag: 'ReviewApprovalRequired' }
    | { _tag: 'RevisionMismatch' }
    | { _tag: 'RunNotFound' }
    | { _tag: 'AlreadySuperseded' }

export type SupersedeReviewRunResult
  = | { _tag: 'Inserted', reviewRunId: string }
    | { _tag: 'Duplicate', reviewRunId: string }
    | { _tag: 'Conflict', reviewRunId: string }
    | { _tag: 'Rejected', reason: SupersedeReviewRunRejection }

export type RecordReviewPublicationResult
  = | { _tag: 'Inserted', publicationId: string }
    | { _tag: 'Duplicate', publicationId: string }
    | { _tag: 'Conflict', publicationId: string }
    | { _tag: 'Rejected', reason: { _tag: 'AttemptNotFound' } }

export type TaskState
  = | { _tag: 'Queued' }
    | { _tag: 'ActionRequired', reason: string }
    | { _tag: 'Running', workerId: string, fence: number, leaseExpiresAt: string }
    | { _tag: 'Publishing', commandId: string }
    | { _tag: 'Completed', evidence: string }
    | { _tag: 'Failed', reason: string }
    | { _tag: 'Superseded', reason: string }

export interface ConflictResolutionTask {
  id: string
  kind: 'resolve_conflict'
  repository: string
  pullRequestNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedConflictResolutionTask extends ConflictResolutionTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  pullRequest: GitHubPullRequestItem
}

export interface ReviewFixTask {
  id: string
  kind: 'review_fix'
  repository: string
  pullRequestNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedReviewFixTask extends ReviewFixTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  pullRequest: GitHubPullRequestItem
  rounds: { number: number, limit: number, prior: RepairRound[] }
  pickup?: { _tag: 'LoggedFinding', finding: Extract<ReviewFinding, { _tag: 'Logged' }>, target?: 'head' }
  request?: { _tag: 'OwnerComment', instruction: string, requestedBy: string, requestId: string }
}

/**
 * What a review may do with the repair it already made.
 *
 * The claim used to answer with a Task or `null`, and `null` meant both "a
 * lease holder moved first" and "policy refuses this repair". The first is
 * worth another agent turn. The second never is, so the tag, and not the
 * wording of a reason, decides whether the review runs again.
 */
export type ReviewFixQueueResult
  = | { _tag: 'Queued', taskId: string, rounds: { number: number, limit: number } }
    | { _tag: 'ActionRequired', reason: string }

/**
 * One earlier controller Repair in the chain that produced the current head.
 *
 * Round 1 is the first Repair after a contributor commit. A later round reads
 * every earlier one, so it never repeats an approach Review already rejected.
 */
export interface RepairRound {
  number: number
  revisionId: string
  commitSha: string
  /** What that round's Repair Agent reported, or null when the report was never stored. */
  summary: string | null
  checks: string[]
  /** Summaries of the findings that round set out to fix. */
  findings: string[]
}

export interface BaselineRepairTask {
  id: string
  kind: 'baseline_repair'
  repository: string
  pullRequestNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedBaselineRepairTask extends BaselineRepairTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  pullRequest: GitHubPullRequestItem
}

export interface AdversarialReviewTask {
  id: string
  kind: 'adversarial_review'
  repository: string
  pullRequestNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedAdversarialReviewTask extends AdversarialReviewTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  pullRequest: GitHubPullRequestItem
  rerun: { _tag: 'NotRequested' } | { _tag: 'Requested' }
}

export interface IssueTriageTask {
  id: string
  kind: 'issue_triage'
  repository: string
  issueNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedIssueTriageTask extends IssueTriageTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  issue: GitHubIssueItem
}

export interface IssueWorkTask {
  id: string
  kind: 'issue_work'
  repository: string
  issueNumber: number
  revisionId: string
  state: TaskState
  updatedAt: string
  recoveryAttempts?: number
}

export interface ClaimedIssueWorkTask extends IssueWorkTask {
  state: Extract<TaskState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
  issue: GitHubIssueItem
}

export type AgentTask = ConflictResolutionTask | ReviewFixTask | BaselineRepairTask | AdversarialReviewTask | IssueTriageTask | IssueWorkTask
export type ClaimedAgentTask = ClaimedConflictResolutionTask | ClaimedReviewFixTask | ClaimedBaselineRepairTask | ClaimedAdversarialReviewTask | ClaimedIssueTriageTask | ClaimedIssueWorkTask
/** A Task as shown by the dashboard, including its last durable phase. */
export type DashboardTask = AgentTask & { progress: AgentProgress }
export type AgentRole = 'conflict_resolution' | 'review_fix' | 'baseline_repair' | 'adversarial_review' | 'issue_triage' | 'issue_work' | 'batch_plan' | 'routine_scan' | 'routine_fix'

/**
 * Every Routine the service knows how to run.
 *
 * A repository spec selects from this list and never extends it, so a pull
 * request can change a schedule and can never name new work.
 */
export type { RoutineName } from './routines/index.ts'

/**
 * What a Routine run does with what it finds.
 *
 * `report` writes to the tracking issue and opens nothing. `propose` opens one
 * pull request per Candidate. Sentry `propose` runs may also resolve verified
 * deployed fixes. An unproven Routine earns `propose` through Candidate precision.
 */
export type RoutineMode = 'report' | 'propose'

/**
 * When a scheduled run spends an Agent turn. Absent means every due instant.
 *
 * `changed` runs only when the default branch head SHA moved, or a required
 * deploy workflow ran, since the last Completed run.
 */
export type RoutineWhen = 'changed'

/** One Routine entry exactly as a repository spec declares it. */
export interface RoutineSpecEntry {
  name: RoutineName
  /** Every cron expression this Routine answers, in its own time zone. */
  crons: readonly string[]
  timeZone: string
  mode: RoutineMode
  enabled: boolean
  when?: RoutineWhen
}

/** One repository's whole Routine spec, parsed at the boundary. */
export interface RoutineSpec {
  routines: readonly RoutineSpecEntry[]
}

/**
 * One Routine bound to one Repository mapping.
 *
 * A Routine is not an Item. It answers a clock, so it has no issue, no pull
 * request, and no Revision to hang from.
 */
/** One request for the controller to file the issue a Candidate proposes. */
export interface CandidateIssueCommand {
  id: string
  candidateId: string
  repository: string
  routineName: RoutineName
  title: string
  body: string
}

/** Trusted Routine provenance for one issue the controller filed. */
export interface RoutineIssueSource {
  routineName: RoutineName
  target: string
  fingerprint: string
  claim: string
}

/**
 * One planned group of Ready issues in one repository.
 *
 * A Batch reserves its Issue work Tasks the moment it is opened, so the plain
 * Issue work scheduler leaves them alone. One Batch planning turn then decides
 * which issues share one pull request and which pull requests stack on which.
 * Every unit publishes the moment its Agent finishes. Nothing waits for the
 * whole Batch.
 */
export type BatchState
  = | { _tag: 'Queued' }
    | { _tag: 'Running', workerId: string, fence: number, leaseExpiresAt: string }
    | { _tag: 'Completed' }
    | { _tag: 'Failed', reason: string }

/** One issue a Batch reserved, with the text the planning turn reads. */
export interface BatchIssue {
  taskId: string
  issueNumber: number
  title: string
  body: string
  triageSummary: string | null
  /** Open issues the Issue triage named as fix-together partners. */
  relatedIssues: readonly number[]
  /** The Routine target file, when a Routine filed the issue. */
  target: string | null
}

/** One pull request the Batch plan produces. */
export interface BatchUnit {
  id: string
  position: number
  /** The Issue work Task whose lease runs this unit and whose head branch names the pull request. */
  primaryTaskId: string
  /** Issue numbers this unit closes, the primary first. */
  issueNumbers: readonly number[]
  /** The unit whose published head branch this unit stacks on, or null for the default branch. */
  dependsOnUnitId: string | null
  rationale: string
  state: BatchUnitState
}

export type BatchUnitState
  = | { _tag: 'Waiting' }
    | { _tag: 'Running' }
    | { _tag: 'Published', pullRequestNumber: number, headRef: string, headSha: string }
    | { _tag: 'ActionRequired', reason: string }
    | { _tag: 'Failed', reason: string }

export interface Batch {
  id: string
  repository: string
  state: BatchState
  issues: readonly BatchIssue[]
  /** Null until the Batch planning turn answered. */
  units: readonly BatchUnit[] | null
  createdAt: string
  updatedAt: string
}

export interface ClaimedBatch extends Batch {
  state: Extract<BatchState, { _tag: 'Running' }>
  repositoryMapping: RepositoryMapping
}

/** What the planning turn decides for one unit, before the store assigns ids. */
export interface PlannedBatchUnit {
  issueNumbers: readonly number[]
  /** Zero-based position of the unit this one stacks on, or null. */
  dependsOn: number | null
  rationale: string
}

/** Where one unit's dependency stands, read by the unit that waits on it. */
export type BatchDependency
  = | { _tag: 'Pending' }
    | { _tag: 'Published', pullRequestNumber: number, headRef: string, headSha: string }
    | { _tag: 'Unavailable', reason: string }

/** One leased Candidate issue command, ready for the controller to file. */
export interface ClaimedCandidateIssueCommand extends CandidateIssueCommand {
  repositoryMapping: RepositoryMapping
  /** The Candidate's identity, used to find an issue a lost write already filed. */
  fingerprint: string
  /** Why the last attempt to file this command failed, or null when it never has. */
  reason: string | null
  fence: number
  workerId: string
}

/** What a Routine run concluded, when its Routine states a verdict. */
export interface RoutineVerdict {
  severity: 'GREEN' | 'AMBER' | 'RED'
  coverage: 'complete' | 'incomplete'
}

/**
 * The fields one run log entry prints, written when the report is staged.
 *
 * The run log used to print the Agent's whole report, up to 15,000 characters
 * a week. The public entry now prints counts and owners. The full report stays
 * in the private archive that the Dashboard shows.
 */
export type RunLogEntry
  = | {
    _tag: 'Scanned'
    /** Every Candidate the Agent returned, including the ones the controller dropped. */
    found: number
    /** Candidates this run recorded first. */
    fresh: number
    /** Candidates an earlier run of the same Routine recorded. */
    known: number
    outsideScope: number
    /** Null when the Routine sets no file limit. */
    oversized: { limit: number, count: number } | null
    /** New and known Candidates, in the order the Agent returned them. */
    fingerprints: string[]
    verdict: RoutineVerdict | null
  }
  /** The controller writes this list from its own Review records. */
  | { _tag: 'ReadyDigest', total: number, list: string }
  | { _tag: 'Failed', reason: string }

/** What the controller did with the issue one Candidate asked for. */
export type CandidateIssueState
  = | { _tag: 'NotRequested' }
    | { _tag: 'Requested' }
    | { _tag: 'Refused' }
    | { _tag: 'Filed', number: number }

/** One Candidate a run reported, read again when its run log entry is written. */
export interface ReportedCandidate {
  /**
   * The title the Agent wrote, or null when it wrote none.
   *
   * Readers elsewhere fall back to the claim. The run log must not: a
   * report-mode claim never reaches GitHub.
   */
  title: string | null
  result: CandidateResult
  issue: CandidateIssueState
}

/** One request to write what a Routine run did to its tracking issue. */
export interface RoutineReportCommand {
  id: string
  routineId: string
  runId: string
  repository: string
  routineName: RoutineName
  /** The private archive of the run. The Dashboard shows it; only the daily check-in publishes it. */
  body: string
  verdict: RoutineVerdict | null
  entry: RunLogEntry
}

/** One leased report, with the tracking issue it belongs to when one exists. */
export interface ClaimedRoutineReportCommand extends Omit<RoutineReportCommand, 'entry'> {
  repositoryMapping: RepositoryMapping
  trackingIssueNumber: number | null
  scheduledFor: string
  /** Null for a report staged before run log entries had fields. Its archive body publishes instead. */
  entry: RunLogEntry | null
  /** The run's own new Candidates. The daily check-in lists them. */
  candidates: Candidate[]
  /** Every Candidate the entry names, new or known, with its issue. */
  reported: ReportedCandidate[]
  fence: number
  workerId: string
}

export interface Routine {
  id: string
  repository: string
  name: RoutineName
  crons: readonly string[]
  timeZone: string
  mode: RoutineMode
  enabled: boolean
  when?: RoutineWhen
  /** The default branch commit the spec was read from. */
  specSha: string
  lastRunAt: string | null
  /** The issue every run of this Routine reports to, once one exists. */
  trackingIssueNumber: number | null
  updatedAt: string
}

/**
 * What one Routine run is doing.
 *
 * `Skipped` is its own state. A run that fell outside the catch-up window is
 * recorded rather than forgotten, so a check-in that did not happen reads
 * differently from one that found nothing.
 */
export type RoutineRunState
  = | { _tag: 'Queued' }
    | { _tag: 'Running', workerId: string, leaseExpiresAt: string }
    | { _tag: 'Completed', evidence: string }
    | { _tag: 'Failed', reason: string }
    | { _tag: 'Skipped', reason: string }
    | { _tag: 'ActionRequired', reason: string }
    | { _tag: 'Superseded', reason: string }

export interface RoutineRun {
  id: string
  routineId: string
  repository: string
  name: RoutineName
  /** The exact cron instant this run answers. One run per instant, ever. */
  scheduledFor: string
  specSha: string
  /** The Publication authority stored when this Run opened. */
  mode: RoutineMode
  /** The choice for this scan alone. Scheduled runs use the Service selection. */
  agentSelection?: PinnedAgentSelection
  state: RoutineRunState
  fence: number
  attempts: number
  progress: AgentProgress
  /** Agent usage for this run. Unavailable means the Agent provider reported none. */
  usage: AgentTokenUsage
  createdAt: string
  updatedAt: string
}

/** One Routine run as sent to the dashboard, with its results and live activity attached. */
export interface DashboardRoutineRun extends RoutineRun {
  candidates: Candidate[]
  activity: AgentActivityItem[]
  /** State of this run's tracking-issue report command, or null when none was staged. */
  reportState: RoutineReportCommandState | null
  report: Pick<RoutineReportCommand, 'body' | 'verdict'> | null
}

/** The lifecycle of one Routine run's tracking-issue report. */
export type RoutineReportCommandState = 'Pending' | 'Running' | 'Published' | 'Failed'

/**
 * What happened to one Candidate.
 *
 * A `Rejected` Candidate keeps its reason so the next scan can be told not to
 * propose it again. A Routine that repeats a rejected change every day costs
 * more trust than a wrong fix.
 */
/** A Candidate whose filed issue is still Proposed, so a Routine knows the work it already owns. */
export interface OpenCandidateIssue {
  fingerprint: string
  issueNumber: number
}

export type CandidateResult
  = | { _tag: 'Proposed', pullRequest: number | null }
    | { _tag: 'Merged', pullRequest: number }
    | { _tag: 'Rejected', reason: string }
    | { _tag: 'Superseded', reason: string }

/**
 * One Routine run a worker has leased.
 *
 * The shape matches every other claimed task, so one worktree helper and one
 * scheduler answer Routines without a second code path.
 */
export interface ClaimedRoutineRun {
  id: string
  routineId: string
  repository: string
  repositoryMapping: RepositoryMapping
  name: RoutineName
  mode: RoutineMode
  agentSelection?: PinnedAgentSelection
  scheduledFor: string
  specSha: string
  attempts: number
  state: {
    _tag: 'Running'
    fence: number
    workerId: string
    leaseExpiresAt: string
  }
}

/** One proposed change a Routine run found, before any edit. */
export interface Candidate {
  id: string
  routineId: string
  runId: string
  /** Stable across runs. Never derived from a line number. */
  fingerprint: string
  /**
   * The issue title, written by the Agent that proposed this Candidate.
   *
   * The claim is a whole sentence, so it reads badly in an issue list. Older
   * rows carry no title and fall back to the claim at read time.
   */
  title: string
  target: string
  claim: string
  verification: string
  estimatedChangedFiles: number
  result: CandidateResult
  createdAt: string
  updatedAt: string
}

interface ReviewStatusCommandBase {
  id: string
  taskId: string
  repository: string
  pullRequestNumber: number
  revisionId: string
  expectedHeadSha: string
  /** The command's recorded base branch. Unknown legacy scope cannot authorize a write. */
  expectedBaseRef: string | null
  body: string
  reviewRunId: string | null
  desiredOutcome: ReviewDesiredOutcome | null
  outcomeUnknown: boolean
  commentId: number | null
}

export type ReviewStatusTaskPhase
  = | { taskKind: 'adversarial_review', phase: 'snapshot' | 'review' | 'terminal' }
    | { taskKind: 'review_fix', phase: 'repair' | 'terminal' }
    | { taskKind: 'existing_review', phase: 'terminal' }

export type ReviewStatusCommand = ReviewStatusCommandBase & ReviewStatusTaskPhase

export type ClaimedReviewStatusCommand = ReviewStatusCommand & {
  workerId: string
  fence: number
  leaseExpiresAt: string
  repositoryMapping: RepositoryMapping
}

/** One append-only workflow event used to measure reliability and latency. */
export type WorkflowEventStream
  = | 'task'
    | 'worker_task'
    | 'publication'
    | 'review_run'
    | 'review_gate'
    | 'review_resolution'
    | 'review_status'
    | 'issue_triage_status'
    | 'routine_run'
    | 'candidate_issue'
    | 'routine_report'
    | 'provider_circuit'
    | 'incident'

export interface WorkflowEvent {
  id: number
  stream: WorkflowEventStream
  event: string
  entityId: string
  repository: string | null
  itemNumber: number | null
  revisionId: string | null
  taskId: string | null
  from: string | null
  to: string
  /** Redacted failure or decision cause. Never a prompt or response body. */
  reason: string | null
  attempt: number
  fence: number
  /** Time spent in `from`, or null for the first event. */
  durationMilliseconds: number | null
  usage: AgentTokenUsage | null
  occurredAt: string
}

/** Workflow events in one window, counted by stream, event, and resulting state. */
export interface WorkflowEventSummary {
  stream: WorkflowEventStream
  event: string
  to: string
  count: number
  /** Events that carry a failure or decision reason. */
  failed: number
  /** Events past their first attempt. */
  retried: number
}

/** Failed or retried workflow events in one window that share a stream, event, state, and reason prefix. */
export interface WorkflowFailureGroup {
  stream: WorkflowEventStream
  event: string
  to: string
  /** First 80 characters of the stored reason. Null for a retry without a reason. */
  reason: string | null
  count: number
  /** Events past their first attempt. */
  retried: number
  newestOccurredAt: string
  /** Up to three of the newest events, newest first. */
  examples: Array<Pick<WorkflowEvent, 'id' | 'entityId' | 'repository' | 'itemNumber' | 'occurredAt'>>
}

export type ProviderFailureClass
  = | 'usage_limit'
    | 'network'
    | 'overloaded'
    | 'stalled'
    | 'process_exit'
    | 'authentication'
    /** The provider rejected the model configuration the Task pinned. */
    | 'provider_config'
    | 'unknown'

export type ProviderCircuitState
  = | { _tag: 'Closed' }
    | { _tag: 'Open', retryAt: string }
    | { _tag: 'HalfOpen', workerId: string, fence: number, leaseExpiresAt: string }

/** Persistent health state for one Agent provider failure scope. */
export interface ProviderCircuit {
  id: string
  provider: AgentProviderName
  credential: string
  model: string
  failureClass: ProviderFailureClass
  failures: number
  state: ProviderCircuitState
  lastDetail: string
  updatedAt: string
}

export type ProviderStartReservation
  = | { _tag: 'Allowed', canary: null | { circuitId: string, workerId: string, fence: number } }
    | { _tag: 'Paused', retryAt: string, reason: string }

export interface IssueTriageCommentCommand {
  id: string
  taskId: string
  repository: string
  issueNumber: number
  revisionId: string
  body: string
  outcomeUnknown: boolean
  commentId: number | null
}

export interface ClaimedIssueTriageCommentCommand extends IssueTriageCommentCommand {
  workerId: string
  fence: number
  leaseExpiresAt: string
  repositoryMapping: RepositoryMapping
}

/**
 * What one minted credential is allowed to do.
 *
 * There is one write level for Item work on purpose. GitHub serves comments and
 * labels for issues and for pull requests through the same Issues API, so a
 * token that covers one kind and not the other fails half of those calls. One
 * level means no caller can pick the wrong one.
 */
export type GitHubRepositoryAccess = 'check_write' | 'read' | 'deployments_read' | 'checks_read' | 'contents_write' | 'item_write' | 'review_thread_write' | 'pull_request_merge' | 'workflows_write'

export interface GitHubRepositoryToken {
  token: string
  expiresAt: string
}

/**
 * Where a new pull request will be based.
 *
 * `Stacked` is GitHub's stack: the base branch is another open pull request's
 * head branch. The service only ever stacks on a branch it opened itself.
 */
export type PullRequestBase
  = | { _tag: 'DefaultBranch', ref: string }
    | { _tag: 'Stacked', ref: string, pullRequestNumber: number, headSha: string }

/** One open pull request this service opened, which a new pull request may stack on. */
export interface OpenAgentPullRequest {
  pullRequestNumber: number
  headRef: string
  headSha: string
  baseRef: string
  taskKind: 'baseline_repair' | 'issue_work'
}

/** One rendered PR Lens view and the caption a reader without images gets. */
export interface PullRequestDiagram {
  svg: string
  alt: string
}

interface PublicationCommandBase {
  id: string
  taskId: string
  repository: string
  commitSha: string
  baseSha: string
  /** The branch this publication merges into. A stack names another pull request's head branch. */
  baseRef: string
  expectedHeadSha: string
  headRef: string
  artifactRef: string
  patchDigest: string
  changedFiles: number
  outcomeUnknown: boolean
}

export type PublicationCommand
  = | PublicationCommandBase & {
    _tag: 'UpdatePullRequest'
    taskKind: 'resolve_conflict' | 'review_fix'
    pullRequestNumber: number
    headRepository?: string
  }
  | PublicationCommandBase & {
    _tag: 'OpenPullRequest'
    taskKind: 'issue_work'
    issueNumber: number
    /** Additional issues covered by this exact publication. Omitted for a single issue. */
    combinedIssueNumbers?: readonly number[]
    pullRequestTitle: string
    pullRequestBody: string
    /** The drawn PR Lens picture the description opens with, or null when the change earned none. */
    diagram: PullRequestDiagram | null
  }
  | PublicationCommandBase & {
    _tag: 'OpenPullRequest'
    taskKind: 'baseline_repair' | 'review_fix'
    pullRequestNumber: number
    pullRequestTitle: string
    pullRequestBody: string
  }

export type PreparedPublication = PublicationCommand extends infer Command
  ? Command extends PublicationCommand ? Omit<Command, 'id' | 'taskId' | 'repository' | 'outcomeUnknown'> : never
  : never

export type MutationWorkerOutcome
  = | {
    _tag: 'Publish'
    publication: PreparedPublication
    usage?: AgentTokenUsage
    /**
     * The Completed evidence a conflict resolution keeps once GitHub accepts its push.
     *
     * It names the checks the pushed merge still fails. Absent, the publisher's own evidence stands.
     */
    evidence?: string
  }
  | { _tag: 'ActionRequired', reason: string, evidence: string, usage?: AgentTokenUsage }
    /**
     * The work this Task existed for is already on GitHub.
     *
     * The evidence names it, so nobody spends an agent turn producing it again.
     */
  | { _tag: 'Completed', evidence: string, usage?: AgentTokenUsage }
    /**
     * The world fixed the problem this Task existed for.
     *
     * Retrying cannot help and nobody needs to act, so the Task completes
     * instead of failing. A failure here used to sit in the dashboard forever.
     */
  | { _tag: 'Superseded', reason: string, usage?: AgentTokenUsage }

export type ClaimedPublicationCommand = PublicationCommand & {
  /** Durable selected finding authority, distinct from general Review Repair approval. */
  selectedFinding?: true
  workerId: string
  fence: number
  leaseExpiresAt: string
  repositoryMapping: RepositoryMapping
}

export interface RepositoryStatus {
  github: string
  enabled: boolean
  /** Whether the controller may write to this repository. */
  writesEnabled: boolean
  ownership: RepositoryOwnership
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  /** Paused repositories keep polling and stay visible, but start no new agents. */
  paused: boolean
  subjectCount: number
}

export type AgentSession
  = | { _tag: 'Starting' }
    | { _tag: 'Connected', id: string }

export type ActiveAgentState
  = | { _tag: 'Working', workerId: string, fence: number, leaseExpiresAt: string }
    | { _tag: 'Publishing', commandId: string }

export interface AgentProgress {
  /** Internal phase rank for monotonic updates and next-step selection. Never show it as completion. */
  percent: number
  label: string
}

/**
 * One line of what a running agent is doing. Held in process only, so it is
 * always empty for agents that are not currently running.
 */
export type AgentActivityItem
  = | { _tag: 'Command', at: string, command: string, output: string, exitCode: number | null }
    | { _tag: 'FileChange', at: string, changes: Array<{ path: string, kind: 'add' | 'delete' | 'update' }> }
    | { _tag: 'Progress', at: string, percent: number, text: string }
    | { _tag: 'Reasoning', at: string, text: string }

export interface ActiveAgent {
  _tag: 'ActiveAgent'
  id: string
  provider: AgentProviderName
  role: AgentRole
  session: AgentSession
  repository: string
  repositoryUrl: string
  subjectKind: ItemKind
  itemNumber: number
  title: string
  /** GitHub login that opened the item, so the dashboard can show who it is for. */
  author: string
  subjectUrl: string
  headSha?: string
  commitUrl?: string
  startedAt: string
  updatedAt: string
  progress: AgentProgress
  activity: AgentActivityItem[]
  state: ActiveAgentState
}

export interface ReviewAgent extends ReviewRun {
  _tag: 'ReviewAgent'
  role: 'adversarial_review'
  repositoryUrl: string
  title: string
  author: string
  subjectUrl: string
  commitUrl: string
  pullRequestStatus: PullRequestStatus
  updatedAt: string
}

export type DashboardAgent = ActiveAgent | ReviewAgent

export type CodexAgentModel = 'gpt-5.6-sol' | 'gpt-5.6-terra' | 'gpt-5.6-luna' | 'gpt-6.1-sol' | 'gpt-6.2-sol'
/**
 * Models opencode can answer with.
 *
 * `zai-coding-plan/` runs on the GLM Coding Plan, which publishes a real quota
 * and is the route the service prefers. `opencode-go/` is metered per token.
 * The `opencode/` models are the free tier, and they keep answering after
 * everything above has reached its limit.
 */
export type OpencodeAgentModel
  = 'zai-coding-plan/glm-4.7'
    | 'zai-coding-plan/glm-5-turbo'
    | 'zai-coding-plan/glm-5.2'
    | 'zai-coding-plan/glm-5.2-highspeed'
    | 'zai-coding-plan/glm-5.3'
    | 'zai-coding-plan/glm-5.3-flash'
    | 'zai-coding-plan/glm-5.3-highspeed'
    | 'opencode/big-pickle'
    | 'opencode/deepseek-v4-flash-free'
    | 'opencode/hy3-free'
    | 'opencode/laguna-s-2.1-free'
    | 'opencode/mimo-v2.5-free'
    | 'opencode/nemotron-3-ultra-free'
    | 'opencode/nemotron-3.5-lightning-free'
    | 'opencode-go/beam-free'
    | 'opencode-go/claude-haiku-5-5'
    | 'opencode-go/deepseek-v4-flash'
    | 'opencode-go/deepseek-v4-pro'
    | 'opencode-go/deepseek-v4.1-flash'
    | 'opencode-go/gemini-4-argon'
    | 'opencode-go/glm-5.1'
    | 'opencode-go/glm-5.2'
    | 'opencode-go/glm-5.3'
    | 'opencode-go/glm-5.3-flash'
    | 'opencode-go/gpt-5.6-luna'
    | 'opencode-go/gpt-6-luna'
    | 'opencode-go/grok-4.5'
    | 'opencode-go/hungerg-free'
    | 'opencode-go/hy3'
    | 'opencode-go/hy4-flash-free'
    | 'opencode-go/kimi-k2.6'
    | 'opencode-go/kimi-k2.7-code'
    | 'opencode-go/kimi-k3'
    | 'opencode-go/kimi-k3.1-pro'
    | 'opencode-go/mimo-v2.5'
    | 'opencode-go/mimo-v2.5-pro'
    | 'opencode-go/mimo-v2.6-flash'
    | 'opencode-go/minimax-m2.7'
    | 'opencode-go/minimax-m3'
    | 'opencode-go/muse-spark-1.3-contributor'
    | 'opencode-go/qwen3.6-plus'
    | 'opencode-go/qwen3.7-max'
    | 'opencode-go/qwen3.7-plus'
    | 'opencode-go/qwen3.8-flash'
export type AgyAgentModel
  = | 'gemini-3.8-flash-low'
    | 'gemini-3.8-flash-medium'
    | 'gemini-3.8-flash-high'
    | 'gemini-4-hydrogen-low'
    | 'gemini-4-hydrogen-medium'
    | 'gemini-4-hydrogen-high'
    | 'gemini-4-hydrogen-xhigh'
    | 'gemini-4-argon-low'
    | 'gemini-4-argon-medium'
    | 'gemini-4-argon-high'
    | 'gemini-4-carbon-low'
    | 'gemini-4-carbon-medium'
    | 'gemini-4-carbon-high'
    | 'gemini-4-neon-low'
    | 'gemini-4-neon-medium'
    | 'gemini-4-neon-high'
    | 'gemini-4-neon-xhigh'
export type AgentModel = CodexAgentModel | OpencodeAgentModel | AgyAgentModel
export type CodexReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Reasoning effort overrides keyed by Agent provider, then by Agent role. */
export type RoleReasoningEfforts = Partial<Record<AgentProviderName, Partial<Record<AgentRole, CodexReasoningEffort>>>>

export interface RoleProfile {
  model: AgentModel
  /** Omitted by models that expose no reasoning variants. */
  reasoningEffort?: CodexReasoningEffort
  /** Set when a person named this effort, by pin or configuration, so the Reasoning effort band leaves it alone. */
  reasoningEffortExplicit?: true
}

export interface AgentProfile {
  provider: AgentProviderName
  authentication: 'chatgpt' | 'opencode-go' | 'google-account'
  maximumActiveAgents: number
  roles: Record<AgentRole, RoleProfile>
}

/**
 * One Agent provider, model, and reasoning effort an Agent selection pins.
 *
 * A null model or reasoning effort keeps what the provider's own profile gives
 * each Agent role. A non-null model always belongs to `provider`, because
 * `parseAgentSelection` is the only way to build one from input.
 */
export interface PinnedAgentSelection {
  provider: AgentProviderName
  model: AgentModel | null
  reasoningEffort: CodexReasoningEffort | null
}

/**
 * What one Agent provider's weekly subscription window has left.
 *
 * `Unpublished` and `Unavailable` are different answers. A provider may publish
 * no limit. A provider that normally publishes one can fail to answer.
 */
export type ProviderCapacity
  = | { _tag: 'Unpublished' }
    | { _tag: 'Unavailable', reason: string }
    | { _tag: 'Available', usedPercent: number, resetsAt: string }

/** One Agent provider's live limit and configured Reserve for the dashboard. */
export interface ProviderCapacityStatus {
  provider: AgentProviderName
  capacity: ProviderCapacity
  reservePercent: number
}

/** The one reason the scheduler can or cannot start another Agent Task. */
export type AgentStartState
  = | { _tag: 'Available' }
    | { _tag: 'Paused' }
    | { _tag: 'RestartRequested' }
    | { _tag: 'WritesDisabled' }
    | { _tag: 'ReserveReached' }
    | { _tag: 'CapacityUnavailable' }

/**
 * The Agent providers automatic selection walks, in preference order.
 *
 * The first provider with capacity above the reserve answers the next turn.
 * When none has capacity the service stops claiming new agent Tasks, rather
 * than starting work it cannot pay for.
 */
export interface AutomaticAgentSelection {
  order: readonly AgentProviderName[]
}

/**
 * One durable Agent selection.
 *
 * `FollowsConfiguration` is a value, so returning to the configuration file is
 * one switch. Absence of a choice is never absence of a row.
 */
export type AgentSelection
  = | { _tag: 'FollowsConfiguration' }
    | ({ _tag: 'Pinned' } & PinnedAgentSelection)
    | ({ _tag: 'Automatic' } & AutomaticAgentSelection)

export type QueueState
  = | { _tag: 'Active', work: AgentRole }
    /** `work` names the Task kind that stopped, when one did. */
    | { _tag: 'ActionRequired', reason: string, work?: AgentRole }
    | { _tag: 'AwaitingApproval', kind: PullRequestApprovalKind | IssueApprovalWork }
    | { _tag: 'Queued', work: AgentRole }
    | { _tag: 'Pending', reason: string }

interface QueueEntryBase {
  position: number
  revisionId: string
  repository: string
  repositoryUrl: string
  number: number
  title: string
  author: string
  subjectUrl: string
  createdAt: string
  updatedAt: string
  state: QueueState
}

export interface IssueQueueEntry extends QueueEntryBase {
  kind: 'issue'
}

export interface PullRequestQueueEntry extends QueueEntryBase {
  kind: 'pull_request'
  headSha: string
  commitUrl: string
}

export type QueueEntry = IssueQueueEntry | PullRequestQueueEntry

/** Where an Incident happened, which decides what clears it. */
export type IncidentScope
  = | { _tag: 'Service' }
    | { _tag: 'Repository', repository: string }
    | { _tag: 'Task', taskId: string, repository: string, itemNumber: number | null }

/**
 * What one Incident is about.
 *
 * Most kinds come from `classifyFailure`, which reads a failure message.
 * `runner_lost` comes from GitHub's own job steps instead, so it is raised
 * where the checks snapshot is built. `ci_gate_pending` comes from a clock
 * reading against a gate that never moved, so no message exists to classify.
 */
export type IncidentKind
  = | 'github_unavailable'
    | 'resource_limit'
    | 'github_access'
    | 'rate_limit'
    | 'network'
    | 'agent_provider'
    | 'controller'
    | 'subject_changed'
    | 'agent_result'
    | 'context_budget'
    | 'policy'
    | 'provider_config'
    | 'installation_access'
    /**
     * A runner stopped while its jobs were running.
     *
     * GitHub reports the job as failed, and no step reports failure. The change
     * under review is not broken, so its check runs read as PENDING.
     */
    | 'runner_lost'
    /**
     * A CI Review gate has read PENDING far longer than any healthy one does.
     *
     * No failure message exists, because nothing failed. The controller waits
     * correctly, and that is the problem: a repository whose CI never starts
     * used to read exactly like one whose CI is slow. The bounds and the
     * wording live in `ci-gate-pending.ts`.
     */
    | 'ci_gate_pending'
    /**
     * A Baseline repair ended ActionRequired: the Agent could not repair the
     * red default branch. Reviews waiting on it run against the red base, so
     * this Incident is the one place the red base reads as work for a person.
     */
    | 'baseline_repair_action_required'
    /**
     * A body bound for GitHub carried a private path or link, and the
     * controller removed it before publishing. Nothing leaked, but a template
     * or an Agent answer wrote it, so a person finds and fixes that source.
     */
    | 'private_detail'
    | 'unknown'

/** What the controller will do about an Incident without being asked. */
export type IncidentRecovery
  = | { _tag: 'Retrying', attempt: number, nextAttemptAt: string }
    | { _tag: 'OnNextOperation' }
    | { _tag: 'Exhausted' }
    | { _tag: 'ActionRequired' }

/**
 * One named failure a person can read.
 *
 * Repeated identical failures raise `occurrences` on one Incident rather than
 * filling the pane, so a degraded hour reads as one entry and not six hundred.
 */
export interface Incident {
  id: string
  scope: IncidentScope
  kind: IncidentKind
  severity: 'warning' | 'error'
  message: string
  /** What the controller was doing, for example `poll` or `adversarial_review`. */
  operation: string
  recovery: IncidentRecovery
  occurrences: number
  firstSeenAt: string
  lastSeenAt: string
}

/**
 * One pull request the Agent decided needed no Review.
 *
 * A skip queues no Task and produces no Review run, so History has nothing
 * else to record it with. The decider and its confidence come from the stored
 * reason, parsed once here rather than read as prose on the page.
 */
export interface TriageSkip {
  key: string
  repository: string
  pullRequestNumber: number
  title: string
  /** The pull request on GitHub. */
  url: string
  decidedBy: 'rule' | 'model'
  /** The confidence the Classification answered with, absent when the rule decided. */
  confidence: number | null
  reason: string
  decidedAt: string
}

export interface DashboardSnapshot {
  /** Controller delivery checks, exposed by the Control API. */
  completionTasks?: CompletionTask[]
  reservationObservations?: ReservationObservation[]
  hostTasks?: Array<{ taskId: string | null, host: 'hogwild' | 'desktop' }>
  hostCapacity?: HostCapacity
  agentSlots?: AgentSlotLimits
  desktop?: ReturnType<DesktopBroker['read']>
  generatedAt: string
  status: 'starting' | 'ready' | 'degraded'
  mutationsEnabled: boolean
  agentControl: AgentControl
  restartRequest: RestartRequest | null
  serviceUpdate: ServiceUpdateStatus
  selectionMode: SelectionMode
  /** Open pull requests across every enabled repository. */
  openPullRequests: number
  /** Issue work stops when open pull requests reach this limit. */
  maxOpenPullRequests: number
  /** Classification service facts, present when the configuration enables it. */
  classification?: { model: string, gatewayId: string }
  /** Live Pulld Bridge Relay health, present when a relay URL is configured on this host. */
  pulldBridge?: PulldBridgeStatus
  /** Pull request triage decisions over the last 24 hours. */
  triageDecisions: { reviewRequired: number, reviewSkipped: number, couldNotDecide: number }
  /** Pull requests the Agent decided needed no Review, newest first. */
  triageSkips: TriageSkip[]
  agentProfile: AgentProfile
  agentSelection: AgentSelection
  agentStart: AgentStartState
  /** Provider preference from configuration, used when a person selects Automatic. */
  agentProviderOrder: readonly AgentProviderName[]
  agentModels: Record<AgentProviderName, readonly AgentModel[]>
  reasoningEfforts: readonly CodexReasoningEffort[]
  providerCapacities: ProviderCapacityStatus[]
  /** OpenCode plans have separate usage windows, even within the same CLI. */
  agentModelCapacities?: { opencodeGo: ProviderCapacity, zaiCodingPlan: ProviderCapacity }
  /** Credential holds reported by GitHub, read directly from the request gate. */
  githubRateLimits: GitHubRateLimitHold[]
  /** Durable Agent provider health, separate from subscription capacity. */
  providerCircuits: ProviderCircuit[]
  agents: DashboardAgent[]
  incidents: Incident[]
  /** Failed retained Repairs available for inspection. Apply rechecks current authority. */
  repairRecoveryCandidates: RepairRecoveryCandidate[]
  queue: QueueEntry[]
  repositories: RepositoryStatus[]
  items: ItemSummary[]
  tasks: DashboardTask[]
  routines: Routine[]
  routineRuns: DashboardRoutineRun[]
  /** Open Batches first, then the most recent finished ones. */
  batches: Batch[]
  /** Outside contributors trusted for Review and Issue triage across repositories. */
  trustedContributors?: TrustedContributor[]
}

export type StoredAgentControl
  = | { _tag: 'Running' }
    | { _tag: 'Paused', pausedAt: string }

/**
 * Whether the service picks pull requests to act on by itself, or waits for
 * Harlan to select each one.
 */
export type SelectionMode = 'auto' | 'manual'

export type AgentControl
  = | { _tag: 'Running' }
    | { _tag: 'Paused', pausedAt: string, safeToRestart: boolean }

export type ServiceUpdateStatus
  = | { _tag: 'Checking', deployedCommit: string }
    | { _tag: 'Current', deployedCommit: string, latestCommit: string, checkedAt: string }
    | { _tag: 'Available', deployedCommit: string, latestCommit: string, checkedAt: string }
    | { _tag: 'Unavailable', deployedCommit: string, checkedAt: string, reason: string }

export type RestartRequestSource = 'dashboard' | 'tray' | 'helper' | 'schedule'

/** The local time each day the service may install an available update. */
export interface ServiceUpdateSchedule {
  /** Minutes after local midnight. */
  minuteOfDay: number
  timeZone: string
}

export type RestartOperation
  = | { _tag: 'Restart' }
    | { _tag: 'Update', targetCommit: string, preparation: 'Pending' | 'Ready' }

interface RestartRequestBase {
  id: string
  source: RestartRequestSource
  operation: RestartOperation
  requestedAt: string
}

export type RestartRequest
  = | RestartRequestBase & { _tag: 'Requested' }
    | RestartRequestBase & { _tag: 'Restarting', restartingAt: string }
    | RestartRequestBase & { _tag: 'Completed', restartingAt: string, completedAt: string }
    | RestartRequestBase & { _tag: 'ActionRequired', actionRequiredAt: string, reason: string }
