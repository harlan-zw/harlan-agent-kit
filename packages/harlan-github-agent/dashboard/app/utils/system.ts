import type { AgentProviderName } from '../../../src/agent-provider.ts'
import type { GitHubRateLimitHold } from '../../../src/github-rate-limit.ts'
import type { PulldBridgeProvider, PulldBridgeStatus } from '../../../src/pulld-bridge-status.ts'
import type { CronExpression } from '../../../src/routine-schedule.ts'
import type {
  AgentStartState,
  Batch,
  BatchUnit,
  DashboardSnapshot,
  ProviderCapacityStatus,
  ProviderCircuit,
  RestartRequest,
  Routine,
  ServiceUpdateStatus,
} from '../../../src/types.ts'
import { hasSpendableCapacity } from '../../../src/capacity.ts'
import { matchesCron, parseCron, wallClockParts } from '../../../src/routine-schedule.ts'
import { isSnapshotStale } from './dashboard.ts'

/**
 * Pure presentation for the System chip, the System slideover, and the banners.
 *
 * Nothing here reads the clock or the DOM. The composable passes the snapshot
 * in and the components render what comes back.
 */

export const providerLabels: Record<AgentProviderName, string> = {
  codex: 'Codex',
  opencode: 'opencode',
  agy: 'Antigravity',
}

export interface SystemChipCounts {
  active: number
  maximum: number
  /** Pulse only while an agent is actually running. */
  live: boolean
}

export type SystemChipState
  = | { _tag: 'Loading' }
    | { _tag: 'Unavailable', lastUpdatedAt: string }
    | ({ _tag: 'Normal' } & SystemChipCounts)
    | ({ _tag: 'CannotStart', reason: string } & SystemChipCounts)
    | ({ _tag: 'DesktopUpdateRequired' } & SystemChipCounts)
    | ({ _tag: 'GitHubRateLimited', incidents: number } & SystemChipCounts)
    | ({ _tag: 'Incident', incidents: number } & SystemChipCounts)
    | ({ _tag: 'RepairRecovery', repairs: number } & SystemChipCounts)

const cannotStartReasons: Record<Exclude<AgentStartState['_tag'], 'Available'>, string> = {
  Paused: 'Paused',
  WritesDisabled: 'Writes off',
  ReserveReached: 'Reserve reached',
  CapacityUnavailable: 'No capacity',
  RestartRequested: 'Restarting after current work',
}

/**
 * Manual is the reason nothing starts only when every candidate waits on Harlan.
 *
 * With work already queued or running, Manual changes nothing about the next
 * start, so naming it on the chip would be noise.
 */
function manualHoldsQueue(snapshot: DashboardSnapshot): boolean {
  if (snapshot.selectionMode !== 'manual')
    return false
  const startable = snapshot.queue.some(entry => entry.state._tag === 'Active' || entry.state._tag === 'Queued')
  const awaiting = snapshot.queue.some(entry => entry.state._tag === 'AwaitingApproval')
  return !startable && awaiting
}

/**
 * The two facts the chip must carry without opening the pane: capacity and whether an Incident is open.
 *
 * A placeholder snapshot has no `generatedAt`, so it reports nothing: a reason
 * the controller never sent must not render as amber.
 */
export function systemChipState(snapshot: DashboardSnapshot, now: Date, freshnessAt = snapshot.generatedAt): SystemChipState {
  if (snapshot.generatedAt.length === 0)
    return { _tag: 'Loading' }
  if (isSnapshotStale(freshnessAt, now))
    return { _tag: 'Unavailable', lastUpdatedAt: freshnessAt }
  const active = snapshot.agents.filter(agent => agent._tag === 'ActiveAgent').length
  // Agent slots are a control, so the chip counts the hosts rather than the
  // configured ceiling the schedulers are sized for.
  const capacity = snapshot.hostCapacity
  const maximum = capacity === undefined
    ? snapshot.agentProfile.maximumActiveAgents
    : capacity.localMaximum + (capacity.desktopAvailable ? capacity.desktopMaximum : 0)
  const counts: SystemChipCounts = { active, maximum, live: active > 0 }
  if (snapshot.githubRateLimits.length > 0)
    return { _tag: 'GitHubRateLimited', incidents: snapshot.incidents.filter(incident => incident.operation !== 'github_rate_limit').length, ...counts }
  if (snapshot.incidents.length > 0)
    return { _tag: 'Incident', incidents: snapshot.incidents.length, ...counts }
  if (snapshot.repairRecoveryCandidates.length > 0)
    return { _tag: 'RepairRecovery', repairs: snapshot.repairRecoveryCandidates.length, ...counts }
  if (snapshot.agentStart._tag !== 'Available') {
    const reason = snapshot.agentStart._tag === 'RestartRequested' && snapshot.restartRequest?.operation._tag === 'Update'
      ? 'Updating after current work'
      : cannotStartReasons[snapshot.agentStart._tag]
    return { _tag: 'CannotStart', reason, ...counts }
  }
  if (manualHoldsQueue(snapshot))
    return { _tag: 'CannotStart', reason: 'Manual', ...counts }
  if (snapshot.desktop?.connected && !snapshot.desktop.current)
    return { _tag: 'DesktopUpdateRequired', ...counts }
  return { _tag: 'Normal', ...counts }
}

