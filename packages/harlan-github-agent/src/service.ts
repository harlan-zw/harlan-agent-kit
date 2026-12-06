import type { ConsolaInstance } from 'consola'
import type { AgentProvider, AgentProviderName } from './agent-provider.ts'
import type { ReloadableExternalWatchController } from './external-watch.ts'
import type { GitIdentity } from './git-identity.ts'
import type { GitHubTokenProvider } from './github-auth.ts'
import type { GitHubQuota } from './github-rate-limit.ts'
import type { GitHubUserAccess } from './github-user-access.ts'
import type { AgentSlotLimits, HostSharedMemory } from './host-capacity.ts'
import type { AgentSlotCounts } from './host-memory.ts'
import type { NativeReviewMirror } from './native-review.ts'
import type { Poller, PollerOptions } from './poller.ts'
import type { PrivateDetails } from './public-text.ts'
import type { PulldBridgeProbe } from './pulld-bridge-status.ts'
import type { Result } from './result.ts'
import type { ReviewCheckRunReport } from './review-check-run.ts'
import type { ReviewFindingThreadMirror } from './review-finding-threads.ts'
import type { RoutineSyncOutcome } from './routine-controller.ts'
import type { AgentServer } from './server.ts'
import type { ServiceUpdateSource } from './service-update.ts'
import type { SessionController } from './session-controller.ts'
import type { ShutdownStages } from './shutdown.ts'
import type { JournalStore } from './store.ts'
import type { ClaimedAgentTask, DashboardSnapshot, IncidentScope, RepositoryMapping, ServiceTrigger, ValidatedAgentConfig } from './types.ts'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { setTimeout as waitForHost } from 'node:timers/promises'
import { jev } from 'advocaat'
import { createAgentActivityLog } from './agent-activity.ts'
import { defaultAgentContextPaths, loadAgentContext, opencodeAgentEnvironment } from './agent-context.ts'
import { agentLabelItem } from './agent-label.ts'
import { createAgentPermitPool, createRoutinePermitPools } from './agent-permit-pool.ts'
import { AGENT_PROVIDER_NAMES, agentProfile, createAgentRuntimeSource } from './agent-profile.ts'
import { createAgentApp } from './app.ts'
import { createApprovalController } from './approval-controller.ts'
import { createAutoMergeController } from './auto-merge-controller.ts'
import { retireObsoleteBaselineRepairs } from './baseline-repair-sweep.ts'
import { createBaselineRepairWorker, inspectWorkspaceFiles } from './baseline-repair-worker.ts'
import { createBatchScheduler } from './batch-scheduler.ts'
import { createBatchWorker } from './batch-worker.ts'
import { createBrowserAuthorities, pairingCommand } from './browser-auth-authorities.ts'
import { createCandidateIssueController } from './candidate-issue-controller.ts'
import { agentStartBlockedReason, hasSpendableCapacity, resolveAgentStartState } from './capacity.ts'
import { createClassificationSource } from './classification.ts'
import { loadConfig, validateRepositoryMappings } from './config.ts'
import { createConflictWorker } from './conflict-worker.ts'
import { createContributorAnalysis, createContributorAnalysisModel, openContributorAnalysisStore } from './contributor-analysis.ts'
import { createPublicContributorSource } from './contributor-snapshots.ts'
import { createDesktopBroker } from './desktop-broker.ts'
import { DESKTOP_AGENT_SLOT_CEILING } from './desktop-protocol.ts'
import { emergencyIsolationRequest } from './emergency-isolation.ts'
import { createReloadableExternalWatchController, mergeExternalWatchSnapshot } from './external-watch.ts'
import { classifyFailure, isSubjectMovedReason } from './failure.ts'
import { createFindingThreadSyncController } from './finding-thread-sync.ts'
import { createGitHubAccountTokenProvider, readGitHubAccountLogin, readGitHubAccountToken } from './github-account.ts'
import { createGitHubAgentSource } from './github-agent-source.ts'
import { createGitHubAppTokenProvider, createRoutedTokenProvider, createUserTokenProvider } from './github-auth.ts'
import { createGitHubChangedLines } from './github-changed-lines.ts'
import { createGitHubMediaSource } from './github-media.ts'
import { createGitHubPullRequestDiff } from './github-pull-request-diff.ts'
import { createGitHubRateLimitGate, readAfterGitHubRateLimit } from './github-rate-limit.ts'
import { createGitHubRequestCounts } from './github-request-counts.ts'
import { createGitHubResponseCache } from './github-response-cache.ts'
import { createGitHubUserAccess } from './github-user-access.ts'
import { createUserAssetUploader } from './github-user-assets.ts'
import { createGitHubWriteGate, isRepositoryWriteQuarantineReason, preflightGitHubWriteAccess, withGitHubWritePreflight } from './github-write-gate.ts'
import { createGitHubIssuePublisher, createGitHubPullRequestMerger, createGitHubPullRequestPublisher, createGitHubSource } from './github.ts'
import { createHostAgentPool } from './host-capacity.ts'
import { agentSlotLine, agentSlotSizing, localAgentMemoryBytes } from './host-memory.ts'
import { effectiveMaintenanceReserve, readHostSharedMemory, setHostSlotPolicy } from './host-slot-policy.ts'
import { createIssueClassificationController } from './issue-classification.ts'
import { createIssueTriageCommentController } from './issue-triage-comment-controller.ts'
import { createIssueWorkWorker, pullRequestTemplateBody } from './issue-work-worker.ts'
import { createIssueTriageWorker, createReviewWorker } from './item-agent.ts'
import { applyLoggedFindingPickup, publishFollowUpIssues, publishLoggedFindingPickups, refreshLoggedFindingThreads } from './logged-finding-sweep.ts'
import { createMaintenanceCheckCommand, createMaintenanceScopeProvider } from './maintenance-scope.ts'
import { createReservationSource } from './merge-reservation-github.ts'
import { observeMergeReservation, reservationObservationIntervalMs, reservationPilotRepository, unavailableReservationObservation } from './merge-reservation-observation.ts'
import { reconcilePackageReleases } from './package-release-controller.ts'
import { createPackageReleaseSource } from './package-release-github.ts'
import { runPassStep, runPassStepResult } from './poll-pass.ts'
import { createIndependentPollers, createPoller } from './poller.ts'
import { chooseAgentProvider, createProviderCapacitySource } from './provider-capacity.ts'
import { createCircuitProtectedProvider } from './provider-circuit.ts'
import { createPublicTextGuard } from './public-text.ts'
import { createPublicationScheduler } from './publication-scheduler.ts'
import { findPullRequestDiagramReference } from './pull-request-diagram.ts'
import { createPullRequestStatusController } from './pull-request-status-controller.ts'
import { createPullRequestTriageController } from './pull-request-triage.ts'
import { createPulldBridgeProbe, resolvePulldRelayUrl } from './pulld-bridge-status.ts'
import { publishQueuePositions } from './queue-position-sweep.ts'
import { reconcileAllRepositories } from './reconcile.ts'
import { createReleaseNoteWorker } from './release-note-worker.ts'
import { createRepairRecoveryController } from './repair-recovery.ts'
import { buildRepositoryMappings, discoverGitHubAppRepositories, discoverLocalCheckouts, discoverUserRepositories, installedWithoutCheckout } from './repository-discovery.ts'
import { createHandoffController, withRepositoryHandoffs } from './repository-handoffs.ts'
import { canReleasePackages } from './repository-policy.ts'
import { createRestartController, restartAllowsTaskClaims } from './restart-request.ts'
import { err, ok } from './result.ts'
import { applyReviewApproval } from './review-approval.ts'
import { requestReviewCheckRerun } from './review-check-rerun.ts'
import { AGENT_ACTOR_LOGIN } from './review-comment.ts'
import { createReviewFixWorker } from './review-fix-worker.ts'
import { refreshReviewGates } from './review-gate-sweep.ts'
import { createReviewProofAuthority } from './review-proof-controller.ts'
import { syncOpenReviewRerunRequests } from './review-rerun-controller.ts'
import { createReviewStatusController } from './review-status-controller.ts'
import { createReviewStatusScheduler } from './review-status-scheduler.ts'
import { publishStoppedReviews } from './review-stop-sweep.ts'
import { planRoutineRuns, retireUnmappedRoutines, syncRepositoryRoutines } from './routine-controller.ts'
import { createRoutineReportController } from './routine-report-controller.ts'
import { ROUTINE_SPEC_PATH } from './routine-spec.ts'
import { createRoutineTaskScheduler } from './routine-task-scheduler.ts'
import { createRoutineScanWorker } from './routine-worker.ts'
import { resolveRecoveredRunnerIncidents } from './runner-lost-recovery.ts'
import { clearAbandonedRunningLabels } from './running-label-sweep.ts'
import { startAgentServer } from './server.ts'
import { createServiceUpdateScheduler } from './service-update-schedule.ts'
import { createSessionController } from './session-controller.ts'
import { openJournalStore } from './store.ts'
import { runCompletionTask } from './take-ownership-completion.ts'
import { createCompletionSource } from './take-ownership-github.ts'
import { createTaskScheduler } from './task-scheduler.ts'
import { createControllerTerminals } from './terminal-controller.ts'
import { COMMENT_DELIVERY_PROOF_DAYS, createWebhookControls } from './webhook-controls.ts'
import { createReconcileHint, createWebhookApp } from './webhook.ts'
import { createRoutineGitHubEvidenceSource } from './worker-github-evidence.ts'
import { createWorkerTaskScheduler } from './worker-task-scheduler.ts'
import { agentWorktreeLeaseKey, confirmRepairRecoveryRegression, createAgentWorkspaceManager, createBaselineRepairWorktreeManager, createConflictWorktreeManager, createGitPublicationRemote, createIssueWorktreeManager, createRepairRecoveryWorktreeManager, createReviewFixWorktreeManager, runRepairRecoveryChecks, sweepAgentWorktrees } from './worktree.ts'

export interface RunningAgentService {
  server: AgentServer
  stop: (stages: ShutdownStages) => Promise<void>
  waitForRestart: () => Promise<void>
}

export interface StartAgentServiceOptions {
  config: ValidatedAgentConfig
  /** The running service reads only external watches and the issue cutoff from this file. */
  configPath?: string
  /** Required when the configuration enables the webhook listener. */
  webhookSecret?: string
  /** Required when the configuration enables the classification service. */
  classification?: { accountId: string, apiToken: string, gatewayId?: string, model: string }
  userAccess?: GitHubUserAccess
  dashboardPassword: string
  capacityCommand?: string
  githubPrivateKey: string
  gitIdentity: GitIdentity
  logger: Pick<ConsolaInstance, 'error' | 'info'>
  /** The paths and hosts no body this service writes to GitHub may carry. */
  privateDetails: PrivateDetails
  serviceUpdate: ServiceUpdateSource
  now?: () => Date
}

/** Records the repository observation that replaces GitHub polling on a Routine-only host. */
export function recordRoutineOnlyRepositoryHealth(input: {
  at: string
  outcome: RoutineSyncOutcome
  repository: string
  store: Pick<JournalStore, 'recordPollFailure' | 'recordPollSuccess'>
}): void {
  if (input.outcome._tag === 'Unread') {
    input.store.recordPollFailure(
      input.repository,
      input.at,
      `The Routine spec could not be read. ${input.outcome.reason}`,
    )
    return
  }
  input.store.recordPollSuccess(input.repository, input.at)
}

/** Omits Routine history when this service does not answer the Routine trigger. */
export function dashboardSnapshotForTriggers(
  snapshot: DashboardSnapshot,
  triggers: readonly ServiceTrigger[],
): DashboardSnapshot {
  return triggers.includes('routine')
    ? snapshot
    : { ...snapshot, routines: [], routineRuns: [] }
}

/**
 * Records one Incident the controller raised outside a poll pass.
 *
 * The scope decides who can clear it later. An Incident about one repository
 * takes that repository's scope, so the next success there resolves it. A
 * Service-scoped one about a single repository has no way back out of the
 * System pane, and two sat there for a day after their defect was fixed.
 */
function recordServiceIncident(
  store: Pick<JournalStore, 'recordIncident'>,
  at: string,
  operation: string,
  message: string,
  scope: IncidentScope = { _tag: 'Service' },
): void {
  if (isRepositoryWriteQuarantineReason(message))
    return
  const failure = classifyFailure({ message })
  store.recordIncident({
    scope,
    kind: failure.kind,
    severity: failure._tag === 'Transient'
      ? 'warning'
      : 'error',
    operation,
    message,
    recovery: failure._tag === 'Transient'
      ? { _tag: 'OnNextOperation' }
      : { _tag: 'ActionRequired' },
    at,
  })
}

/**
 * Files every Review check run write against its repository.
 *
 * A refusal names the missing permission and asks a person to grant it. Any
 * other failure warns, and the next publication on the head writes the check
 * run again. A write that lands clears both.
 */
export function createReviewCheckRunReport(
  store: Pick<JournalStore, 'recordIncident' | 'resolveIncidents'>,
  now: () => Date,
): ReviewCheckRunReport {
  return (repository, outcome) => {
    const at = now().toISOString()
    const scope: IncidentScope = { _tag: 'Repository', repository }
    if (outcome._tag === 'Written') {
      store.resolveIncidents(scope, at, REVIEW_CHECK_RUN_OPERATION)
      return
    }
    if (outcome._tag === 'Failed') {
      recordServiceIncident(store, at, REVIEW_CHECK_RUN_OPERATION, outcome.message, scope)
      return
    }
    store.recordIncident({
      scope,
      kind: 'installation_access',
      severity: 'error',
      operation: REVIEW_CHECK_RUN_OPERATION,
      message: `The GitHub App installation does not grant ${outcome.permission}. The Review check run is not written. Grant ${outcome.permission} to the App installation.`,
      recovery: { _tag: 'ActionRequired' },
      at,
    })
  }
}

const REVIEW_CHECK_RUN_OPERATION = 'review_check_run'

/**
 * Files every inline finding sync against its repository.
 *
 * Failures remain queued. Clear the Incident after every pending sync in the repository finishes.
 */
