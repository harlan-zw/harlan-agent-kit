// Compares baseline and ablated `claude plugin eval` runs and plans targeted ablation runs.
// Run: pnpm eval:ablation --baseline <path> --candidate <path> [--component <name>] [--min-delta <n>] [--json]
// Plan: pnpm eval:ablation --plan [--component <name>] [--model <model>] [--max-cases <n>] [--runs <n>] [--json]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const DEFAULT_MIN_DELTA = 0.05
const DEFAULT_MODEL = 'claude-opus-5-5'
const DEFAULT_MAX_CASES = 4
const DEFAULT_RUNS = 1
const DEFAULT_EVAL_DIR = 'harlan-agent-kit/evals'
const DEFAULT_PLUGIN_TARGET = 'harlan-agent-kit'
const EPSILON = 1e-9
const VALID_CASE_NAME = /^[a-z0-9][\w.-]*$/i
const SAFE_SHELL_TOKEN = /^[\w./:@%+=,-]+$/
const GATED_TOOLS = new Set([
  'Bash',
  'Edit',
  'WebFetch',
  'WebSearch',
  'Write',
])

const STOP_TOKENS = new Set([
  'agent',
  'and',
  'for',
  'harlan',
  'hook',
  'hooks',
  'kit',
  'nuxt',
  'plugin',
  'skill',
  'skills',
  'the',
])

export type Result<T, E> = { _tag: 'Ok', value: T } | { _tag: 'Err', error: E }

export type AblationVerdict = 'REMOVE' | 'KEEP' | 'MIXED'

export type CaseStatus = 'improved' | 'regressed' | 'unchanged'

export interface AblationError {
  code:
    | 'cli-usage'
    | 'file-read'
    | 'invalid-json'
    | 'unsupported-schema'
    | 'invalid-eval-file'
    | 'invalid-min-delta'
    | 'no-shared-cases'
    | 'invalid-eval-dir'
    | 'invalid-case-name'
    | 'no-matching-cases'
  message: string
}

export interface EvalCaseSummary {
  name: string
  score: number
  passRate: number
  costUsd: number
  runs: number
  skippedPaidGraders: boolean
  errors: string[]
}

export interface EvalRunSummary {
  schemaVersion: number
  model: string | undefined
  ablation: string | undefined
  partial: boolean
  partialReason: string | undefined
  totalCostUsd: number
  cases: EvalCaseSummary[]
}

export interface CaseComparison {
  name: string
  baselineScore: number
  candidateScore: number
  scoreDelta: number
  baselinePassRate: number
  candidatePassRate: number
  passRateDelta: number
  baselineCostUsd: number
  candidateCostUsd: number
  costDeltaUsd: number
  status: CaseStatus
  baselineSkippedPaidGraders: boolean
  candidateSkippedPaidGraders: boolean
}

export interface AblationComparison {
  component: string | undefined
  minDelta: number
  verdict: AblationVerdict
  reason: string
  baselineModel: string | undefined
  candidateModel: string | undefined
  sharedCaseCount: number
  baselineOnlyCases: string[]
  candidateOnlyCases: string[]
  baselineMeanScore: number
  candidateMeanScore: number
  meanScoreDelta: number
  baselinePassRate: number
  candidatePassRate: number
  passRateDelta: number
  baselineSharedCostUsd: number
  candidateSharedCostUsd: number
  sharedCostDeltaUsd: number
  baselineTotalCostUsd: number
  candidateTotalCostUsd: number
  totalCostDeltaUsd: number
  regressedCases: string[]
  improvedCases: string[]
  warnings: string[]
  cases: CaseComparison[]
}

export interface CompareOptions {
  component?: string
  minDelta?: number
}

export interface DiscoveredEvalCase {
  name: string
  dir: string
  source: 'case.yaml' | 'prompt.md'
  description: string
  maxTurns: number
  hasScaffold: boolean
  llmGraderCount: number
  allowedTools: string[]
  tags: string[]
  searchableText: string
}

export interface PlanOptions {
  component?: string
  model?: string
  runs?: number
  maxCases?: number
  evalDir?: string
  pluginTarget?: string
  outputPath?: string
}

export interface AblationPlan {
  component: string | undefined
  model: string
  runs: number
  evalDir: string
  matchedCases: DiscoveredEvalCase[]
  selectedCases: DiscoveredEvalCase[]
  caseGlob: string
  needsScaffold: boolean
  allowedTools: string[]
  baselineOutputPath: string
  outputPath: string
  baselineCommand: string
  command: string
  compareCommand: string
}

export type CliCommand
  = | { _tag: 'Help' }
    | {
      _tag: 'Compare'
      baselinePath: string
      candidatePath: string
      component: string | undefined
      minDelta: number
      json: boolean
    }
    | {
      _tag: 'Plan'
      component: string | undefined
      model: string
      runs: number
      maxCases: number
      evalDir: string
      outputPath: string | undefined
      json: boolean
    }

function ok<T>(value: T): Result<T, never> {
  return { _tag: 'Ok', value }
}