/** Connection alone cannot confirm that the desktop can accept this Service's work. */
export function desktopPresentation(desktop: DashboardSnapshot['desktop'], fresh: boolean) {
  if (!fresh) {
    return {
      label: 'Unavailable',
      tone: 'warning' as const,
      detail: 'Reload Service data before changing desktop settings.',
      report: null,
    }
  }
  if (!desktop?.connected || desktop.report === null) {
    return {
      label: 'Disconnected',
      tone: 'warning' as const,
      detail: 'Desktop takes no new work until it reconnects.',
      report: null,
    }
  }
  if (!desktop.current) {
    return {
      label: 'Update required',
      tone: 'warning' as const,
      detail: 'Desktop takes no new work until its protocol matches the Service.',
      report: null,
    }
  }
  return {
    label: desktop.report.agents + desktop.report.actions > 0
      ? 'Helping Hogwild'
      : 'Idle',
    tone: 'neutral' as const,
    detail: `Connected. Protocol ${desktop.report.protocol} matches the Service.`,
    report: desktop.report,
  }
}

export function retryDeadline(at: string, now: Date): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(at) - now.getTime()) / 1000))
  if (!Number.isFinite(seconds) || seconds === 0)
    return 'Retry due'
  return `Retry in ${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function githubRateLimitRow(hold: GitHubRateLimitHold, now: Date) {
  const seconds = Math.max(0, Math.ceil((Date.parse(hold.retryAt) - now.getTime()) / 1000))
  const minutes = Math.floor(seconds / 60)
  return {
    owner: hold.quota._tag === 'Installation'
      ? hold.quota.owner
      : hold.quota.login,
    credential: hold.quota._tag === 'Installation'
      ? 'GitHub App installation'
      : 'GitHub account',
    limit: hold.kind === 'Primary'
      ? 'Primary rate limit'
      : 'Secondary rate limit',
    retryAt: hold.retryAt,
    deadline: new Date(hold.retryAt).toUTCString(),
    retry: seconds === 0
      ? 'Retry due'
      : `Retry in ${minutes > 0
        ? `${minutes}m `
        : ''}${seconds % 60}s`,
    detail: seconds === 0
      ? 'The next GitHub request will check whether the rate limit still applies.'
      : 'Requests using this credential are paused.',
  }
}

export interface CapacityRow {
  provider: AgentProviderName
  name: string
  /** Mono, the number that changes while you watch. */
  value: string
  detail: string
  resetsAt: string | null
  tone: 'neutral' | 'warning'
  remainingPercent: number | null
  reservePercent: number
}

export function capacityRow(entry: ProviderCapacityStatus): CapacityRow {
  const name = providerLabels[entry.provider]
  if (entry.capacity._tag === 'Unavailable') {
    return {
      provider: entry.provider,
      name,
      value: 'Unavailable',
      detail: entry.capacity.reason,
      resetsAt: null,
      tone: 'warning',
      remainingPercent: null,
      reservePercent: entry.reservePercent,
    }
  }
  if (entry.capacity._tag === 'Unpublished') {
    return {
      provider: entry.provider,
      name,
      value: 'Not published',
      detail: 'No Reserve applies',
      resetsAt: null,
      tone: 'neutral',
      remainingPercent: null,
      reservePercent: entry.reservePercent,
    }
  }
  const remaining = Math.max(0, Math.round((100 - entry.capacity.usedPercent) * 10) / 10)
  const reserveReached = !hasSpendableCapacity(entry.capacity, entry.reservePercent)
  return {
    provider: entry.provider,
    name,
    value: `${remaining}% left`,
    detail: `Reserve ${entry.reservePercent}%${reserveReached ? ' reached' : ''}`,
    resetsAt: entry.capacity.resetsAt,
    tone: reserveReached ? 'warning' : 'neutral',
    remainingPercent: remaining,
    reservePercent: entry.reservePercent,
  }
}

export function formatElapsed(startedAt: number, now: Date): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - startedAt) / 1000))
  if (!Number.isFinite(seconds))
    return '0s'
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
  if (seconds >= 60)
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${seconds}s`
}

