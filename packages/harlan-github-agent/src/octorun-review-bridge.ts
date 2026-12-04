import type { DirectionAssessment, DirectionMode, LoadedRepoContext, AgentProvider as OctorunAgentProvider, ProjectValuesContext, ProofMode, ReviewFile, ReviewPlanSummary, ReviewReport, ReviewSnapshot } from '@harlan-zw/octorun'
import type { AgentProvider } from './agent-provider.ts'
import type { Result } from './result.ts'
import { execFile } from 'node:child_process'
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
  err as octorunErr,
  ok as octorunOk,
  openStore,
  parseDirectionPayload,
  parseReviewReport,
  parseStoredDirection,
  planPullRequestReview,
} from '@harlan-zw/octorun'
import { err, ok } from './result.ts'

const execFileAsync = promisify(execFile)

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
  planPullRequestReview,
}
export type { DirectionAssessment, DirectionMode, ProjectValuesContext, ReviewPlanSummary }

export interface ServiceProviderUsageSample {
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
  reasoning: number
}

export interface ServiceProviderAdapterOptions {
  provider: AgentProvider
  model: string
  workspace: string
  reasoningEffort?: string
  onUsage?: (usage: ServiceProviderUsageSample) => void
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
          if (event.usage._tag === 'Available') {
            inputTokens = event.usage.input
            outputTokens = event.usage.output
            options.onUsage?.({
              input: event.usage.input,
              cachedInput: event.usage.cachedInput,
              cacheWrite: event.usage.cacheWrite,
              output: event.usage.output,
              reasoning: event.usage.reasoning,
            })
          }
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

export interface TrustedOctorunGateContext {
  repoContext: LoadedRepoContext
  projectValues: ProjectValuesContext
}

export interface AdaptedOctorunReview {
  checked: string
  notChecked: string | null
  confidence: number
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
}

const HEX_SHA_PATTERN = /^[a-f0-9]{40,64}$/i

async function readTrustedGitFile(workspacePath: string, baseSha: string, filePath: string, signal?: AbortSignal): Promise<ReturnType<typeof octorunOk<string | null>>> {
  if (!HEX_SHA_PATTERN.test(baseSha))
    return octorunOk(null)
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'show', `${baseSha}:${filePath}`], {
      maxBuffer: 1_048_576,
      signal,
    })
    return octorunOk(stdout)
  }
  catch {
    // Missing file, uninitialized test workspace, or absent base object reads as null.
    return octorunOk(null)
  }
}

async function listTrustedGitDir(workspacePath: string, baseSha: string, dirPath: string, signal?: AbortSignal): Promise<ReturnType<typeof octorunOk<string[]>>> {
  if (!HEX_SHA_PATTERN.test(baseSha))
    return octorunOk([])
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'ls-tree', '--name-only', `${baseSha}:${dirPath}`], {
      maxBuffer: 262_144,
      signal,
    })
    return octorunOk(stdout.split('\n').map(line => line.trim()).filter(Boolean))
  }
  catch {
    // Missing directory at base commit reads as empty.
    return octorunOk([])
  }
}

/**
 * Reads trusted default-branch `.octorun.yaml` and repository filter docs strictly from `baseSha`.
 *
 * Returns `ok(null)` when `.octorun.yaml` is absent or neither `gate.enabled` nor `checks`
 * is configured, so repositories without Octorun gate config stay on the existing review path.
 */
