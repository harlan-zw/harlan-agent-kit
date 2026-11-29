import type { AgentProviderName } from './agent-provider.ts'
import type { AutoMergePolicy } from './auto-merge.ts'
import type { PaybackPricing, PaybackRate } from './payback.ts'
import type { Result } from './result.ts'
import type { AgentConfig, AgentRole, AgentSessionsCodexMode, ClassificationConfig, CodexReasoningEffort, CompletionSmokeAssertion, CompletionSmokeCheck, ExternalRepositoryWatch, GitHubAccount, IssueDiscussionRoute, RepositoryAutoMergeScope, RepositoryMapping, RepositoryOwnership, RoleReasoningEfforts, ServiceTrigger, ServiceUpdateSchedule, TakeOwnershipConfig, ValidatedAgentConfig, WebhookConfig } from './types.ts'
import { execFile } from 'node:child_process'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { parse } from 'yaml'
import { AGENT_ROLES, REASONING_EFFORTS } from './agent-profile.ts'
import { parsePackageReleaseConfig } from './package-release-config.ts'
import { DASHBOARD_LOCAL_HOST } from './public-text.ts'
import { err, ok } from './result.ts'

export interface ConfigIssue {
  path: string
  message: string
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseYaml(text: string): Result<unknown, ConfigIssue[]> {
  try {
    return ok(parse(text))
  }
  catch (error) {
    return err([{
      path: '$',
      message: error instanceof Error ? error.message : 'YAML parsing failed.',
    }])
  }
}

function requiredRecord(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): UnknownRecord | undefined {
  const value = source[key]
  if (isRecord(value))
    return value

  issues.push({ path: `${path}.${key}`, message: 'Expected an object.' })
}

function requiredString(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): string | undefined {
  const value = source[key]
  if (typeof value === 'string' && value.trim().length > 0)
    return value.trim()

  issues.push({ path: `${path}.${key}`, message: 'Expected a non-empty string.' })
}

/** A string that may be absent. `null` means absent; `undefined` means invalid. */
function optionalString(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[], { preserveWhitespace = false } = {}): string | null | undefined {
  const value = source[key]
  if (value === undefined)
    return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 0)
      return preserveWhitespace ? value : trimmed
  }

  issues.push({ path: `${path}.${key}`, message: 'Expected a non-empty string.' })
}

function requiredBoolean(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): boolean | undefined {
  const value = source[key]
  if (typeof value === 'boolean')
    return value

  issues.push({ path: `${path}.${key}`, message: 'Expected a boolean.' })
}