export function memoryUtilizationTone(reserved: number, budget: number): 'neutral' | 'warning' {
  return budget > 0 && reserved / budget >= 0.85
    ? 'warning'
    : 'neutral'
}

export function hostPauseScalingNote(input: {
  host: 'hogwild' | 'desktop'
  paused: boolean
  memoryGiB?: number
  actionsMemoryGiB?: number
  maintenanceReserve?: number
  desktopCurrent?: boolean
}): string | null {
  if (!input.paused)
    return null
  if (input.host === 'hogwild') {
    if (input.maintenanceReserve === 0 && input.memoryGiB !== undefined && input.actionsMemoryGiB !== undefined && input.actionsMemoryGiB > input.memoryGiB)
      return `Paused: maintenance slot released. Actions memory expanded from ${input.memoryGiB} to ${input.actionsMemoryGiB} GiB.`
    if (input.maintenanceReserve === 0)
      return 'Paused: maintenance slot released to GitHub Actions.'
    return null
  }
  if (input.desktopCurrent && input.memoryGiB !== undefined)
    return `Paused: maintenance slot released. All ${input.memoryGiB} GiB open to GitHub Actions.`
  return null
}

export type CircuitNotice
  = | { _tag: 'Open', text: string, retryAt: string }
    | { _tag: 'HalfOpen', text: string }

/** Only an open or half open circuit says anything. Closed is the default and stays silent. */
export function circuitNotice(circuit: ProviderCircuit): CircuitNotice | undefined {
  const name = providerLabels[circuit.provider]
  if (circuit.state._tag === 'Open') {
    const failures = circuit.failures === 1
      ? '1 failure'
      : `${circuit.failures} failures`
    return { _tag: 'Open', text: `${name} circuit is open after ${failures} (${circuit.failureClass}).`, retryAt: circuit.state.retryAt }
  }
  if (circuit.state._tag === 'HalfOpen')
    return { _tag: 'HalfOpen', text: `${name} circuit is half open. One request is testing the provider.` }
  return undefined
}

export type RestartNotice
  = | { _tag: 'Requested', text: string }
    | { _tag: 'Restarting', text: string }
    | { _tag: 'ActionRequired', text: string }

/** A Completed request is history, so it renders nothing. */
export function restartNotice(request: RestartRequest | null): RestartNotice | undefined {
  if (request === null || request._tag === 'Completed')
    return undefined
  const updating = request.operation._tag === 'Update'
  if (request._tag === 'Requested') {
    return {
      _tag: 'Requested',
      text: updating
        ? `${request.source === 'schedule'
          ? 'Scheduled update'
          : 'Update'} requested. Active work finishes first.`
        : 'Restart requested. Active work finishes first.',
    }
  }
  if (request._tag === 'Restarting') {
    return {
      _tag: 'Restarting',
      text: updating ? 'Starting the updated service.' : 'Restarting.',
    }
  }
  return { _tag: 'ActionRequired', text: `${updating ? 'Update' : 'Restart'} did not complete: ${request.reason}` }
}

export interface ServiceUpdatePresentation {
  label: string
  tone: 'neutral' | 'warning'
  deployedCommit: string
  latestCommit?: string
  checkedAt: string | null
  detail?: string
}

