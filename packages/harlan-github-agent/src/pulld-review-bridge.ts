import type { DirectionAssessment, DirectionMode, GatePlanInput, LoadedRepoContext, ProjectValuesContext, ProofMode, AgentProvider as PulldAgentProvider, ReviewPlanSummary as PulldReviewPlanSummary, ReviewFile, ReviewPlan, ReviewReport, ReviewSnapshot } from 'pulld'
import type { AgentProvider, AgentTokenUsage, AgentTurnRequest } from './agent-provider.ts'
import type { AgentMedia } from './github-media.ts'
import type { Result } from './result.ts'
import type { ReviewPolicy, SpecialistRole } from './risk-profile.ts'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import process from 'node:process'
import { promisify } from 'node:util'
import {
  adversarialReviewPreset,
  COMPILED_SPECIALIZED_CHECKS,
  createReviewTaskTypes,
  createRunner,
  directionHoldsAutomation,
  directionShortCircuitsStage2,
  directionStatusFromScore,
  findModelSpec,
  formatDirectionLines,
  gatedReviewPreset,
  loadModelCatalog,
  loadTrustedProjectValues,
  loadTrustedRepoContext,
  openStore,
  parseDirectionPayload,
  parseReviewReport,
  parseStoredDirection,
  err as pulldErr,
  ok as pulldOk,
  planPullRequestReview as pulldPlanPullRequestReview,
} from 'pulld'
import { err, ok } from './result.ts'
import { BUILTIN_REVIEW_POLICIES } from './risk-profile.ts'

const execFileAsync = promisify(execFile)

export interface ReviewPoolConfig {
  reviewers: readonly SpecialistRole[]
  multiAgentPool: boolean
}

export interface ReviewPlanSummary extends PulldReviewPlanSummary {
  reviewers?: readonly SpecialistRole[]
  multiAgentPool?: boolean
}

export interface ServiceGatePlanInput extends GatePlanInput {
  reviewPolicy?: ReviewPolicy
}

export interface ServiceReviewPlan extends ReviewPlan {
  reviewers: readonly SpecialistRole[]
  multiAgentPool: boolean
}

export interface ServiceReviewReport extends Omit<ReviewReport, 'plan'> {
  plan?: ReviewPlanSummary
}

const PULLD_SUPPORTED_ROLES = new Set([
  'correctness',
  'security',
  'regression',
  'maintainability',
])

/**
 * Resolves the reviewer pool for a ReviewPolicy: `strict` fans out a 3-agent pool
 * (`correctness`, `security`, `regression`), while other presets run a single agent (`correctness`).
 */
export function resolveReviewPool(policy: ReviewPolicy = BUILTIN_REVIEW_POLICIES.balanced): ReviewPoolConfig {
  const reviewers = policy.reviewers.length > 0
    ? [...policy.reviewers]
    : ['correctness' as const]
  return {
    reviewers,
    multiAgentPool: policy.multiAgentPool || reviewers.length > 1,
  }
}

function toPulldReviewerRoles(reviewers: readonly SpecialistRole[]): string[] {
  const mapped: string[] = []
  for (const role of reviewers) {
    const candidate = role === 'perf'
      ? 'regression'
      : role
    if (PULLD_SUPPORTED_ROLES.has(candidate) && !mapped.includes(candidate))
      mapped.push(candidate)
  }
  return mapped.length > 0
    ? mapped
    : ['correctness']
}

/**
 * Stage 0 pure Gate planner enriched with the repository `ReviewPolicy` reviewer pool.
 * Defaults to `balanced` (1-agent `['correctness']`) when `reviewPolicy` is omitted.
 */
export function planPullRequestReview(input: ServiceGatePlanInput): ServiceReviewPlan {
  const plan = pulldPlanPullRequestReview(input)
  const pool = resolveReviewPool(input.reviewPolicy)
  return {
    ...plan,
    reviewers: pool.reviewers,
    multiAgentPool: pool.multiAgentPool,
  }
}

export {
  COMPILED_SPECIALIZED_CHECKS,
  directionHoldsAutomation,
  directionShortCircuitsStage2,
  directionStatusFromScore,
  formatDirectionLines,
  gatedReviewPreset,
  loadTrustedProjectValues,
  loadTrustedRepoContext,
  parseDirectionPayload,
  parseStoredDirection,
}
export type { DirectionAssessment, DirectionMode, ProjectValuesContext }

export interface ServiceProviderUsageSample {
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
  reasoning: number
}

export interface PulldPriorFindingContext {
  identity: string
  summary: string
  path?: string | null
  line?: number | null
}

export interface PulldFindingMetadata {
  path: string
  line: number
  title: string
  evidence: string
  identity: string | null
  regressionTest: string | null
}

export interface ServiceProviderAdapterOptions {
  provider: AgentProvider
  model: string
  workspace: string
  reasoningEffort?: string
  toolPolicy?: AgentTurnRequest['toolPolicy']
  media?: readonly AgentMedia[]
  taskId?: string
  signal?: AbortSignal
  now?: () => Date
  priorFindings?: readonly PulldPriorFindingContext[]
  onUsage?: (usage: ServiceProviderUsageSample) => void
  onReviewConfidence?: (confidence: number) => void
  onFindingMetadata?: (metadata: PulldFindingMetadata) => void
  onTurnCompleted?: (turn: {
    startedAt: string
    completedAt: string
    outcome: 'Answered' | 'Failed'
    usage: AgentTokenUsage
    sessionId: string | null
  }) => void
}

const PULLD_DIRECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'score',
    'verdict',
    'basis',
    'reason',
    'alternative',
    'citedDoc',
  ],
  properties: {
    score: { type: 'integer' },
    verdict: {
      type: 'string',
      enum: ['aligned', 'reconsider', 'misaligned'],
    },
    basis: {
      type: ['string', 'null'],
      enum: [
        'vision',
        'architecture',
        'simplicity',
        null,
      ],
    },
    reason: { type: 'string' },
    alternative: {
      type: ['string', 'null'],
    },
    citedDoc: {
      type: ['string', 'null'],
    },
  },
} as const

