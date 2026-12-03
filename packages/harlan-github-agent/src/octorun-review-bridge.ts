import type { DirectionAssessment, DirectionMode, LoadedRepoContext, AgentProvider as OctorunAgentProvider, ProjectValuesContext, ProofMode, ReviewPlanSummary, ReviewReport, ReviewSnapshot } from '@harlan-zw/octorun'
import type { AgentProvider } from './agent-provider.ts'
import type { Result } from './result.ts'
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
  err as octorunErr,
  ok as octorunOk,
  openStore,
  parseDirectionPayload,
  parseReviewReport,
  parseStoredDirection,
  planPullRequestReview,
} from '@harlan-zw/octorun'
import { err, ok } from './result.ts'

export {
  COMPILED_SPECIALIZED_CHECKS,
  directionHoldsAutomation,
  directionShortCircuitsStage2,
  directionStatusFromScore,
  formatDirectionLines,
  gatedReviewPreset,
  loadTrustedProjectValues,
  parseDirectionPayload,
  parseStoredDirection,
  planPullRequestReview,
}
export type { DirectionAssessment, DirectionMode, ProjectValuesContext, ReviewPlanSummary }

export interface ServiceProviderAdapterOptions {
  provider: AgentProvider
  model: string
  workspace: string
  reasoningEffort?: string
}

/**
 * Adapts a `harlan-github-agent` provider (Codex, OpenCode, or Agy) to `@harlan-zw/octorun`'s
 * `AgentProvider` contract so the Service can run Octorun review workflows directly.
 */
export function adaptServiceProviderToOctorun(options: ServiceProviderAdapterOptions): OctorunAgentProvider {
  return {
    id: `service:${options.provider.name}`,
    inputTokenOverhead: 512,
    async generate(request) {
      const prompt = request.messages.map(message => `[${message.role.toUpperCase()}]\n${message.content}`).join('\n\n')
      let lastMessage = ''
      let inputTokens = 0
      let outputTokens = 0
      let failureReason: string | null = null
      for await (const event of options.provider.runTurn({
        model: options.model,
        outputSchema: { type: 'object' },
        prompt,
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
        sessionId: null,
        signal: request.signal,
        workspace: request.workspace ?? options.workspace,
      })) {
        if (event._tag === 'Message') {
          lastMessage = event.text
        }
        else if (event._tag === 'Usage') {
          inputTokens = event.usage.input
          outputTokens = event.usage.output
        }
        else if (event._tag === 'Failed') {
          failureReason = event.reason
        }
      }
      if (failureReason !== null)
        return octorunErr({ _tag: 'Transient', message: failureReason, usage: { inputTokens, outputTokens, costUsd: null } })
      if (!lastMessage.trim())
        return octorunErr({ _tag: 'Permanent', message: `The ${options.provider.name} turn returned no final message.`, usage: { inputTokens, outputTokens, costUsd: null } })
      return octorunOk({ text: lastMessage, usage: { inputTokens, outputTokens, costUsd: null } })
    },
  }
}

export interface RunOctorunServiceReviewOptions {
  repository: string
  pullRequestNumber: number
  snapshot: ReviewSnapshot
  provider: OctorunAgentProvider
  workspace?: { path: string, proofMode: ProofMode }
  repoContext?: LoadedRepoContext
  projectValues?: ProjectValuesContext
  useGate?: boolean
  now?: () => Date
}

/**
 * Runs Octorun's review chain in-process and returns the verified `ReviewReport`
 * (including premise, mergeRisk, proof, direction, and gate plan metadata).
 */
export async function runOctorunServiceReview(options: RunOctorunServiceReviewOptions): Promise<Result<ReviewReport, string>> {
  const now = options.now ?? (() => new Date())
  const store = openStore({ path: ':memory:', now })
  try {
    const taskTypes = createReviewTaskTypes({
      provider: options.provider,
      snapshots: { read: async () => octorunOk(options.snapshot) },
      ...(options.workspace
        ? {
            prepareWorkspace: async () => octorunOk({
              path: options.workspace!.path,
              proofMode: options.workspace!.proofMode,
              async cleanup() {},
            }),
          }
        : {}),
      ...(options.repoContext
        ? { loadRepoContext: async () => octorunOk(options.repoContext!) }
        : {}),
      ...(options.projectValues
        ? { loadProjectValues: async () => octorunOk(options.projectValues!) }
        : {}),
    })
    const runner = createRunner({
      store,
      taskTypes,
      publisher: {
        authorize: async () => octorunOk(undefined),
        reconcile: async () => octorunOk(null),
        publish: async () => octorunOk({ id: 'service-bridge', url: null, data: {} }),
      },
      now,
      concurrency: 1,
    })
    const useGate = options.useGate === true
      || options.repoContext?.config.gate?.enabled === true
      || (options.repoContext?.config.checks?.length ?? 0) > 0
    const preset = useGate ? gatedReviewPreset() : adversarialReviewPreset()
    const started = runner.start({
      event: {
        id: `service:${options.repository}:${options.pullRequestNumber}:${options.snapshot.headSha}`,
        source: 'manual',
        name: 'pull_request',
        action: 'service_review',
        repository: { id: 1, fullName: options.repository, installationId: 1 },
        actor: null,
        target: { _tag: 'PullRequest', number: options.pullRequestNumber, headSha: options.snapshot.headSha, baseSha: options.snapshot.baseSha },
        occurredAt: now().toISOString(),
        receivedAt: now().toISOString(),
        semanticKey: `service:${options.repository}:${options.pullRequestNumber}:${options.snapshot.headSha}`,
        data: {},
      },
      workflow: { ...preset, tasks: preset.tasks.filter(task => task.uses !== 'review.publish') },
      policy: { enabled: true, capabilities: ['repository:read', 'agent:invoke'], maxConcurrency: 1 },
      configuration: { source: 'harlan-github-agent', sha: options.snapshot.baseSha, digest: 'service-bridge-v1' },
      requestId: `service-${options.pullRequestNumber}-${options.snapshot.headSha}`,
    })
    if (started._tag === 'Err')
      return err(started.error.message)
    await runner.drain()
    const finished = runner.inspect(started.value.id)
    if (!finished || finished.state._tag !== 'Succeeded')
      return err(finished?.state._tag === 'Failed' ? finished.state.error.message : `Octorun review ended in state ${finished?.state._tag ?? 'unknown'}.`)
    const report = parseReviewReport(finished.tasks.find(task => task.definition.uses === 'review.verify')?.output)
    return report._tag === 'Err' ? err(report.error.message) : ok(report.value)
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
 * via `@harlan-zw/octorun`, reducing manual rate maintenance in Service configuration.
 */
export async function loadPaybackRatesFromModelsDev(options: {
  models: readonly string[]
  cachePath?: string
  fetch?: typeof globalThis.fetch
  now?: () => Date
}): Promise<Result<Record<string, PaybackRateEntry>, string>> {
  const catalog = await loadModelCatalog({
    ...(options.cachePath ? { cachePath: options.cachePath } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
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