export function createReviewFindingThreadsReport(
  store: Pick<JournalStore, 'recordIncident' | 'resolveIncidents' | 'hasPendingReviewFindingThreadSync'>,
  now: () => Date,
): ReviewFindingThreadMirror['report'] {
  return (repository, outcome) => {
    const at = now().toISOString()
    const scope: IncidentScope = { _tag: 'Repository', repository }
    if (outcome._tag === 'Written') {
      if (!store.hasPendingReviewFindingThreadSync(repository))
        store.resolveIncidents(scope, at, REVIEW_FINDING_THREADS_OPERATION)
    }
    else {
      recordServiceIncident(store, at, REVIEW_FINDING_THREADS_OPERATION, outcome.message, scope)
    }
  }
}

const REVIEW_FINDING_THREADS_OPERATION = 'review_finding_threads'

/**
 * Records one poll pass's failures, unless the pass was aborted.
 *
 * Stopping the service aborts every request still in flight, and each one
 * rejects with an abort. Those rejects are the shutdown, not a fault. Recording
 * them filled the System pane with dozens of Incidents on every restart and
 * buried the real ones, so an aborted pass reports nothing and the next pass
 * records the truth.
 */
export function createPassIncidentRecorder(options: {
  now: () => Date
  signal: AbortSignal
  store: Pick<JournalStore, 'recordIncident' | 'resolveIncidents'>
}): (operation: string, messages: readonly string[]) => void {
  return (operation, messages) => {
    if (options.signal.aborted)
      return
    replaceServiceIncidents(options.store, options.now().toISOString(), operation, messages)
  }
}

/** Reports live capacity. Reaching a Reserve is normal Service state. */
export function reportAgentCapacity(snapshot: DashboardSnapshot, output: {
  log: (message: string) => void
  record: (messages: readonly string[]) => void
}): void {
  const startState = resolveAgentStartState(snapshot)
  const blocked = agentStartBlockedReason({
    startState,
    queuedTasks: snapshot.tasks.filter(task => task.state._tag === 'Queued').length,
    runningTasks: snapshot.tasks.filter(task => task.state._tag === 'Running' || task.state._tag === 'Publishing').length,
    agentSelection: snapshot.agentSelection,
    providerCapacities: snapshot.providerCapacities,
  })
  if (blocked !== null)
    output.log(blocked)
  output.record(startState._tag === 'CapacityUnavailable' && blocked !== null
    ? [blocked]
    : [])
}

/** Reconciles release repositories and records the pass's failures. */
export async function reconcilePackageReleasePass(options: {
  repositories: readonly RepositoryMapping[]
  mayPublish: (repository: string) => boolean
  reconcile: (repository: RepositoryMapping) => Promise<void>
  guarded: <T>(step: string, run: () => T | Promise<T>) => Promise<Result<T, string>>
  record: (operation: string, messages: readonly string[]) => void
}): Promise<void> {
  const failures: string[] = []
  for (const repository of options.repositories) {
    if (!options.mayPublish(repository.github))
      continue
    const result = await options.guarded('Package releases', () => options.reconcile(repository))
    if (result._tag === 'Err')
      failures.push(`${repository.github}: ${result.error}`)
  }
  options.record('package_release', failures)
}

/** Replaces one controller pass's Service Incidents with its current failures. */
export function replaceServiceIncidents(
  store: Pick<JournalStore, 'recordIncident' | 'resolveIncidents'>,
  at: string,
  operation: string,
  messages: readonly string[],
): void {
  const currentMessages = [
    ...new Set(messages),
  ].filter(message => !isRepositoryWriteQuarantineReason(message))
  currentMessages.forEach(message => recordServiceIncident(store, at, operation, message))
  store.resolveIncidents({ _tag: 'Service' }, at, operation, currentMessages)
}

/**
 * Reads Harlan's GitHub login, retrying a failure that describes the API and
 * not the account.
 *
 * A degraded GitHub answers one read and rejects the next, so a single reject
 * is never enough to conclude the CLI is unusable.
 */
export async function resolveUserLogin(
  userAccess: Pick<GitHubUserAccess, 'login'>,
  logger: Pick<ConsolaInstance, 'info'>,
  attempts = 3,
  delayMilliseconds = 2_000,
): Promise<Result<string, string>> {
  let lastError = 'The GitHub CLI returned no account.'
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const login = await userAccess.login().then(ok).catch((error: unknown) => err(error instanceof Error
      ? error.message
      : 'The GitHub CLI failed.'))
    if (login._tag === 'Ok' && login.value.trim().length > 0)
      return ok(login.value.trim())
    lastError = login._tag === 'Err'
      ? login.error
      : lastError
    if (attempt < attempts) {
      logger.info(`The GitHub CLI could not name its account (attempt ${attempt} of ${attempts}). Retrying.`)
      // Never unref this timer. Nothing else is scheduled during start, so an
      // unreferenced wait empties the event loop and the process exits cleanly
      // in the middle of starting up.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMilliseconds * attempt)
      })
    }
  }
  return err(lastError)
}

/** Whether a Routine run may take a free Agent permit. */
export function canClaimRoutineRun(canClaim: boolean, triggers: readonly ServiceTrigger[], store: Pick<JournalStore, 'hasPriorityAgentTask' | 'hasOverdueRoutineRun'>, now: string, mayUseGitHub = true): boolean {
  return mayUseGitHub && canClaim && (!triggers.includes('github') || store.hasOverdueRoutineRun(now) || !store.hasPriorityAgentTask(now))
}

export interface ExternalWatchReloadOptions {
  /** The running service reads only external watches and the issue cutoff from this file. */
  configPath: string
  externalWatch: Pick<ReloadableExternalWatchController, 'reload'>
  now: () => Date
  logger: Pick<ConsolaInstance, 'info'>
}

/**
 * Re-reads the configuration file and swaps the external watches.
 *
 * loadConfig is the only gate. Startup and a reload read the same file
 * through it, so a Restart and a reload accept identical configurations;
 * the ownership and 0600 mode checks already guard who can choose the owners.
 */
export function createExternalWatchReload(options: ExternalWatchReloadOptions): () => Promise<Result<{ repositories: number, issues: number }, string>> {
  return async () => {
    const loaded = await loadConfig(options.configPath).catch((error: unknown) =>
      err([
        {
          path: '$',
          message: error instanceof Error
            ? error.message
            : 'The configuration file could not be read.',
        },
      ]),
    )
    if (loaded._tag === 'Err')
      return err(loaded.error.map(issue => `${issue.path}: ${issue.message}`).join('\n'))
    const result = await options.externalWatch.reload({ watches: loaded.value.externalRepositories, issueCutoff: loaded.value.issueCutoff, now: options.now })
    if (result._tag === 'Ok')
      options.logger.info(`Reloaded ${result.value.repositories} external repository watches with ${result.value.issues} public issues.`)
    return result
  }
}

/** Signed human controls need Harlan's login even when every repository uses the App. */
export function serviceNeedsUserLogin(
  config: Pick<ValidatedAgentConfig, 'webhook' | 'mutationsEnabled' | 'releaseDefaults' | 'repositories'>,
  userRepositoryCount: number,
  webhookSecret?: string,
): boolean {
  return userRepositoryCount > 0 || config.releaseDefaults !== undefined
    || config.repositories.some(repository => repository.release !== undefined)
    || (config.mutationsEnabled && config.webhook._tag !== 'Disabled' && webhookSecret !== undefined)
}

export function createRepositoryPoller(observation: PollerOptions, completion: (signal: AbortSignal) => Promise<void>): Poller {
  const observationPoller = createPoller(observation)
  const completionPoller = createPoller({
    intervalMilliseconds: 60_000,
    // Allow the worker's 60 second evidence deadline to settle a Pending result.
    timeoutMilliseconds: 120_000,
    poll: completion,
    onError: observation.onError,
  })
  return {
    start: () => {
      observationPoller.start()
      completionPoller.start()
    },
    stop: async () => {
      await Promise.all([
        observationPoller.stop(),
        completionPoller.stop(),
      ])
    },
    // Pull request watches and webhook hints only need fresh GitHub observations.
    runNow: observationPoller.runNow,
  }
}