const PULLD_VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['accepted'],
  properties: {
    accepted: {
      type: 'array',
      items: { type: 'string' },
    },
  },
} as const

const PULLD_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'confidence',
    'premise',
    'mergeRisk',
    'findings',
  ],
  properties: {
    confidence: { type: 'integer' },
    premise: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['verdict', 'reason'],
      properties: {
        verdict: {
          type: 'string',
          enum: ['sound', 'wrong'],
        },
        reason: { type: 'string' },
      },
    },
    mergeRisk: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['verdict', 'reason'],
      properties: {
        verdict: {
          type: 'string',
          enum: ['contained', 'reviewable', 'sensitive'],
        },
        reason: { type: 'string' },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'path',
          'side',
          'line',
          'title',
          'body',
          'evidence',
          'severity',
          'confidence',
          'impact',
          'suggestion',
          'identity',
          'regressionTest',
        ],
        properties: {
          path: { type: 'string' },
          side: {
            type: 'string',
            enum: ['LEFT', 'RIGHT'],
          },
          line: { type: 'integer' },
          title: { type: 'string' },
          body: { type: 'string' },
          evidence: { type: 'string' },
          severity: {
            type: 'string',
            enum: ['critical', 'high', 'medium', 'low'],
          },
          confidence: { type: 'integer' },
          impact: {
            type: ['integer', 'null'],
          },
          suggestion: {
            type: ['string', 'null'],
          },
          identity: {
            type: ['string', 'null'],
          },
          regressionTest: {
            type: ['string', 'null'],
          },
        },
      },
    },
  },
} as const

function pulldStageSchema(systemPrompt: string): unknown {
  if (systemPrompt.includes('Score direction independently'))
    return PULLD_DIRECTION_SCHEMA
  if (systemPrompt.includes('Independently challenge'))
    return PULLD_VERIFY_SCHEMA
  return PULLD_REVIEW_SCHEMA
}

function cleanOptionalIdentity(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 120 || /[\r\n]/.test(trimmed))
    return null
  return trimmed
}

function cleanOptionalRegressionTest(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  return trimmed.length === 0
    ? null
    : trimmed.slice(0, 1_000)
}

/**
 * Strips `null` optional fields and extracts Service-level `confidence`, `identity`,
 * and `regressionTest` metadata from strict closed schemas (Codex) before handing
 * review JSON to Pulld's boundary parsers.
 */
function normalizeReviewJsonForPulld(raw: string, schema: unknown): {
  text: string
  confidence: number | null
  findingMetadata: PulldFindingMetadata[]
} {
  if (schema !== PULLD_REVIEW_SCHEMA)
    return { text: raw, confidence: null, findingMetadata: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return { text: raw, confidence: null, findingMetadata: [] }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return { text: raw, confidence: null, findingMetadata: [] }
  const record = { ...(parsed as Record<string, unknown>) }
  const confidence = typeof record.confidence === 'number'
    && Number.isInteger(record.confidence)
    && record.confidence >= 0
    && record.confidence <= 100
    ? record.confidence
    : null
  delete record.confidence
  if (record.premise === null)
    delete record.premise
  if (record.mergeRisk === null)
    delete record.mergeRisk
  const findingMetadata: PulldFindingMetadata[] = []
  if (Array.isArray(record.findings)) {
    record.findings = record.findings.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item))
        return item
      const finding = { ...(item as Record<string, unknown>) }
      const identity = cleanOptionalIdentity(finding.identity)
      const regressionTest = cleanOptionalRegressionTest(finding.regressionTest)
      if ((identity !== null || regressionTest !== null)
        && typeof finding.path === 'string'
        && typeof finding.line === 'number'
        && typeof finding.title === 'string'
        && typeof finding.evidence === 'string') {
        findingMetadata.push({
          path: finding.path,
          line: finding.line,
          title: finding.title,
          evidence: finding.evidence,
          identity,
          regressionTest,
        })
      }
      delete finding.identity
      delete finding.regressionTest
      if (finding.impact === null)
        delete finding.impact
      if (finding.suggestion === null)
        delete finding.suggestion
      return finding
    })
  }
  return {
    text: JSON.stringify(record),
    confidence,
    findingMetadata,
  }
}

/**
 * Adapts a `harlan-github-agent` provider (Codex, OpenCode, or Agy) to `pulld`'s
 * `AgentProvider` contract so the Service can run Pulld review workflows directly.
 */
