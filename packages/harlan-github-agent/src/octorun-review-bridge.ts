import type { DirectionAssessment, DirectionMode, LoadedRepoContext, AgentProvider as OctorunAgentProvider, ProjectValuesContext, ProofMode, ReviewFile, ReviewPlanSummary, ReviewReport, ReviewSnapshot } from '@harlan-zw/octorun'
import type { AgentProvider, AgentTokenUsage, AgentTurnRequest } from './agent-provider.ts'
import type { AgentMedia } from './github-media.ts'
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
  toolPolicy?: AgentTurnRequest['toolPolicy']
  media?: readonly AgentMedia[]
  taskId?: string
  signal?: AbortSignal
  now?: () => Date
  onUsage?: (usage: ServiceProviderUsageSample) => void
  onTurnCompleted?: (turn: {
    startedAt: string
    completedAt: string
    outcome: 'Answered' | 'Failed'
    usage: AgentTokenUsage
    sessionId: string | null
  }) => void
}

const OCTORUN_DIRECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'verdict', 'basis', 'reason', 'alternative', 'citedDoc'],
  properties: {
    score: { type: 'integer' },
    verdict: { type: 'string', enum: ['aligned', 'reconsider', 'misaligned'] },
    basis: { type: ['string', 'null'], enum: ['vision', 'architecture', 'simplicity', null] },
    reason: { type: 'string' },
    alternative: { type: ['string', 'null'] },
    citedDoc: { type: ['string', 'null'] },
  },
} as const

const OCTORUN_VERIFY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['accepted'],
  properties: {
    accepted: { type: 'array', items: { type: 'string' } },
  },
} as const

const OCTORUN_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['premise', 'mergeRisk', 'findings'],
  properties: {
    premise: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['verdict', 'reason'],
      properties: {
        verdict: { type: 'string', enum: ['sound', 'wrong'] },
        reason: { type: 'string' },
      },
    },
    mergeRisk: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['verdict', 'reason'],
      properties: {
        verdict: { type: 'string', enum: ['contained', 'reviewable', 'sensitive'] },
        reason: { type: 'string' },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'side', 'line', 'title', 'body', 'evidence', 'severity', 'confidence', 'impact', 'suggestion'],
        properties: {
          path: { type: 'string' },
          side: { type: 'string', enum: ['LEFT', 'RIGHT'] },
          line: { type: 'integer' },
          title: { type: 'string' },
          body: { type: 'string' },
          evidence: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          confidence: { type: 'integer' },
          impact: { type: ['integer', 'null'] },
          suggestion: { type: ['string', 'null'] },
        },
      },
    },
  },
} as const

function octorunStageSchema(systemPrompt: string): unknown {
  if (systemPrompt.includes('Score direction independently'))
    return OCTORUN_DIRECTION_SCHEMA
  if (systemPrompt.includes('Independently challenge'))
    return OCTORUN_VERIFY_SCHEMA
  return OCTORUN_REVIEW_SCHEMA
}

/**
 * Strips `null` optional fields returned by strict closed schemas (Codex) before
 * handing review JSON to Octorun's boundary parsers, which expect omitted optional keys.
 */
function normalizeReviewJsonForOctorun(raw: string, schema: unknown): string {
  if (schema !== OCTORUN_REVIEW_SCHEMA)
    return raw
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return raw
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return raw
  const record = { ...(parsed as Record<string, unknown>) }
  if (record.premise === null)
    delete record.premise
  if (record.mergeRisk === null)
    delete record.mergeRisk
  if (Array.isArray(record.findings)) {
    record.findings = record.findings.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item))
        return item
      const finding = { ...(item as Record<string, unknown>) }
      if (finding.impact === null)
        delete finding.impact
      if (finding.suggestion === null)
        delete finding.suggestion
      return finding
    })
  }
  return JSON.stringify(record)
}

/**
 * Adapts a `harlan-github-agent` provider (Codex, OpenCode, or Agy) to `@harlan-zw/octorun`'s
 * `AgentProvider` contract so the Service can run Octorun review workflows directly.
 */