function fixedDate(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): string | undefined {
  const value = source[key]
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`)
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value)
      return value
  }

  issues.push({ path: `${path}.${key}`, message: 'Expected a valid YYYY-MM-DD date.' })
}

function stringArray(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): string[] | undefined {
  const value = source[key]
  if (Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length > 0))
    return value.map(item => (item as string).trim())

  issues.push({ path: `${path}.${key}`, message: 'Expected a list of non-empty strings.' })
}

/** Auto merge is off unless the configuration turns it on. */
function autoMergePolicy(source: UnknownRecord, issues: ConfigIssue[]): AutoMergePolicy | undefined {
  const value = source.auto_merge
  if (value === undefined)
    return { _tag: 'Disabled' }
  if (!isRecord(value)) {
    issues.push({ path: '$.auto_merge', message: 'Expected an object.' })
    return undefined
  }

  const enabled = requiredBoolean(value, 'enabled', '$.auto_merge', issues)
  const confidenceValue = value.minimum_confidence ?? 100
  const minimumConfidence = typeof confidenceValue === 'number' && Number.isInteger(confidenceValue) && confidenceValue >= 0 && confidenceValue <= 100
    ? confidenceValue
    : undefined
  if (minimumConfidence === undefined)
    issues.push({ path: '$.auto_merge.minimum_confidence', message: 'Expected an integer from 0 to 100.' })
  const methodValue = value.method ?? 'squash'
  const method = methodValue === 'merge' || methodValue === 'rebase' || methodValue === 'squash' ? methodValue : undefined
  if (method === undefined)
    issues.push({ path: '$.auto_merge.method', message: 'Expected merge, rebase, or squash.' })

  if (enabled === undefined || minimumConfidence === undefined || method === undefined)
    return undefined
  return enabled ? { _tag: 'Enabled', minimumConfidence, method } : { _tag: 'Disabled' }
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Payback prices Agent turns from dated rates. Absent leaves every cost unpriced. */
function paybackPricing(source: UnknownRecord, issues: ConfigIssue[]): PaybackPricing | undefined {
  const value = source.payback
  if (value === undefined)
    return { rates: {}, ratesCheckedOn: null, hourlyValue: null }
  if (!isRecord(value)) {
    issues.push({ path: '$.payback', message: 'Expected an object.' })
    return undefined
  }
  const before = issues.length
  const hourlyValue = value.hourly_value === undefined ? null : nonNegativeNumber(value.hourly_value) ?? undefined
  if (hourlyValue === undefined)
    issues.push({ path: '$.payback.hourly_value', message: 'Expected a number of US dollars, zero or more.' })
  const checked = value.rates_checked_on
  const ratesCheckedOn = checked === undefined ? null : typeof checked === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(checked) ? checked : undefined
  if (ratesCheckedOn === undefined)
    issues.push({ path: '$.payback.rates_checked_on', message: 'Expected a date such as 2026-11-17.' })
  const rateSource = value.rates ?? {}
  const rates: Record<string, PaybackRate> = {}
  if (!isRecord(rateSource)) {
    issues.push({ path: '$.payback.rates', message: 'Expected an object of models.' })
  }
  else {
    for (const [model, rate] of Object.entries(rateSource)) {
      const path = `$.payback.rates.${model}`
      const input = isRecord(rate) ? nonNegativeNumber(rate.input) : undefined
      const cachedInput = isRecord(rate) ? nonNegativeNumber(rate.cached_input) : undefined
      const cacheWrite = isRecord(rate) ? nonNegativeNumber(rate.cache_write ?? rate.input) : undefined
      const output = isRecord(rate) ? nonNegativeNumber(rate.output) : undefined
      if (input === undefined || cachedInput === undefined || cacheWrite === undefined || output === undefined)
        issues.push({ path, message: 'Expected input, cached_input, and output in US dollars per million tokens. cache_write is optional.' })
      else
        rates[model] = { input, cachedInput, cacheWrite, output }
    }
    if (Object.keys(rateSource).length > 0 && ratesCheckedOn === null)
      issues.push({ path: '$.payback.rates_checked_on', message: 'Rates need the date someone checked them.' })
  }
  if (issues.length > before || hourlyValue === undefined || ratesCheckedOn === undefined)
    return undefined
  return { rates, ratesCheckedOn, hourlyValue }
}

const TIME_ZONES = new Set(Intl.supportedValuesOf('timeZone'))

/** A daily update time. Absent leaves every update to a person; undefined reports an issue. */
function serviceUpdateSchedule(source: UnknownRecord, issues: ConfigIssue[]): ServiceUpdateSchedule | null | undefined {
  const value = source.service_update
  if (value === undefined)
    return null
  if (!isRecord(value)) {
    issues.push({ path: '$.service_update', message: 'Expected an object.' })
    return undefined
  }
  const time = typeof value.at === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.at) : null
  if (time === null)
    issues.push({ path: '$.service_update.at', message: 'Expected a 24 hour HH:MM time.' })
  const timeZone = typeof value.time_zone === 'string' && TIME_ZONES.has(value.time_zone) ? value.time_zone : undefined
  if (timeZone === undefined)
    issues.push({ path: '$.service_update.time_zone', message: 'Expected an IANA time zone, such as Australia/Melbourne.' })
  if (time === null || timeZone === undefined)
    return undefined
  return { minuteOfDay: Number(time[1]) * 60 + Number(time[2]), timeZone }
}

/** Defaults a repository inherits when it names a Merge risk limit it does not set. */
const DEFAULT_MERGE_RISK_FILES = 12
const DEFAULT_MERGE_RISK_LINES = 300

function globList(source: UnknownRecord, key: string, path: string, issues: ConfigIssue[]): readonly string[] | undefined {
  const value = source[key]
  if (value === undefined)
    return []
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'string' || entry === '')) {
    issues.push({ path: `${path}.${key}`, message: 'Expected an array of path patterns.' })
    return undefined
  }
  return value as string[]
}

function wholeNumber(source: UnknownRecord, key: string, fallback: number, path: string, issues: ConfigIssue[]): number | undefined {
  const value = source[key]
  if (value === undefined)
    return fallback
  if (typeof value === 'number' && Number.isInteger(value) && value > 0)
    return value
  issues.push({ path: `${path}.${key}`, message: 'Expected a whole number above zero.' })
  return undefined
}

/**
 * Auto merge covers what Merge risk calls Contained.
 *
 * Every limit has a default, so a repository that opts in without tuning gets
 * the conservative one rather than an unbounded one.
 */
function containedAutoMergeScope(value: UnknownRecord, scopePath: string, repositoryOwnership: RepositoryOwnership | undefined, pullRequestReview: boolean | undefined, issues: ConfigIssue[]): RepositoryAutoMergeScope | undefined {
  const confidenceValue = value.minimum_confidence
  const minimumConfidence = typeof confidenceValue === 'number' && Number.isInteger(confidenceValue) && confidenceValue >= 0 && confidenceValue <= 100
    ? confidenceValue
    : undefined
  if (minimumConfidence === undefined)
    issues.push({ path: `${scopePath}.minimum_confidence`, message: 'Expected an integer from 0 to 100.' })
  if (repositoryOwnership !== 'owned')
    issues.push({ path: `${scopePath}.pull_requests`, message: 'Auto merge for a Contained pull request requires an owned repository.' })
  if (pullRequestReview !== true)
    issues.push({ path: `${scopePath}.pull_requests`, message: 'Auto merge for a Contained pull request requires pull request review.' })

  const riskValue = value.merge_risk === undefined ? {} : value.merge_risk
  if (!isRecord(riskValue)) {
    issues.push({ path: `${scopePath}.merge_risk`, message: 'Expected an object.' })
    return undefined
  }
  const riskPath = `${scopePath}.merge_risk`
  const maximumChangedFiles = wholeNumber(riskValue, 'max_changed_files', DEFAULT_MERGE_RISK_FILES, riskPath, issues)
  const maximumChangedLines = wholeNumber(riskValue, 'max_changed_lines', DEFAULT_MERGE_RISK_LINES, riskPath, issues)
  const sensitivePaths = globList(riskValue, 'sensitive_paths', riskPath, issues)
  const containedPaths = globList(riskValue, 'contained_paths', riskPath, issues)
  const requireTestChangeValue = riskValue.require_test_change
  const requireTestChange = requireTestChangeValue === undefined ? false : requireTestChangeValue
  if (typeof requireTestChange !== 'boolean')
    issues.push({ path: `${riskPath}.require_test_change`, message: 'Expected true or false.' })
  const labelOverridesRiskValue = riskValue.label_overrides_risk
  const labelOverridesRisk = labelOverridesRiskValue === undefined ? true : labelOverridesRiskValue
  if (typeof labelOverridesRisk !== 'boolean')
    issues.push({ path: `${riskPath}.label_overrides_risk`, message: 'Expected true or false.' })

  if (minimumConfidence === undefined || repositoryOwnership !== 'owned' || pullRequestReview !== true)
    return undefined
  if (maximumChangedFiles === undefined || maximumChangedLines === undefined || sensitivePaths === undefined || containedPaths === undefined)
    return undefined
  if (typeof requireTestChange !== 'boolean' || typeof labelOverridesRisk !== 'boolean')
    return undefined
  return {
    _tag: 'Contained',
    labelOverridesRisk,
    minimumConfidence,
    policy: { containedPaths, maximumChangedFiles, maximumChangedLines, requireTestChange, sensitivePaths },
  }
}

/** Auto merge takes labelled pull requests only, unless the repository widens it to every pull request. */
function repositoryAutoMergeScope(source: UnknownRecord, path: string, repositoryOwnership: RepositoryOwnership | undefined, pullRequestReview: boolean | undefined, issues: ConfigIssue[]): RepositoryAutoMergeScope | undefined {
  const value = source.auto_merge
  if (value === undefined)
    return { _tag: 'Labelled', minimumConfidence: null }
  const scopePath = `${path}.auto_merge`
  if (!isRecord(value)) {
    issues.push({ path: scopePath, message: 'Expected an object.' })
    return undefined
  }

  const pullRequests = requiredString(value, 'pull_requests', scopePath, issues)
  if (pullRequests === undefined)
    return undefined
  if (pullRequests === 'labelled') {
    const labelledValue = value.minimum_confidence
    if (labelledValue === undefined)
      return { _tag: 'Labelled', minimumConfidence: null }
    if (typeof labelledValue === 'number' && Number.isInteger(labelledValue) && labelledValue >= 0 && labelledValue <= 100)
      return { _tag: 'Labelled', minimumConfidence: labelledValue }
    issues.push({ path: `${scopePath}.minimum_confidence`, message: 'Expected an integer from 0 to 100.' })
    return undefined
  }
  if (pullRequests === 'contained')
    return containedAutoMergeScope(value, scopePath, repositoryOwnership, pullRequestReview, issues)
  if (pullRequests !== 'every') {
    issues.push({ path: `${scopePath}.pull_requests`, message: 'Expected labelled, contained, or every.' })
    return undefined
  }

  const confidenceValue = value.minimum_confidence
  const minimumConfidence = typeof confidenceValue === 'number' && Number.isInteger(confidenceValue) && confidenceValue >= 0 && confidenceValue <= 100
    ? confidenceValue
    : undefined
  if (minimumConfidence === undefined)
    issues.push({ path: `${scopePath}.minimum_confidence`, message: 'Expected an integer from 0 to 100.' })
  if (repositoryOwnership !== 'owned')
    issues.push({ path: `${scopePath}.pull_requests`, message: 'Auto merge for every pull request requires an owned repository.' })
  if (pullRequestReview !== true)
    issues.push({ path: `${scopePath}.pull_requests`, message: 'Auto merge for every pull request requires pull request review.' })
  if (minimumConfidence === undefined || repositoryOwnership !== 'owned' || pullRequestReview !== true)
    return undefined
  return { _tag: 'Every', minimumConfidence }
}

function ownership(source: UnknownRecord, path: string, issues: ConfigIssue[]): RepositoryOwnership | undefined {
  const value = requiredString(source, 'ownership', path, issues)
  if (value === undefined)
    return undefined
  if (value === 'owned' || value === 'maintained' || value === 'external')
    return value

  issues.push({ path: `${path}.ownership`, message: 'Expected owned, maintained, or external.' })
}

function completionSmokeChecks(value: unknown, productionUrl: string, path: string, issues: ConfigIssue[]): CompletionSmokeCheck[] {
  if (!Array.isArray(value)) {
    issues.push({ path, message: 'Expected a list of smoke checks.' })
    return []
  }
  const origin = URL.parse(productionUrl)?.origin
  const seen = new Set<string>()
  return value.flatMap((entry, index) => {
    const itemPath = `${path}[${index}]`
    if (!isRecord(entry)) {
      issues.push({ path: itemPath, message: 'Expected a smoke check object.' })
      return []
    }
    const configuredPath = requiredString(entry, 'path', itemPath, issues)
    const url = configuredPath === undefined ? null : URL.parse(configuredPath, productionUrl)
    if (configuredPath === undefined || !configuredPath.startsWith('/') || url === null || url.origin !== origin || url.username || url.password || url.hash) {
      if (configuredPath !== undefined)
        issues.push({ path: `${itemPath}.path`, message: 'Use a path on the production origin without credentials or a fragment.' })
      return []
    }
    if (seen.has(url.href)) {
      issues.push({ path: `${itemPath}.path`, message: 'Set one smoke check per URL.' })
      return []
    }
    seen.add(url.href)
    const header = optionalString(entry, 'revision_header', itemPath, issues)
    const text = optionalString(entry, 'body_contains', itemPath, issues, { preserveWhitespace: true })
    const assertions: CompletionSmokeAssertion[] = []
    if (header) {
      if (/^[!#$%&'*+.^\w`|~-]{1,100}$/.test(header))
        assertions.push({ _tag: 'Revision', header: header.toLowerCase() })
      else
        issues.push({ path: `${itemPath}.revision_header`, message: 'Use a valid HTTP header name.' })
    }
    if (text) {
      if (text.length <= 512)
        assertions.push({ _tag: 'BodyText', text })
      else
        issues.push({ path: `${itemPath}.body_contains`, message: 'Use at most 512 characters.' })
    }
    const [first, ...rest] = assertions
    if (first !== undefined)
      return [{ path: configuredPath, assertions: [first, ...rest] }]
    if (header === null && text === null)
      issues.push({ path: itemPath, message: 'Set revision_header, body_contains, or both.' })
    return []
  })
}