export function adaptServiceProviderToPulld(options: ServiceProviderAdapterOptions): PulldAgentProvider {
  const now = options.now ?? (() => new Date())
  // Service providers (Codex, OpenCode, Agy) hold exclusive per-workspace / per-task
  // execution locks, whereas Pulld fans out analysis roles in parallel. Serialize
  // provider turns per review worker so concurrent roles never collide on those locks.
  let turnQueue: Promise<void> = Promise.resolve()
  return {
    id: `service:${options.provider.name}`,
    inputTokenOverhead: 512,
    async generate(request) {
      const effectiveSignal = options.signal
        ? AbortSignal.any([request.signal, options.signal])
        : request.signal
      if (effectiveSignal.aborted) {
        return pulldErr({
          _tag: 'Authorization',
          message: 'The review worker was cancelled before this turn started.',
          usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
        })
      }

      const previousTurn = turnQueue
      let releaseTurn!: () => void
      turnQueue = new Promise<void>((resolve) => {
        releaseTurn = resolve
      })
      try {
        await previousTurn
        if (effectiveSignal.aborted) {
          return pulldErr({
            _tag: 'Authorization',
            message: 'The review worker was cancelled while waiting for its turn.',
            usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
          })
        }

        const startedAt = now().toISOString()
        const systemPrompt = request.messages.find(message => message.role === 'system')?.content ?? ''
        const outputSchema = pulldStageSchema(systemPrompt)
        const basePrompt = request.messages.map(message => `[${message.role.toUpperCase()}]\n${message.content}`).join('\n\n')
        const priorBlock = options.priorFindings && options.priorFindings.length > 0
          ? `\nPrior Service findings (reuse the exact "identity" string when reporting the same defect again; otherwise set "identity" to null):\n${JSON.stringify(options.priorFindings.slice(0, 40))}`
          : '\nSet each finding "identity" to a short stable slug or null.'
        const prompt = outputSchema === PULLD_REVIEW_SCHEMA
          ? `${basePrompt}\n\nInclude an integer "confidence" field (0-100) reflecting your overall confidence in this review. For each testable blocking finding on a sound premise, set "regressionTest" to a concise reproducing input and expected assertion (otherwise null).${priorBlock}`
          : basePrompt
        let lastMessage = ''
        let lastUsage: ServiceProviderUsageSample | null = null
        let lastSessionId: string | null = null
        let failureReason: string | null = null
        let answered = false
        try {
          for await (const event of options.provider.runTurn({
            model: options.model,
            outputSchema,
            prompt,
            ...(options.reasoningEffort
              ? { reasoningEffort: options.reasoningEffort }
              : {}),
            ...(options.toolPolicy
              ? { toolPolicy: options.toolPolicy }
              : {}),
            ...(options.media && options.media.length > 0
              ? { media: options.media }
              : {}),
            ...(options.taskId
              ? { taskId: options.taskId }
              : {}),
            sessionId: null,
            signal: effectiveSignal,
            workspace: request.workspace ?? options.workspace,
          })) {
            if (event._tag === 'SessionStarted') {
              lastSessionId = event.sessionId
            }
            else if (event._tag === 'Message') {
              lastMessage = event.text
            }
            else if (event._tag === 'Usage') {
              if (event.usage._tag === 'Available') {
                lastUsage = {
                  input: event.usage.input,
                  cachedInput: event.usage.cachedInput,
                  cacheWrite: event.usage.cacheWrite,
                  output: event.usage.output,
                  reasoning: event.usage.reasoning,
                }
              }
            }
            else if (event._tag === 'Failed') {
              failureReason = event.reason
            }
          }
          // Agentic CLI turns (Codex, OpenCode, Agy) include built-in system prompts and
          // multi-step tool loops outside Pulld's single-completion byte ceiling. Settle
          // Pulld's ephemeral in-memory reservation with unknownUsage (matching Pulld's
          // own CLI providers) while reporting exact real usage via onUsage/onTurnCompleted.
          const usagePayload = { inputTokens: 0, outputTokens: 0, costUsd: null }
          if (effectiveSignal.aborted)
            return pulldErr({ _tag: 'Authorization', message: 'The review worker cancelled this turn.', usage: usagePayload })
          if (failureReason !== null)
            return pulldErr({ _tag: 'Transient', message: failureReason, usage: usagePayload })
          if (!lastMessage.trim())
            return pulldErr({ _tag: 'Permanent', message: `The ${options.provider.name} turn returned no final message.`, usage: usagePayload })
          answered = true
          const normalized = normalizeReviewJsonForPulld(lastMessage, outputSchema)
          if (normalized.confidence !== null)
            options.onReviewConfidence?.(normalized.confidence)
          for (const meta of normalized.findingMetadata)
            options.onFindingMetadata?.(meta)
          return pulldOk({ text: normalized.text, usage: usagePayload })
        }
        finally {
          if (lastUsage !== null)
            options.onUsage?.(lastUsage)
          options.onTurnCompleted?.({
            startedAt,
            completedAt: now().toISOString(),
            outcome: answered ? 'Answered' : 'Failed',
            usage: lastUsage === null
              ? { _tag: 'Unavailable' }
              : { _tag: 'Available', ...lastUsage },
            sessionId: lastSessionId,
          })
        }
      }
      finally {
        releaseTurn()
      }
    },
  }
}

export interface RunPulldServiceReviewOptions {
  repository: string
  pullRequestNumber: number
  snapshot: ReviewSnapshot
  provider: PulldAgentProvider
  workspace?: { path: string, proofMode: ProofMode }
  repoContext?: LoadedRepoContext
  projectValues?: ProjectValuesContext
  reviewPolicy?: ReviewPolicy
  useGate?: boolean
  drainTimeoutMs?: number
  now?: () => Date
}

const DEFAULT_SERVICE_REVIEW_DRAIN_TIMEOUT_MS = 15 * 60_000

/**
 * Runs Pulld's review chain in-process and returns the verified `ServiceReviewReport`
 * (including premise, mergeRisk, proof, direction, gate plan, and reviewer pool metadata).
 */