function err<E>(error: E): Result<never, E> {
  return { _tag: 'Err', error }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseArmRuns(rawArms: unknown): {
  runs: number
  meanScore: number | undefined
  passRate: number | undefined
  costUsd: number
  skippedPaidGraders: boolean
  errors: string[]
} {
  if (!isRecord(rawArms) || !Array.isArray(rawArms.with)) {
    return {
      runs: 0,
      meanScore: undefined,
      passRate: undefined,
      costUsd: 0,
      skippedPaidGraders: false,
      errors: [],
    }
  }

  let scoreSum = 0
  let scoreCount = 0
  let passedCount = 0
  let passedMeasured = 0
  let costUsd = 0
  let skippedPaidGraders = false
  const errors: string[] = []

  for (const entry of rawArms.with) {
    if (!isRecord(entry))
      continue
    if (isFiniteNumber(entry.score)) {
      scoreSum += entry.score
      scoreCount++
    }
    if (typeof entry.passed === 'boolean') {
      if (entry.passed)
        passedCount++
      passedMeasured++
    }
    if (isFiniteNumber(entry.costUsd))
      costUsd += entry.costUsd
    if (isFiniteNumber(entry.judgeCostUsd))
      costUsd += entry.judgeCostUsd
    if (entry.skippedPaidGraders === true)
      skippedPaidGraders = true
    if (typeof entry.error === 'string' && entry.error.trim() !== '')
      errors.push(entry.error.trim())
  }

  return {
    runs: rawArms.with.length,
    meanScore: scoreCount > 0
      ? scoreSum / scoreCount
      : undefined,
    passRate: passedMeasured > 0
      ? passedCount / passedMeasured
      : undefined,
    costUsd,
    skippedPaidGraders,
    errors,
  }
}

/** Parses one `claude plugin eval` JSON payload into a typed run summary. */
export function parseEvalResult(input: unknown, label = 'eval result'): Result<EvalRunSummary, AblationError> {
  if (!isRecord(input))
    return err({ code: 'invalid-eval-file', message: `${label}: expected a JSON object.` })

  const schemaVersion = input.schemaVersion === undefined
    ? 1
    : input.schemaVersion
  if (schemaVersion !== 1) {
    return err({
      code: 'unsupported-schema',
      message: `${label}: unsupported schemaVersion ${String(schemaVersion)}. Expected 1.`,
    })
  }

  if (!Array.isArray(input.cases) || input.cases.length === 0) {
    return err({
      code: 'invalid-eval-file',
      message: `${label}: cases must be a non-empty array.`,
    })
  }

  const seenNames = new Set<string>()
  const cases: EvalCaseSummary[] = []
  let sumCaseCost = 0

  for (let index = 0; index < input.cases.length; index++) {
    const rawCase = input.cases[index]
    if (!isRecord(rawCase)) {
      return err({
        code: 'invalid-eval-file',
        message: `${label}: case at index ${index} must be an object.`,
      })
    }

    const name = typeof rawCase.name === 'string'
      ? rawCase.name.trim()
      : ''
    if (name === '') {
      return err({
        code: 'invalid-eval-file',
        message: `${label}: case at index ${index} is missing a non-empty name.`,
      })
    }

    if (seenNames.has(name)) {
      return err({
        code: 'invalid-eval-file',
        message: `${label}: duplicate case name "${name}".`,
      })
    }
    seenNames.add(name)

    const armStats = parseArmRuns(rawCase.arms)
    const rawAggregates = isRecord(rawCase.aggregates)
      ? rawCase.aggregates
      : undefined
    const score = rawAggregates && isFiniteNumber(rawAggregates.score)
      ? rawAggregates.score
      : armStats.meanScore
    const passRate = rawAggregates && isFiniteNumber(rawAggregates.passRate)
      ? rawAggregates.passRate
      : armStats.passRate

    if (score === undefined || passRate === undefined) {
      return err({
        code: 'invalid-eval-file',
        message: `${label}: case "${name}" is missing numeric score or passRate.`,
      })
    }

    sumCaseCost += armStats.costUsd
    cases.push({
      name,
      score,
      passRate,
      costUsd: armStats.costUsd,
      runs: armStats.runs,
      skippedPaidGraders: armStats.skippedPaidGraders,
      errors: armStats.errors,
    })
  }

  const suite = isRecord(input.suite)
    ? input.suite
    : undefined
  const model = suite && typeof suite.modelOverride === 'string' && suite.modelOverride.trim() !== ''
    ? suite.modelOverride.trim()
    : undefined
  const ablation = suite && typeof suite.ablation === 'string' && suite.ablation.trim() !== ''
    ? suite.ablation.trim()
    : undefined
  const totalCostUsd = isFiniteNumber(input.costUsd) && input.costUsd >= 0
    ? input.costUsd
    : sumCaseCost
  const partial = input.partial === true
  const partialReason = typeof input.partialReason === 'string' && input.partialReason.trim() !== ''
    ? input.partialReason.trim()
    : undefined

  return ok({
    schemaVersion: 1,
    model,
    ablation,
    partial,
    partialReason,
    totalCostUsd,
    cases,
  })
}

/** Parses raw JSON text from a `claude plugin eval` result file. */
export function parseEvalResultText(text: string, label = 'eval result'): Result<EvalRunSummary, AblationError> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return err({ code: 'invalid-json', message: `${label}: file does not contain valid JSON.` })
  }
  return parseEvalResult(parsed, label)
}