function takeOwnership(source: UnknownRecord, path: string, repositoryOwnership: RepositoryOwnership | undefined, issues: ConfigIssue[]): TakeOwnershipConfig | undefined {
  const ownershipConfig = requiredRecord(source, 'take_ownership', path, issues)
  if (ownershipConfig === undefined)
    return undefined

  const enabled = requiredBoolean(ownershipConfig, 'enabled', `${path}.take_ownership`, issues)
  if (enabled === undefined)
    return undefined
  if (!enabled)
    return { _tag: 'Disabled' }

  const productionUrl = requiredString(ownershipConfig, 'production_url', `${path}.take_ownership`, issues)
  const requiredWorkflows = stringArray(ownershipConfig, 'required_workflows', `${path}.take_ownership`, issues)
  const smokePaths = stringArray(ownershipConfig, 'smoke_paths', `${path}.take_ownership`, issues)

  if (repositoryOwnership !== 'owned')
    issues.push({ path: `${path}.take_ownership.enabled`, message: 'Take Ownership requires an owned repository.' })
  if (productionUrl !== undefined && !productionUrl.startsWith('https://'))
    issues.push({ path: `${path}.take_ownership.production_url`, message: 'Expected an HTTPS URL.' })
  if (smokePaths?.some(smokePath => !smokePath.startsWith('/')))
    issues.push({ path: `${path}.take_ownership.smoke_paths`, message: 'Every smoke path must start with /.' })

  if (productionUrl === undefined || requiredWorkflows === undefined || smokePaths === undefined)
    return undefined

  return {
    _tag: 'Enabled',
    productionUrl,
    requiredWorkflows,
    smokePaths,
    ...(ownershipConfig.smoke_checks === undefined
      ? {}
      : {
          smokeChecks: completionSmokeChecks(ownershipConfig.smoke_checks, productionUrl, `${path}.take_ownership.smoke_checks`, issues),
        }),
  }
}

/**
 * The share of each provider's published window unattended work never spends.
 *
 * Codex keeps twenty percent, which on a seven-day window is over a day of
 * interactive work. The GLM Coding Plan keeps half, because the fleet is meant
 * to live there and Harlan still codes against the same plan.
 */
const DEFAULT_RESERVE_PERCENT: Record<AgentProviderName, number> = {
  codex: 20,
  opencode: 50,
  agy: 0,
}

/** opencode answers on the GLM Coding Plan, so the fleet prefers it. */
const DEFAULT_PROVIDER_ORDER: readonly AgentProviderName[] = ['opencode', 'codex', 'agy']

function reservePercent(value: unknown, issues: ConfigIssue[]): Record<AgentProviderName, number> | undefined {
  if (value === undefined)
    return DEFAULT_RESERVE_PERCENT
  if (!isRecord(value)) {
    issues.push({ path: '$.agent.reserve_percent', message: 'Expected a percent for each Agent provider.' })
    return undefined
  }
  const unknownKey = Object.keys(value).find(key => providerName(key) === undefined)
  if (unknownKey !== undefined) {
    issues.push({ path: `$.agent.reserve_percent.${unknownKey}`, message: 'Expected codex, opencode, or agy.' })
    return undefined
  }
  const reserve = { ...DEFAULT_RESERVE_PERCENT }
  for (const [provider, percent] of Object.entries(value)) {
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent >= 100) {
      issues.push({ path: `$.agent.reserve_percent.${provider}`, message: 'Expected a whole percent from 0 to 99.' })
      return undefined
    }
    reserve[provider as AgentProviderName] = percent
  }
  return reserve
}

/** Reads one Reasoning effort per Agent provider and role at either configuration scope. */
function roleReasoningEfforts(value: unknown, path: string, issues: ConfigIssue[]): RoleReasoningEfforts | undefined {
  if (value === undefined)
    return {}
  if (!isRecord(value)) {
    issues.push({ path, message: 'Expected a Reasoning effort per Agent provider and role.' })
    return undefined
  }
  const efforts: RoleReasoningEfforts = {}
  for (const [providerKey, roles] of Object.entries(value)) {
    const provider = providerName(providerKey)
    if (provider === undefined) {
      issues.push({ path: `${path}.${providerKey}`, message: 'Expected codex, opencode, or agy.' })
      return undefined
    }
    if (!isRecord(roles)) {
      issues.push({ path: `${path}.${provider}`, message: 'Expected a Reasoning effort per Agent role.' })
      return undefined
    }
    const providerEfforts: Partial<Record<AgentRole, CodexReasoningEffort>> = {}
    for (const [roleKey, effort] of Object.entries(roles)) {
      const role = AGENT_ROLES.find(candidate => candidate === roleKey)
      if (role === undefined) {
        issues.push({ path: `${path}.${provider}.${roleKey}`, message: `Expected one Agent role: ${AGENT_ROLES.join(', ')}.` })
        return undefined
      }
      const known = REASONING_EFFORTS.find(candidate => candidate === effort)
      if (known === undefined) {
        issues.push({ path: `${path}.${provider}.${role}`, message: `Expected one Reasoning effort: ${REASONING_EFFORTS.join(', ')}.` })
        return undefined
      }
      providerEfforts[role] = known
    }
    efforts[provider] = providerEfforts
  }
  return efforts
}

function providerName(value: unknown): AgentProviderName | undefined {
  return value === 'codex' || value === 'opencode' || value === 'agy' ? value : undefined
}

/** Keeps the control UI on the local proxy or one private Tailscale HTTPS name. */
/** A frame ancestor is an HTTPS origin, or a loopback HTTP origin for a deck served from this machine. */
function isFrameAncestorOrigin(value: string): boolean {
  if (!URL.canParse(value))
    return false
  const origin = new URL(value)
  if (origin.origin !== value)
    return false
  if (origin.protocol === 'https:')
    return true
  return origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
}

/**
 * The checkout roots as configured, under the home directory.
 *
 * Validation resolves them to real paths. The publish boundary also needs this
 * spelling, because an Agent writes `~/pkg` even when `~/pkg` is a link.
 */
export function configuredCheckoutRoots(home: string): string[] {
  return [join(home, 'pkg'), join(home, 'sites')]
}

function isDashboardOrigin(value: string): boolean {
  if (!URL.canParse(value))
    return false
  const origin = new URL(value)
  const allowedHost = origin.hostname === DASHBOARD_LOCAL_HOST
    || (origin.hostname.endsWith('.ts.net') && origin.hostname.length > '.ts.net'.length)
  return origin.protocol === 'https:'
    && origin.port === ''
    && origin.origin === value
    && allowedHost
}

/** Memory one Agent is assumed to need, and memory the host keeps for itself. */
const DEFAULT_MEMORY_PER_AGENT_GIB = 8
const DEFAULT_HOST_RESERVE_GIB = 8

/** Parses a whole GiB count, keeping the default when the key is absent. */
function wholeGiB(value: unknown, fallback: number, minimum: number, path: string, issues: ConfigIssue[]): number | undefined {
  if (value === undefined)
    return fallback
  if (typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= 512)
    return value
  issues.push({ path, message: `Expected a whole number of GiB from ${minimum} to 512.` })
  return undefined
}