export async function runPulldServiceReview(options: RunPulldServiceReviewOptions): Promise<Result<ServiceReviewReport, string>> {
  const now = options.now ?? (() => new Date())
  const store = openStore({ path: ':memory:', now })
  const policyPool = options.reviewPolicy
    ? resolveReviewPool(options.reviewPolicy)
    : undefined
  const policyRoles = policyPool
    ? toPulldReviewerRoles(policyPool.reviewers)
    : undefined
  const effectiveRepoContext = options.repoContext
    ? policyRoles
      ? {
          ...options.repoContext,
          config: {
            ...options.repoContext.config,
            review: {
              ...options.repoContext.config.review,
              roles: policyRoles,
            },
          },
        }
      : options.repoContext
    : undefined
  try {
    const taskTypes = createReviewTaskTypes({
      provider: options.provider,
      snapshots: {
        read: async () => pulldOk(options.snapshot),
      },
      ...(options.workspace
        ? {
            prepareWorkspace: async () => pulldOk({
              path: options.workspace!.path,
              proofMode: options.workspace!.proofMode,
              async cleanup() {},
            }),
          }
        : {}),
      ...(effectiveRepoContext
        ? {
            loadRepoContext: async () => pulldOk(effectiveRepoContext),
          }
        : {}),
      ...(options.projectValues
        ? {
            loadProjectValues: async () => pulldOk(options.projectValues!),
          }
        : {}),
    })
    const runner = createRunner({
      store,
      taskTypes,
      publisher: {
        authorize: async () => pulldOk(undefined),
        reconcile: async () => pulldOk(null),
        publish: async () => pulldOk({ id: 'service-bridge', url: null, data: {} }),
      },
      now,
      concurrency: 1,
    })
    const useGate = options.useGate === true
      || effectiveRepoContext?.config.gate?.enabled === true
      || (effectiveRepoContext?.config.checks?.length ?? 0) > 0
    const preset = useGate
      ? gatedReviewPreset()
      : adversarialReviewPreset()
    const tasks = preset.tasks
      .filter(task => task.uses !== 'review.publish')
      .map(task => policyRoles && (task.uses === 'review.adversarial' || task.uses === 'review.planned')
        ? {
            ...task,
            with: { ...task.with, roles: policyRoles },
          }
        : task)
    const started = runner.start({
      event: {
        id: `service:${options.repository}:${options.pullRequestNumber}:${options.snapshot.headSha}`,
        source: 'manual',
        name: 'pull_request',
        action: 'service_review',
        repository: { id: 1, fullName: options.repository, installationId: 1 },
        actor: null,
        target: {
          _tag: 'PullRequest',
          number: options.pullRequestNumber,
          headSha: options.snapshot.headSha,
          baseSha: options.snapshot.baseSha,
        },
        occurredAt: now().toISOString(),
        receivedAt: now().toISOString(),
        semanticKey: `service:${options.repository}:${options.pullRequestNumber}:${options.snapshot.headSha}`,
        data: {},
      },
      workflow: { ...preset, tasks },
      policy: {
        enabled: true,
        capabilities: ['repository:read', 'agent:invoke'],
        maxConcurrency: 1,
      },
      configuration: { source: 'harlan-github-agent', sha: options.snapshot.baseSha, digest: 'service-bridge-v1' },
      requestId: `service-${options.pullRequestNumber}-${options.snapshot.headSha}`,
    })
    if (started._tag === 'Err')
      return err(started.error.message)
    await runner.drain({ timeoutMs: options.drainTimeoutMs ?? DEFAULT_SERVICE_REVIEW_DRAIN_TIMEOUT_MS })
    const finished = runner.inspect(started.value.id)
    if (!finished || finished.state._tag !== 'Succeeded') {
      const detail = finished?.state._tag === 'Failed'
        ? finished.state.error.message
        : finished?.state && 'reason' in finished.state && typeof finished.state.reason === 'string'
          ? `Pulld review ended in state ${finished.state._tag}: ${finished.state.reason}`
          : `Pulld review ended in state ${finished?.state._tag ?? 'unknown'}.`
      return err(detail)
    }
    const report = parseReviewReport(finished.tasks.find(task => task.definition.uses === 'review.verify')?.output)
    if (report._tag === 'Err')
      return err(report.error.message)
    const enrichedPlan: ReviewPlanSummary | undefined = report.value.plan
      ? {
          ...report.value.plan,
          ...(policyPool
            ? { reviewers: policyPool.reviewers, multiAgentPool: policyPool.multiAgentPool }
            : {}),
        }
      : undefined
    return ok({
      ...report.value,
      ...(enrichedPlan === undefined
        ? {}
        : { plan: enrichedPlan }),
    })
  }
  finally {
    store.close()
  }
}

export interface PaybackRateEntry {
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
}

/**
 * Resolves per-million token payback rates from the live/cached `models.dev` catalog
 * via `pulld`, reducing manual rate maintenance in Service configuration.
 */
export async function loadPaybackRatesFromModelsDev(options: {
  models: readonly string[]
  cachePath?: string
  fetch?: typeof globalThis.fetch
  now?: () => Date
}): Promise<Result<Record<string, PaybackRateEntry>, string>> {
  const catalog = await loadModelCatalog({
    ...(options.cachePath
      ? { cachePath: options.cachePath }
      : {}),
    ...(options.fetch
      ? { fetch: options.fetch }
      : {}),
    ...(options.now
      ? { now: options.now }
      : {}),
  })
  if (catalog._tag === 'Err')
    return err(catalog.error.message)
  const rates: Record<string, PaybackRateEntry> = {}
  for (const model of options.models) {
    const spec = findModelSpec(catalog.value, model)
    if (!spec?.cost)
      continue
    rates[model] = {
      input: spec.cost.input,
      cachedInput: spec.cost.cacheRead ?? spec.cost.input,
      cacheWrite: spec.cost.cacheWrite ?? spec.cost.input,
      output: spec.cost.output,
    }
  }
  return ok(rates)
}

export interface TrustedPulldGateContext {
  repoContext: LoadedRepoContext
  projectValues: ProjectValuesContext
}

export interface AdaptedPulldReview {
  checked: string
  notChecked: string | null
  confidence: number | undefined
  findings: Array<{
    identity: string
    impact: number
    line: number | null
    nextAction: string
    path: string
    proof: string
    regressionTest: string | null
    summary: string
  }>
  premise: {
    reason: string
    verdict: 'sound' | 'wrong'
  }
  mergeRisk?: {
    reason: string
    verdict: 'contained' | 'reviewable' | 'sensitive'
  }
  direction: DirectionAssessment | null
  directionMode: DirectionMode | null
  plan: ReviewPlanSummary | null
  incompleteCoverage: boolean
}