function classifyDelta(delta: number, minDelta: number): CaseStatus {
  if (minDelta === 0) {
    if (delta < -EPSILON)
      return 'regressed'
    if (delta > EPSILON)
      return 'improved'
    return 'unchanged'
  }
  if (delta <= -(minDelta - EPSILON))
    return 'regressed'
  if (delta >= minDelta - EPSILON)
    return 'improved'
  return 'unchanged'
}

/** Compares a baseline run against an ablated candidate run across shared cases. */
export function compareAblation(
  baseline: EvalRunSummary,
  candidate: EvalRunSummary,
  options: CompareOptions = {},
): Result<AblationComparison, AblationError> {
  const minDelta = options.minDelta ?? DEFAULT_MIN_DELTA
  if (!Number.isFinite(minDelta) || minDelta < 0 || minDelta > 1) {
    return err({
      code: 'invalid-min-delta',
      message: `min-delta must be a number between 0 and 1. Got ${String(minDelta)}.`,
    })
  }

  const baselineByName = new Map(baseline.cases.map(entry => [entry.name, entry]))
  const candidateByName = new Map(candidate.cases.map(entry => [entry.name, entry]))

  const sharedNames = [
    ...baselineByName.keys(),
  ]
    .filter(name => candidateByName.has(name))
    .sort((a, b) => a.localeCompare(b))

  if (sharedNames.length === 0) {
    return err({
      code: 'no-shared-cases',
      message: 'Baseline and candidate share no eval case names.',
    })
  }

  const baselineOnlyCases = [
    ...baselineByName.keys(),
  ]
    .filter(name => !candidateByName.has(name))
    .sort((a, b) => a.localeCompare(b))
  const candidateOnlyCases = [
    ...candidateByName.keys(),
  ]
    .filter(name => !baselineByName.has(name))
    .sort((a, b) => a.localeCompare(b))

  const cases: CaseComparison[] = []
  const regressedCases: string[] = []
  const improvedCases: string[] = []
  const warnings: string[] = []

  let baselineScoreSum = 0
  let candidateScoreSum = 0
  let baselinePassRateSum = 0
  let candidatePassRateSum = 0
  let baselineSharedCostUsd = 0
  let candidateSharedCostUsd = 0

  const baselineSkippedNames: string[] = []
  const candidateSkippedNames: string[] = []
  const errorCases: string[] = []

  for (const name of sharedNames) {
    const base = baselineByName.get(name)!
    const cand = candidateByName.get(name)!
    const scoreDelta = cand.score - base.score
    const passRateDelta = cand.passRate - base.passRate
    const costDeltaUsd = cand.costUsd - base.costUsd
    const status = classifyDelta(scoreDelta, minDelta)

    if (status === 'regressed')
      regressedCases.push(name)
    else if (status === 'improved')
      improvedCases.push(name)

    baselineScoreSum += base.score
    candidateScoreSum += cand.score
    baselinePassRateSum += base.passRate
    candidatePassRateSum += cand.passRate
    baselineSharedCostUsd += base.costUsd
    candidateSharedCostUsd += cand.costUsd

    if (base.skippedPaidGraders)
      baselineSkippedNames.push(name)
    if (cand.skippedPaidGraders)
      candidateSkippedNames.push(name)
    if (base.errors.length > 0 || cand.errors.length > 0)
      errorCases.push(name)

    cases.push({
      name,
      baselineScore: base.score,
      candidateScore: cand.score,
      scoreDelta,
      baselinePassRate: base.passRate,
      candidatePassRate: cand.passRate,
      passRateDelta,
      baselineCostUsd: base.costUsd,
      candidateCostUsd: cand.costUsd,
      costDeltaUsd,
      status,
      baselineSkippedPaidGraders: base.skippedPaidGraders,
      candidateSkippedPaidGraders: cand.skippedPaidGraders,
    })
  }

  const count = cases.length
  const baselineMeanScore = baselineScoreSum / count
  const candidateMeanScore = candidateScoreSum / count
  const meanScoreDelta = candidateMeanScore - baselineMeanScore
  const baselinePassRate = baselinePassRateSum / count
  const candidatePassRate = candidatePassRateSum / count
  const passRateDelta = candidatePassRate - baselinePassRate
  const sharedCostDeltaUsd = candidateSharedCostUsd - baselineSharedCostUsd
  const totalCostDeltaUsd = candidate.totalCostUsd - baseline.totalCostUsd

  const meanScoreDropped = classifyDelta(meanScoreDelta, minDelta) === 'regressed'
  const passRateDropped = passRateDelta < -EPSILON

  let verdict: AblationVerdict
  let reason: string
  if (regressedCases.length > 0 && improvedCases.length > 0) {
    verdict = 'MIXED'
    reason = `${improvedCases.length} case(s) improved and ${regressedCases.length} case(s) regressed by at least ${minDelta}. Split or trim the component manually.`
  }
  else if (regressedCases.length > 0 || passRateDropped || meanScoreDropped) {
    verdict = 'KEEP'
    const causes: string[] = []
    if (regressedCases.length > 0)
      causes.push(`${regressedCases.length} case(s) regressed by at least ${minDelta}`)
    if (passRateDropped)
      causes.push(`pass rate dropped by ${formatPercent(Math.abs(passRateDelta))}`)
    if (meanScoreDropped)
      causes.push(`mean score dropped by ${Math.abs(meanScoreDelta).toFixed(3)}`)
    reason = `Candidate regressed: ${causes.join('; ')}. Keep this component.`
  }
  else {
    verdict = 'REMOVE'
    reason = `No case regressed by ${minDelta} or more, mean score stayed within tolerance, and pass rate held. Remove this component.`
  }

  if (baseline.partial) {
    const suffix = baseline.partialReason
      ? ` (${baseline.partialReason})`
      : ''
    warnings.push(`Baseline run was partial${suffix}.`)
  }
  if (candidate.partial) {
    const suffix = candidate.partialReason
      ? ` (${candidate.partialReason})`
      : ''
    warnings.push(`Candidate run was partial${suffix}.`)
  }
  if (baselineSkippedNames.length > 0)
    warnings.push(`Baseline skipped paid graders on: ${baselineSkippedNames.join(', ')}.`)
  if (candidateSkippedNames.length > 0)
    warnings.push(`Candidate skipped paid graders on: ${candidateSkippedNames.join(', ')}.`)
  if (errorCases.length > 0)
    warnings.push(`Provider or harness errors appeared on: ${errorCases.join(', ')}.`)
  if (baseline.model && candidate.model && baseline.model !== candidate.model)
    warnings.push(`Models differ: baseline used ${baseline.model}, candidate used ${candidate.model}.`)

  return ok({
    component: options.component,
    minDelta,
    verdict,
    reason,
    baselineModel: baseline.model,
    candidateModel: candidate.model,
    sharedCaseCount: count,
    baselineOnlyCases,
    candidateOnlyCases,
    baselineMeanScore,
    candidateMeanScore,
    meanScoreDelta,
    baselinePassRate,
    candidatePassRate,
    passRateDelta,
    baselineSharedCostUsd,
    candidateSharedCostUsd,
    sharedCostDeltaUsd,
    baselineTotalCostUsd: baseline.totalCostUsd,
    candidateTotalCostUsd: candidate.totalCostUsd,
    totalCostDeltaUsd,
    regressedCases,
    improvedCases,
    warnings,
    cases,
  })
}