/** Defaults to Codex, so an existing configuration keeps its current agent. */
function agentSettings(source: UnknownRecord, issues: ConfigIssue[]): AgentConfig['agent'] | undefined {
  const agent = source.agent
  if (agent === undefined)
    return { provider: 'codex', reservePercent: DEFAULT_RESERVE_PERCENT, order: DEFAULT_PROVIDER_ORDER, maximumActiveAgents: null, memoryPerAgentGiB: DEFAULT_MEMORY_PER_AGENT_GIB, hostReserveGiB: DEFAULT_HOST_RESERVE_GIB, reasoningEffort: {} }
  if (!isRecord(agent)) {
    issues.push({ path: '$.agent', message: 'Expected an object.' })
    return undefined
  }

  const provider = agent.provider === undefined ? 'codex' : providerName(agent.provider)
  if (provider === undefined)
    issues.push({ path: '$.agent.provider', message: 'Expected codex, opencode, or agy.' })

  const reserve = reservePercent(agent.reserve_percent, issues)

  const orderValue = agent.order
  const order = orderValue === undefined
    ? DEFAULT_PROVIDER_ORDER
    : Array.isArray(orderValue) && orderValue.length > 0
      && orderValue.every(entry => providerName(entry) !== undefined)
      && new Set(orderValue).size === orderValue.length
      ? orderValue as AgentProviderName[]
      : undefined
  if (order === undefined)
    issues.push({ path: '$.agent.order', message: 'Expected each Agent provider once, in preference order.' })

  // Absent keeps the Agent provider's own default, so an existing file changes
  // nothing. The ceiling is a guard against a typo, not a measured limit.
  const activeValue = agent.maximum_active_agents
  const maximumActiveAgents = activeValue === undefined
    ? null
    : typeof activeValue === 'number' && Number.isInteger(activeValue) && activeValue >= 1 && activeValue <= 16
      ? activeValue
      : undefined
  if (maximumActiveAgents === undefined)
    issues.push({ path: '$.agent.maximum_active_agents', message: 'Expected a whole number from 1 to 16.' })

  // Host memory decides the real Agent count. These two keys move that limit,
  // so a host with room can run what maximum_active_agents asks for.
  const memoryPerAgentGiB = wholeGiB(agent.memory_per_agent_gib, DEFAULT_MEMORY_PER_AGENT_GIB, 1, '$.agent.memory_per_agent_gib', issues)
  const hostReserveGiB = wholeGiB(agent.host_reserve_gib, DEFAULT_HOST_RESERVE_GIB, 0, '$.agent.host_reserve_gib', issues)

  const reasoningEffort = roleReasoningEfforts(agent.reasoning_effort, '$.agent.reasoning_effort', issues)

  if (provider === undefined || reserve === undefined || order === undefined || maximumActiveAgents === undefined || reasoningEffort === undefined)
    return undefined
  if (memoryPerAgentGiB === undefined || hostReserveGiB === undefined)
    return undefined
  return { provider, reservePercent: reserve, order, maximumActiveAgents, memoryPerAgentGiB, hostReserveGiB, reasoningEffort }
}

/** The webhook listener is off unless the configuration turns it on. */
function webhookConfig(source: UnknownRecord, issues: ConfigIssue[]): WebhookConfig | undefined {
  const value = source.webhook
  if (value === undefined)
    return { _tag: 'Disabled' }
  if (!isRecord(value)) {
    issues.push({ path: '$.webhook', message: 'Expected an object.' })
    return undefined
  }
  const enabled = requiredBoolean(value, 'enabled', '$.webhook', issues)
  if (enabled === undefined)
    return undefined
  if (!enabled)
    return { _tag: 'Disabled' }

  // Always loopback. The tunnel connects locally, so binding wider would put
  // the listener on the network with nothing in front of it.
  const host = '127.0.0.1'
  const portValue = value.port ?? 3211
  const port = typeof portValue === 'number' && Number.isInteger(portValue) && portValue > 0 && portValue < 65_536
    ? portValue
    : undefined
  if (port === undefined)
    issues.push({ path: '$.webhook.port', message: 'Expected a port from 1 to 65535.' })
  const secretPath = requiredString(value, 'secret_path', '$.webhook', issues)
  if (secretPath !== undefined && !isAbsolute(secretPath))
    issues.push({ path: '$.webhook.secret_path', message: 'Expected an absolute path.' })

  if (port === undefined || secretPath === undefined)
    return undefined
  return { _tag: 'Enabled', host, port, secretPath }
}

/**
 * Reads the GitHub webhook secret, with the same file checks as the App key.
 *
 * A secret with loose permissions is refused rather than used, because anything
 * that can read it can forge a delivery.
 */
export async function loadWebhookSecret(path: string): Promise<Result<string, ConfigIssue[]>> {
  const issuePath = '$.webhook.secret_path'
  return lstat(path)
    .then(async (linkMetadata) => {
      if (linkMetadata.isSymbolicLink())
        return err([{ path: issuePath, message: 'Webhook secret path must not be a symbolic link.' }])
      const metadata = await stat(path)
      if (!metadata.isFile())
        return err([{ path: issuePath, message: 'Webhook secret path is not a file.' }])
      if (process.getuid !== undefined && metadata.uid !== process.getuid())
        return err([{ path: issuePath, message: 'Webhook secret has the wrong owner.' }])
      if ((metadata.mode & 0o077) !== 0)
        return err([{ path: issuePath, message: 'Webhook secret must use mode 0600.' }])
      const secret = (await readFile(path, 'utf8')).trim()
      if (secret.length < 32)
        return err([{ path: issuePath, message: 'Webhook secret must be at least 32 characters.' }])
      return ok(secret)
    })
    .catch((error: unknown) => err([{
      path: issuePath,
      message: error instanceof Error ? error.message : 'Webhook secret could not be read.',
    }]))
}

/** The classification service is off unless the configuration turns it on. */
function classificationConfig(source: UnknownRecord, issues: ConfigIssue[]): ClassificationConfig | undefined {
  const value = source.classification
  if (value === undefined)
    return { _tag: 'Disabled' }
  if (!isRecord(value)) {
    issues.push({ path: '$.classification', message: 'Expected an object.' })
    return undefined
  }
  const accountId = requiredString(value, 'account_id', '$.classification', issues)
  const tokenPath = requiredString(value, 'token_path', '$.classification', issues)
  if (tokenPath !== undefined && !isAbsolute(tokenPath))
    issues.push({ path: '$.classification.token_path', message: 'Expected an absolute path.' })
  const gatewayId = optionalString(value, 'gateway_id', '$.classification', issues)
  const model = requiredString(value, 'model', '$.classification', issues)
  const issueTriageBand = classificationBand(value, 'issue_triage_band', issues)
  const issueDiscussion = issueDiscussionRoute(value, issues)
  if (accountId === undefined || tokenPath === undefined || model === undefined || gatewayId === undefined || issueTriageBand === undefined || issueDiscussion === undefined)
    return undefined
  return { _tag: 'Enabled', accountId, tokenPath, ...(gatewayId === null ? {} : { gatewayId }), model, issueTriageBand, issueDiscussion }
}

/** A confidence band from 0.5 to 0.99. Absent is null; anything else is an issue. */
function classificationBand(value: UnknownRecord, key: string, issues: ConfigIssue[]): number | null | undefined {
  const band = value[key]
  if (band === undefined)
    return null
  if (typeof band === 'number' && band >= 0.5 && band <= 0.99)
    return band
  issues.push({ path: `$.classification.${key}`, message: 'Expected a number from 0.5 to 0.99.' })
  return undefined
}

/** A band turns the Discussion route on in shadow mode; only an explicit `live` skips Agent triage. */
function issueDiscussionRoute(value: UnknownRecord, issues: ConfigIssue[]): IssueDiscussionRoute | undefined {
  const band = classificationBand(value, 'issue_discussion_band', issues)
  const mode = value.issue_discussion_mode
  if (mode !== undefined && mode !== 'shadow' && mode !== 'live') {
    issues.push({ path: '$.classification.issue_discussion_mode', message: 'Expected shadow or live.' })
    return undefined
  }
  if (band === null && mode !== undefined) {
    issues.push({ path: '$.classification.issue_discussion_mode', message: 'Set issue_discussion_band before a mode.' })
    return undefined
  }
  if (band === undefined)
    return undefined
  if (band === null)
    return { _tag: 'Off' }
  return mode === 'live' ? { _tag: 'Live', band } : { _tag: 'Shadow', band }
}