const HEX_SHA_PATTERN = /^[a-f0-9]{40,64}$/i
const ZERO_GIT_OID = '0'.repeat(40)

function hardenedGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
  }
}

function hardenedGitArgs(workspacePath: string, args: readonly string[]): string[] {
  return [
    '--no-pager',
    '-C',
    workspacePath,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.attributesFile=/dev/null',
    '-c',
    'diff.external=',
    ...args,
  ]
}

async function runHardenedGit(
  workspacePath: string,
  args: readonly string[],
  options: { maxBuffer: number, signal?: AbortSignal | undefined },
): Promise<string> {
  const { stdout } = await execFileAsync('git', hardenedGitArgs(workspacePath, args), {
    env: hardenedGitEnv(),
    maxBuffer: options.maxBuffer,
    ...(options.signal === undefined
      ? {}
      : { signal: options.signal }),
  })
  return stdout
}

async function runHardenedGitBuffer(
  workspacePath: string,
  args: readonly string[],
  options: { maxBuffer: number, signal?: AbortSignal | undefined },
): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', hardenedGitArgs(workspacePath, args), {
    env: hardenedGitEnv(),
    encoding: 'buffer',
    maxBuffer: options.maxBuffer,
    ...(options.signal === undefined
      ? {}
      : { signal: options.signal }),
  })
  return stdout
}