export function adaptServiceProviderToOctorun(options: ServiceProviderAdapterOptions): OctorunAgentProvider {
  const now = options.now ?? (() => new Date())
  return {
    id: `service:${options.provider.name}`,
    inputTokenOverhead: 512,
    async generate(request) {
      const effectiveSignal = options.signal ? AbortSignal.any([request.signal, options.signal]) : request.signal
      if (effectiveSignal.aborted)
        return octorunErr({ _tag: 'Authorization', message: 'The review worker was cancelled before this turn started.', usage: { inputTokens: 0, outputTokens: 0, costUsd: null } })

      const startedAt = now().toISOString()
      const systemPrompt = request.messages.find(message => message.role === 'system')?.content ?? ''
      const outputSchema = octorunStageSchema(systemPrompt)
      const prompt = request.messages.map(message => `[${message.role.toUpperCase()}]\n${message.content}`).join('\n\n')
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
          ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
          ...(options.toolPolicy ? { toolPolicy: options.toolPolicy } : {}),
          ...(options.media && options.media.length > 0 ? { media: options.media } : {}),
          ...(options.taskId ? { taskId: options.taskId } : {}),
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
        const usagePayload = { inputTokens: lastUsage?.input ?? 0, outputTokens: lastUsage?.output ?? 0, costUsd: null }
        if (effectiveSignal.aborted)
          return octorunErr({ _tag: 'Authorization', message: 'The review worker cancelled this turn.', usage: usagePayload })
        if (failureReason !== null)
          return octorunErr({ _tag: 'Transient', message: failureReason, usage: usagePayload })
        if (!lastMessage.trim())
          return octorunErr({ _tag: 'Permanent', message: `The ${options.provider.name} turn returned no final message.`, usage: usagePayload })
        answered = true
        return octorunOk({ text: normalizeReviewJsonForOctorun(lastMessage, outputSchema), usage: usagePayload })
      }
      finally {
        if (lastUsage !== null)
          options.onUsage?.(lastUsage)
        options.onTurnCompleted?.({
          startedAt,
          completedAt: now().toISOString(),
          outcome: answered ? 'Answered' : 'Failed',
          usage: lastUsage === null ? { _tag: 'Unavailable' } : { _tag: 'Available', ...lastUsage },
          sessionId: lastSessionId,
        })
      }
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
  incompleteCoverage: boolean
}

const HEX_SHA_PATTERN = /^[a-f0-9]{40,64}$/i

async function isGitWorktree(workspacePath: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'rev-parse', '--is-inside-work-tree'], {
      maxBuffer: 4096,
      signal,
    })
    return stdout.trim() === 'true'
  }
  catch {
    // Non-git test workspace directories cleanly bypass Octorun Git discovery.
    return false
  }
}