/**
 * Reads the Cloudflare API token for the classification service, with the same
 * file checks as the webhook secret.
 */
export async function loadClassificationToken(path: string): Promise<Result<string, ConfigIssue[]>> {
  const issuePath = '$.classification.token_path'
  return lstat(path)
    .then(async (linkMetadata) => {
      if (linkMetadata.isSymbolicLink())
        return err([{ path: issuePath, message: 'Classification token path must not be a symbolic link.' }])
      const metadata = await stat(path)
      if (!metadata.isFile())
        return err([{ path: issuePath, message: 'Classification token path is not a file.' }])
      if (process.getuid !== undefined && metadata.uid !== process.getuid())
        return err([{ path: issuePath, message: 'Classification token has the wrong owner.' }])
      if ((metadata.mode & 0o077) !== 0)
        return err([{ path: issuePath, message: 'Classification token must use mode 0600.' }])
      const token = (await readFile(path, 'utf8')).trim()
      if (token.length < 32)
        return err([{ path: issuePath, message: 'Classification token must be at least 32 characters.' }])
      return ok(token)
    })
    .catch((error: unknown) => err([{
      path: issuePath,
      message: error instanceof Error ? error.message : 'Classification token could not be read.',
    }]))
}

const SERVICE_TRIGGERS: readonly ServiceTrigger[] = ['github', 'routine']

/**
 * Which triggers this machine answers. Every trigger unless the file narrows it.
 *
 * A second machine set to `[routine]` runs the scheduled work while the desktop
 * keeps `[github]`. Neither can claim the other's Task, so the two need no lock.
 */
function serviceTriggers(source: UnknownRecord, issues: ConfigIssue[]): readonly ServiceTrigger[] | undefined {
  const value = source.triggers
  if (value === undefined)
    return SERVICE_TRIGGERS
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({ path: '$.triggers', message: 'Expected at least one trigger.' })
    return undefined
  }
  const triggers: ServiceTrigger[] = []
  for (const entry of value) {
    const trigger = SERVICE_TRIGGERS.find(candidate => candidate === entry)
    if (trigger === undefined) {
      issues.push({ path: '$.triggers', message: 'Expected github or routine.' })
      return undefined
    }
    if (triggers.includes(trigger)) {
      issues.push({ path: '$.triggers', message: 'List every trigger once.' })
      return undefined
    }
    triggers.push(trigger)
  }
  return triggers
}

function githubAccount(value: unknown, path: string, issues: ConfigIssue[]): GitHubAccount | undefined {
  if (!isRecord(value)) {
    issues.push({ path, message: 'Expected an object.' })
    return undefined
  }
  const login = requiredString(value, 'login', path, issues)
  const tokenPath = requiredString(value, 'token_path', path, issues)
  const name = requiredString(value, 'name', path, issues)
  const url = requiredString(value, 'url', path, issues)
  const instructions = requiredString(value, 'instructions', path, issues)
  if (login !== undefined && !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(login))
    issues.push({ path: `${path}.login`, message: 'Expected a GitHub account login.' })
  if (tokenPath !== undefined && !isAbsolute(tokenPath))
    issues.push({ path: `${path}.token_path`, message: 'Expected an absolute path.' })
  if (name !== undefined && (name.length > 100 || /[\r\n[\]]/.test(name)))
    issues.push({ path: `${path}.name`, message: 'Expected a plain display name under 101 characters.' })
  if (url !== undefined && !/^https:\/\/[a-z\d.-]+(?:\/[^\s()<>]*)?$/i.test(url))
    issues.push({ path: `${path}.url`, message: 'Expected an HTTPS URL without Markdown delimiters.' })
  if (instructions !== undefined && instructions.length > 8000)
    issues.push({ path: `${path}.instructions`, message: 'Keep account instructions under 8001 characters.' })
  if (login === undefined || tokenPath === undefined || name === undefined || url === undefined || instructions === undefined)
    return undefined
  return { login, tokenPath, name, url, instructions }
}

function repositoryMapping(value: unknown, index: number, issues: ConfigIssue[]): RepositoryMapping | undefined {
  const path = `$.repositories[${index}]`
  if (!isRecord(value)) {
    issues.push({ path, message: 'Expected an object.' })
    return undefined
  }

  const account = value.github_account === undefined ? undefined : githubAccount(value.github_account, `${path}.github_account`, issues)
  const releaseDisabled = value.release === false
  const release = value.release === undefined || releaseDisabled ? undefined : parsePackageReleaseConfig(value.release)
  if (release?._tag === 'Err')
    issues.push({ path: `${path}.release`, message: release.error })
  const github = requiredString(value, 'github', path, issues)
  const checkout = requiredString(value, 'checkout', path, issues)
  const enabled = requiredBoolean(value, 'enabled', path, issues)
  const priority = value.priority ?? 0
  if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0 || priority > 100)
    issues.push({ path: `${path}.priority`, message: 'Expected an integer from 0 to 100.' })
  const pollIntervalSeconds = value.poll_interval_seconds
  if (pollIntervalSeconds !== undefined && (typeof pollIntervalSeconds !== 'number' || !Number.isInteger(pollIntervalSeconds) || pollIntervalSeconds < 10 || pollIntervalSeconds > 3600))
    issues.push({ path: `${path}.poll_interval_seconds`, message: 'Expected an integer from 10 to 3600.' })
  const repositoryOwnership = ownership(value, path, issues)
  if (release?._tag === 'Ok' && repositoryOwnership === 'external')
    issues.push({ path: `${path}.release`, message: 'Package releases require an owned or maintained repository.' })
  // A maintained release speaks for Harlan. It must name his own credential, so the App never publishes it.
  if (release?._tag === 'Ok' && repositoryOwnership === 'maintained' && release.value.credential._tag !== 'User')
    issues.push({ path: `${path}.release`, message: 'Package releases in a maintained repository need the explicit opt in credential: user.' })
  const reasoningEffort = roleReasoningEfforts(value.reasoning_effort, `${path}.reasoning_effort`, issues)
  const defaultBranch = requiredString(value, 'default_branch', path, issues)
  const writablePullRequestAuthors = stringArray(value, 'writable_pr_authors', path, issues)
  const writablePullRequestHeadPrefixes = stringArray(value, 'writable_pr_head_prefixes', path, issues)
  const issueWork = requiredBoolean(value, 'issue_work', path, issues)
  const openPullRequestsValue = value.max_open_pull_requests
  const maxOpenPullRequests = openPullRequestsValue === undefined
    ? null
    : typeof openPullRequestsValue === 'number'
      && Number.isInteger(openPullRequestsValue)
      && openPullRequestsValue >= 1
      && openPullRequestsValue <= 100
      ? openPullRequestsValue
      : undefined
  const pullRequestReview = requiredBoolean(value, 'pr_review', path, issues)
  if (release?._tag === 'Ok' && pullRequestReview !== true)
    issues.push({ path: `${path}.release`, message: 'Package releases require pull request Review.' })
  const conflictResolution = requiredBoolean(value, 'conflict_resolution', path, issues)
  const ownershipConfig = takeOwnership(value, path, repositoryOwnership, issues)
  const autoMerge = repositoryAutoMergeScope(value, path, repositoryOwnership, pullRequestReview, issues)

  if (github !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(github))
    issues.push({ path: `${path}.github`, message: 'Expected owner/repository.' })
  if (checkout !== undefined && !isAbsolute(checkout))
    issues.push({ path: `${path}.checkout`, message: 'Expected an absolute path.' })
  if (defaultBranch !== undefined && !/^\w[\w./-]*$/.test(defaultBranch))
    issues.push({ path: `${path}.default_branch`, message: 'Expected a safe Git branch name.' })
  if (writablePullRequestAuthors?.length === 0)
    issues.push({ path: `${path}.writable_pr_authors`, message: 'Expected at least one author.' })
  if (writablePullRequestAuthors?.some(author => !/^[\w-]+(?:\[bot\])?$/.test(author)))
    issues.push({ path: `${path}.writable_pr_authors`, message: 'Expected GitHub login names.' })
  if (writablePullRequestHeadPrefixes?.length === 0)
    issues.push({ path: `${path}.writable_pr_head_prefixes`, message: 'Expected at least one branch prefix.' })
  if (writablePullRequestHeadPrefixes?.some(prefix => !/^\w[\w./-]*\/$/.test(prefix)))
    issues.push({ path: `${path}.writable_pr_head_prefixes`, message: 'Every branch prefix must be safe and end with /.' })
  if (conflictResolution === true && repositoryOwnership === 'external')
    issues.push({ path: `${path}.conflict_resolution`, message: 'Conflict resolution requires an owned or maintained repository.' })
  if (conflictResolution === true && pullRequestReview !== true)
    issues.push({ path: `${path}.conflict_resolution`, message: 'Conflict resolution requires pull request review.' })
  if (maxOpenPullRequests === undefined)
    issues.push({ path: `${path}.max_open_pull_requests`, message: 'Expected an integer from 1 to 100.' })

  if (
    github === undefined
    || checkout === undefined
    || enabled === undefined
    || repositoryOwnership === undefined
    || reasoningEffort === undefined
    || defaultBranch === undefined
    || writablePullRequestAuthors === undefined
    || writablePullRequestHeadPrefixes === undefined
    || issueWork === undefined
    || maxOpenPullRequests === undefined
    || pullRequestReview === undefined
    || conflictResolution === undefined
    || ownershipConfig === undefined
    || autoMerge === undefined
  ) {
    return undefined
  }

  return {
    github,
    ...(account === undefined ? {} : { githubAccount: account }),
    ...(releaseDisabled ? { release: undefined } : release?._tag === 'Ok' ? { release: release.value } : {}),
    checkout,
    enabled,
    ...(typeof priority === 'number' ? { priority } : {}),
    ...(typeof pollIntervalSeconds === 'number' ? { pollIntervalSeconds } : {}),
    ...(value.reasoning_effort === undefined ? {} : { reasoningEffort }),
    authentication: 'app',
    ownership: repositoryOwnership,
    defaultBranch,
    writablePullRequestAuthors,
    writablePullRequestHeadPrefixes,
    issueWork,
    maxOpenPullRequests,
    pullRequestReview,
    conflictResolution,
    takeOwnership: ownershipConfig,
    autoMerge,
  }
}