async function isGitWorktree(workspacePath: string, signal?: AbortSignal): Promise<Result<boolean, string>> {
  try {
    await access(workspacePath)
  }
  catch {
    // Non-existent test workspace directories cleanly bypass Pulld Git discovery.
    return ok(false)
  }
  try {
    const stdout = await runHardenedGit(workspacePath, ['rev-parse', '--is-inside-work-tree'], {
      maxBuffer: 4096,
      signal,
    })
    return ok(stdout.trim() === 'true')
  }
  catch (error) {
    const stderr = typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string'
      ? error.stderr
      : ''
    if (stderr.includes('not a git repository'))
      return ok(false)
    return err(`Could not probe Git worktree for Pulld policy in ${workspacePath}: ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

async function resolveTrustedCommit(workspacePath: string, trustedRef: string, signal?: AbortSignal): Promise<Result<string, string>> {
  const candidate = HEX_SHA_PATTERN.test(trustedRef)
    ? `${trustedRef}^{commit}`
    : trustedRef.startsWith('refs/remotes/origin/')
      ? `${trustedRef}^{commit}`
      : `refs/remotes/origin/${trustedRef}^{commit}`
  try {
    const stdout = await runHardenedGit(workspacePath, [
      'rev-parse',
      '--verify',
      '--quiet',
      candidate,
    ], {
      maxBuffer: 4096,
      signal,
    })
    const sha = stdout.trim()
    if (HEX_SHA_PATTERN.test(sha))
      return ok(sha)
  }
  catch {
    // Resolved below as an explicit error; never fall back to a local branch ref.
  }
  return err(`Could not resolve trusted remote default branch ref "${candidate}" in ${workspacePath}.`)
}

async function gitPathExistsInTree(workspacePath: string, trustedSha: string, filePath: string, signal?: AbortSignal): Promise<Result<boolean, string>> {
  try {
    const stdout = await runHardenedGit(workspacePath, [
      'ls-tree',
      trustedSha,
      '--',
      `:(literal)${filePath}`,
    ], {
      maxBuffer: 16_384,
      signal,
    })
    return ok(stdout.trim().length > 0)
  }
  catch (error) {
    return err(`Could not inspect trusted tree ${trustedSha} for ${filePath}: ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

async function readTrustedGitFile(workspacePath: string, trustedSha: string, filePath: string, signal?: AbortSignal): Promise<ReturnType<typeof pulldOk<string | null>> | ReturnType<typeof pulldErr>> {
  const exists = await gitPathExistsInTree(workspacePath, trustedSha, filePath, signal)
  if (exists._tag === 'Err')
    return pulldErr({ _tag: 'Transient', message: exists.error })
  if (!exists.value)
    return pulldOk(null)
  try {
    const stdout = await runHardenedGit(workspacePath, ['show', `${trustedSha}:${filePath}`], {
      maxBuffer: 1_048_576,
      signal,
    })
    return pulldOk(stdout)
  }
  catch (error) {
    return pulldErr({ _tag: 'Transient', message: `Could not read trusted base file ${filePath}: ${error instanceof Error
      ? error.message
      : String(error)}` })
  }
}

async function listTrustedGitDir(workspacePath: string, trustedSha: string, dirPath: string, signal?: AbortSignal): Promise<ReturnType<typeof pulldOk<string[]>> | ReturnType<typeof pulldErr>> {
  const exists = await gitPathExistsInTree(workspacePath, trustedSha, dirPath, signal)
  if (exists._tag === 'Err')
    return pulldErr({ _tag: 'Transient', message: exists.error })
  if (!exists.value)
    return pulldOk([])
  try {
    const stdout = await runHardenedGit(workspacePath, [
      'ls-tree',
      '-z',
      '--name-only',
      `${trustedSha}:${dirPath}`,
    ], {
      maxBuffer: 262_144,
      signal,
    })
    return pulldOk(stdout.split('\0').filter(Boolean))
  }
  catch (error) {
    return pulldErr({ _tag: 'Transient', message: `Could not list trusted base directory ${dirPath}: ${error instanceof Error
      ? error.message
      : String(error)}` })
  }
}

/**
 * Reads trusted default-branch `.pulld.yaml` and repository filter docs strictly from
 * the repository's default branch ref (or verified commit SHA), never from an unmerged PR
 * head or stacked parent branch.
 *
 * Returns `ok(null)` when the workspace is not a Git repository, `.pulld.yaml` is absent
 * on the trusted ref, or neither `gate.enabled` nor `checks` is configured.
 */
export async function loadTrustedPulldGateContextFromGit(
  workspacePath: string,
  trustedDefaultRef: string,
  signal?: AbortSignal,
): Promise<Result<TrustedPulldGateContext | null, string>> {
  const insideGit = await isGitWorktree(workspacePath, signal)
  if (insideGit._tag === 'Err')
    return insideGit
  if (!insideGit.value)
    return ok(null)

  const resolved = await resolveTrustedCommit(workspacePath, trustedDefaultRef, signal)
  if (resolved._tag === 'Err')
    return resolved
  const trustedSha = resolved.value

  const rawConfig = await readTrustedGitFile(workspacePath, trustedSha, '.pulld.yaml', signal)
  if (rawConfig._tag === 'Err')
    return err(rawConfig.error.message)
  if (rawConfig.value === null)
    return ok(null)

  const repoContext = await loadTrustedRepoContext(path => readTrustedGitFile(workspacePath, trustedSha, path, signal))
  if (repoContext._tag === 'Err')
    return err(repoContext.error.message)

  const gateConfigured = repoContext.value.config.gate?.enabled === true
    || (repoContext.value.config.checks?.length ?? 0) > 0
  if (!gateConfigured)
    return ok(null)

  const projectValues = await loadTrustedProjectValues(
    path => readTrustedGitFile(workspacePath, trustedSha, path, signal),
    dirPath => listTrustedGitDir(workspacePath, trustedSha, dirPath, signal),
  )
  if (projectValues._tag === 'Err')
    return err(projectValues.error.message)

  return ok({
    repoContext: repoContext.value,
    projectValues: projectValues.value,
  })
}

function mapGitStatus(code: string): string {
  const letter = code[0]
  switch (letter) {
    case 'A': return 'added'
    case 'D': return 'removed'
    case 'R': return 'renamed'
    case 'C': return 'copied'
    default: return 'modified'
  }
}

function extractUnifiedPatch(rawDiff: string): string | null {
  const hunkStart = rawDiff.indexOf('\n@@ ')
  if (hunkStart === -1) {
    return rawDiff.startsWith('@@ ')
      ? rawDiff
      : null
  }
  return rawDiff.slice(hunkStart + 1)
}

function parseNulSeparatedNumstat(raw: string): Map<string, { additions: number, deletions: number, binary: boolean }> {
  const counts = new Map<string, { additions: number, deletions: number, binary: boolean }>()
  const tokens = raw.split('\0')
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    if (!token) {
      index++
      continue
    }
    const parts = token.split('\t')
    const binary = parts[0] === '-' || parts[1] === '-'
    const added = parts[0] === '-'
      ? 0
      : Number.parseInt(parts[0] ?? '0', 10) || 0
    const deleted = parts[1] === '-'
      ? 0
      : Number.parseInt(parts[1] ?? '0', 10) || 0
    const inlinePath = parts.slice(2).join('\t')
    if (inlinePath.length > 0) {
      counts.set(inlinePath, { additions: added, deletions: deleted, binary })
      index++
    }
    else {
      // Rename/copy record with `-z`: empty path in header, then oldPath\0newPath\0.
      const newPath = tokens[index + 2] ?? ''
      if (newPath)
        counts.set(newPath, { additions: added, deletions: deleted, binary })
      index += 3
    }
  }
  return counts
}

interface RawGitDiffEntry {
  status: string
  path: string
  previousPath?: string
  oldMode: string
  newMode: string
  oldOid: string
  newOid: string
}

function parseNulSeparatedRawDiff(raw: string): RawGitDiffEntry[] {
  const entries: RawGitDiffEntry[] = []
  const tokens = raw.split('\0')
  let index = 0
  while (index < tokens.length) {
    const header = tokens[index]
    if (!header || !header.startsWith(':')) {
      index++
      continue
    }
    const match = /^:(\d{6}) (\d{6}) ([a-f0-9]{40,64}) ([a-f0-9]{40,64}) ([A-Z]\d*)$/.exec(header)
    if (!match) {
      index++
      continue
    }
    const [, oldMode, newMode, oldOid, newOid, code] = match
    if (code!.startsWith('R') || code!.startsWith('C')) {
      const previousPath = tokens[index + 1]
      const path = tokens[index + 2]
      if (previousPath && path) {
        entries.push({
          status: mapGitStatus(code!),
          previousPath,
          path,
          oldMode: oldMode!,
          newMode: newMode!,
          oldOid: oldOid!,
          newOid: newOid!,
        })
      }
      index += 3
    }
    else {
      const path = tokens[index + 1]
      if (path) {
        entries.push({
          status: mapGitStatus(code!),
          path,
          oldMode: oldMode!,
          newMode: newMode!,
          oldOid: oldOid!,
          newOid: newOid!,
        })
      }
      index += 2
    }
  }
  return entries
}

async function isPinnedTextBlob(
  workspacePath: string,
  mode: string,
  oid: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (mode === '000000' || oid === ZERO_GIT_OID)
    return true
  if (mode !== '100644' && mode !== '100755')
    return false
  const prefix = await runHardenedGitBuffer(workspacePath, ['cat-file', 'blob', oid], { maxBuffer: 8192, signal }).catch((error: unknown) => {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && 'stdout' in error && Buffer.isBuffer(error.stdout))
      return error.stdout.subarray(0, 8192)
    throw error
  })
  return !prefix.includes(0)
}

function countUnifiedPatchLines(patch: string): { additions: number, deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++'))
      additions++
    else if (line.startsWith('-') && !line.startsWith('---'))
      deletions++
  }
  return { additions, deletions }
}

/**
 * Builds a Pulld `ReviewSnapshot` from the verified local Git worktree diff (`baseSha...headSha`).
 *
 * Uses hardened Git invocations with external diff and text conversion disabled, classifies text
 * directly from the pinned blobs rather than `.gitattributes`, and preserves every changed path
 * up to Pulld's 3000-file snapshot limit.
 */