export function serviceUpdatePresentation(status: ServiceUpdateStatus): ServiceUpdatePresentation {
  const deployedCommit = status.deployedCommit.slice(0, 7)
  if (status._tag === 'Checking') {
    return {
      label: 'Checking',
      tone: 'neutral',
      deployedCommit,
      checkedAt: null,
    }
  }
  if (status._tag === 'Unavailable') {
    return {
      label: 'Check failed',
      tone: 'warning',
      deployedCommit,
      checkedAt: status.checkedAt,
      detail: status.reason,
    }
  }
  return {
    label: status._tag === 'Available'
      ? 'Update available'
      : 'Current',
    tone: status._tag === 'Available'
      ? 'warning'
      : 'neutral',
    deployedCommit,
    latestCommit: status.latestCommit.slice(0, 7),
    checkedAt: status.checkedAt,
  }
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Minutes to add to a UTC instant to read it as wall clock in the zone. */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = wallClockParts(at, timeZone)
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.dayOfMonth, parts.hour, parts.minute)
  return Math.round((asUtc - Math.floor(at.getTime() / MINUTE) * MINUTE) / MINUTE)
}

/**
 * The next instant one Routine answers, or nothing inside the horizon.
 *
 * Walks day by day and tries only the hours and minutes the expression names,
 * so a daily check costs a handful of zone lookups instead of ten thousand.
 */
export function nextRoutineInstant(routine: Pick<Routine, 'crons' | 'timeZone' | 'enabled'>, from: Date, horizonDays = 8): Date | undefined {
  if (!routine.enabled)
    return undefined
  const start = (Math.floor(from.getTime() / MINUTE) + 1) * MINUTE
  const expressions = routine.crons.flatMap((text) => {
    const parsed = parseCron(text)
    return parsed._tag === 'Ok'
      ? [parsed.value]
      : []
  })
  const firstMatch = (expression: CronExpression): Date | undefined => {
    const hours = [...expression.hours].sort((a, b) => a - b)
    const minutes = [...expression.minutes].sort((a, b) => a - b)
    for (let day = 0; day <= horizonDays; day += 1) {
      const anchor = new Date(start + day * DAY)
      const wall = wallClockParts(anchor, routine.timeZone)
      const midnight = Date.UTC(wall.year, wall.month - 1, wall.dayOfMonth) - zoneOffsetMinutes(anchor, routine.timeZone) * MINUTE
      for (const hour of hours) {
        for (const minute of minutes) {
          const candidate = new Date(midnight + (hour * 60 + minute) * MINUTE)
          if (candidate.getTime() >= start && matchesCron(expression, candidate, routine.timeZone))
            return candidate
        }
      }
    }
    return undefined
  }
  return expressions
    .flatMap(expression => firstMatch(expression) ?? [])
    .sort((a, b) => a.getTime() - b.getTime())[0]
}

export interface BatchUnitRow {
  id: string
  /** `#101, #102` */
  issues: string
  label: string
  tone: 'success' | 'warning' | 'error' | 'neutral'
  /** `on #7` for a stacked unit whose base published, `on unit 1` before that. */
  stack: string | null
  rationale: string
  pullRequestNumber: number | null
}

export interface BatchRow {
  id: string
  repository: string
  label: string
  tone: 'success' | 'warning' | 'error' | 'neutral'
  /** The reserved issues before the plan exists, so the pane names them from the first poll. */
  issues: string
  units: BatchUnitRow[]
  createdAt: string
  reason: string | null
}

function unitLabel(unit: BatchUnit): { label: string, tone: BatchUnitRow['tone'] } {
  switch (unit.state._tag) {
    case 'Waiting': return { label: 'Waiting', tone: 'neutral' }
    case 'Running': return { label: 'Running', tone: 'neutral' }
    case 'Published': return { label: `Opened #${unit.state.pullRequestNumber}`, tone: 'success' }
    case 'ActionRequired': return { label: 'Action required', tone: 'warning' }
    case 'Failed': return { label: 'Failed', tone: 'error' }
  }
}