function externalRepositoryWatch(value: unknown, index: number, issues: ConfigIssue[]): ExternalRepositoryWatch | undefined {
  const path = `$.external_repositories[${index}]`
  if (!isRecord(value)) {
    issues.push({ path, message: 'Expected an object.' })
    return undefined
  }

  const github = requiredString(value, 'github', path, issues)
  const issueValue = value.issues
  const issueSelection = issueValue === 'all'
    ? 'all' as const
    : Array.isArray(issueValue)
      && issueValue.length > 0
      && issueValue.every(issue => typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0)
      ? [...new Set(issueValue as number[])]
      : undefined
  if (issueSelection === undefined)
    issues.push({ path: `${path}.issues`, message: 'Expected all or at least one positive issue number.' })
  if (github !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(github))
    issues.push({ path: `${path}.github`, message: 'Expected owner/repository.' })
  if (github === undefined || issueSelection === undefined)
    return undefined
  return { github, issues: issueSelection }
}

export function parseConfigText(text: string): Result<AgentConfig, ConfigIssue[]> {
  const document = parseYaml(text)
  if (document._tag === 'Err')
    return document
  if (!isRecord(document.value))
    return err([{ path: '$', message: 'Expected an object.' }])

  const issues: ConfigIssue[] = []
  const agent = agentSettings(document.value, issues)
  const webhook = webhookConfig(document.value, issues)
  const classification = classificationConfig(document.value, issues)
  const triggers = serviceTriggers(document.value, issues)
  const github = requiredRecord(document.value, 'github', '$', issues)
  const server = requiredRecord(document.value, 'server', '$', issues)
  const storage = requiredRecord(document.value, 'storage', '$', issues)

  const appIdValue = github?.app_id
  const appId = typeof appIdValue === 'number' && Number.isSafeInteger(appIdValue) && appIdValue > 0
    ? appIdValue
    : undefined
  if (appId === undefined)
    issues.push({ path: '$.github.app_id', message: 'Expected a positive safe integer.' })
  const privateKeyPath = github === undefined ? undefined : requiredString(github, 'private_key_path', '$.github', issues)
  if (privateKeyPath !== undefined && !isAbsolute(privateKeyPath))
    issues.push({ path: '$.github.private_key_path', message: 'Expected an absolute path.' })
  const allowedOwnersValue = github?.allowed_owners
  const allowedOwners = Array.isArray(allowedOwnersValue)
    && allowedOwnersValue.length > 0
    && allowedOwnersValue.every(owner => typeof owner === 'string' && owner.trim().length > 0)
    ? allowedOwnersValue.map(owner => (owner as string).trim())
    : undefined
  if (allowedOwners === undefined)
    issues.push({ path: '$.github.allowed_owners', message: 'Expected at least one GitHub owner.' })
  // An entry is a whole owner or one repository. Anything else is rejected at
  // startup, because a typo here decides how much of GitHub the controller acts on.
  if (allowedOwners?.some(owner => !/^[\w-]+(?:\/[\w.-]+)?$/.test(owner)))
    issues.push({ path: '$.github.allowed_owners', message: 'Expected a GitHub owner or one owner/repository.' })
  if (allowedOwners !== undefined && new Set(allowedOwners.map(owner => owner.toLowerCase())).size !== allowedOwners.length)
    issues.push({ path: '$.github.allowed_owners', message: 'Expected unique GitHub owners.' })

  const contributorAnalysisRepository = document.value.contributor_analysis_repository
  if (contributorAnalysisRepository !== undefined
    && (typeof contributorAnalysisRepository !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(contributorAnalysisRepository))) {
    issues.push({ path: '$.contributor_analysis_repository', message: 'Expected one GitHub repository as owner/name.' })
  }

  const host = server === undefined ? undefined : requiredString(server, 'host', '$.server', issues)
  const portValue = server?.port
  const port = typeof portValue === 'number' && Number.isInteger(portValue) && portValue > 0 && portValue <= 65_535
    ? portValue
    : undefined
  if (port === undefined)
    issues.push({ path: '$.server.port', message: 'Expected an integer from 1 to 65535.' })
  const allowedOrigin = server === undefined ? undefined : requiredString(server, 'allowed_origin', '$.server', issues)
  const browserOrigins = server === undefined || server.browser_origins === undefined ? [] : stringArray(server, 'browser_origins', '$.server', issues)
  // Browser sign-in is Passkey-only. A stale public_browser_password_login key is ignored, because the previous revision required it with public terminals.
  const publicTerminalSessions = server?.public_terminal_sessions === undefined ? false : requiredBoolean(server, 'public_terminal_sessions', '$.server', issues)
  const agentSessions = server?.agent_sessions === undefined ? false : requiredBoolean(server, 'agent_sessions', '$.server', issues)
  const codexModeValue = server?.agent_sessions_codex_mode
  const agentSessionsCodexMode: AgentSessionsCodexMode | undefined = codexModeValue === undefined
    ? 'restricted'
    : codexModeValue === 'restricted' || codexModeValue === 'full_access'
      ? codexModeValue
      : undefined
  if (agentSessionsCodexMode === undefined)
    issues.push({ path: '$.server.agent_sessions_codex_mode', message: 'Expected restricted or full_access.' })
  else if (agentSessionsCodexMode === 'full_access' && agentSessions !== true)
    issues.push({ path: '$.server.agent_sessions_codex_mode', message: 'Codex full access requires server.agent_sessions: true.' })
  if (server?.desktop_sessions !== undefined)
    issues.push({ path: '$.server.desktop_sessions', message: 'Replace desktop_sessions with agent_sessions.' })
  const frameAncestors = server === undefined
    ? undefined
    : server.frame_ancestors === undefined ? [] : stringArray(server, 'frame_ancestors', '$.server', issues)
  const storagePath = storage === undefined ? undefined : requiredString(storage, 'path', '$.storage', issues)

  const pollValue = document.value.poll_interval_seconds
  const pollIntervalSeconds = typeof pollValue === 'number' && Number.isInteger(pollValue) && pollValue >= 15 && pollValue <= 3_600
    ? pollValue
    : undefined
  if (pollIntervalSeconds === undefined)
    issues.push({ path: '$.poll_interval_seconds', message: 'Expected an integer from 15 to 3600.' })
  const mutationsEnabled = typeof document.value.mutations_enabled === 'boolean'
    ? document.value.mutations_enabled
    : undefined
  if (mutationsEnabled === undefined)
    issues.push({ path: '$.mutations_enabled', message: 'Expected a boolean.' })
  const autoMerge = autoMergePolicy(document.value, issues)
  const payback = paybackPricing(document.value, issues)
  const openPullRequestsValue = document.value.max_open_pull_requests ?? 8
  const maxOpenPullRequests = typeof openPullRequestsValue === 'number' && Number.isInteger(openPullRequestsValue) && openPullRequestsValue >= 1 && openPullRequestsValue <= 100
    ? openPullRequestsValue
    : undefined
  if (maxOpenPullRequests === undefined)
    issues.push({ path: '$.max_open_pull_requests', message: 'Expected an integer from 1 to 100.' })
  const issueCutoff = fixedDate(document.value, 'issue_cutoff', '$', issues)
  const issueBatchesValue = document.value.issue_batches ?? true
  const issueBatches = typeof issueBatchesValue === 'boolean' ? issueBatchesValue : undefined
  if (issueBatches === undefined)
    issues.push({ path: '$.issue_batches', message: 'Expected a boolean.' })
  const pathRuleShadowValue = document.value.path_rule_shadow ?? false
  const pathRuleShadow = typeof pathRuleShadowValue === 'boolean' ? pathRuleShadowValue : undefined
  if (pathRuleShadow === undefined)
    issues.push({ path: '$.path_rule_shadow', message: 'Expected a boolean.' })
  const serviceUpdate = serviceUpdateSchedule(document.value, issues)

  const externalRepositoriesValue = document.value.external_repositories
  const externalRepositories = Array.isArray(externalRepositoriesValue)
    ? externalRepositoriesValue.map((value, index) => externalRepositoryWatch(value, index, issues)).filter(watch => watch !== undefined)
    : undefined
  if (externalRepositories === undefined)
    issues.push({ path: '$.external_repositories', message: 'Expected a list.' })
  const duplicateExternalRepositories = externalRepositories?.filter((watch, index, all) =>
    all.findIndex(candidate => candidate.github.toLowerCase() === watch.github.toLowerCase()) !== index,
  ) ?? []
  duplicateExternalRepositories.forEach(watch => issues.push({ path: '$.external_repositories', message: `Duplicate repository: ${watch.github}.` }))

  const trustedCheckoutRoots = configuredCheckoutRoots(homedir())

  const releaseDefaultsValue = document.value.release_defaults
  const releaseDefaultsRecord = releaseDefaultsValue === undefined ? undefined : isRecord(releaseDefaultsValue) ? releaseDefaultsValue : null
  if (releaseDefaultsRecord === null)
    issues.push({ path: '$.release_defaults', message: 'Expected an object.' })
  const releaseDefaultsOwner = releaseDefaultsRecord === undefined || releaseDefaultsRecord === null
    ? undefined
    : requiredString(releaseDefaultsRecord, 'owner', '$.release_defaults', issues)
  const releaseDefaultsRoot = releaseDefaultsRecord === undefined || releaseDefaultsRecord === null
    ? undefined
    : requiredString(releaseDefaultsRecord, 'checkout_root', '$.release_defaults', issues)
  const releaseDefaultsPolicy = releaseDefaultsRecord === undefined || releaseDefaultsRecord === null
    ? undefined
    : parsePackageReleaseConfig(releaseDefaultsRecord)
  if (releaseDefaultsPolicy?._tag === 'Err')
    issues.push({ path: '$.release_defaults', message: releaseDefaultsPolicy.error })
  if (releaseDefaultsOwner !== undefined && (!/^[\w-]+$/.test(releaseDefaultsOwner)
    || !allowedOwners?.some(owner => owner.toLowerCase() === releaseDefaultsOwner.toLowerCase()))) {
    issues.push({ path: '$.release_defaults.owner', message: 'Expected an allowed GitHub owner.' })
  }
  if (releaseDefaultsRoot !== undefined && (!isAbsolute(releaseDefaultsRoot)
    || !trustedCheckoutRoots.some(root => isWithin(root, releaseDefaultsRoot)))) {
    issues.push({ path: '$.release_defaults.checkout_root', message: 'Expected a path inside a trusted checkout root.' })
  }
  const releaseDefaults = releaseDefaultsOwner !== undefined && releaseDefaultsRoot !== undefined && releaseDefaultsPolicy?._tag === 'Ok'
    ? { owner: releaseDefaultsOwner, checkoutRoot: releaseDefaultsRoot, policy: releaseDefaultsPolicy.value }
    : undefined

  const repositoriesValue = document.value.repositories
  const repositories = Array.isArray(repositoriesValue)
    ? repositoriesValue.map((value, index) => repositoryMapping(value, index, issues)).filter(mapping => mapping !== undefined)
    : undefined
  if (repositories === undefined)
    issues.push({ path: '$.repositories', message: 'Expected a list.' })

  const duplicateRepositories = repositories?.filter((mapping, index, all) =>
    all.findIndex(candidate => candidate.github.toLowerCase() === mapping.github.toLowerCase()) !== index,
  ) ?? []
  duplicateRepositories.forEach(mapping => issues.push({ path: '$.repositories', message: `Duplicate repository: ${mapping.github}.` }))

  if (host !== '127.0.0.1' && host !== '::1')
    issues.push({ path: '$.server.host', message: 'Expected a loopback address.' })
  if (allowedOrigin !== undefined && !isDashboardOrigin(allowedOrigin))
    issues.push({ path: '$.server.allowed_origin', message: 'Expected the local dashboard or an HTTPS Tailscale origin.' })
  if (browserOrigins === undefined || browserOrigins.length > 1 || browserOrigins.some((value) => {
    const origin = URL.canParse(value) ? new URL(value) : null
    return !origin || origin.protocol !== 'https:' || origin.origin !== value || value === allowedOrigin
  })) {
    issues.push({ path: '$.server.browser_origins', message: 'Expected one distinct HTTPS browser origin without a path.' })
  }
  if (frameAncestors?.some(origin => !isFrameAncestorOrigin(origin)))
    issues.push({ path: '$.server.frame_ancestors', message: 'Expected HTTPS or loopback HTTP origins without a path.' })
  if (publicTerminalSessions === true && (agentSessions !== true || browserOrigins?.length !== 1 || storagePath === ':memory:'))
    issues.push({ path: '$.server.public_terminal_sessions', message: 'Public terminals require private Agent sessions and one public browser origin.' })
  if (storagePath !== undefined && storagePath !== ':memory:' && !isAbsolute(storagePath))
    issues.push({ path: '$.storage.path', message: 'Expected an absolute path or :memory:.' })
  if (mutationsEnabled === true && storagePath === ':memory:')
    issues.push({ path: '$.storage.path', message: 'Mutations require durable storage.' })
  const trustedStorageRoot = join(homedir(), '.local', 'share', 'harlan-github-agent')
  if (storagePath !== undefined && storagePath !== ':memory:' && !isWithin(trustedStorageRoot, storagePath))
    issues.push({ path: '$.storage.path', message: `Expected a path inside ${trustedStorageRoot}.` })

  if (
    issues.length > 0
    || agent === undefined
    || webhook === undefined
    || classification === undefined
    || triggers === undefined
    || host === undefined
    || appId === undefined
    || privateKeyPath === undefined
    || allowedOwners === undefined
    || port === undefined
    || allowedOrigin === undefined
    || agentSessions === undefined || agentSessionsCodexMode === undefined || publicTerminalSessions === undefined
    || frameAncestors === undefined
    || storagePath === undefined
    || pollIntervalSeconds === undefined
    || mutationsEnabled === undefined
    || autoMerge === undefined
    || payback === undefined
    || maxOpenPullRequests === undefined
    || issueCutoff === undefined
    || issueBatches === undefined
    || pathRuleShadow === undefined
    || serviceUpdate === undefined
    || externalRepositories === undefined
    || repositories === undefined
  ) {
    return err(issues)
  }

  return ok({
    agent,
    github: { appId, privateKeyPath, allowedOwners },
    server: { host, port, allowedOrigin, frameAncestors, agentSessions, agentSessionsCodexMode, browserOrigins: browserOrigins ?? [], publicTerminalSessions },
    webhook,
    classification,
    ...(typeof contributorAnalysisRepository === 'string' ? { contributorAnalysisRepository } : {}),
    triggers,
    storage: { path: storagePath },
    trustedCheckoutRoots,
    mutationsEnabled,
    autoMerge,
    payback,
    maxOpenPullRequests,
    issueBatches,
    pathRuleShadow,
    ...(serviceUpdate === null ? {} : { serviceUpdate }),
    pollIntervalSeconds,
    issueCutoff,
    externalRepositories,
    ...(releaseDefaults === undefined ? {} : { releaseDefaults }),
    repositories,
  })
}