export async function buildPulldSnapshotFromGit(
  workspacePath: string,
  input: { title: string, body: string, baseSha: string, headSha: string },
  signal?: AbortSignal,
): Promise<Result<ReviewSnapshot, string>> {
  if (!HEX_SHA_PATTERN.test(input.baseSha) || !HEX_SHA_PATTERN.test(input.headSha))
    return err('Pulld review requires full hexadecimal baseSha and headSha commit SHAs.')
  let mergeBaseSha: string
  let rawDiff: string
  let numstatRaw: string
  try {
    mergeBaseSha = (await runHardenedGit(workspacePath, ['merge-base', input.baseSha, input.headSha], { maxBuffer: 256, signal })).trim()
    if (!HEX_SHA_PATTERN.test(mergeBaseSha))
      return err('Could not determine a valid Git merge base for Pulld review.')
    const [raw, num] = await Promise.all([
      runHardenedGit(workspacePath, [
        'diff',
        '--raw',
        '--no-abbrev',
        '-M',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        mergeBaseSha,
        input.headSha,
        '--',
      ], { maxBuffer: 8 * 1024 * 1024, signal }),
      runHardenedGit(workspacePath, [
        'diff',
        '--numstat',
        '-M',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        mergeBaseSha,
        input.headSha,
        '--',
      ], { maxBuffer: 4 * 1024 * 1024, signal }),
    ])
    rawDiff = raw
    numstatRaw = num
  }
  catch (error) {
    return err(`Could not read Git diff for Pulld review: ${error instanceof Error
      ? error.message
      : String(error)}`)
  }

  const counts = parseNulSeparatedNumstat(numstatRaw)
  const entries = parseNulSeparatedRawDiff(rawDiff)
  if (entries.length > 3000)
    return err(`Pull request changes ${entries.length} files, exceeding Pulld's 3000-file snapshot limit.`)

  const files: ReviewFile[] = []
  let remainingPatchBytes = 120_000
  const maxPatchedFiles = 60
  for (const [index, entry] of entries.entries()) {
    let patch: string | null = null
    let truncated = false
    let stat = counts.get(entry.path) ?? { additions: 0, deletions: 0, binary: false }
    const needsTextCheck = index < maxPatchedFiles || stat.binary
    let isTextChange = false
    if (needsTextCheck) {
      try {
        const [oldIsText, newIsText] = await Promise.all([
          isPinnedTextBlob(workspacePath, entry.oldMode, entry.oldOid, signal),
          isPinnedTextBlob(workspacePath, entry.newMode, entry.newOid, signal),
        ])
        isTextChange = oldIsText && newIsText
      }
      catch {
        // Unreadable blob falls back to null patch with truncated=true below.
        truncated = true
      }
    }

    const diffPaths = (entry.previousPath
      ? [entry.previousPath, entry.path]
      : [entry.path]).map(path => `:(literal)${path}`)
    if (index < maxPatchedFiles && remainingPatchBytes > 0) {
      if (isTextChange) {
        try {
          const stdout = await runHardenedGit(
            workspacePath,
            [
              'diff',
              '--text',
              '-M',
              '-U3',
              '--no-ext-diff',
              '--no-textconv',
              mergeBaseSha,
              input.headSha,
              '--',
              ...diffPaths,
            ],
            { maxBuffer: 1_048_576, signal },
          )
          const extracted = extractUnifiedPatch(stdout)
          if (extracted !== null) {
            if (stat.binary) {
              const counted = countUnifiedPatchLines(extracted)
              stat = { ...counted, binary: false }
            }
            if (extracted.length > remainingPatchBytes) {
              patch = extracted.slice(0, remainingPatchBytes)
              truncated = true
            }
            else {
              patch = extracted
            }
            remainingPatchBytes -= patch.length
          }
        }
        catch {
          // Oversized or unreadable text diff falls back to null patch with truncated=true.
          truncated = true
        }
      }
    }
    else {
      if (isTextChange && stat.binary) {
        try {
          const stdout = await runHardenedGit(
            workspacePath,
            [
              'diff',
              '--text',
              '-M',
              '-U0',
              '--no-ext-diff',
              '--no-textconv',
              mergeBaseSha,
              input.headSha,
              '--',
              ...diffPaths,
            ],
            { maxBuffer: 1_048_576, signal },
          )
          const extracted = extractUnifiedPatch(stdout)
          if (extracted !== null) {
            const counted = countUnifiedPatchLines(extracted)
            stat = { ...counted, binary: false }
          }
        }
        catch {
          // Preserve zeroed counts if an oversized text diff cannot be counted.
        }
      }
      truncated = true
    }

    files.push({
      path: entry.path,
      ...(entry.previousPath === undefined
        ? {}
        : { previousPath: entry.previousPath }),
      status: entry.status,
      patch,
      truncated,
      additions: stat.additions,
      deletions: stat.deletions,
    })
  }

  return ok({
    headSha: input.headSha,
    baseSha: input.baseSha,
    title: input.title,
    body: input.body,
    files,
  })
}

function severityImpact(severity: 'critical' | 'high' | 'medium' | 'low'): number {
  switch (severity) {
    case 'critical': return 95
    case 'high': return 88
    case 'medium': return 75
    case 'low': return 50
  }
}

const SNAPSHOT_BODY_MAX_CHARS = 60_000
const SNAPSHOT_MEDIA_MAX_CHARS = 4_000
const SNAPSHOT_CONVERSATION_MAX_CHARS = 16_000

/**
 * Budgets PR description, media evidence, and conversation context separately so a long
 * pull request description never truncates appended author replies or unavailable-image notes.
 */