function parseFrontmatter(markdown: string): { frontmatter: Record<string, unknown>, body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown)
  if (!match)
    return { frontmatter: {}, body: markdown }
  try {
    const parsed = parseYaml(match[1]!)
    return {
      frontmatter: isRecord(parsed)
        ? parsed
        : {},
      body: match[2]!,
    }
  }
  catch {
    return { frontmatter: {}, body: markdown }
  }
}

function readGradersMeta(caseDir: string): { llmGraderCount: number, text: string } {
  const gradersDir = join(caseDir, 'graders')
  if (!existsSync(gradersDir))
    return { llmGraderCount: 0, text: '' }

  let llmGraderCount = 0
  const texts: string[] = []
  for (const entry of readdirSync(gradersDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md'))
      continue
    const raw = readFileSync(join(gradersDir, entry.name), 'utf8')
    const { frontmatter } = parseFrontmatter(raw)
    if (frontmatter.type === 'llm')
      llmGraderCount++
    texts.push(raw)
  }
  return {
    llmGraderCount,
    text: texts.join('\n'),
  }
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
}

/** Scans an eval directory for `case.yaml` and `prompt.md` cases. */
export function discoverEvalCases(evalsDir: string): Result<DiscoveredEvalCase[], AblationError> {
  if (!existsSync(evalsDir)) {
    return err({
      code: 'invalid-eval-dir',
      message: `Eval directory does not exist: ${evalsDir}.`,
    })
  }

  const discovered: DiscoveredEvalCase[] = []
  let entries
  try {
    entries = readdirSync(evalsDir, { withFileTypes: true })
  }
  catch (error) {
    return err({
      code: 'invalid-eval-dir',
      message: `Cannot read eval directory ${evalsDir}: ${error instanceof Error
        ? error.message
        : String(error)}.`,
    })
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'results' || entry.name.startsWith('.'))
      continue

    const caseDir = join(evalsDir, entry.name)
    const caseYamlPath = join(caseDir, 'case.yaml')
    const promptMdPath = join(caseDir, 'prompt.md')

    if (existsSync(caseYamlPath)) {
      let parsed: unknown
      try {
        parsed = parseYaml(readFileSync(caseYamlPath, 'utf8'))
      }
      catch {
        return err({
          code: 'invalid-eval-dir',
          message: `Cannot parse YAML in ${caseYamlPath}.`,
        })
      }
      const record = isRecord(parsed)
        ? parsed
        : {}
      const name = typeof record.name === 'string' && record.name.trim() !== ''
        ? record.name.trim()
        : entry.name
      if (!VALID_CASE_NAME.test(name)) {
        return err({
          code: 'invalid-case-name',
          message: `Eval case name "${name}" in ${caseYamlPath} must match ${VALID_CASE_NAME.source}.`,
        })
      }
      const description = typeof record.description === 'string'
        ? record.description.trim()
        : ''
      const context = isRecord(record.context)
        ? record.context
        : undefined
      const execution = isRecord(record.execution)
        ? record.execution
        : undefined
      const maxTurns = execution && isFiniteNumber(execution.max_turns) && execution.max_turns > 0
        ? execution.max_turns
        : 12
      const hasScaffold = Boolean(context && typeof context.scaffold_script === 'string' && context.scaffold_script.trim() !== '')
      const prompt = execution && typeof execution.prompt === 'string'
        ? execution.prompt
        : ''
      const allowedTools = execution
        ? parseStringArray(execution.allowed_tools)
        : []
      const tags = parseStringArray(record.tags)
      const graders = readGradersMeta(caseDir)
      const inlineGraders = Array.isArray(record.graders)
        ? record.graders
        : []
      let inlineLlmCount = 0
      const inlineGraderText: string[] = []
      for (const item of inlineGraders) {
        if (!isRecord(item))
          continue
        if (item.type === 'llm')
          inlineLlmCount++
        if (typeof item.criteria === 'string')
          inlineGraderText.push(item.criteria)
        if (typeof item.name === 'string')
          inlineGraderText.push(item.name)
      }

      discovered.push({
        name,
        dir: caseDir,
        source: 'case.yaml',
        description,
        maxTurns,
        hasScaffold,
        llmGraderCount: graders.llmGraderCount + inlineLlmCount,
        allowedTools,
        tags,
        searchableText: [
          name,
          description,
          tags.join(' '),
          prompt,
          graders.text,
          ...inlineGraderText,
        ].join('\n').toLowerCase(),
      })
      continue
    }

    if (existsSync(promptMdPath)) {
      if (!VALID_CASE_NAME.test(entry.name)) {
        return err({
          code: 'invalid-case-name',
          message: `Eval case directory "${entry.name}" must match ${VALID_CASE_NAME.source}.`,
        })
      }
      const rawPrompt = readFileSync(promptMdPath, 'utf8')
      const { frontmatter, body } = parseFrontmatter(rawPrompt)
      const maxTurns = isFiniteNumber(frontmatter.max_turns) && frontmatter.max_turns > 0
        ? frontmatter.max_turns
        : 12
      const allowedTools = parseStringArray(frontmatter.allowed_tools)
      const tags = parseStringArray(frontmatter.tags)
      const graders = readGradersMeta(caseDir)
      const firstLine = body.trim().split('\n')[0]?.trim() ?? ''

      discovered.push({
        name: entry.name,
        dir: caseDir,
        source: 'prompt.md',
        description: firstLine,
        maxTurns,
        hasScaffold: false,
        llmGraderCount: graders.llmGraderCount,
        allowedTools,
        tags,
        searchableText: [
          entry.name,
          tags.join(' '),
          body,
          graders.text,
        ].join('\n').toLowerCase(),
      })
    }
  }

  discovered.sort((a, b) => a.name.localeCompare(b.name))
  return ok(discovered)
}