export interface RepositoryValidationDependencies {
  currentUserId: number
  getOwnerId: (path: string) => Promise<number>
  readGitCommonDirectory: (checkout: string) => Promise<string>
  resolvePath: (path: string) => Promise<string>
  readOrigin: (checkout: string) => Promise<string>
}

function runGit(checkout: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null', '-C', checkout, ...args], { encoding: 'utf8' }, (error, stdout) => {
      if (error !== null) {
        reject(error)
        return
      }
      resolve(stdout.trim())
    })
  })
}

const defaultValidationDependencies: RepositoryValidationDependencies = {
  currentUserId: process.getuid?.() ?? -1,
  getOwnerId: path => stat(path).then(stats => stats.uid),
  readGitCommonDirectory: checkout => runGit(checkout, ['rev-parse', '--git-common-dir'])
    .then(path => resolve(checkout, path)),
  resolvePath: realpath,
  readOrigin: checkout => runGit(checkout, ['remote', 'get-url', 'origin']),
}

export function normalizeGitHubRemote(remote: string): string | undefined {
  const scpMatch = /^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)
  if (scpMatch?.[1] !== undefined)
    return scpMatch[1].toLowerCase()

  try {
    const url = new URL(remote)
    if (url.hostname !== 'github.com')
      return undefined
    return url.pathname.replace(/^\//, '').replace(/\.git$/, '').toLowerCase()
  }
  catch {
    return undefined
  }
}