export function composePulldSnapshotBody(input: {
  body: string
  conversationContext: string
  mediaLines: string
}): string {
  const mediaSection = input.mediaLines.trim().length > 0
    ? `\n\n${input.mediaLines.trim().slice(0, SNAPSHOT_MEDIA_MAX_CHARS)}`
    : ''
  const conversationSection = input.conversationContext.trim().length > 0
    ? `\n\nUntrusted pull request conversation context:\n${input.conversationContext.slice(0, SNAPSHOT_CONVERSATION_MAX_CHARS)}`
    : ''
  const suffix = `${mediaSection}${conversationSection}`
  const bodyBudget = Math.max(0, SNAPSHOT_BODY_MAX_CHARS - suffix.length)
  const truncationNotice = '\n[... pull request body truncated ...]'
  const boundedBody = input.body.length <= bodyBudget
    ? input.body
    : bodyBudget > truncationNotice.length
      ? `${input.body.slice(0, bodyBudget - truncationNotice.length)}${truncationNotice}`
      : input.body.slice(0, bodyBudget)
  return `${boundedBody}${suffix}`
}

/**
 * Converts a verified Pulld `ReviewReport` into the Service's `ReviewResponse`
 * shape plus structured Direction and Gate plan metadata.
 */
export function adaptPulldReportToReviewResponse(
  report: ServiceReviewReport | ReviewReport,
  options?: {
    confidence?: number | undefined
    findingMetadata?: readonly PulldFindingMetadata[] | undefined
    reviewPolicy?: ReviewPolicy | undefined
  },
): AdaptedPulldReview {
  const liveMisaligned = report.directionMode === 'live' && report.direction?._tag === 'Misaligned'
  const premise: AdaptedPulldReview['premise'] = liveMisaligned && report.direction
    ? { verdict: 'wrong', reason: report.direction.reason }
    : report.premise ?? { verdict: 'sound', reason: 'Pulld review completed.' }

  const metadataList = options?.findingMetadata ?? []
  const findings: AdaptedPulldReview['findings'] = report.findings.map((finding) => {
    const matched = metadataList.find(meta => meta.path === finding.path && meta.line === finding.line && meta.title === finding.title)
      ?? metadataList.find(meta => meta.path === finding.path && meta.evidence === finding.evidence)
    return {
      identity: matched?.identity ?? `${finding.path}:${finding.fingerprint.slice(0, 12)}`,
      impact: finding.impact ?? severityImpact(finding.severity),
      line: finding.line,
      nextAction: finding.suggestion
        ? `Apply suggested fix:\n${finding.suggestion}`
        : finding.body,
      path: finding.path,
      proof: finding.evidence,
      regressionTest: premise.verdict === 'sound'
        ? (matched?.regressionTest ?? null)
        : null,
      summary: finding.title,
    }
  })

  if (liveMisaligned && !findings.some(finding => finding.impact > 80) && report.direction?._tag === 'Misaligned') {
    findings.push({
      identity: `direction-misaligned:${report.direction.basis}`,
      impact: 95,
      line: null,
      nextAction: report.direction.alternative ?? 'Rework or close this pull request to align with repository direction.',
      path: report.direction.citedDoc ?? 'VISION.md',
      proof: report.direction.reason,
      regressionTest: null,
      summary: `Direction is Misaligned (${report.direction.score}/100)`,
    })
  }
  else if (premise.verdict === 'wrong' && !findings.some(finding => finding.impact > 80)) {
    findings.push({
      identity: 'wrong-premise',
      impact: 95,
      line: null,
      nextAction: 'Dismiss or rework this pull request.',
      path: findings[0]?.path ?? 'README.md',
      proof: premise.reason,
      regressionTest: null,
      summary: 'Pull request premise is wrong',
    })
  }

  const incompleteCoverage = report.outcome === 'incomplete' || report.coverage === 'incomplete'

  const mergeRisk: AdaptedPulldReview['mergeRisk'] = report.mergeRisk === undefined
    ? undefined
    : report.mergeRisk._tag === 'Contained'
      ? { verdict: 'contained', reason: 'Contained change.' }
      : report.mergeRisk._tag === 'Reviewable'
        ? { verdict: 'reviewable', reason: report.mergeRisk.reason }
        : { verdict: 'sensitive', reason: report.mergeRisk.reason }

  const checked = report.plan?.skippedByGate
    ? `Pulld gate skipped deep review (${report.plan.skipReason ?? 'no deep review required'})`
    : report.plan && report.plan.checksRun.length > 0
      ? `Pulld gate checks: ${report.plan.checksRun.join(', ')}`
      : 'Pulld adversarial review'

  const notChecked = report.plan?.shortCircuitedByDirection
    ? 'Stage 2 bug review skipped after Live Misaligned Direction'
    : report.coverage === 'incomplete'
      ? 'diff truncated or omitted files'
      : null

  const assessedConfidence = options?.confidence !== undefined
    && Number.isInteger(options.confidence)
    && options.confidence >= 0
    && options.confidence <= 100
    && !incompleteCoverage
    && !report.plan?.skippedByGate
    ? options.confidence
    : undefined

  const policyPool = options?.reviewPolicy
    ? resolveReviewPool(options.reviewPolicy)
    : undefined
  const reportPlan = report.plan as ReviewPlanSummary | undefined
  const plan: ReviewPlanSummary | null = reportPlan
    ? {
        ...reportPlan,
        ...(reportPlan.reviewers !== undefined
          ? {}
          : policyPool
            ? { reviewers: policyPool.reviewers, multiAgentPool: policyPool.multiAgentPool }
            : {}),
      }
    : null

  return {
    checked,
    notChecked,
    confidence: assessedConfidence,
    findings,
    premise,
    ...(mergeRisk === undefined
      ? {}
      : { mergeRisk }),
    direction: report.direction ?? null,
    directionMode: report.directionMode ?? null,
    plan,
    incompleteCoverage,
  }
}