export async function startAgentService(options: StartAgentServiceOptions): Promise<RunningAgentService> {
  const now = options.now ?? (() => new Date())
  const agentContext = await loadAgentContext(defaultAgentContextPaths())
  const diagramReference = await findPullRequestDiagramReference()
  if (agentContext._tag === 'Err')
    throw new Error(agentContext.error)
  const opencodeEnvironment = opencodeAgentEnvironment({ context: agentContext.value, environment: process.env })
  if (opencodeEnvironment._tag === 'Err')
    throw new Error(opencodeEnvironment.error)
  const [installedRepositories, localCheckouts] = await Promise.all([
    readAfterGitHubRateLimit({
      read: () => discoverGitHubAppRepositories({
        appId: options.config.github.appId,
        allowedOwners: options.config.github.allowedOwners,
        privateKey: options.githubPrivateKey,
      }),
      now,
      wait: milliseconds => waitForHost(milliseconds),
      onHold: until => options.logger.info(`GitHub limited repository discovery. Startup will retry at ${until.toISOString()}.`),
    }),
    discoverLocalCheckouts(options.config.trustedCheckoutRoots),
  ])
  const userAccess = options.userAccess ?? createGitHubUserAccess()
  const userDiscovery = await discoverUserRepositories({
    allowedOwners: options.config.github.allowedOwners,
    checkouts: localCheckouts,
    installed: installedRepositories,
    readRepository: github => userAccess.readRepository(github),
  })
  const userRepositories = userDiscovery.repositories
  // The GitHub CLI answers a degraded API with an error, and reading Harlan's
  // login used to throw out of start and take the whole service with it. The
  // repositories that need the login are dropped for this run instead, so the
  // ones that do not need it keep working.
  // Package releases need the login as well. Only Harlan grants release
  // authority, and a release with the user credential writes as him.
  const needsUserLogin = serviceNeedsUserLogin(options.config, userRepositories.length, options.webhookSecret)
  const resolvedLogin = needsUserLogin
    ? await resolveUserLogin(userAccess, options.logger)
    : { _tag: 'Ok' as const, value: AGENT_ACTOR_LOGIN }
  const activeUserRepositories = resolvedLogin._tag === 'Ok'
    ? userRepositories
    : []
  const userLogin = resolvedLogin._tag === 'Ok'
    ? resolvedLogin.value
    : AGENT_ACTOR_LOGIN
  const userLoginKnown = needsUserLogin && resolvedLogin._tag === 'Ok'
  if (resolvedLogin._tag === 'Err') {
    options.logger.error(`The GitHub CLI could not name its account: ${resolvedLogin.error}. Repositories that need its identity stay untracked. Human checkbox controls and package releases stay off.`)
  }
  if (activeUserRepositories.length > 0)
    options.logger.info(`${activeUserRepositories.length} repositories answer to @${userLogin} because the GitHub App is not installed: ${activeUserRepositories.map(repository => repository.github).join(', ')}.`)
  const userRepositoryNames = new Set(activeUserRepositories.map(repository => repository.github.toLowerCase()))
  const publicRepositories = new Set([
    ...installedRepositories,
    ...activeUserRepositories,
  ]
    .filter(repository => !repository.private)
    .map(repository => repository.github.toLowerCase()))
  // A repository discovery could not settle keeps its Routines. Without the
  // login, every user repository is dropped for this run, so none is settled.
  const unresolvedRepositories = resolvedLogin._tag === 'Ok'
    ? userDiscovery.unresolved
    : [
        ...userDiscovery.unresolved,
        ...userRepositories.map(repository => repository.github),
      ]
  const discoveredMappings = buildRepositoryMappings([
    ...installedRepositories,
    ...activeUserRepositories,
  ], localCheckouts, options.config.repositories, options.config.github.allowedOwners, options.config.releaseDefaults)
  const validatedDiscovery = await validateRepositoryMappings({ ...options.config, repositories: discoveredMappings })
  if (validatedDiscovery._tag === 'Err')
    throw new Error(validatedDiscovery.error.map(issue => `${issue.path}: ${issue.message}`).join(' '))
  const config = validatedDiscovery.value
  options.logger.info(`GitHub App grants ${installedRepositories.length} repositories. Found ${config.repositories.length} trusted checkouts.`)
  const unmapped = installedWithoutCheckout(installedRepositories, localCheckouts, options.config.github.allowedOwners)
  if (unmapped.length > 0) {
    // Naming a long tail of legacy repositories every start is noise, so name only a short list.
    const names = unmapped.length <= 12
      ? `: ${unmapped.join(', ')}`
      : ''
    options.logger.info(`${unmapped.length} granted repositories have no local checkout under a trusted root, so no agent can see them${names}. Clone one to include it.`)
  }

  // The configuration decides how many Agents run, and the provider profile
  // decides everything else about them. One permit pool serves every Task kind,
  // so this number is the whole service's throughput.
  const providerProfile = agentProfile(config.agent.provider)
  const configuredProfile = {
    ...providerProfile,
    maximumActiveAgents: config.agent.maximumActiveAgents ?? providerProfile.maximumActiveAgents,
  }
  const store = openJournalStore(config.storage.path, config.mutationsEnabled, configuredProfile, config.maxOpenPullRequests, options.serviceUpdate.read, config.agent.reasoningEffort)
  const handoffs = createHandoffController({
    store,
    repositories: config.triggers.includes('github')
      ? config.repositories.filter(repository => repository.enabled && repository.ownership === 'owned'
        && repository.github.toLowerCase() === 'harlan-zw/nuxtseo.com').map(repository => repository.github)
      : [],
    now,
  })
  const handoffProvider = (provider: AgentProvider) => withRepositoryHandoffs(provider, {
    handoffs,
    readTask: store.getTask,
    now,
    log: message => options.logger.error(message),
  })
  // Every GitHub writer below takes this guard, so no body reaches GitHub unredacted.
  const publicText = createPublicTextGuard({
    details: options.privateDetails,
    store,
    now,
    log: message => options.logger.error(message),
  })
  let releaseWebhookReady = false
  const webhookControls = createWebhookControls({
    ready: () => releaseWebhookReady && userLoginKnown && config.triggers.includes('github'),
    covered: store.recentDeliveryRepositories('issue_comment', now().getTime() - COMMENT_DELIVERY_PROOF_DAYS * 24 * 60 * 60_000),
  })
  const processId = randomUUID()
  let sessions: SessionController | undefined
  const restartController = createRestartController({
    store,
    processId,
    now,
    ready: () => !(sessions?.snapshot().sessions.some(session => session.status === 'running' || session.status === 'stopping' || session.status === 'interrupted') ?? false),
    onActionRequired: (reason) => {
      const at = now().toISOString()
      const failure = classifyFailure({ message: reason })
      store.recordIncident({
        scope: { _tag: 'Service' },
        kind: failure.kind,
        severity: 'warning',
        operation: 'restart',
        message: reason,
        recovery: { _tag: 'ActionRequired' },
        at,
      })
    },
    prepareUpdate: options.serviceUpdate.prepare,
  })
  // Capacity is normal System state now. Clear the legacy Incident once, so a
  // service upgraded while every provider was at its Reserve does not keep it.
  store.resolveIncidents({ _tag: 'Service' }, now().toISOString(), 'agent_capacity')
  // Explicit Repository policy now permits personal-account Issue work.
  store.resolveIncidents({ _tag: 'Service' }, now().toISOString(), 'issue_work_access')
  // A weekly window moves over hours, so a reading minutes old still decides
  // correctly. Refreshing on its own interval keeps a subprocess out of the
  // path of every agent turn.
  const capacity = createProviderCapacitySource({
    onError: error => options.logger.error(error),
    // A usage limit holds every Codex model until its retry. When Codex itself
    // later says usage is allowed, that limit is stale and must not stop the fleet.
    onUsageAllowed: (provider, readAt) => {
      const closed = store.closeStaleUsageLimitCircuits({
        provider,
        credential: agentProfile(provider).authentication,
        readAt: new Date(readAt).toISOString(),
        at: now().toISOString(),
      })
      if (closed > 0) {
        options.logger.info(`Closed ${closed} ${provider} usage limit${closed === 1
          ? ''
          : 's'}, because ${provider} reports that usage is allowed.`)
      }
    },
  })
  const automaticSelection = (provider: AgentProviderName) => {
    const profile = agentProfile(provider)
    const defaultModel = profile.roles.routine_scan.model
    const canStart = (model: string): boolean => hasSpendableCapacity(capacity.read(provider, model), config.agent.reservePercent[provider])
      && store.providerCanStart({
        provider,
        credential: profile.authentication,
        model,
        at: now().toISOString(),
      })
    return {
      provider,
      model: provider === 'opencode' && !canStart(defaultModel) && canStart('opencode-go/beam-free')
        ? 'opencode-go/beam-free' as const
        : null,
      reasoningEffort: null,
    }
  }
  const chooseProvider = (order: readonly AgentProviderName[]): AgentProviderName | null => chooseAgentProvider({
    capacity: provider => capacity.read(provider, automaticSelection(provider).model ?? agentProfile(provider).roles.routine_scan.model),
    order: order.filter((provider) => {
      const profile = agentProfile(provider)
      return store.providerCanStart({
        provider,
        credential: profile.authentication,
        ...(provider === 'opencode'
          ? { model: automaticSelection(provider).model ?? profile.roles.routine_scan.model }
          : {}),
        at: now().toISOString(),
      })
    }),
    reservePercent: config.agent.reservePercent,
  })
  // Both provider runtimes are built once. Switching the Agent selection then
  // costs one journal read, and the service never restarts to answer it.
  const reviewProofAuthority = createReviewProofAuthority(store, now)
  const maintenanceAdmission = { capacityCommand: options.capacityCommand ?? '/usr/local/bin/harlan-host-capacity', memoryGiB: config.agent.memoryPerAgentGiB }
  const runMaintenanceCommand = createMaintenanceCheckCommand(maintenanceAdmission)
  const desktop = createDesktopBroker({
    now: () => now().getTime(),
    reviewProofAuthority,
  })
  const sizing = agentSlotSizing(
    configuredProfile.maximumActiveAgents,
    await localAgentMemoryBytes(config.agent.hostReserveGiB),
    config.agent.memoryPerAgentGiB,
  )
  // Harlan owns the slot count. Memory decides only the first run's default,
  // because a number nobody set must still be safe on this host.
  const slotLimits: AgentSlotLimits = {
    hogwildCeiling: sizing.ceiling,
    hogwildMemoryMaximum: sizing.suggested,
    desktopCeiling: DESKTOP_AGENT_SLOT_CEILING,
    memoryPerAgentGiB: sizing.perAgentGiB,
  }
  const agentSlots = (): AgentSlotCounts => {
    const setting = store.getAgentSlots()
    return {
      hogwild: Math.min(setting.hogwild ?? sizing.suggested, slotLimits.hogwildCeiling),
      desktop: Math.min(setting.desktop ?? 2, slotLimits.desktopCeiling),
    }
  }
  const maintenancePaused = (): boolean => store.getAgentControl()._tag === 'Paused'
  const hostSlotPolicy = () => {
    const slots = agentSlots()
    const paused = maintenancePaused()
    return {
      ...slots,
      desktopMaintenanceReserve: effectiveMaintenanceReserve(slots.desktop, paused),
    }
  }
  let localSharedMemory: HostSharedMemory | undefined
  let localMemoryInFlight = false
  const refreshLocalSharedMemory = async (): Promise<void> => {
    if (localMemoryInFlight)
      return
    localMemoryInFlight = true
    try {
      localSharedMemory = await readHostSharedMemory(maintenanceAdmission.capacityCommand)
    }
    catch {
      // Transient broker restart or unavailable authority; clear stale memory reading without interrupting Agent control.
      localSharedMemory = undefined
    }
    finally {
      localMemoryInFlight = false
    }
  }
  const syncHogwildSlotPolicy = async (slots: number, paused: boolean): Promise<void> => {
    const reserve = effectiveMaintenanceReserve(slots, paused)
    try {
      await setHostSlotPolicy(maintenanceAdmission.capacityCommand, slots, reserve)
      await refreshLocalSharedMemory()
    }
    catch (cause) {
      // Older brokers reject maintenanceReserve=0 while agentSlots > 0. Fall back to the active
      // reserve instead of blocking startup or Pause until the root host-capacity broker is updated.
      if (paused && reserve === 0 && slots > 0) {
        options.logger.error(`Host capacity authority refused paused maintenanceReserve=0 (${cause instanceof Error
          ? cause.message
          : String(cause)}); keeping active reserve until broker update.`)
        await setHostSlotPolicy(maintenanceAdmission.capacityCommand, slots, Math.min(1, slots))
        await refreshLocalSharedMemory()
        return
      }
      throw cause
    }
  }
  options.logger.info(agentSlotLine(agentSlots(), sizing))
  await syncHogwildSlotPolicy(agentSlots().hogwild, maintenancePaused()).catch((cause: unknown) => {
    store.close()
    throw cause
  })
  const localMemoryTimer = setInterval(() => {
    void refreshLocalSharedMemory()
  }, 10_000)
  localMemoryTimer.unref()
  const hosts = createHostAgentPool({
    localMaximum: () => agentSlots().hogwild,
    desktopMaximum: () => agentSlots().desktop,
    desktopAvailable: desktop.available,
    wait: signal => waitForHost(500, undefined, { signal }),
  })
  const runtime = createAgentRuntimeSource({
    automaticSelection,
    chooseProvider,
    configuredProvider: configuredProfile.provider,
    // Schedulers are sized for the ceiling, so raising Agent slots takes effect
    // without a restart. A permit still decides whether one may start.
    maximumActiveAgents: slotLimits.hogwildCeiling + slotLimits.desktopCeiling,
    roleReasoningEfforts: config.agent.reasoningEffort,
    repositoryReasoningEfforts: new Map(config.repositories.map(repository => [repository.github, repository.reasoningEffort ?? {}])),
    providers: {
      codex: createCircuitProtectedProvider({
        credential: agentProfile('codex').authentication,
        now,
        provider: handoffProvider(hosts.provider(createMaintenanceScopeProvider({ ...maintenanceAdmission, name: 'codex', reviewProofAuthority }), desktop.provider('codex'))),
        store,
      }),
      opencode: createCircuitProtectedProvider({
        credential: agentProfile('opencode').authentication,
        now,
        provider: handoffProvider(hosts.provider(createMaintenanceScopeProvider({
          ...maintenanceAdmission,
          name: 'opencode',
          reviewProofAuthority,
          environment: opencodeEnvironment.value,
        }), desktop.provider('opencode'))),
        store,
      }),
      agy: createCircuitProtectedProvider({
        credential: agentProfile('agy').authentication,
        now,
        provider: handoffProvider(hosts.provider(createMaintenanceScopeProvider({ ...maintenanceAdmission, name: 'agy', reviewProofAuthority }), desktop.provider('agy'))),
        store,
      }),
    },
    selection: store.getAgentSelection,
  })
  const profile = runtime().profile
  options.logger.info(`Agent provider: ${profile.provider} with ${profile.roles.adversarial_review.model}.`)
  const startedAt = now().toISOString()
  store.syncRepositories(config.repositories, startedAt)
  replaceServiceIncidents(store, startedAt, 'repository_rename', userDiscovery.renamed.map(renamed =>
    `${renamed.checkout}: the origin names ${renamed.origin}, but GitHub renamed it to ${renamed.current}. No Agent sees it. Run: git -C ${renamed.checkout} remote set-url origin https://github.com/${renamed.current}.git, then restart the service.`))
  const routineMapping = retireUnmappedRoutines({
    now,
    repositories: config.repositories,
    unresolved: unresolvedRepositories,
    store,
  })
  routineMapping.retired.forEach(({ repository, names }) =>
    options.logger.info(`${repository}: retired ${names.length} routines, because the repository has no enabled Repository mapping: ${names.join(', ')}.`))
  if (config.mutationsEnabled) {
    const recovered = store.recoverInterruptedAgentTasks(startedAt)
    if (recovered > 0)
      options.logger.info(`Recovered ${recovered} interrupted agent tasks.`)
    // Repositories GitHub is answering again get back the recovery budget an
    // outage spent, before the first pass decides what to requeue.
    const stale = store.resolveStaleTaskIncidents(startedAt)
    if (stale > 0)
      options.logger.info(`Closed ${stale} incidents whose task can no longer run.`)
    const freed = store.restoreOutageRecoveryBudget(startedAt)
    if (freed > 0)
      options.logger.info(`Restored the recovery budget of ${freed} tasks that a GitHub outage exhausted.`)
    const retried = store.retryRecoverableWorkerFailures(startedAt)
    if (retried > 0)
      options.logger.info(`Retried ${retried} tasks after recoverable controller failures were repaired.`)
  }
  // A repository the App cannot reach is answered with Harlan's own account.
  const actorLogin = (repository: RepositoryMapping): string => repository.githubAccount?.login ?? (repository.authentication === 'user'
    ? userLogin
    : AGENT_ACTOR_LOGIN)
  // The release policy picks the release author, never discovery. See createPackageReleaseSource.
  const releaseActorLogin = (repository: RepositoryMapping): string | null => {
    if (!userLoginKnown || !canReleasePackages(repository))
      return null
    return repository.release?.credential._tag === 'User'
      ? userLogin
      : actorLogin(repository)
  }
  const appTokens = createGitHubAppTokenProvider({
    appId: config.github.appId,
    privateKey: options.githubPrivateKey,
    resolveRenamedRepository: async (repository) => {
      const resolved = await userAccess.readRepository(repository)
      // A redirect alone grants no App access. Require the current repository
      // in the same allowed installation discovery before minting its token.
      return installedRepositories.find(installed => installed.github.toLowerCase() === resolved?.github.toLowerCase())?.github
    },
  })
  const releaseResponseCache = createGitHubResponseCache()
  const usesUserToken = (repository: string): boolean => userRepositoryNames.has(repository.toLowerCase())
  const rawUserTokens = createUserTokenProvider({
    readToken: signal => userAccess.token(signal),
  })
  // A rate limited quota refuses its credentials until GitHub resets it, so a
  // held installation spends no request and the System pane names it.
  const rateLimits = createGitHubRateLimitGate({ now })
  const requestCounts = createGitHubRequestCounts({
    now,
    report: report => options.logger.info(`GitHub requests: ${JSON.stringify(report)}`),
  })
  const userQuota = (): GitHubQuota => ({ _tag: 'User', login: userLogin })
  const userTokens = requestCounts.tokens(rateLimits.guard(rawUserTokens, userQuota), userQuota)
  const accountFor = (name: string) => config.repositories.find(repository => repository.github.toLowerCase() === name.toLowerCase())?.githubAccount
  const repositoryQuota = (repository: string): GitHubQuota => {
    const account = accountFor(repository)
    return account !== undefined
      ? { _tag: 'User', login: account.login }
      : usesUserToken(repository)
        ? userQuota()
        : { _tag: 'Installation', owner: repository.split('/')[0] ?? repository }
  }
  const routedTokens = requestCounts.tokens(rateLimits.guard(createGitHubAccountTokenProvider({
    fallback: createRoutedTokenProvider({ app: appTokens, user: rawUserTokens, usesUserToken }),
    account: accountFor,
    readToken: readGitHubAccountToken,
    readLogin: readGitHubAccountLogin,
    now,
  }), repositoryQuota), repositoryQuota)
  // Write authority belongs at the credential boundary. Every current and
  // future mutation needs one of these write credentials before it can leave.
  const gatedTokens = (source: GitHubTokenProvider): GitHubTokenProvider => createGitHubWriteGate({
    mayWrite: github => store.mayWriteRepository(github),
    source,
  })
  const tokens = gatedTokens(routedTokens)
  const mediaSource = createGitHubMediaSource({ tokens: routedTokens, fetch: globalThis.fetch })
  const legacyUserTokens = gatedTokens(userTokens)
  const github = createGitHubSource({
    actorLogin,
    tokens,
    issueCutoff: config.issueCutoff,
    isPublishedFollowUpIssue: store.isPublishedFollowUpIssue,
  })
  const pullRequestStatuses = createPullRequestStatusController({
    github,
    now,
    repositories: config.repositories,
  })
  const externalWatch = createReloadableExternalWatchController({
    watches: config.externalRepositories,
    issueCutoff: config.issueCutoff,
    now,
  })
  const reloadConfigPath = options.configPath
  const reloadExternalWatches = reloadConfigPath === undefined
    ? undefined
    : createExternalWatchReload({
        configPath: reloadConfigPath,
        externalWatch,
        logger: options.logger,
        now,
      })
  // Ephemeral: what each running agent is doing right now, never persisted.
  const activityLog = createAgentActivityLog()
  const workerGithub = createGitHubAgentSource({
    actorLogin,
    legacyActor: { login: userLogin, tokens: legacyUserTokens },
    ownAppId: config.github.appId,
    publicText,
    tokens,
  })
  const workerGitHubEvidence = createRoutineGitHubEvidenceSource({ tokens: routedTokens, now, jobs: workerGithub })
  // Pull request triage classifies at observation time, before the planner
  // queues anything. Without the classification service it still runs: the
  // path rule decides, and a prose-only pull request falls back to a full
  // Review.
  const classification = options.classification === undefined
    ? null
    : createClassificationSource({
        client: jev({
          accountId: options.classification.accountId,
          apiToken: options.classification.apiToken,
          ...(options.classification.gatewayId === undefined
            ? {}
            : { gatewayId: options.classification.gatewayId }),
          model: options.classification.model,
        }),
      })
  const contributorPilot = (() => {
    if (config.contributorAnalysisRepository === undefined)
      return undefined
    const repository = config.repositories.find(entry => entry.github.toLowerCase() === config.contributorAnalysisRepository?.toLowerCase())
    if (classification === null || repository?.ownership !== 'owned' || !repository.enabled
      || !config.triggers.includes('github') || config.storage.path === ':memory:') {
      options.logger.error('Contributor analysis needs durable storage, Classification, and an enabled owned GitHub repository.')
      return undefined
    }
    const pilot = createContributorAnalysis({
      repository: repository.github,
      storage: openContributorAnalysisStore(join(dirname(config.storage.path), 'contributor-analysis.sqlite')),
      source: createPublicContributorSource({ repository: repository.github, fetch: globalThis.fetch }),
      analyze: createContributorAnalysisModel(classification),
      mayRun: () => store.getAgentControl()._tag === 'Running'
        && restartAllowsTaskClaims(store.getRestartRequest()) && !store.isRepositoryPaused(repository.github),
      eligible: candidate => (candidate.kind === 'issue'
        ? repository.issueWork
        : repository.pullRequestReview && store.getSelectionMode() === 'auto')
      && !repository.writablePullRequestAuthors.some(login => login.toLowerCase() === candidate.account.login.toLowerCase())
      && !store.isItemDismissed(repository.github, candidate.kind, candidate.number),
      now,
    })
    const poller = createPoller({
      intervalMilliseconds: 10 * 60_000,
      timeoutMilliseconds: 60_000,
      poll: pilot.poll,
      onError: error => options.logger.error('Contributor analysis', error),
    })
    return { pilot, poller }
  })()
  const reportCheckRun = createReviewCheckRunReport(store, now)
  const findingThreads: ReviewFindingThreadMirror = {
    source: workerGithub,
    report: createReviewFindingThreadsReport(store, now),
  }
  const refreshSelectedThreads = (signal: AbortSignal, taskId?: string, hold?: (selection: { repository: string, pullRequestNumber: number }, reason: string) => void) => refreshLoggedFindingThreads(store, (repository, number) => {
    const mapping = config.repositories.find(mapping => mapping.github === repository && mapping.enabled)
    return mapping === undefined
      ? Promise.resolve(err('Repository policy does not authorize this pull request branch.'))
      : workerGithub.listReviewFindingThreads(mapping, number, signal)
  }, now().toISOString(), taskId, hold)
  const findingThreadSync = createFindingThreadSyncController({
    store,
    readPullRequest: github.getPullRequest,
    mirror: findingThreads,
    now,
    workerId: randomUUID(),
    controls: () => releaseWebhookReady && userLoginKnown,
  })
  const pullRequestTriage = createPullRequestTriageController({
    classification,
    github: workerGithub,
    now,
    pathRuleShadow: config.pathRuleShadow,
    reportCheckRun,
    store,
  })
  // Issue triage classification runs only when the configuration sets a band
  // or the Discussion route: without either the Agent turn keeps every route,
  // and evaluate-issue-triage names the band worth trying.
  const issueClassification = createIssueClassificationController({
    classification,
    band: config.classification._tag === 'Enabled'
      ? config.classification.issueTriageBand
      : null,
    discussion: config.classification._tag === 'Enabled'
      ? config.classification.issueDiscussion
      : { _tag: 'Off' },
    github: workerGithub,
  })
  const mutationSchedulers = await (async () => {
    if (!config.mutationsEnabled)
      return undefined
    const controllerRoot = join(dirname(config.storage.path), 'worktrees')
    const publicationRemote = createGitPublicationRemote({
      github,
      forkWorkflowTokens: gatedTokens(userTokens),
      pullRequests: createGitHubPullRequestPublisher({
        publicText,
        tokens,
        uploadAsset: createUserAssetUploader({
          token: signal => userAccess.token(signal),
        }),
      }),
      root: controllerRoot,
      routineIssueSource: store.getRoutineIssueSource,
      tokens,
    })
    const worktrees = createConflictWorktreeManager({
      gitIdentity: options.gitIdentity,
      root: controllerRoot,
      tokens,
    })
    const workspaces = createAgentWorkspaceManager({ root: controllerRoot, tokens })
    const fixWorktrees = createReviewFixWorktreeManager({ gitIdentity: options.gitIdentity, root: controllerRoot, tokens })
    const baselineWorktrees = createBaselineRepairWorktreeManager({ gitIdentity: options.gitIdentity, root: controllerRoot, tokens })
    const issueWorktrees = createIssueWorktreeManager({ gitIdentity: options.gitIdentity, root: controllerRoot, tokens })
    const sharedPermits = createAgentPermitPool(() => {
      const capacity = hosts.read()
      const desktopUsable = desktop.available() || capacity.desktopActive > 0
      return capacity.localMaximum + (desktopUsable ? capacity.desktopMaximum : 0)
    })
    /**
     * Whether a scheduler may start another agent Task right now.
     *
     * Pause is a person's decision. Capacity is the account's. Automatic
     * selection stops here when no Agent provider may spend its window, so the
     * service waits for the reset instead of starting work it cannot pay for.
     * Active agents and controller Publications finish either way.
     */
    const canClaim = (): boolean => {
      if (store.getAgentControl()._tag !== 'Running')
        return false
      if (!restartAllowsTaskClaims(store.getRestartRequest()))
        return false
      const selection = store.getAgentSelection()
      if (selection._tag === 'Automatic')
        return chooseProvider(selection.order) !== null
      const current = runtime().profile
      return hasSpendableCapacity(capacity.read(current.provider, current.roles.routine_scan.model), config.agent.reservePercent[current.provider]) && store.providerCanStart({
        provider: current.provider,
        credential: current.authentication,
        ...(current.provider === 'opencode' || (selection._tag === 'Pinned' && selection.model !== null)
          ? { model: current.roles.routine_scan.model }
          : {}),
        at: now().toISOString(),
      })
    }
    /**
     * Writes the Running label as the scheduler takes and gives up a lease.
     *
     * A person deciding what to open next reads a list of issues and pull
     * requests, not a list of comments, and an issue carries no progress
     * comment at all while triage or issue work runs. The write never blocks
     * the agent: a label that failed to land is worth an Incident, not a Task.
     *
     * The clear takes off the Running label alone. A settled Review stamps its
     * verdict just before its Task settles, and a blanket clear would wipe it.
     *
     * Each write starts its deadline after the queue wait.
     * Its deadline still bounds slow GitHub operations.
     */
    const labelDeadline = (): AbortSignal => AbortSignal.timeout(30_000)
    const labelWrite = (label: string, write: Promise<Result<void, string>>): void => {
      void write
        .then((result) => {
          if (result._tag === 'Err')
            options.logger.error(`${label}: ${result.error}`)
        })
        .catch((error: unknown) => options.logger.error(error))
    }
    const stampRunningLabel = (task: object): void => {
      const item = agentLabelItem(task)
      if (item === undefined)
        return
      labelWrite(`${item.repositoryMapping.github}#${item.itemNumber}: Running label`, workerGithub.stampAgentLabel(item.repositoryMapping, item.itemNumber, 'RUNNING', labelDeadline))
    }
    const settleTask = (taskId: string, task: object): void => {
      activityLog.clear(taskId)
      const item = agentLabelItem(task)
      if (item === undefined)
        return
      labelWrite(`${item.repositoryMapping.github}#${item.itemNumber}: Running label`, workerGithub.clearRunningLabel(item.repositoryMapping, item.itemNumber, labelDeadline))
    }
    const validateMapping = async (mapping: RepositoryMapping) => {
      const validated = await validateRepositoryMappings({
        ...config,
        repositories: [mapping],
      })
      if (validated._tag === 'Err')
        return err(validated.error.map(issue => `${issue.path}: ${issue.message}`).join(' '))
      const current = validated.value.repositories[0]
      return current === undefined
        ? err('Repository mapping disappeared during validation.')
        : ok(current)
    }
    const canClaimIssueWork = (): boolean => canClaim()
      && (store.getSelectionMode() === 'manual' || store.countOpenPullRequests() < config.maxOpenPullRequests)
    const issueWorkWorker = withGitHubWritePreflight({
      accesses: ['item_write', 'contents_write'],
      source: tokens,
      worker: createIssueWorkWorker({
        github: workerGithub,
        githubEvidence: workerGitHubEvidence,
        activityLog,
        claudeHome: agentContext.value.claudeHome,
        ...(diagramReference === null
          ? {}
          : { diagramReference }),
        now,
        runtime,
        store,
        validateMapping,
        worktrees: issueWorktrees,
      }),
    })
    const conflictWorker = withGitHubWritePreflight({
      accesses: ['item_write', 'contents_write'],
      source: tokens,
      worker: createConflictWorker({
        activityLog,
        claudeHome: agentContext.value.claudeHome,
        github,
        now,
        runtime,
        store,
        worktrees,
        validateMapping,
      }),
    })
    const nativeReviews: NativeReviewMirror = {
      publisher: workerGithub,
      readFindings: store.readReviewFindings,
      report: (repository, result) => {
        if (result._tag === 'Err')
          options.logger.error(`${repository}: native Review failed: ${result.error}`)
      },
    }
    const reviewStatus = createReviewStatusController({
      nativeReviews,
      checkRuns: { publisher: workerGithub, report: reportCheckRun },
      commentControls: webhookControls.available,
      loggedFindings: store,
      loggedFindingControls: webhookControls.available,
      github: workerGithub,
      leaseMilliseconds: 2 * 60_000,
      now,
      store,
      workerId: randomUUID(),
    })
    const subjectWorkerOptions = {
      allowedAuthors: config.github.allowedOwners,
      mediaSource,
      activityLog,
      claudeHome: agentContext.value.claudeHome,
      github: workerGithub,
      now,
      onProgressPublishFailure: (task: ClaimedAgentTask, reason: string) => {
        // A subject that moved on is the ordinary end of a status comment, so
        // it is logged and never raised. A fresh Review already covers the new
        // head commit, and there is nothing for a person to do.
        if (isSubjectMovedReason(reason)) {
          options.logger.info(`${task.repository}: the pull request moved on before its status update, the review continues`)
          return
        }
        options.logger.error(`${task.repository}: status update failed, the review continues: ${reason}`)
        if (!store.mayWriteRepository(task.repository))
          return
        const failure = classifyFailure({ message: reason })
        store.recordIncident({
          scope: {
            _tag: 'Task',
            taskId: task.id,
            repository: task.repository,
            itemNumber: null,
          },
          kind: failure.kind,
          severity: 'warning',
          operation: 'review_status_comment',
          message: reason,
          recovery: { _tag: 'OnNextOperation' },
          at: now().toISOString(),
        })
      },
      onProgressPublishSuccess: (task: ClaimedAgentTask) => {
        store.resolveIncidents(
          {
            _tag: 'Task',
            taskId: task.id,
            repository: task.repository,
            itemNumber: null,
          },
          now().toISOString(),
          'review_status_comment',
        )
      },
      preflightRepair: (repository: string, signal: AbortSignal) => preflightGitHubWriteAccess(tokens, repository, ['contents_write'], signal),
      store,
      runtime,
      status: reviewStatus,
      triageStatus: createIssueTriageCommentController({
        github: workerGithub,
        leaseMilliseconds: 2 * 60_000,
        now,
        store,
        workerId: randomUUID(),
      }),
      workspaces,
    }
    const { items: permits, routines: routinePermits } = createRoutinePermitPools(sharedPermits, () =>
      config.triggers.includes('routine') && canClaim() && store.hasOverdueRoutineRun(now().toISOString()))
    return {
      repairRecovery: createRepairRecoveryController({
        store,
        github: workerGithub,
        validateMapping,
        permits,
        canClaim,
        acquireHost: hosts.tryAcquireLocal,
        now,
        workerId: randomUUID(),
        onError: error => options.logger.error(error),
        worktrees: createRepairRecoveryWorktreeManager({
          gitIdentity: options.gitIdentity,
          root: controllerRoot,
          tokens,
          runChecks: (path, paths, signal) => runRepairRecoveryChecks(path, paths, signal, runMaintenanceCommand),
          confirmRegression: (path, paths, signal) => confirmRepairRecoveryRegression(path, paths, signal, runMaintenanceCommand),
          runCommand: runMaintenanceCommand,
          recordChecks: (task, checks) => store.recordRepairReport({
            taskId: task.id,
            workerId: task.state.workerId,
            fence: task.state.fence,
            at: now().toISOString(),
            summary: `Recovered selected finding: ${task.pickup!.finding.summary}`,
            checks,
          }),
        }),
      }),
      approvals: createApprovalController({
        reviewApprovalControls: repository => webhookControls.available(repository.github),
        checkboxApprovals: store,
        github: workerGithub,
        now,
        store,
      }),
      autoMerge: createAutoMergeController({
        changedLines: createGitHubChangedLines({ tokens: routedTokens }),
        merger: createGitHubPullRequestMerger({ tokens }),
        now,
        policy: config.autoMerge,
        report: (event) => {
          if (event._tag === 'Retargeted') {
            options.logger.info(`${event.repository}#${event.pullRequestNumber}: the parent merged. The stack now targets the default branch.`)
            return
          }
          if (event._tag === 'AutoMergeEnabled') {
            options.logger.info(`${event.repository}#${event.pullRequestNumber}: GitHub auto-merge is enabled. GitHub merges it when its checks pass.`)
            store.resolveIncidents({ _tag: 'Repository', repository: event.repository }, now().toISOString(), 'auto_merge')
            return
          }
          if (event._tag === 'Merged') {
            options.logger.info(`${event.repository}#${event.pullRequestNumber}: merged ${event.sha.slice(0, 12)}, because GitHub had nothing left to wait for.`)
            store.resolveIncidents({ _tag: 'Repository', repository: event.repository }, now().toISOString(), 'auto_merge')
            return
          }
          options.logger.error(`${event.repository}#${event.pullRequestNumber}: GitHub refused auto-merge: ${event.reason}`)
          recordServiceIncident(store, now().toISOString(), 'auto_merge', event.reason, { _tag: 'Repository', repository: event.repository })
        },
        store,
      }),
      baselineRepairs: Array.from({ length: profile.maximumActiveAgents }, () => createTaskScheduler({
        canClaim,
        claim: store.claimNextBaselineRepairTask,
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 45 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        store,
        worker: withGitHubWritePreflight({
          accesses: ['item_write', 'contents_write'],
          source: tokens,
          worker: createBaselineRepairWorker({
            activityLog,
            classification,
            claudeHome: agentContext.value.claudeHome,
            github: workerGithub,
            inspectWorkspace: inspectWorkspaceFiles,
            now,
            runtime,
            store,
            validateMapping,
            worktrees: baselineWorktrees,
          }),
        }),
        workerId: randomUUID(),
      })),
      routines: createRoutineTaskScheduler({
        // A manual choice checks its own provider. It cannot reopen the global Queue.
        canClaim: () => store.getAgentControl()._tag === 'Running' && restartAllowsTaskClaims(store.getRestartRequest()),
        store,
        canStartAgent: (selection, at) => selection === undefined
          ? canClaimRoutineRun(canClaim(), config.triggers, store, at, rateLimits.read().length === 0)
          : hasSpendableCapacity(capacity.read(selection.provider, selection.model ?? agentProfile(selection.provider).roles.routine_scan.model), config.agent.reservePercent[selection.provider])
            && store.providerCanStart({
              provider: selection.provider,
              credential: agentProfile(selection.provider).authentication,
              model: selection.model ?? agentProfile(selection.provider).roles.routine_scan.model,
              at,
            }),
        complete: store.completeRoutineRun,
        fail: store.failRoutineRun,
        heartbeat: store.heartbeatRoutineRun,
        intervalMilliseconds: 5_000,
        // A scan reads a whole repository, so it gets the same room as a review.
        leaseMilliseconds: 45 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits: routinePermits,
        // GitHub writes remain controller-owned. Sentry propose runs may resolve verified fixes.
        worker: createRoutineScanWorker({
          github,
          serviceEvidence: store,
          publicRepositories,
          serviceUpdate: options.serviceUpdate.read,
          activityLog,
          githubEvidence: workerGitHubEvidence,
          logger: {
            error: message => options.logger.error(message),
            info: message => options.logger.info(message),
          },
          now,
          runtime,
          store,
          workspaces,
        }),
        workerId: randomUUID(),
      }),
      // A Release note draft is optional. It shares the Routine permits, so it never takes an Item slot.
      releaseNotes: createWorkerTaskScheduler({
        canClaim,
        claim: store.claimNextReleaseNote,
        complete: store.completeReleaseNote,
        fail: store.failReleaseNote,
        heartbeat: store.heartbeatReleaseNote,
        intervalMilliseconds: 30_000,
        leaseMilliseconds: 30 * 60_000,
        now,
        onError: error => options.logger.error(error),
        permits: routinePermits,
        worker: createReleaseNoteWorker({
          activityLog,
          repository: github => config.repositories.find(mapping => mapping.github === github),
          now,
          runtime,
          store,
          workspaces,
        }),
        workerId: randomUUID(),
      }),
      issues: Array.from({ length: profile.maximumActiveAgents }, () => createWorkerTaskScheduler({
        canClaim,
        claim: store.claimNextIssueTriageTask,
        complete: store.completeWorkerTask,
        fail: store.failWorkerTask,
        heartbeat: store.heartbeatWorkerTask,
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 20 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        worker: withGitHubWritePreflight({
          accesses: ['item_write'],
          source: tokens,
          worker: createIssueTriageWorker({ ...subjectWorkerOptions, githubEvidence: workerGitHubEvidence }),
        }),
        workerId: randomUUID(),
      })),
      publications: createPublicationScheduler({
        intervalMilliseconds: 2_000,
        leaseMilliseconds: 2 * 60_000,
        now,
        onError: error => options.logger.error(error),
        store,
        publisher: publicationRemote,
        beforeAuthorize: (command, signal) => refreshSelectedThreads(signal, command.taskId),
        workerId: randomUUID(),
      }),
      reviewStatuses: createReviewStatusScheduler({
        nativeReviews,
        checkRuns: { publisher: workerGithub, report: reportCheckRun },
        github: workerGithub,
        intervalMilliseconds: 2_000,
        leaseMilliseconds: 2 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onFailure: (repository, pullRequestNumber, reason) => {
          if (isSubjectMovedReason(reason)) {
            options.logger.info(`${repository}#${pullRequestNumber}: the pull request moved on before its terminal Review comment`)
            return
          }
          options.logger.error(`${repository}#${pullRequestNumber}: terminal Review Publication failed: ${reason}`)
          recordServiceIncident(store, now().toISOString(), 'review_status_publication', reason, { _tag: 'Repository', repository })
        },
        // A repository that publishes again is publishing, so its earlier
        // refusal is over. Another pull request still failing there raises its
        // own Incident on its next attempt, seconds later.
        onPublished: (repository) => {
          store.resolveIncidents({ _tag: 'Repository', repository }, now().toISOString(), 'review_status_publication')
        },
        store,
        workerId: randomUUID(),
      }),
      repairs: Array.from({ length: profile.maximumActiveAgents }, () => createTaskScheduler({
        canClaim,
        claim: async (workerId, _at, leaseMilliseconds, signal) => {
          const held: Array<{ repository: string, pullRequestNumber: number }> = []
          await refreshSelectedThreads(AbortSignal.any([
            signal,
            AbortSignal.timeout(25_000),
          ]), undefined, (selection, reason) => {
            held.push(selection)
            options.logger.error(`${selection.repository}#${selection.pullRequestNumber}: ${reason}`)
          })
          return signal.aborted
            ? null
            : store.claimNextReviewFixTask(workerId, now().toISOString(), leaseMilliseconds, held)
        },
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 45 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        store,
        worker: withGitHubWritePreflight({
          accesses: ['item_write', 'contents_write'],
          source: tokens,
          worker: createReviewFixWorker({
            mediaSource,
            activityLog,
            claudeHome: agentContext.value.claudeHome,
            github: workerGithub,
            now,
            onProgressPublishFailure: subjectWorkerOptions.onProgressPublishFailure,
            runtime,
            status: reviewStatus,
            store,
            async syncFindingThreads(task, signal) {
              const target = { repository: task.repository, pullRequestNumber: task.pullRequestNumber, headSha: task.pullRequest.headSha }
              const synced = await findingThreadSync.run(AbortSignal.any([
                signal,
                AbortSignal.timeout(15_000),
              ]), target)
                .catch((error: unknown) => {
                  options.logger.error(`${task.repository}#${task.pullRequestNumber}: finding thread sync failed: ${String(error)}`)
                  return []
                })
              for (const { outcome } of synced) {
                if (outcome._tag === 'Failed')
                  options.logger.error(`${task.repository}#${task.pullRequestNumber}: finding thread sync failed: ${outcome.message}`)
              }
            },
            validateMapping,
            worktrees: fixWorktrees,
          }),
        }),
        workerId: randomUUID(),
      })),
      reviews: Array.from({ length: profile.maximumActiveAgents }, () => createWorkerTaskScheduler({
        canClaim,
        claim: store.claimNextAdversarialReviewTask,
        complete: store.completeReviewTask,
        fail: store.failWorkerTask,
        heartbeat: store.heartbeatWorkerTask,
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 45 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        worker: withGitHubWritePreflight({
          accesses: ['item_write'],
          source: tokens,
          worker: createReviewWorker({
            ...subjectWorkerOptions,
            changedLines: createGitHubChangedLines({ tokens: routedTokens }),
          }),
        }),
        workerId: randomUUID(),
      })),
      issueWork: Array.from({ length: profile.maximumActiveAgents }, () => createTaskScheduler({
        // New work waits while the open pull requests already need Harlan.
        // Manual Selection mode makes Harlan the throttle, so the count stops
        // counting: every pull request the agent opens was already selected.
        canClaim: canClaimIssueWork,
        claim: store.claimNextIssueWorkTask,
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 45 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        store,
        worker: issueWorkWorker,
        workerId: randomUUID(),
      })),
      // One permit per Batch. Its units run as sub agents under that permit,
      // each with its own Task lease and worktree, and each publishes the
      // moment it finishes.
      batches: Array.from({ length: profile.maximumActiveAgents }, () => {
        const batchWorkerId = randomUUID()
        return createBatchScheduler({
          canClaim,
          intervalMilliseconds: 5_000,
          leaseMilliseconds: 4 * 60 * 60_000,
          now,
          onError: error => options.logger.error(error),
          permits,
          store,
          worker: createBatchWorker({
            activityLog,
            canClaimIssueWork,
            claudeHome: agentContext.value.claudeHome,
            github: workerGithub,
            issueWork: issueWorkWorker,
            leaseMilliseconds: 45 * 60_000,
            logger: {
              error: message => options.logger.error(message),
              info: message => options.logger.info(message),
            },
            now,
            onTaskSettled: settleTask,
            onTaskStarted: stampRunningLabel,
            runtime,
            store,
            validateMapping,
            workerId: batchWorkerId,
            workspaces,
          }),
          workerId: batchWorkerId,
        })
      }),
      tasks: Array.from({ length: profile.maximumActiveAgents }, () => createTaskScheduler({
        canClaim,
        intervalMilliseconds: 5_000,
        leaseMilliseconds: 10 * 60_000,
        now,
        onError: error => options.logger.error(error),
        onTaskStarted: stampRunningLabel,
        onTaskSettled: settleTask,
        permits,
        store,
        worker: conflictWorker,
        workerId: randomUUID(),
      })),
    }
  })().catch((error) => {
    store.close()
    throw error
  })
  const followUpIssuePublisher = createGitHubIssuePublisher({ publicText, tokens: routedTokens })
  const candidateIssues = createCandidateIssueController({
    github: createGitHubIssuePublisher({ publicText, tokens: routedTokens }),
    now,
    store,
    workerId: randomUUID(),
  })
  const routineReports = createRoutineReportController({
    canPublish: () => rateLimits.read().length === 0,
    github: createGitHubIssuePublisher({ publicText, tokens: routedTokens }),
    now,
    // The dashboard origins name the Service's own hosts. A run log never links them.
    privateHosts: [
      config.server.allowedOrigin,
      ...config.server.browserOrigins ?? [],
    ]
      .flatMap(origin => URL.canParse(origin)
        ? [new URL(origin).hostname]
        : []),
    store,
    workerId: randomUUID(),
  })
  const refreshRepositoryReviewGates = async (repository: RepositoryMapping, signal: AbortSignal): Promise<Result<void, string>> => {
    const baseline = await retireObsoleteBaselineRepairs({
      github: workerGithub,
      now,
      repository,
      store,
    }, signal)
    if (baseline._tag === 'Err')
      options.logger.error(`Baseline repair: ${baseline.error}`)
    const settled = await refreshReviewGates({
      allowedAuthors: config.github.allowedOwners,
      github: workerGithub,
      now,
      preflightRepair: (name, refreshSignal) => preflightGitHubWriteAccess(tokens, name, ['contents_write'], refreshSignal),
      repositories: [repository],
      store,
    }, signal)
    settled.forEach((result) => {
      if (result._tag === 'Ok') {
        if ((result.value._tag === 'PublicationQueued' || result.value._tag === 'Unchanged') && result.value.baselineRepair !== undefined) {
          const repair = result.value.baselineRepair
          const detail = repair._tag === 'ActionRequired'
            ? `Baseline repair ${repair.taskId} is Action required, so the Review reads the red default branch: ${repair.reason}`
            : 'reason' in repair
              ? `no Baseline repair for the red default branch: ${repair.reason}`
              : repair._tag === 'Queued'
                ? `queued Baseline repair ${repair.taskId} for the red default branch.`
                : `Baseline repair ${repair.taskId} already covers the red default branch.`
          options.logger.info(`${result.value.repository}#${result.value.pullRequestNumber}: ${detail}`)
        }
        if (result.value._tag === 'PublicationQueued')
          options.logger.info(`${result.value.repository}#${result.value.pullRequestNumber}: queued the ${result.value.outcome} Review status.`)
        else if (result.value._tag === 'Superseded')
          options.logger.info(`${result.value.repository}#${result.value.pullRequestNumber}: the head commit moved, so the prior Review was left alone.`)
        else if (result.value._tag === 'Retired')
          options.logger.info(`${result.value.repository}#${result.value.pullRequestNumber}: ${result.value.reason} The Review left the refresh list.`)
      }
      else {
        options.logger.error(`Waiting review: ${result.error}`)
      }
    })
    if (signal.aborted)
      return err('Review gate refresh was aborted.')
    const messages = [
      ...(baseline._tag === 'Err'
        ? [baseline.error]
        : []),
      ...settled.flatMap(result => result._tag === 'Err'
        ? [result.error]
        : []),
    ]
    const scope = { _tag: 'Repository' as const, repository: repository.github }
    const at = now().toISOString()
    messages.forEach(message => recordServiceIncident(store, at, 'review_gate_refresh', message, scope))
    store.resolveIncidents(scope, at, 'review_gate_refresh', messages)
    return messages.length === 0
      ? ok(undefined)
      : err(messages.join('\n'))
  }
  const reservationPilot = config.triggers.includes('github')
    ? config.repositories.find(repository => repository.github.toLowerCase() === reservationPilotRepository
      && repository.enabled && repository.ownership === 'owned' && repository.defaultBranch === 'main')
    : undefined
  const readReservationEvidence = createReservationSource({ tokens: routedTokens, fetch: globalThis.fetch })
  const reservationPoll: PollerOptions[] = reservationPilot === undefined
    ? []
    : [
        {
          intervalMilliseconds: reservationObservationIntervalMs,
          timeoutMilliseconds: 35_000,
          async poll(signal) {
            const observation = await readReservationEvidence(reservationPilot, signal)
              .then(evidence => observeMergeReservation(evidence, now()))
              .catch((error: unknown) => {
                if (!signal.aborted) {
                  options.logger.error(`NuxtSEO reservation observation: ${error instanceof Error
                    ? error.message
                    : 'The observation failed.'}`)
                }
                return unavailableReservationObservation(now())
              })
            if (!signal.aborted)
              store.recordReservationObservation(observation)
          },
          onError: error => options.logger.error(error),
        },
      ]
  const poller = createIndependentPollers([
    {
      intervalMilliseconds: config.pollIntervalSeconds * 1_000,
      timeoutMilliseconds: Math.max(5 * 60_000, config.pollIntervalSeconds * 4_000),
      poll: async (signal) => {
        const recordPassIncidents = createPassIncidentRecorder({ store, now, signal })
        // Cleared here and written only by the guard below, so a pass where every
        // step answered normally resolves the last pass's defects.
        recordPassIncidents('poll_pass', [])
        recordPassIncidents('github_rate_limit', rateLimits.active())
        const passDefects: string[] = []
        const passStepOptions = {
          signal,
          onDefect: (name: string, reason: string) => {
            options.logger.error(`${name}: ${reason}`)
            passDefects.push(`${name}: ${reason}`)
            recordPassIncidents('poll_pass', passDefects)
          },
        }
        const guarded = <T>(step: string, run: () => T | Promise<T>, fallback: T): Promise<T> =>
          runPassStep(step, run, fallback, passStepOptions)
        const guardedResult = <T>(step: string, run: () => T | Promise<T>): Promise<Result<T, string>> =>
          runPassStepResult(step, run, passStepOptions)
        // A Failed Task recovers on every pass, not only at start. Waiting for a
        // restart is what kept a transient GitHub reject holding a review down
        // for a whole day.
        if (config.mutationsEnabled) {
          const retried = await guarded('Task recovery', () => {
            store.resolveStaleTaskIncidents(now().toISOString())
            return store.retryRecoverableWorkerFailures(now().toISOString())
          }, 0)
          if (retried > 0)
            options.logger.info(`Requeued ${retried} tasks after recoverable failures.`)
        }
        // Routines answer a clock, so they are read and planned on the same pass
        // that observes GitHub. A repository declares its own schedule, and the
        // spec is read at the default branch commit only.
        const routineFailures: string[] = []
        const syncedRoutines = !config.triggers.includes('routine')
          ? []
          : await guarded('Routine spec sync', () => Promise.all(config.repositories
              .filter(repository => repository.enabled)
              .map(async repository => ({
                repository: repository.github,
                outcome: await syncRepositoryRoutines(repository, { github, store, now, signal }),
              }))), [])
        if (signal.aborted)
          return
        syncedRoutines.forEach(({ repository, outcome }) => {
          if (outcome._tag === 'Refused')
            routineFailures.push(`${repository}: the Routine spec was refused. ${outcome.reason}`)
          if (outcome._tag === 'Unread')
            routineFailures.push(`${repository}: the Routine spec could not be read. ${outcome.reason}`)
          // A repository that never declared a Routine has nothing to report. One
          // whose spec disappeared just lost its schedule, so it does.
          if (outcome._tag === 'Absent' && outcome.retired.length > 0)
            routineFailures.push(`${repository}: ${ROUTINE_SPEC_PATH} is gone, so ${outcome.retired.length} routines were retired: ${outcome.retired.join(', ')}.`)
          if (outcome._tag === 'Synced' && outcome.routines.length > 0)
            options.logger.info(`${repository}: ${outcome.routines.length} routines declared.`)
        })
        if (!config.triggers.includes('github')) {
          const observedAt = now().toISOString()
          syncedRoutines.forEach(({ repository, outcome }) => recordRoutineOnlyRepositoryHealth({
            at: observedAt,
            outcome,
            repository,
            store,
          }))
        }
        recordPassIncidents('routine_spec', routineFailures)

        if (config.mutationsEnabled && config.triggers.includes('routine')) {
          const planned = await guarded('Routine planning', () => planRoutineRuns({ now, repositories: config.repositories, store }), { opened: [], skipped: [], unmapped: [] })
          planned.opened.forEach(run => options.logger.info(`${run.repository}: queued the ${run.name} routine for ${run.scheduledFor}.`))
          planned.skipped.forEach(run => options.logger.info(`${run.repository}: skipped the ${run.name} routine due at ${run.scheduledFor}.`))
          // Only a repository discovery could not settle reaches here. A settled
          // one had its Routines retired at start.
          recordPassIncidents('routine_unmapped', planned.unmapped.map(({ repository, names }) =>
            `${repository}: ${names.length} routines open no runs, because the repository has no enabled Repository mapping: ${names.join(', ')}. If GitHub answered for it at start, restart the service to retire them.`))
        }

        // Everything below answers a GitHub observation, so a routines-only
        // machine skips it and never reads or writes another machine's work.
        if (!config.triggers.includes('github'))
          return
        if (config.mutationsEnabled) {
          const synced = await guarded('Finding thread sync', () => findingThreadSync.run(signal), [])
          synced.forEach(({ repository, number, outcome }) => {
            if (outcome._tag === 'Failed')
              options.logger.error(`${repository}#${number}: finding thread sync failed: ${outcome.message}`)
            else if (outcome.posted > 0 || outcome.resolved > 0)
              options.logger.info(`${repository}#${number}: synced findings, ${outcome.posted} posted, ${outcome.resolved} resolved.`)
          })
        }
        if (config.mutationsEnabled && config.issueBatches) {
          const batches = await guarded('Batch planning', () => Promise.resolve(store.planBatches(now().toISOString())), [])
          batches.forEach(batch => options.logger.info(`${batch.repository}: opened a Batch for issues ${batch.issueNumbers.map(number => `#${number}`).join(', ')}.`))
        }
        const reruns = await guarded('Review rerun sync', () => syncOpenReviewRerunRequests(config.repositories, {
          allowedAuthors: config.github.allowedOwners,
          github,
          store,
          now,
          signal,
        }), [])
        reruns.forEach((result) => {
          if (result._tag === 'Err') {
            options.logger.error(`Review rerun command: ${result.error}`)
          }
          else {
            if (result.value.results.some(item => item._tag === 'Queued'))
              options.logger.info(`${result.value.repository}: queued work from a pull request command.`)
            result.value.results.forEach((item) => {
              if (item._tag === 'Stopped')
                options.logger.info(`${result.value.repository}#${item.pullRequestNumber}: stopped Review and follow-up Repair for ${item.headSha.slice(0, 7)} from a pull request command.`)
            })
          }
        })
        recordPassIncidents('review_rerun', reruns.flatMap(result => result._tag === 'Err'
          ? [result.error]
          : []))
        const snapshot = getDashboardSnapshot(now().toISOString())
        reportAgentCapacity(snapshot, {
          log: message => options.logger.info(message),
          record: messages => recordPassIncidents('agent_capacity', messages),
        })
        const statusSync = await guarded(
          'Pull request status sync',
          () => pullRequestStatuses.sync(snapshot, signal),
          { checked: 0, errors: [] },
        )
        statusSync.errors.forEach((error) => {
          options.logger.error(`Pull request status: ${error}`)
        })
        recordPassIncidents('pull_request_status', statusSync.errors)
        if (mutationSchedulers !== undefined) {
          if (config.triggers.includes('github') && config.webhook._tag === 'Enabled' && store.getAgentControl()._tag !== 'Paused') {
            await reconcilePackageReleasePass({
              repositories: config.repositories.filter(repository => releaseActorLogin(repository) !== null),
              mayPublish: repository => store.mayPublishPackageRelease(repository),
              guarded: guardedResult,
              record: recordPassIncidents,
              reconcile: async (repository) => {
                await reconcilePackageReleases({
                  repository,
                  webhookReady: releaseWebhookReady,
                  mayPublish: () => store.getAgentControl()._tag !== 'Paused' && store.mayPublishPackageRelease(repository.github),
                  store,
                  now: () => now().getTime(),
                  signal,
                  logger: {
                    error: message => options.logger.error(message),
                  },
                  source: assertLease => createPackageReleaseSource({
                    repository,
                    responseCache: releaseResponseCache,
                    actors: {
                      repository: {
                        login: actorLogin(repository),
                        tokens,
                      },
                      user: { login: userLogin, tokens: legacyUserTokens },
                    },
                    publicText,
                    signal,
                    now,
                    template: async () => {
                      const template = await workerGithub.getPullRequestTemplate(repository, signal)
                      if (template._tag === 'Err')
                        throw new Error(template.error)
                      return pullRequestTemplateBody(template.value)
                    },
                    review: (number, sha) => {
                      const eligible = store.listReviewGateRefreshes().find(run => run.repository === repository.github && run.pullRequestNumber === number && run.headSha === sha)
                      const review = store.storedReviewForHead(repository.github, number, sha)
                      return eligible !== undefined && review._tag === 'Current' && eligible.reviewRunId === review.run.id
                        ? review
                        : { _tag: 'None' }
                    },
                    assertLease,
                  }),
                })
              },
            })
          }
          const stopped = await guarded('Stopped review comments', () => publishStoppedReviews({
            github: workerGithub,
            now,
            reportCheckRun,
            repositories: config.repositories,
            store,
          }, signal), { results: [], remaining: 0 })
          // The list size, every pass. A sweep that reports three outcomes while
          // its list holds a hundred rows is invisible without this line.
          if (stopped.results.length > 0 || stopped.remaining > 0) {
            options.logger.info(stopped.remaining > 0
              ? `Stopped review comments: closed ${stopped.results.length} this pass, ${stopped.remaining} left for the next.`
              : `Stopped review comments: closed ${stopped.results.length}.`)
          }
          stopped.results.forEach((result) => {
            if (result._tag === 'Ok') {
              options.logger.info(result.value._tag === 'CommentGone'
                ? `${result.value.repository}#${result.value.pullRequestNumber}: the stopped review comment was deleted, so nothing was written.`
                : result.value._tag === 'Superseded'
                  ? `${result.value.repository}#${result.value.pullRequestNumber}: another writer took the comment, so it was left alone.`
                  : result.value._tag === 'Retired'
                    ? `${result.value.repository}#${result.value.pullRequestNumber}: ${result.value.reason} The publication retired.`
                    : `${result.value.repository}#${result.value.pullRequestNumber}: closed the stopped review comment.`)
            }
            else {
              options.logger.error(`Stopped review comment: ${result.error}`)
            }
          })
          recordPassIncidents('stopped_review_comment', stopped.results.flatMap(result => result._tag === 'Err'
            ? [result.error]
            : []))
          // File ticked follow-ups first, so the status pass below shows their issue links in the same pass.
          const followUpIssues = await guarded('Follow-up issues', () => publishFollowUpIssues({
            github: followUpIssuePublisher,
            store,
            now,
            workerId: 'follow-up-issue',
            actorLogin,
          }, signal), [])
          followUpIssues.forEach((result) => {
            if (result._tag === 'Ok')
              options.logger.info(`${result.value.repository}#${result.value.issueNumber}: filed a follow-up issue.`)
            else
              options.logger.error(`Follow-up issue: ${result.error}`)
          })
          recordPassIncidents('follow_up_issue', followUpIssues.flatMap(result => result._tag === 'Err'
            ? [result.error]
            : []))
          const findingErrors = await guarded('Logged finding status', () => publishLoggedFindingPickups({
            github: workerGithub,
            store,
            repositories: config.repositories,
            now,
            workerId: 'logged-finding-status',
            controls: webhookControls.available,
          }, signal), ['The finding status update failed.'])
          findingErrors.forEach(error => options.logger.error(error))
          const positions = await guarded('Queue position comments', () => publishQueuePositions({
            github: workerGithub,
            now,
            repositories: config.repositories,
            store,
          }, signal), [])
          positions.forEach((result) => {
            if (result._tag === 'Ok') {
              options.logger.info(result.value._tag === 'CommentGone'
                ? `${result.value.repository}#${result.value.pullRequestNumber}: the automated comment was deleted, so nothing was written.`
                : result.value._tag === 'Superseded'
                  ? `${result.value.repository}#${result.value.pullRequestNumber}: an agent claimed the Task, so the Queue position comment was left to it.`
                  : result.value._tag === 'Retired'
                    ? `${result.value.repository}#${result.value.pullRequestNumber}: ${result.value.reason} The publication retired.`
                    : result.value.queue._tag === 'Paused'
                      ? `${result.value.repository}#${result.value.pullRequestNumber}: the comment now reads that the repository is paused.`
                      : `${result.value.repository}#${result.value.pullRequestNumber}: the comment now reads Queue position ${result.value.queue.position} of ${result.value.queue.total}.`)
            }
            else {
              options.logger.error(`Queue position comment: ${result.error}`)
            }
          })
          recordPassIncidents('queue_position_comment', positions.flatMap(result => result._tag === 'Err'
            ? [result.error]
            : []))
        }
      },
      onError: error => options.logger.error(error),
    },
    {
    // Pending commands live locally. Quiet passes make no GitHub requests.
    // Delivery must keep its cadence when repository recovery is slow.
      intervalMilliseconds: 60_000,
      timeoutMilliseconds: 60_000,
      poll: async (signal) => {
        if (!config.mutationsEnabled || !config.triggers.includes('routine'))
          return
        const recordPassIncidents = createPassIncidentRecorder({ store, now, signal })
        const passDefects: string[] = []
        recordPassIncidents('routine_publication', [])
        const guarded = <T>(step: string, run: () => T | Promise<T>, fallback: T): Promise<T> =>
          runPassStep(step, run, fallback, {
            signal,
            onDefect: (name, reason) => {
              options.logger.error(`${name}: ${reason}`)
              passDefects.push(`${name}: ${reason}`)
              recordPassIncidents('routine_publication', passDefects)
            },
          })
        // Keep the existing bounded batches. One scan cannot file twenty issues at once.
        const filed = await guarded('Candidate issue publication', () => candidateIssues.publishPending(signal), [])
        filed.forEach((result) => {
          if (result._tag === 'Ok')
            options.logger.info(`${result.value.repository}#${result.value.issueNumber}: filed a routine proposal.`)
        })
        recordPassIncidents('candidate_issue', filed.flatMap(result => result._tag === 'Err'
          ? [result.error]
          : []))
        const reported = await guarded('Routine report publication', () => routineReports.publishPending(signal), [])
        recordPassIncidents('routine_report', reported.flatMap(result => result._tag === 'Err'
          ? [result.error]
          : []))
      },
      onError: error => options.logger.error(error),
    },
    ...reservationPoll,
  ])
  // Timer and webhook reads share one poller per repository, so they cannot overlap.
  // Each repository backs off independently when its reads fail.
  const repositoryPollers = new Map(config.repositories
    .filter(repository => repository.enabled && config.triggers.includes('github'))
    .map(repository => [
      repository.github.toLowerCase(),
      createRepositoryPoller({
        intervalMilliseconds: (repository.pollIntervalSeconds ?? config.pollIntervalSeconds) * 1_000,
        timeoutMilliseconds: repository.pollIntervalSeconds === undefined
          ? Math.max(5 * 60_000, config.pollIntervalSeconds * 4_000)
          : 60_000,
        poll: async (signal) => {
          const results = await reconcileAllRepositories([repository], {
            ...(mutationSchedulers === undefined
              ? {}
              : {
                  approvals: mutationSchedulers.approvals,
                  autoMerge: mutationSchedulers.autoMerge,
                  refreshReviewGates: refreshRepositoryReviewGates,
                  recoverRunnerIncidents: (mapping, recoverySignal) => resolveRecoveredRunnerIncidents({
                    repository: mapping,
                    github: workerGithub,
                    store,
                    now,
                  }, recoverySignal),
                }),
            // A read-only deployment runs no classification and settles nothing.
            mutationsEnabled: config.mutationsEnabled,
            ...(pullRequestTriage === null
              ? {}
              : { pullRequestTriage }),
            issueClassification,
            github,
            store,
            now,
            signal,
          })
          for (const result of results) {
            if (result._tag === 'Err')
              throw new Error(`${result.error.repository}: ${result.error.message}`)
            options.logger.info(`${result.value.repository}: observed ${result.value.subjects} open pull requests and issues.`)
          }
          store.reconcileRoutineCandidates(now().toISOString(), repository.github)
        },
        onError: error => options.logger.error(error),
      }, async (signal) => {
        if (config.mutationsEnabled && store.getAgentControl()._tag === 'Running'
          && restartAllowsTaskClaims(store.getRestartRequest())) {
          await runCompletionTask({
            repository,
            store,
            now,
            workerId: 'take-ownership',
            source: createCompletionSource({ tokens, fetch: globalThis.fetch }),
          }, signal)
        }
      }),
    ] as const))
  const externalPoller = createPoller({
    intervalMilliseconds: 5 * 60_000,
    poll: async (signal) => {
      const results = await externalWatch.poll(signal)
      results.forEach((result) => {
        if (result.error === undefined)
          options.logger.info(`${result.repository}: observed ${result.subjects} exact public issues.`)
        else
          options.logger.error(`${result.repository}: ${result.error}`)
      })
      if (results.some(result => result.error !== undefined))
        throw new Error('One or more external repository watches failed.')
    },
    onError: error => options.logger.error(error),
  })
  // Every claim of a Task takes a new fence, and each fence owns its own
  // worktree. Nothing removed the worktree a fenced out claim left behind, so
  // one retried Task could hold a dozen checkouts on disk for good.
  const worktreeSweeper = createPoller({
    intervalMilliseconds: 5 * 60_000,
    poll: async (signal) => {
      const recordSweepIncidents = createPassIncidentRecorder({ store, now, signal })
      const checkouts = [
        ...new Set(config.repositories.map(repository => repository.checkout)),
      ]
      const failures: string[] = []
      for (const checkout of checkouts) {
        const swept = await sweepAgentWorktrees({
          checkout,
          readLiveLeaseKeys: () => new Set(store.listActiveTaskLeases().map(agentWorktreeLeaseKey)),
        }, signal)
        if (swept._tag === 'Err') {
          options.logger.error(`Agent worktree sweep in ${checkout}: ${swept.error}`)
          failures.push(swept.error)
          continue
        }
        if (swept.value.removed.length > 0)
          options.logger.info(`${checkout}: removed ${swept.value.removed.length} agent worktrees that no task uses.`)
        swept.value.failures.forEach((failure) => {
          const message = `Could not remove agent worktree ${failure.branch}: ${failure.reason}`
          options.logger.error(message)
          failures.push(message)
        })
      }
      recordSweepIncidents('agent_worktree_sweep', failures)
    },
    onError: error => options.logger.error(error),
  })
  const dashboardShutdown = new AbortController()
  sessions = config.server.agentSessions === true
    ? createSessionController({
        path: join(dirname(config.storage.path), 'desktop-sessions.json'),
        now,
        availableSlots: (host) => {
          if (!restartAllowsTaskClaims(store.getRestartRequest()))
            return 0
          return host === 'desktop'
            ? Math.max(0, agentSlots().desktop - hosts.read().desktopActive)
            : Math.max(0, agentSlots().hogwild - hosts.read().localActive)
        },
      })
    : undefined
  const browserAuth = config.storage.path !== ':memory:' && new URL(config.server.allowedOrigin).protocol === 'https:'
    ? createBrowserAuthorities({
        directory: join(dirname(config.storage.path), 'browser-auth'),
        origin: config.server.allowedOrigin,
        privateTerminalHost: config.server.agentSessions === true,
        publicTerminalHost: config.server.publicTerminalSessions === true,
        ...(config.server.browserOrigins?.[0]
          ? { publicOrigin: config.server.browserOrigins[0] }
          : {}),
        now: () => now().getTime(),
      })
    : undefined
  if (config.server.publicTerminalSessions === true && (config.server.agentSessions !== true || !browserAuth?.public))
    throw new Error('Public terminals require private Agent sessions and one public browser origin.')
  // An origin without a Passkey still starts. Its first Passkey comes from a pairing link.
  for (const authority of [browserAuth?.private, browserAuth?.public]) {
    if (authority !== undefined && !authority.hasPasskeys())
      options.logger.info(`No Passkey is set up for ${authority.origin}. Run \`${pairingCommand(authority.origin, options.configPath)}\` on this host.`)
  }
  const pulldRelayUrl = config.storage.path === ':memory:'
    ? null
    : resolvePulldRelayUrl()
  const pulldBridgeProbe: PulldBridgeProbe | null = pulldRelayUrl === null
    ? null
    : createPulldBridgeProbe({ relayUrl: pulldRelayUrl, now })

  // The poll pass and Control API must read the same live provider capacity.
  // Stored snapshots carry no provider readings.
  function getDashboardSnapshot(at: string): DashboardSnapshot {
    const stored = dashboardSnapshotForTriggers(
      pullRequestStatuses.apply(mergeExternalWatchSnapshot(store.getDashboardSnapshot(at), externalWatch.snapshot())),
      config.triggers,
    )
    const snapshot = { ...stored, agentProfile: runtime().profile }
    const providerCapacities = AGENT_PROVIDER_NAMES.map(provider => ({
      provider,
      capacity: capacity.read(provider, snapshot.agentSelection._tag === 'Automatic'
        ? automaticSelection(provider).model ?? agentProfile(provider).roles.routine_scan.model
        : snapshot.agentProfile.provider === provider
          ? snapshot.agentProfile.roles.routine_scan.model
          : agentProfile(provider).roles.routine_scan.model),
      reservePercent: config.agent.reservePercent[provider],
    }))
    const classification = options.classification === undefined
      ? undefined
      : { model: options.classification.model, gatewayId: options.classification.gatewayId ?? 'default' }
    const pulldBridge = pulldBridgeProbe?.read()
    const current = {
      ...snapshot,
      ...(reservationPilot === undefined
        ? {}
        : {
            reservationObservations: store.listReservationObservations(),
          }),
      agentProviderOrder: config.agent.order,
      providerCapacities,
      agentModelCapacities: {
        opencodeGo: capacity.read('opencode', 'opencode-go/glm-5.3-flash'),
        zaiCodingPlan: capacity.read('opencode', 'zai-coding-plan/glm-5.3-flash'),
      },
      githubRateLimits: rateLimits.read(),
      ...(classification === undefined
        ? {}
        : { classification }),
      ...(pulldBridge === undefined
        ? {}
        : { pulldBridge }),
    }
    return {
      ...current,
      agentStart: resolveAgentStartState(current),
    }
  }
  // Webhooks and global contributor trust toggles refresh only affected repositories.
  // Timers still recover missed deliveries. Global maintenance and Routine reads keep their own timer.
  const reconcileHint = createReconcileHint({
    onError: error => options.logger.error(error),
    run: async (repositories) => {
      await Promise.all(repositories.map(repository => repositoryPollers.get(repository)?.runNow()))
    },
  })
  const app = createAgentApp({
    handoffs,
    ...(contributorPilot === undefined
      ? {}
      : { contributorAnalysis: contributorPilot.pilot }),
    wakeRepositories: (repositories) => {
      repositories.forEach((repository) => {
        const name = repository.toLowerCase()
        if (repositoryPollers.has(name))
          reconcileHint.hint(name)
      })
    },
    logAgentControlRequest: (action, source) => options.logger.info(`Agent control: ${action} requested by ${source}.`),
    paybackPricing: config.payback,
    ...(config.mutationsEnabled && config.triggers.includes('github')
      ? { registerCompletion: store.registerCompletion }
      : {}),
    ...(browserAuth
      ? { browserAuth }
      : {}),
    ...(browserAuth?.public?.bootstrapKind === 'passkey'
      ? { emergencyIsolation: emergencyIsolationRequest }
      : {}),
    pullRequestDiff: createGitHubPullRequestDiff({
      tokens: routedTokens,
      now: () => now().getTime(),
      log: message => options.logger.error(message),
    }),
    ...(sessions === undefined
      ? {}
      : { sessions }),
    ...(mutationSchedulers === undefined
      ? {}
      : { repairRecovery: mutationSchedulers.repairRecovery.run }),
    ...(config.triggers.includes('github')
      ? {
          pullRequestWatch: {
            state: store.getPullRequestWatchState,
            observe: async (target, signal) => {
              const repository = config.repositories.find(repository => repository.enabled && repository.github.toLowerCase() === target.repository.toLowerCase())
              if (repository === undefined)
                return err('The repository is not enabled in this service.')
              // Use the normal triage and observation path for an open pull request.
              await repositoryPollers.get(repository.github.toLowerCase())?.runNow()
              const state = store.getPullRequestWatchState(repository.github, target.number)
              if (state !== null && state._tag !== 'NotObserved' && state._tag !== 'PendingClosure')
                return ok(undefined)
              // A pull request merged before the first observation is absent from the open list.
              const read = await github.getPullRequest(repository, target.number, signal)
              if (read._tag === 'Err')
                return err(read.error.message)
              if (read.value.state !== 'closed')
                return err('The service did not select this open pull request for observation.')
              const observedAt = now().toISOString()
              const recorded = store.recordPollObservation({ subject: read.value, observedAt })
              if (recorded._tag === 'Conflict' || recorded._tag === 'Stale')
                return err('The pull request changed during observation. Run watch-pr again.')
              const verified = store.recordVerifiedPullRequestClosure({
                repository: repository.github,
                pullRequestNumber: target.number,
                revisionId: recorded.revisionId,
                headSha: read.value.headSha,
                baseSha: read.value.baseSha,
                disposition: read.value.mergedAt === null
                  ? { _tag: 'Closed' }
                  : { _tag: 'Merged' },
                at: observedAt,
              })
              return verified
                ? ok(undefined)
                : err('The pull request closure could not be confirmed.')
            },
          },
        }
      : {}),
    ...(reloadExternalWatches === undefined
      ? {}
      : { reloadExternalWatches }),
    desktop,
    hostCapacity: () => ({
      ...hosts.read(),
      ...(localSharedMemory === undefined
        ? {}
        : { localMemory: localSharedMemory }),
    }),
    hostTasks: hosts.tasks,
    agentSlots: slotLimits,
    hostSlotPolicy,
    setAgentSlots: async (host, slots) => {
      if (host === 'hogwild')
        await syncHogwildSlotPolicy(slots, maintenancePaused())
      store.setAgentSlots({
        host,
        slots,
        at: now().toISOString(),
      })
      return hosts.read()
    },
    pauseAgents: async (at) => {
      const control = store.pauseAgents(at)
      await syncHogwildSlotPolicy(agentSlots().hogwild, true).catch((cause: unknown) => {
        options.logger.error(`Could not release host maintenance Reserve on Pause: ${cause instanceof Error
          ? cause.message
          : String(cause)}`)
      })
      return control
    },
    resumeAgents: async (at) => {
      const control = store.resumeAgents(at)
      await syncHogwildSlotPolicy(agentSlots().hogwild, false).catch((cause: unknown) => {
        options.logger.error(`Could not restore host maintenance Reserve on Resume: ${cause instanceof Error
          ? cause.message
          : String(cause)}`)
      })
      return control
    },
    activityLog,
    store: {
      approveIssue: store.approveIssue,
      approvePullRequest: store.approvePullRequest,
      cancelTask: store.cancelTask,
      stopReviewForHead: store.stopReviewForHead,
      resolveIncident: store.resolveIncident,
      listRoutines: store.listRoutines,
      openRoutineRun: store.openRoutineRun,
      getDashboardSnapshot,
      getStats: store.getStats,
      getTimelineHistory: store.getTimelineHistory,
      listAgentTurns: store.listAgentTurns,
      listPaybackTasks: store.listPaybackTasks,
      listPaybackRoutineRuns: store.listPaybackRoutineRuns,
      listPaybackSignals: store.listPaybackSignals,
      getOpenPullRequestStatus: store.getOpenPullRequestStatus,
      getOpenPullRequest: store.getOpenPullRequest,
      getTask: store.getTask,
      listTasks: store.listTasks,
      listCompletionTasks: store.listCompletionTasks,
      listIncidents: store.listIncidents,
      getOpenIssueStatus: store.getOpenIssueStatus,
      listWorkflowEvents: store.listWorkflowEvents,
      listReviewRuns: store.listReviewRuns,
      pauseAgents: store.pauseAgents,
      recordAgentFeedback: store.recordAgentFeedback,
      requestRestart: store.requestRestart,
      finishUpdatePreparation: store.finishUpdatePreparation,
      requestReviewRerun: store.requestReviewRerun,
      requestIssueTriageRerun: store.requestIssueTriageRerun,
      resumeAgents: store.resumeAgents,
      selectAgent: store.selectAgent,
      setRepositoryPaused: store.setRepositoryPaused,
      setRepositoryWritesEnabled: store.setRepositoryWritesEnabled,
      setSelectionMode: store.setSelectionMode,
      dismissItem: store.dismissItem,
      restoreItem: store.restoreItem,
      listTrustedContributors: store.listTrustedContributors,
      setTrustedContributor: store.setTrustedContributor,
      removeTrustedContributor: store.removeTrustedContributor,
    },
    allowedOrigin: config.server.allowedOrigin,
    listenOrigin: `http://${config.server.host.includes(':')
      ? `[${config.server.host}]`
      : config.server.host}:${config.server.port}`,
    frameAncestors: config.server.frameAncestors,
    dashboardPassword: options.dashboardPassword,
    now,
    shutdownSignal: dashboardShutdown.signal,
  })
  const listenOrigin = `http://${config.server.host.includes(':')
    ? `[${config.server.host}]`
    : config.server.host}:${config.server.port}`
  const terminals = config.server.agentSessions === true
    ? await createControllerTerminals({
        directory: join(dirname(config.storage.path), 'terminals'),
        origin: config.server.allowedOrigin,
        listenOrigin,
        password: options.dashboardPassword,
        ...(browserAuth
          ? { browserAuth: browserAuth.private }
          : {}),
        ...(config.server.publicTerminalSessions === true && browserAuth?.public
          ? { publicBrowserAuth: browserAuth.public }
          : {}),
        memoryGiB: config.agent.memoryPerAgentGiB,
        admissionCli: maintenanceAdmission.capacityCommand,
        codexMode: config.server.agentSessionsCodexMode,
        protectedPaths: [
          dirname(config.storage.path),
          config.github.privateKeyPath,
          ...(options.configPath === undefined
            ? []
            : [
                dirname(options.configPath),
              ]),
          ...(config.webhook._tag === 'Enabled'
            ? [config.webhook.secretPath]
            : []),
          ...(config.classification._tag === 'Enabled'
            ? [config.classification.tokenPath]
            : []),
        ],
      })
    : undefined
  const server = await startAgentServer({
    app,
    hostname: config.server.host,
    port: config.server.port,
    ...(terminals === undefined
      ? {}
      : { terminals: terminals.routes }),
  }).catch((error) => {
    void terminals?.close()
    browserAuth?.close()
    store.close()
    throw error
  })
  const completedRestart = store.completeRestart(now().toISOString())
  if (completedRestart?._tag === 'Completed') {
    store.resolveIncidents({ _tag: 'Service' }, completedRestart.completedAt, 'restart')
    options.logger.info(`Completed Restart request ${completedRestart.id}.`)
  }
  restartController.start()
  options.serviceUpdate.start()
  // Absent leaves every Update to the dashboard, the tray, or the helper.
  const updateScheduler = config.serviceUpdate === undefined
    ? undefined
    : createServiceUpdateScheduler({
        schedule: config.serviceUpdate,
        now,
        readStatus: options.serviceUpdate.read,
        store,
        onRequested: request => options.logger.info(`Queued the scheduled Update as Restart request ${request.id}.`),
      })
  updateScheduler?.start()
  capacity.start()
  const webhookServer = config.webhook._tag === 'Disabled' || options.webhookSecret === undefined
    ? null
    : await startAgentServer({
        app: createWebhookApp({
          allowedOwners: config.github.allowedOwners,
          logger: {
            info: message => options.logger.info(message),
          },
          appId: config.github.appId,
          recordDelivery: delivery => store.recordDelivery(delivery),
          onHint: (repository, event) => {
            webhookControls.observe(repository, event)
            const name = repository.toLowerCase()
            if (repositoryPollers.has(name))
              reconcileHint.hint(name)
          },
          packageRelease: {
            allowedAuthor: userLogin,
            actorLogin: (name) => {
              const repository = config.repositories.find(repository => repository.github === name)
              return repository === undefined || !config.mutationsEnabled || !store.mayPublishPackageRelease(name)
                ? null
                : releaseActorLogin(repository)
            },
            apply: (request) => { store.requestPackageRelease(request) },
            command: command => store.queuePackageReleaseCommand(command),
            approveNote: (request) => { store.approveReleaseNote(request) },
          },
          loggedFindingPickup: {
            allowedAuthor: userLogin,
            actorLogin: (name) => {
              const repository = config.repositories.find(repository => repository.github.toLowerCase() === name.toLowerCase() && repository.enabled)
              return repository === undefined || !userLoginKnown || !config.mutationsEnabled || !repository.pullRequestReview
                ? null
                : actorLogin(repository)
            },
            apply: async (request) => {
              const repository = config.repositories.find(mapping => mapping.github.toLowerCase() === request.repository.toLowerCase())
              if (repository === undefined)
                return ok(undefined)
              const applied = await applyLoggedFindingPickup({
                github: {
                  getPullRequest: (mapping, number, signal) => github.getPullRequest(mapping, number, signal),
                  listReviewFindingThreads: (mapping, number, signal) => workerGithub.listReviewFindingThreads(mapping, number, signal),
                },
                store,
                now,
              }, repository, request, AbortSignal.timeout(25_000))
              if (applied._tag === 'Err')
                return applied
              if (applied.value && config.triggers.includes('github')) {
                for (const scheduler of mutationSchedulers?.repairs ?? [])
                  void scheduler.runNow().catch(error => options.logger.error(error))
              }
              return ok(undefined)
            },
          },
          reviewApproval: {
            allowedAuthor: userLogin,
            actorLogin: (name) => {
              const repository = config.repositories.find(repository => repository.github.toLowerCase() === name.toLowerCase())
              return repository === undefined || !userLoginKnown || !repository.enabled || !config.mutationsEnabled || !repository.pullRequestReview || !store.mayWriteRepository(repository.github)
                ? null
                : actorLogin(repository)
            },
            apply: (request) => {
              const repository = config.repositories.find(repository => repository.github.toLowerCase() === request.repository.toLowerCase())
              if (repository === undefined)
                return Promise.resolve(ok(undefined))
              return applyReviewApproval({ github: workerGithub, store }, repository, request, AbortSignal.timeout(30_000))
            },
          },
          reviewCancellation: {
            actorLogin: (name) => {
              const repository = config.repositories.find(repository => repository.github === name && repository.enabled)
              return repository === undefined
                ? null
                : actorLogin(repository)
            },
            apply: request => store.cancelReviewForHead({
              ...request,
              at: now().toISOString(),
            }),
          },
          reviewCheckRerun: {
            allowedAuthor: userLogin,
            appId: (name) => {
              const repository = config.repositories.find(repository => repository.github.toLowerCase() === name.toLowerCase() && repository.enabled)
              // A user-token repository has no App check run to click.
              return repository === undefined || !userLoginKnown || !repository.pullRequestReview || usesUserToken(repository.github)
                ? null
                : config.github.appId
            },
            apply: (request) => {
              const repository = config.repositories.find(repository => repository.github.toLowerCase() === request.repository.toLowerCase())
              if (repository === undefined)
                return
              const results = requestReviewCheckRerun(store, {
                ...request,
                repository: repository.github,
                at: now().toISOString(),
              })
              options.logger.info(`Review check run Re-run on ${repository.github} at ${request.headSha.slice(0, 7)}: ${results.length === 0
                ? 'no open pull request at that head'
                : results.map(result => result._tag === 'Rejected'
                    ? `Rejected (${result.reason._tag})`
                    : result._tag).join(', ')}.`)
            },
          },
          secret: options.webhookSecret,
        }),
        hostname: config.webhook.host,
        port: config.webhook.port,
      }).catch((error: unknown) => {
      // A busy port must not take the whole service down. Polling still works.
        options.logger.error(`The webhook listener did not start: ${error instanceof Error
          ? error.message
          : 'unknown error'}`)
        return null
      })

  releaseWebhookReady = webhookServer !== null
  requestCounts.start()

  // A process that died mid-Task left the Running label saying an Agent is on
  // an Item nothing is on. The journal answers that, so it is settled once here
  // before any scheduler can claim work and write the label again.
  if (config.mutationsEnabled && config.triggers.includes('github')) {
    void clearAbandonedRunningLabels({
      github: workerGithub,
      repositories: config.repositories,
      store,
    }, AbortSignal.timeout(5 * 60_000))
      .then((results) => {
        results.forEach((result) => {
          if (result._tag === 'Err')
            options.logger.error(`Running label: ${result.error}`)
          else if (result.value.cleared.length > 0)
            options.logger.info(`${result.value.repository}: took the Running label off ${result.value.cleared.length} items no agent is working on.`)
        })
        replaceServiceIncidents(store, now().toISOString(), 'running_label', results.flatMap(result => result._tag === 'Err'
          ? [result.error]
          : []))
      })
      .catch((error: unknown) => options.logger.error(error))
  }

  // A machine answers only the triggers its configuration names. Starting a
  // scheduler it does not own is what would let two machines claim one Task.
  const answers = (trigger: 'github' | 'routine'): boolean => config.triggers.includes(trigger)
  if (answers('github') || answers('routine'))
    poller.start()
  if (answers('github')) {
    externalPoller.start()
    contributorPilot?.poller.start()
    repositoryPollers.forEach(repositoryPoller => repositoryPoller.start())
  }
  worktreeSweeper.start()
  pulldBridgeProbe?.start()
  if (answers('github'))
    mutationSchedulers?.tasks.forEach(scheduler => scheduler.start())
  if (answers('github'))
    mutationSchedulers?.baselineRepairs.forEach(scheduler => scheduler.start())
  if (answers('github'))
    mutationSchedulers?.issueWork.forEach(scheduler => scheduler.start())
  mutationSchedulers?.batches.forEach(scheduler => scheduler.start())
  if (answers('github'))
    mutationSchedulers?.publications.start()
  if (answers('github'))
    mutationSchedulers?.reviewStatuses.start()
  if (answers('github'))
    mutationSchedulers?.repairs.forEach(scheduler => scheduler.start())
  if (answers('github'))
    mutationSchedulers?.reviews.forEach(scheduler => scheduler.start())
  if (answers('github'))
    mutationSchedulers?.issues.forEach(scheduler => scheduler.start())
  // Package releases answer GitHub webhooks, so their drafts do too.
  if (answers('github'))
    mutationSchedulers?.releaseNotes.start()
  if (answers('routine'))
    mutationSchedulers?.routines.start()

  return {
    server,
    waitForRestart: restartController.waitForRestart,
    stop: async (stages) => {
      clearInterval(localMemoryTimer)
      pulldBridgeProbe?.stop()
      restartController.stop()
      updateScheduler?.stop()
      // One stage per stoppable part, so an overrun names the part still running.
      const schedulerStages = (kind: string, schedulers: ReadonlyArray<{ stop: () => Promise<void> }> = []) =>
        schedulers.map((scheduler, index) => stages.run(
          schedulers.length === 1
            ? `${kind} scheduler`
            : `${kind} scheduler ${index + 1}`,
          () => scheduler.stop(),
        ))
      await Promise.all([
        stages.run('Capacity reading', () => capacity.stop()),
        stages.run('Service update check', () => options.serviceUpdate.stop()),
        stages.run('delivery polls', () => reconcileHint.stop()),
        stages.run('maintenance polls', () => poller.stop()),
        stages.run('external watch poll', () => externalPoller.stop()),
        ...(contributorPilot === undefined
          ? []
          : [
              stages.run('Contributor analysis poll', () => contributorPilot.poller.stop()),
            ]),
        ...[...repositoryPollers].map(([repository, repositoryPoller]) => stages.run(`${repository} poll`, () => repositoryPoller.stop())),
        stages.run('Agent worktree sweep', () => worktreeSweeper.stop()),
        ...schedulerStages('Task', mutationSchedulers?.tasks),
        ...schedulerStages('Baseline repair', mutationSchedulers?.baselineRepairs),
        ...schedulerStages('Issue work', mutationSchedulers?.issueWork),
        ...schedulerStages('Batch', mutationSchedulers?.batches),
        ...schedulerStages('Publication command', mutationSchedulers && [mutationSchedulers.publications]),
        ...schedulerStages('Repair recovery', mutationSchedulers && [mutationSchedulers.repairRecovery]),
        ...schedulerStages('Review status', mutationSchedulers && [mutationSchedulers.reviewStatuses]),
        ...schedulerStages('Repair', mutationSchedulers?.repairs),
        ...schedulerStages('Review', mutationSchedulers?.reviews),
        ...schedulerStages('Issue triage', mutationSchedulers?.issues),
        ...schedulerStages('Routine', mutationSchedulers && [mutationSchedulers.routines]),
        ...schedulerStages('release notes', mutationSchedulers && [mutationSchedulers.releaseNotes]),
      ])
      dashboardShutdown.abort()
      if (terminals !== undefined)
        await stages.run('Agent sessions', () => terminals.close())
      await Promise.all([
        stages.run('Control API listener', () => server.close()),
        ...(webhookServer === null
          ? []
          : [
              stages.run('webhook listener', () => webhookServer.close()),
            ]),
      ])
      browserAuth?.close()
      contributorPilot?.pilot.close()
      requestCounts.stop()
      await stages.run('Journal', () => store.close())
    },
  }
}