export async function loadTrustedOctorunGateContextFromGit(
  workspacePath: string,
  baseSha: string,
  signal?: AbortSignal,
): Promise<Result<TrustedOctorunGateContext | null, string>> {
  const rawConfig = await readTrustedGitFile(workspacePath, baseSha, '.octorun.yaml', signal)
  if (rawConfig._tag === 'Err')
    return err(rawConfig.error.message)
  if (rawConfig.value === null)
    return ok(null)

  const repoContext = await loadTrustedRepoContext(path => readTrustedGitFile(workspacePath, baseSha, path, signal))
  if (repoContext._tag === 'Err')
    return err(repoContext.error.message)

  const gateConfigured = repoContext.value.config.gate?.enabled === true
    || (repoContext.value.config.checks?.length ?? 0) > 0
  if (!gateConfigured)
    return ok(null)

  const projectValues = await loadTrustedProjectValues(
    path => readTrustedGitFile(workspacePath, baseSha, path, signal),
    dirPath => listTrustedGitDir(workspacePath, baseSha, dirPath, signal),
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
  if (hunkStart === -1)
    return rawDiff.startsWith('@@ ') ? rawDiff : null
  return rawDiff.slice(hunkStart + 1)
}

/**
 * Builds an Octorun `ReviewSnapshot` from the verified local Git worktree diff (`baseSha...headSha`).
 */
export async function buildOctorunSnapshotFromGit(
  workspacePath: string,
  input: { title: string, body: string, baseSha: string, headSha: string },
  signal?: AbortSignal,
): Promise<Result<ReviewSnapshot, string>> {
  if (!HEX_SHA_PATTERN.test(input.baseSha) || !HEX_SHA_PATTERN.test(input.headSha))
    return err('Octorun review requires full hexadecimal baseSha and headSha commit SHAs.')
  const range = `${input.baseSha}...${input.headSha}`
  let nameStatusRaw: string
  let numstatRaw: string
  try {
    const [ns, num] = await Promise.all([
      execFileAsync('git', ['-C', workspacePath, 'diff', '--name-status', '-M', range], { maxBuffer: 4 * 1024 * 1024, signal }),
      execFileAsync('git', ['-C', workspacePath, 'diff', '--numstat', '-M', range], { maxBuffer: 4 * 1024 * 1024, signal }),
    ])
    nameStatusRaw = ns.stdout
    numstatRaw = num.stdout
  }
  catch (error) {
    return err(`Could not read Git diff for Octorun review: ${error instanceof Error ? error.message : String(error)}`)
  }

  const counts = new Map<string, { additions: number, deletions: number }>()
  for (const line of numstatRaw.split('\n')) {
    if (!line.trim())
      continue
    const [added, deleted, ...rest] = line.split('\t')
    const rawPath = rest.join('\t').trim()
    if (!rawPath)
      continue
    counts.set(rawPath, {
      additions: added === '-' ? 0 : Number.parseInt(added ?? '0', 10) || 0,
      deletions: deleted === '-' ? 0 : Number.parseInt(deleted ?? '0', 10) || 0,
    })
  }

  const entries: Array<{ status: string, path: string, previousPath?: string }> = []
  for (const line of nameStatusRaw.split('\n')) {
    if (!line.trim())
      continue
    const parts = line.split('\t')
    const code = parts[0] ?? 'M'
    if ((code.startsWith('R') || code.startsWith('C')) && parts.length >= 3) {
      entries.push({ status: mapGitStatus(code), previousPath: parts[1]!, path: parts[2]! })
    }
    else if (parts.length >= 2) {
      entries.push({ status: mapGitStatus(code), path: parts[1]! })
    }
  }

  const files: ReviewFile[] = []
  let remainingPatchBytes = 120_000
  for (const entry of entries.slice(0, 60)) {
    let patch: string | null = null
    let truncated = false
    if (remainingPatchBytes > 0) {
      try {
        const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'diff', '-U3', range, '--', entry.path], {
          maxBuffer: 1_048_576,
          signal,
        })
        const extracted = extractUnifiedPatch(stdout)
        if (extracted !== null) {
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
        // Binary or unreadable diff hunk falls back to null patch with truncated=true.
        truncated = true
      }
    }
    else {
      truncated = true
    }
    const stat = counts.get(entry.path) ?? { additions: 0, deletions: 0 }
    files.push({
      path: entry.path,
      ...(entry.previousPath === undefined ? {} : { previousPath: entry.previousPath }),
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

/**
 * Converts a verified Octorun `ReviewReport` into the Service's `ReviewResponse`
 * shape plus structured Direction and Gate plan metadata.
 */
export function adaptOctorunReportToReviewResponse(report: ReviewReport): AdaptedOctorunReview {
  const findings: AdaptedOctorunReview['findings'] = report.findings.map(finding => ({
    identity: `${finding.path}:${finding.line}:${finding.fingerprint.slice(0, 12)}`,
    impact: finding.impact ?? severityImpact(finding.severity),
    line: finding.line,
    nextAction: finding.suggestion ? `Apply suggested fix:\n${finding.suggestion}` : finding.body,
    path: finding.path,
    proof: finding.evidence,
    regressionTest: null,
    summary: finding.title,
  }))

  const liveMisaligned = report.directionMode === 'live' && report.direction?._tag === 'Misaligned'
  if (liveMisaligned && findings.length === 0 && report.direction?._tag === 'Misaligned') {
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

  const premise: AdaptedOctorunReview['premise'] = liveMisaligned && report.direction
    ? { verdict: 'wrong', reason: report.direction.reason }
    : report.premise ?? { verdict: 'sound', reason: 'Octorun review completed.' }

  const mergeRisk: AdaptedOctorunReview['mergeRisk'] = report.mergeRisk === undefined
    ? undefined
    : report.mergeRisk._tag === 'Contained'
      ? { verdict: 'contained', reason: 'Contained change.' }
      : report.mergeRisk._tag === 'Reviewable'
        ? { verdict: 'reviewable', reason: report.mergeRisk.reason }
        : { verdict: 'sensitive', reason: report.mergeRisk.reason }

  const checked = report.plan?.skippedByGate
    ? `Octorun gate skipped deep review (${report.plan.skipReason ?? 'no deep review required'})`
    : report.plan && report.plan.checksRun.length > 0
      ? `Octorun gate checks: ${report.plan.checksRun.join(', ')}`
      : 'Octorun adversarial review'

  const notChecked = report.plan?.shortCircuitedByDirection
    ? 'Stage 2 bug review skipped after Live Misaligned Direction'
    : report.coverage === 'incomplete'
      ? 'diff truncated or omitted files'
      : null

  const confidence = report.outcome === 'clean' ? 92 : report.outcome === 'actionable' ? 90 : 60

  return {
    checked,
    notChecked,
    confidence,
    findings,
    premise,
    ...(mergeRisk === undefined ? {} : { mergeRisk }),
    direction: report.direction ?? null,
    directionMode: report.directionMode ?? null,
    plan: report.plan ?? null,
  }
}