function normalizeComponentSlug(component: string): string {
  let cleaned = component.trim().toLowerCase()
  cleaned = cleaned.replace(/^harlan-agent-kit\/(?:skills|hooks|references)\//, '')
  cleaned = cleaned.replace(/\/skill\.md$/, '')
  cleaned = cleaned.replace(/\.(?:sh|md|ts)$/, '')
  cleaned = cleaned.replace(/^\/+|\/+$/g, '')
  return cleaned
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function scoreCaseForComponent(evalCase: DiscoveredEvalCase, slug: string): number {
  const lowerName = evalCase.name.toLowerCase()
  if (lowerName === slug || lowerName.startsWith(`${slug}-`))
    return 100

  if (evalCase.tags.some(tag => tag.toLowerCase() === slug))
    return 90

  const slugPattern = new RegExp(`(^|[^a-z0-9-])${escapeRegExp(slug)}([^a-z0-9-]|$)`, 'i')
  if (slugPattern.test(lowerName))
    return 85
  if (slugPattern.test(evalCase.searchableText))
    return 70

  const slugTokens = slug
    .split(/[-_\s/]+/)
    .filter(token => token.length >= 2 && !STOP_TOKENS.has(token))

  if (slugTokens.length === 0)
    return 0

  const nameTokens = new Set(lowerName.split('-'))
  let matchedNameTokens = 0
  for (const token of slugTokens) {
    if (nameTokens.has(token))
      matchedNameTokens++
  }

  if (matchedNameTokens > 0)
    return 30 + matchedNameTokens * 20

  return 0
}

function compareByCheapest(a: DiscoveredEvalCase, b: DiscoveredEvalCase): number {
  return (Number(a.hasScaffold) - Number(b.hasScaffold))
    || (a.llmGraderCount - b.llmGraderCount)
    || (a.maxTurns - b.maxTurns)
    || a.name.localeCompare(b.name)
}

function buildCaseGlob(selected: readonly DiscoveredEvalCase[], allCases: readonly DiscoveredEvalCase[]): string {
  const names = selected.map(entry => entry.name).sort((a, b) => a.localeCompare(b))
  if (names.length === 1)
    return names[0]!

  const firstParts = names[0]!.split('-')
  let sharedPartsCount = firstParts.length
  for (const name of names.slice(1)) {
    const parts = name.split('-')
    let matched = 0
    while (matched < sharedPartsCount && matched < parts.length && parts[matched] === firstParts[matched])
      matched++
    sharedPartsCount = matched
  }

  if (sharedPartsCount > 0) {
    const prefix = `${firstParts.slice(0, sharedPartsCount).join('-')}-`
    const selectedSet = new Set(names)
    const prefixMatches = allCases.filter(entry => entry.name.startsWith(prefix))
    if (prefixMatches.length === names.length && prefixMatches.every(entry => selectedSet.has(entry.name)))
      return `${prefix}*`
  }

  return `{${names.join(',')}}`
}

function sanitizeFilenameSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'ablation'
}

function shellQuote(value: string, forceSingleQuotes = false): string {
  if (!forceSingleQuotes && value !== '' && SAFE_SHELL_TOKEN.test(value))
    return value
  return `'${value.replace(/'/g, '\'\\\'\'')}'`
}

function isGatedTool(tool: string): boolean {
  const baseName = tool.split('(')[0] ?? tool
  return GATED_TOOLS.has(baseName) || baseName.startsWith('mcp__')
}

function collectGatedTools(selected: readonly DiscoveredEvalCase[]): string[] {
  const tools = new Set<string>()
  for (const evalCase of selected) {
    for (const tool of evalCase.allowedTools) {
      if (isGatedTool(tool))
        tools.add(tool)
    }
  }
  return [...tools].sort((a, b) => a.localeCompare(b))
}

/** Selects the cheapest targeted eval cases and builds the `claude plugin eval` command. */
export function buildAblationPlan(
  cases: readonly DiscoveredEvalCase[],
  options: PlanOptions = {},
): Result<AblationPlan, AblationError> {
  if (cases.length === 0) {
    return err({
      code: 'no-matching-cases',
      message: 'Found no eval cases in the eval directory.',
    })
  }

  for (const evalCase of cases) {
    if (!VALID_CASE_NAME.test(evalCase.name)) {
      return err({
        code: 'invalid-case-name',
        message: `Eval case name "${evalCase.name}" must match ${VALID_CASE_NAME.source}.`,
      })
    }
  }

  const model = options.model ?? DEFAULT_MODEL
  const runs = options.runs ?? DEFAULT_RUNS
  const maxCases = options.maxCases ?? DEFAULT_MAX_CASES
  const evalDir = options.evalDir ?? DEFAULT_EVAL_DIR
  const pluginTarget = options.pluginTarget ?? DEFAULT_PLUGIN_TARGET

  let matchedCases: DiscoveredEvalCase[]
  if (options.component) {
    const slug = normalizeComponentSlug(options.component)
    const scored = cases
      .map(evalCase => ({
        evalCase,
        score: scoreCaseForComponent(evalCase, slug),
      }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => (b.score - a.score) || compareByCheapest(a.evalCase, b.evalCase))

    if (scored.length === 0) {
      const available = cases.map(entry => entry.name).join(', ')
      return err({
        code: 'no-matching-cases',
        message: `No eval cases matched component "${options.component}". Available cases: ${available}.`,
      })
    }
    const directMatches = scored.filter(entry => entry.score >= 70)
    const relevant = directMatches.length > 0
      ? directMatches
      : scored
    matchedCases = relevant.map(entry => entry.evalCase)
  }
  else {
    matchedCases = [...cases].sort(compareByCheapest)
  }

  const selectedCases = matchedCases.slice(0, Math.max(1, maxCases))
  const caseGlob = buildCaseGlob(selectedCases, cases)
  const needsScaffold = selectedCases.some(entry => entry.hasScaffold)
  const allowedTools = collectGatedTools(selectedCases)
  const fileSlug = sanitizeFilenameSlug(options.component ?? 'suite')
  const baselineOutputPath = `${evalDir}/results/ablation-${fileSlug}-baseline.json`
  const outputPath = options.outputPath ?? `${evalDir}/results/ablation-${fileSlug}-candidate.json`

  const sharedCommandParts = [
    'claude plugin eval',
    shellQuote(pluginTarget),
    '--ablation none',
    '--no-publish',
    `--model ${shellQuote(model)}`,
    `--runs ${runs}`,
  ]
  if (needsScaffold)
    sharedCommandParts.push('--scaffold')
  if (allowedTools.length > 0)
    sharedCommandParts.push(`--allow-tools ${allowedTools.map(tool => shellQuote(tool)).join(' ')}`)
  sharedCommandParts.push(`--case ${shellQuote(caseGlob, true)}`)

  const baselineCommand = [...sharedCommandParts, `--json ${shellQuote(baselineOutputPath)}`].join(' ')
  const command = [...sharedCommandParts, `--json ${shellQuote(outputPath)}`].join(' ')
  const compareParts = [
    'pnpm eval:ablation',
    `--baseline ${shellQuote(baselineOutputPath)}`,
    `--candidate ${shellQuote(outputPath)}`,
  ]
  if (options.component)
    compareParts.push(`--component ${shellQuote(options.component)}`)
  const compareCommand = compareParts.join(' ')

  return ok({
    component: options.component,
    model,
    runs,
    evalDir,
    matchedCases,
    selectedCases,
    caseGlob,
    needsScaffold,
    allowedTools,
    baselineOutputPath,
    outputPath,
    baselineCommand,
    command,
    compareCommand,
  })
}

function formatSigned(value: number, digits: number): string {
  const fixed = value.toFixed(digits)
  return value > 0
    ? `+${fixed}`
    : fixed
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function formatSignedPercent(value: number): string {
  const pct = (value * 100).toFixed(1)
  return value > 0
    ? `+${pct}%`
    : `${pct}%`
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`
}

function formatSignedUsd(value: number): string {
  const abs = Math.abs(value).toFixed(4)
  if (value > 0)
    return `+$${abs}`
  if (value < 0)
    return `-$${abs}`
  return `$0.0000`
}

function formatTable(rows: readonly (readonly string[])[], rightAlignColumns: ReadonlySet<number>): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map(row => row[col]!.length)))
  return rows
    .map(row => row.map((cell, col) => rightAlignColumns.has(col)
      ? cell.padStart(widths[col]!)
      : cell.padEnd(widths[col]!)).join('  '))
    .join('\n')
}

/** Formats an ablation comparison as a scannable plain-text report. */
export function formatComparisonReport(report: AblationComparison): string {
  const lines: string[] = []
  const target = report.component
    ? ` (${report.component})`
    : ''
  lines.push(`Verdict: ${report.verdict}${target}`)
  lines.push(`Reason: ${report.reason}`)
  lines.push('')
  lines.push(
    `Shared cases: ${report.sharedCaseCount} | `
    + `Mean score: ${report.baselineMeanScore.toFixed(3)} -> ${report.candidateMeanScore.toFixed(3)} (${formatSigned(report.meanScoreDelta, 3)}) | `
    + `Pass rate: ${formatPercent(report.baselinePassRate)} -> ${formatPercent(report.candidatePassRate)} (${formatSignedPercent(report.passRateDelta)})`,
  )
  lines.push(
    `Shared cost: ${formatUsd(report.baselineSharedCostUsd)} -> ${formatUsd(report.candidateSharedCostUsd)} (${formatSignedUsd(report.sharedCostDeltaUsd)}) | `
    + `Total run cost: ${formatUsd(report.baselineTotalCostUsd)} -> ${formatUsd(report.candidateTotalCostUsd)} (${formatSignedUsd(report.totalCostDeltaUsd)}) | `
    + `Min delta: ${report.minDelta}`,
  )
  lines.push('')

  const tableRows: string[][] = [
    [
      'case',
      'base',
      'cand',
      'delta',
      'pass',
      'cost delta',
      'status',
    ],
    ...report.cases.map(entry => [
      entry.name,
      entry.baselineScore.toFixed(3),
      entry.candidateScore.toFixed(3),
      formatSigned(entry.scoreDelta, 3),
      `${formatPercent(entry.baselinePassRate)}->${formatPercent(entry.candidatePassRate)}`,
      formatSignedUsd(entry.costDeltaUsd),
      entry.status,
    ]),
  ]
  lines.push(formatTable(tableRows, new Set([1, 2, 3, 5])))

  if (report.baselineOnlyCases.length > 0)
    lines.push(`\nSkipped baseline-only cases (${report.baselineOnlyCases.length}): ${report.baselineOnlyCases.join(', ')}`)
  if (report.candidateOnlyCases.length > 0)
    lines.push(`\nSkipped candidate-only cases (${report.candidateOnlyCases.length}): ${report.candidateOnlyCases.join(', ')}`)
  if (report.warnings.length > 0) {
    lines.push('\nWarnings:')
    for (const warning of report.warnings)
      lines.push(`- ${warning}`)
  }

  return lines.join('\n')
}

/** Formats an ablation plan as a scannable plain-text report. */
export function formatPlanReport(plan: AblationPlan): string {
  const lines: string[] = []
  const label = plan.component ?? 'all'
  lines.push(`Ablation plan: ${label}`)
  lines.push(`Selected ${plan.selectedCases.length} of ${plan.matchedCases.length} matching case(s) for ${plan.model}.`)
  lines.push('')

  const tableRows: string[][] = [
    [
      'case',
      'source',
      'turns',
      'llm',
      'scaffold',
    ],
    ...plan.selectedCases.map(entry => [
      entry.name,
      entry.source,
      String(entry.maxTurns),
      String(entry.llmGraderCount),
      entry.hasScaffold ? 'yes' : 'no',
    ]),
  ]
  lines.push(formatTable(tableRows, new Set([2, 3])))
  lines.push('')
  lines.push('Baseline eval command (run before editing):')
  lines.push(`  ${plan.baselineCommand}`)
  lines.push('')
  lines.push('Candidate eval command (run after removing the component):')
  lines.push(`  ${plan.command}`)
  lines.push('')
  lines.push('Compare command:')
  lines.push(`  ${plan.compareCommand}`)
  return lines.join('\n')
}

const USAGE = [
  'Usage:',
  '  pnpm eval:ablation --baseline <path> --candidate <path> [--component <name>] [--min-delta <n>] [--json]',
  '  pnpm eval:ablation --plan [--component <name>] [--model <model>] [--max-cases <n>] [--runs <n>] [--eval-dir <path>] [--output <path>] [--json]',
].join('\n')

function readOptionValue(args: readonly string[], index: number, flag: string): Result<string, AblationError> {
  const value = args[index + 1]
  if (value === undefined || value.trim() === '' || value.startsWith('--'))
    return err({ code: 'cli-usage', message: `Missing value for ${flag}.\n${USAGE}` })
  return ok(value)
}

function parsePositiveInt(raw: string, flag: string): Result<number, AblationError> {
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1)
    return err({ code: 'cli-usage', message: `${flag} must be a positive integer. Got "${raw}".` })
  return ok(parsed)
}

/** Parses CLI arguments into a typed command. */
export function parseCliArgs(args: readonly string[]): Result<CliCommand, AblationError> {
  if (args.length === 0 || args.includes('--help') || args.includes('-h'))
    return ok({ _tag: 'Help' })

  let isPlan = false
  let baselinePath: string | undefined
  let candidatePath: string | undefined
  let component: string | undefined
  let minDelta = DEFAULT_MIN_DELTA
  let model = DEFAULT_MODEL
  let runs = DEFAULT_RUNS
  let maxCases = DEFAULT_MAX_CASES
  let evalDir = DEFAULT_EVAL_DIR
  let outputPath: string | undefined
  let json = false

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (token === '--plan' || token === 'ablation-plan' || token === 'plan') {
      isPlan = true
      continue
    }
    if (token === '--json') {
      json = true
      continue
    }
    if (token === '--baseline') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      baselinePath = value.value
      i++
      continue
    }
    if (token === '--candidate') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      candidatePath = value.value
      i++
      continue
    }
    if (token === '--component') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      component = value.value
      i++
      continue
    }
    if (token === '--min-delta') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      const parsed = Number(value.value)
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1)
        return err({ code: 'invalid-min-delta', message: `--min-delta must be a number between 0 and 1. Got "${value.value}".` })
      minDelta = parsed
      i++
      continue
    }
    if (token === '--model') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      model = value.value
      i++
      continue
    }
    if (token === '--runs') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      const parsed = parsePositiveInt(value.value, token)
      if (parsed._tag === 'Err')
        return parsed
      runs = parsed.value
      i++
      continue
    }
    if (token === '--max-cases') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      const parsed = parsePositiveInt(value.value, token)
      if (parsed._tag === 'Err')
        return parsed
      maxCases = parsed.value
      i++
      continue
    }
    if (token === '--eval-dir') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      evalDir = value.value
      i++
      continue
    }
    if (token === '--output') {
      const value = readOptionValue(args, i, token)
      if (value._tag === 'Err')
        return value
      outputPath = value.value
      i++
      continue
    }
    return err({ code: 'cli-usage', message: `Unknown option "${token}".\n${USAGE}` })
  }

  if (isPlan) {
    if (baselinePath || candidatePath)
      return err({ code: 'cli-usage', message: `Do not combine --plan with --baseline or --candidate.\n${USAGE}` })
    return ok({
      _tag: 'Plan',
      component,
      model,
      runs,
      maxCases,
      evalDir,
      outputPath,
      json,
    })
  }

  if (!baselinePath || !candidatePath) {
    return err({
      code: 'cli-usage',
      message: `Pass both --baseline and --candidate.\n${USAGE}`,
    })
  }

  return ok({
    _tag: 'Compare',
    baselinePath,
    candidatePath,
    component,
    minDelta,
    json,
  })
}

function readEvalFile(path: string, role: string): Result<EvalRunSummary, AblationError> {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const detail = code === 'ENOENT'
      ? 'file not found'
      : (error instanceof Error
          ? error.message
          : String(error))
    return err({
      code: 'file-read',
      message: `Cannot read ${role} file ${path}: ${detail}.`,
    })
  }
  return parseEvalResultText(text, `${role} (${basename(path)})`)
}

export function runCli(args: readonly string[]): { exitCode: number, stdout: string, stderr: string } {
  const commandResult = parseCliArgs(args)
  if (commandResult._tag === 'Err')
    return { exitCode: 64, stdout: '', stderr: `${commandResult.error.message}\n` }

  const command = commandResult.value
  if (command._tag === 'Help')
    return { exitCode: 0, stdout: `${USAGE}\n`, stderr: '' }

  if (command._tag === 'Plan') {
    const discovered = discoverEvalCases(command.evalDir)
    if (discovered._tag === 'Err')
      return { exitCode: 1, stdout: '', stderr: `${discovered.error.message}\n` }

    const plan = buildAblationPlan(discovered.value, {
      component: command.component,
      model: command.model,
      runs: command.runs,
      maxCases: command.maxCases,
      evalDir: command.evalDir,
      outputPath: command.outputPath,
    })
    if (plan._tag === 'Err')
      return { exitCode: 1, stdout: '', stderr: `${plan.error.message}\n` }

    const stdout = command.json
      ? `${JSON.stringify(plan.value, null, 2)}\n`
      : `${formatPlanReport(plan.value)}\n`
    return { exitCode: 0, stdout, stderr: '' }
  }

  const baseline = readEvalFile(command.baselinePath, 'baseline')
  if (baseline._tag === 'Err')
    return { exitCode: 1, stdout: '', stderr: `${baseline.error.message}\n` }

  const candidate = readEvalFile(command.candidatePath, 'candidate')
  if (candidate._tag === 'Err')
    return { exitCode: 1, stdout: '', stderr: `${candidate.error.message}\n` }

  const comparison = compareAblation(baseline.value, candidate.value, {
    component: command.component,
    minDelta: command.minDelta,
  })
  if (comparison._tag === 'Err')
    return { exitCode: 1, stdout: '', stderr: `${comparison.error.message}\n` }

  const stdout = command.json
    ? `${JSON.stringify(comparison.value, null, 2)}\n`
    : `${formatComparisonReport(comparison.value)}\n`
  return { exitCode: 0, stdout, stderr: '' }
}

function main(): number {
  const result = runCli(process.argv.slice(2))
  if (result.stdout)
    process.stdout.write(result.stdout)
  if (result.stderr)
    process.stderr.write(result.stderr)
  return result.exitCode
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main()