/** One Batch as the System pane shows it. Pure, so the pane and its test read the same rows. */
export function batchRow(batch: Batch): BatchRow {
  const units = batch.units ?? []
  const byId = new Map(units.map(unit => [unit.id, unit]))
  const state = batch.state
  const label = state._tag === 'Running'
    ? (batch.units === null
        ? 'Planning'
        : 'Running')
    : state._tag
  const tone: BatchRow['tone'] = state._tag === 'Failed'
    ? 'error'
    : state._tag === 'Completed'
      ? 'success'
      : 'neutral'
  return {
    id: batch.id,
    repository: batch.repository,
    label,
    tone,
    issues: batch.issues.map(issue => `#${issue.issueNumber}`).join(', '),
    createdAt: batch.createdAt,
    reason: state._tag === 'Failed'
      ? state.reason
      : null,
    units: units.map((unit) => {
      const base = unit.dependsOnUnitId === null
        ? undefined
        : byId.get(unit.dependsOnUnitId)
      const stack = base === undefined
        ? null
        : base.state._tag === 'Published'
          ? `on #${base.state.pullRequestNumber}`
          : `on unit ${base.position + 1}`
      return {
        id: unit.id,
        issues: unit.issueNumbers.map(number => `#${number}`).join(', '),
        ...unitLabel(unit),
        stack,
        rationale: unit.rationale,
        pullRequestNumber: unit.state._tag === 'Published'
          ? unit.state.pullRequestNumber
          : null,
      }
    }),
  }
}

export interface PulldBridgeProviderRow {
  id: string
  kind: string
  label: string
  ready: boolean
  tone: 'success' | 'warning'
  statusLabel: string
  detail: string | null
}

export interface PulldBridgePresentation {
  label: string
  tone: 'success' | 'warning'
  relayHost: string
  connectedBridges: number | null
  activeJobs: number | null
  providers: PulldBridgeProviderRow[]
  detail: string | null
  checkedAt: string
}

const bridgeProviderLabels: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
  ollama: 'Ollama',
}

function formatBridgeProviders(providers: PulldBridgeProvider[]): PulldBridgeProviderRow[] {
  return providers.map(provider => ({
    id: provider.id,
    kind: provider.kind,
    label: bridgeProviderLabels[provider.kind] ?? provider.kind,
    ready: provider.ready,
    tone: provider.ready ? 'success' : 'warning',
    statusLabel: provider.ready ? 'Ready' : 'Login needed',
    detail: provider.detail ?? null,
  }))
}

function relayHostname(relayUrl: string): string {
  try {
    return new URL(relayUrl).host
  }
  catch {
    return relayUrl
  }
}

export function pulldBridgePresentation(status: PulldBridgeStatus | undefined): PulldBridgePresentation | null {
  if (status === undefined)
    return null
  const relayHost = relayHostname(status.relayUrl)
  if (status._tag === 'Connected') {
    return {
      label: 'Connected',
      tone: 'success',
      relayHost,
      connectedBridges: status.connectedWorkers,
      activeJobs: status.activeJobs,
      providers: formatBridgeProviders(status.providers),
      detail: null,
      checkedAt: status.checkedAt,
    }
  }
  if (status._tag === 'NoWorkers') {
    return {
      label: 'No bridges',
      tone: 'warning',
      relayHost,
      connectedBridges: 0,
      activeJobs: status.activeJobs,
      providers: formatBridgeProviders(status.providers),
      detail: 'No local bridge is connected to the relay. Check pulld-bridge.service on Hogwild.',
      checkedAt: status.checkedAt,
    }
  }
  return {
    label: 'Unavailable',
    tone: 'warning',
    relayHost,
    connectedBridges: null,
    activeJobs: null,
    providers: [],
    detail: status.reason,
    checkedAt: status.checkedAt,
  }
}

/** The tab icon has 16 pixels, so it carries one signal: colour. */
export type FaviconTone = 'error' | 'warning' | 'success'

export function faviconTone(snapshot: DashboardSnapshot, decisions: number): FaviconTone {
  const blocking = snapshot.incidents.some(incident => incident.recovery._tag === 'Exhausted' || incident.recovery._tag === 'ActionRequired')
  const unhealthy = snapshot.repositories.some(repository => repository.lastError !== null)
  if (blocking || unhealthy)
    return 'error'
  return decisions > 0 || snapshot.incidents.length > 0
    ? 'warning'
    : 'success'
}

/** `(n) Page · Harlan GitHub Agent`. The count leads on every page, so the tab reads the same everywhere. */
export function documentTitle(decisions: number, page?: string): string {
  const name = page === undefined
    ? 'Harlan GitHub Agent'
    : `${page} · Harlan GitHub Agent`
  return decisions > 0
    ? `(${decisions}) ${name}`
    : name
}