function isWithin(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate)
  return pathFromRoot === '' || (!pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot))
}

export async function validateRepositoryMappings(config: AgentConfig, dependencies: RepositoryValidationDependencies = defaultValidationDependencies): Promise<Result<ValidatedAgentConfig, ConfigIssue[]>> {
  const resolvedRootsResult = await Promise.all(config.trustedCheckoutRoots.map(root =>
    dependencies.resolvePath(root)
      .then(path => ok(path))
      .catch(error => err(error instanceof Error ? error.message : 'Path resolution failed.')),
  ))
  const issues: ConfigIssue[] = resolvedRootsResult.flatMap((result, index) =>
    result._tag === 'Err'
      ? [{ path: `$.trusted_checkout_roots[${index}]`, message: result.error }]
      : [],
  )
  const resolvedRoots = resolvedRootsResult.flatMap(result => result._tag === 'Ok' ? [result.value] : [])
  const rootOwners = await Promise.all(resolvedRoots.map(root => dependencies.getOwnerId(root)))
  rootOwners.forEach((ownerId, index) => {
    if (ownerId !== dependencies.currentUserId)
      issues.push({ path: `$.trusted_checkout_roots[${index}]`, message: 'Trusted root has the wrong owner.' })
  })

  const mappings = await Promise.all(config.repositories.map(async (mapping, index) => {
    if (!mapping.enabled)
      return ok(mapping)

    return dependencies.resolvePath(mapping.checkout)
      .then(async (checkout) => {
        if (!resolvedRoots.some(root => isWithin(root, checkout)))
          return err<ConfigIssue>({ path: `$.repositories[${index}].checkout`, message: 'Checkout is outside every trusted root.' })

        if (await dependencies.getOwnerId(checkout) !== dependencies.currentUserId)
          return err<ConfigIssue>({ path: `$.repositories[${index}].checkout`, message: 'Checkout has the wrong owner.' })

        const gitCommonDirectory = await dependencies.resolvePath(await dependencies.readGitCommonDirectory(checkout))
        if (!isWithin(checkout, gitCommonDirectory))
          return err<ConfigIssue>({ path: `$.repositories[${index}].checkout`, message: 'Git common directory is outside the canonical checkout.' })

        const origin = await dependencies.readOrigin(checkout)
        if (normalizeGitHubRemote(origin) !== mapping.github.toLowerCase())
          return err<ConfigIssue>({ path: `$.repositories[${index}].github`, message: `Origin does not match ${mapping.github}.` })

        if (mapping.takeOwnership._tag === 'Enabled' && !resolvedRoots.some(root => root.endsWith('/sites') && isWithin(root, checkout)))
          return err<ConfigIssue>({ path: `$.repositories[${index}].take_ownership.enabled`, message: 'Take Ownership requires a checkout inside a trusted sites root.' })

        return ok({ ...mapping, checkout })
      })
      .catch(error => err<ConfigIssue>({
        path: `$.repositories[${index}].checkout`,
        message: error instanceof Error ? error.message : 'Repository validation failed.',
      }))
  }))

  mappings.forEach((result) => {
    if (result._tag === 'Err')
      issues.push(result.error)
  })
  if (issues.length > 0)
    return err(issues)

  return ok({
    ...config,
    trustedCheckoutRoots: resolvedRoots,
    repositories: mappings.flatMap(result => result._tag === 'Ok' ? [result.value] : []),
  })
}

export async function loadConfig(path: string): Promise<Result<AgentConfig, ConfigIssue[]>> {
  const linkMetadata = await lstat(path)
  if (linkMetadata.isSymbolicLink())
    return err([{ path: '$', message: 'Configuration path must not be a symbolic link.' }])
  const metadata = await stat(path)
  if (!metadata.isFile())
    return err([{ path: '$', message: 'Configuration path is not a file.' }])
  if (process.getuid !== undefined && metadata.uid !== process.getuid())
    return err([{ path: '$', message: 'Configuration file has the wrong owner.' }])
  if ((metadata.mode & 0o077) !== 0)
    return err([{ path: '$', message: 'Configuration file must use mode 0600.' }])

  return parseConfigText(await readFile(path, 'utf8'))
}

export async function loadGitHubAppPrivateKey(path: string): Promise<Result<string, ConfigIssue[]>> {
  const issuePath = '$.github.private_key_path'
  return lstat(path)
    .then(async (linkMetadata) => {
      if (linkMetadata.isSymbolicLink())
        return err([{ path: issuePath, message: 'GitHub App private key path must not be a symbolic link.' }])
      const metadata = await stat(path)
      if (!metadata.isFile())
        return err([{ path: issuePath, message: 'GitHub App private key path is not a file.' }])
      if (process.getuid !== undefined && metadata.uid !== process.getuid())
        return err([{ path: issuePath, message: 'GitHub App private key has the wrong owner.' }])
      if ((metadata.mode & 0o077) !== 0)
        return err([{ path: issuePath, message: 'GitHub App private key must use mode 0600.' }])
      const privateKey = await readFile(path, 'utf8')
      if (!/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(privateKey))
        return err([{ path: issuePath, message: 'GitHub App private key is not a PEM private key.' }])
      return ok(privateKey)
    })
    .catch((error: unknown) => err([{
      path: issuePath,
      message: error instanceof Error ? error.message : 'GitHub App private key could not be read.',
    }]))
}