async function resolveTrustedCommit(workspacePath: string, trustedRef: string, signal?: AbortSignal): Promise<Result<string, string>> {
  const candidate = HEX_SHA_PATTERN.test(trustedRef)
    ? `${trustedRef}^{commit}`
    : trustedRef.startsWith('refs/remotes/origin/')
      ? `${trustedRef}^{commit}`
      : `refs/remotes/origin/${trustedRef}^{commit}`
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'rev-parse', '--verify', '--quiet', candidate], {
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
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'ls-tree', trustedSha, '--', `:(literal)${filePath}`], {
      maxBuffer: 16_384,
      signal,
    })
    return ok(stdout.trim().length > 0)
  }
  catch (error) {
    return err(`Could not inspect trusted tree ${trustedSha} for ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function readTrustedGitFile(workspacePath: string, trustedSha: string, filePath: string, signal?: AbortSignal): Promise<ReturnType<typeof octorunOk<string | null>> | ReturnType<typeof octorunErr>> {
  const exists = await gitPathExistsInTree(workspacePath, trustedSha, filePath, signal)
  if (exists._tag === 'Err')
    return octorunErr({ _tag: 'Transient', message: exists.error })
  if (!exists.value)
    return octorunOk(null)
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'show', `${trustedSha}:${filePath}`], {
      maxBuffer: 1_048_576,
      signal,
    })
    return octorunOk(stdout)
  }
  catch (error) {
    return octorunErr({ _tag: 'Transient', message: `Could not read trusted base file ${filePath}: ${error instanceof Error ? error.message : String(error)}` })
  }
}

async function listTrustedGitDir(workspacePath: string, trustedSha: string, dirPath: string, signal?: AbortSignal): Promise<ReturnType<typeof octorunOk<string[]>> | ReturnType<typeof octorunErr>> {
  const exists = await gitPathExistsInTree(workspacePath, trustedSha, dirPath, signal)
  if (exists._tag === 'Err')
    return octorunErr({ _tag: 'Transient', message: exists.error })
  if (!exists.value)
    return octorunOk([])
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'ls-tree', '--name-only', `${trustedSha}:${dirPath}`], {
      maxBuffer: 262_144,
      signal,
    })
    return octorunOk(stdout.split('\n').map(line => line.trim()).filter(Boolean))
  }
  catch (error) {
    return octorunErr({ _tag: 'Transient', message: `Could not list trusted base directory ${dirPath}: ${error instanceof Error ? error.message : String(error)}` })
  }
}

/**
 * Reads trusted default-branch `.octorun.yaml` and repository filter docs strictly from
 * the repository's default branch ref (or verified commit SHA), never from an unmerged PR
 * head or stacked parent branch.
 *
 * Returns `ok(null)` when the workspace is not a Git repository, `.octorun.yaml` is absent
 * on the trusted ref, or neither `gate.enabled` nor `checks` is configured.
 */
export async function loadTrustedOctorunGateContextFromGit(
  workspacePath: string,
  trustedDefaultRef: string,
  signal?: AbortSignal,
): Promise<Result<TrustedOctorunGateContext | null, string>> {
  if (!await isGitWorktree(workspacePath, signal))
    return ok(null)

  const resolved = await resolveTrustedCommit(workspacePath, trustedDefaultRef, signal)
  if (resolved._tag === 'Err')
    return resolved
  const trustedSha = resolved.value

  const rawConfig = await readTrustedGitFile(workspacePath, trustedSha, '.octorun.yaml', signal)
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
  if (hunkStart === -1)
    return rawDiff.startsWith('@@ ') ? rawDiff : null
  return rawDiff.slice(hunkStart + 1)
}

function parseNulSeparatedNumstat(raw: string): Map<string, { additions: number, deletions: number }> {
  const counts = new Map<string, { additions: number, deletions: number }>()
  const tokens = raw.split('\0')
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    if (!token) {
      index++
      continue
    }
    const parts = token.split('\t')
    const added = parts[0] === '-' ? 0 : Number.parseInt(parts[0] ?? '0', 10) || 0
    const deleted = parts[1] === '-' ? 0 : Number.parseInt(parts[1] ?? '0', 10) || 0
    const inlinePath = parts.slice(2).join('\t')
    if (inlinePath.length > 0) {
      counts.set(inlinePath, { additions: added, deletions: deleted })
      index++
    }
    else {
      // Rename/copy record with `-z`: empty path in header, then oldPath\0newPath\0.
      const newPath = tokens[index + 2] ?? ''
      if (newPath)
        counts.set(newPath, { additions: added, deletions: deleted })
      index += 3
    }
  }
  return counts
}

function parseNulSeparatedNameStatus(raw: string): Array<{ status: string, path: string, previousPath?: string }> {
  const entries: Array<{ status: string, path: string, previousPath?: string }> = []
  const tokens = raw.split('\0')
  let index = 0
  while (index < tokens.length) {
    const code = tokens[index]
    if (!code) {
      index++
      continue
    }
    if (code.startsWith('R') || code.startsWith('C')) {
      const previousPath = tokens[index + 1]
      const path = tokens[index + 2]
      if (previousPath && path)
        entries.push({ status: mapGitStatus(code), previousPath, path })
      index += 3
    }
    else {
      const path = tokens[index + 1]
      if (path)
        entries.push({ status: mapGitStatus(code), path })
      index += 2
    }
  }
  return entries
}

/**
 * Builds an Octorun `ReviewSnapshot` from the verified local Git worktree diff (`baseSha...headSha`).
 *
 * Preserves every changed path (up to Octorun's 3000-file snapshot limit) so Stage 0 gate
 * rules never miss protected or specialized paths past file 60, marking omitted patches as truncated.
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
      execFileAsync('git', ['-C', workspacePath, 'diff', '--name-status', '-M', '-z', range], { maxBuffer: 4 * 1024 * 1024, signal }),
      execFileAsync('git', ['-C', workspacePath, 'diff', '--numstat', '-M', '-z', range], { maxBuffer: 4 * 1024 * 1024, signal }),
    ])
    nameStatusRaw = ns.stdout
    numstatRaw = num.stdout
  }
  catch (error) {
    return err(`Could not read Git diff for Octorun review: ${error instanceof Error ? error.message : String(error)}`)
  }

  const counts = parseNulSeparatedNumstat(numstatRaw)
  const entries = parseNulSeparatedNameStatus(nameStatusRaw)
  if (entries.length > 3000)
    return err(`Pull request changes ${entries.length} files, exceeding Octorun's 3000-file snapshot limit.`)

  const files: ReviewFile[] = []
  let remainingPatchBytes = 120_000
  const maxPatchedFiles = 60
  for (const [index, entry] of entries.entries()) {
    let patch: string | null = null
    let truncated = false
    if (index < maxPatchedFiles && remainingPatchBytes > 0) {
      const diffPaths = (entry.previousPath ? [entry.previousPath, entry.path] : [entry.path]).map(path => `:(literal)${path}`)
      try {
        const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'diff', '-M', '-U3', range, '--', ...diffPaths], {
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
    identity: `${finding.path}:${finding.fingerprint.slice(0, 12)}`,
    impact: finding.impact ?? severityImpact(finding.severity),
    line: finding.line,
    nextAction: finding.suggestion ? `Apply suggested fix:\n${finding.suggestion}` : finding.body,
    path: finding.path,
    proof: finding.evidence,
    regressionTest: null,
    summary: finding.title,
  }))

  const liveMisaligned = report.directionMode === 'live' && report.direction?._tag === 'Misaligned'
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

  const incompleteCoverage = report.outcome === 'incomplete' || report.coverage === 'incomplete'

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
    incompleteCoverage,
  }
}
