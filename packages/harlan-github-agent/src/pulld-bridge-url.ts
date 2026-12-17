export interface PulldBridgeProvider {
  kind: string
  id: string
  ready: boolean
  detail?: string
}

export type PulldBridgeLane = 'review' | 'patch'

export interface PulldBridgeDaemon {
  daemonId: string
  hostname?: string
  maxConcurrency: number
  activeJobs: number
  drivers: PulldBridgeProvider[]
  pausedLanes?: PulldBridgeLane[]
  pauseReason?: string
}

export type PulldBridgeJobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface PulldBridgeJob {
  id: string
  repo: string
  trigger: string
  backend: string
  state: PulldBridgeJobState
  daemonId?: string
  prNumber?: number
  issueNumber?: number
  runUrl?: string
  createdAt: string
  updatedAt: string
}

export type PulldBridgeStatus
  = | {
    _tag: 'Connected'
    relayUrl: string
    connectedWorkers: number
    activeJobs: number
    providers: PulldBridgeProvider[]
    daemons?: PulldBridgeDaemon[]
    jobs?: PulldBridgeJob[]
    checkedAt: string
  }
  | {
    _tag: 'NoWorkers'
    relayUrl: string
    activeJobs: number
    providers: PulldBridgeProvider[]
    daemons?: PulldBridgeDaemon[]
    jobs?: PulldBridgeJob[]
    checkedAt: string
  }
  | { _tag: 'Unavailable', relayUrl: string, reason: string, checkedAt: string }

const MAX_RUN_URL_LENGTH = 512
const PULLD_REPO_SEGMENT = /^[\w.-]+$/
const GITHUB_RUN_PATH = /^\/([\w.-]+)\/([\w.-]+)\/(?:actions(?:\/runs\/\d+(?:\/jobs?\/\d+)?)?|pull\/\d+|issues\/\d+)\/?$/

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isValidPulldRepo(repo: string): boolean {
  const parts = repo.split('/')
  if (parts.length !== 2)
    return false
  return parts.every(part => part.length > 0 && part !== '.' && part !== '..' && PULLD_REPO_SEGMENT.test(part))
}

/** Validates an optional GitHub run, PR, or issue URL returned by Pulld relay `/v1/ps`. */
export function normalizeGitHubRunUrl(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_RUN_URL_LENGTH || /\s/.test(trimmed))
    return undefined
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol !== 'https:'
      || parsed.hostname !== 'github.com'
      || parsed.port !== ''
      || parsed.username !== ''
      || parsed.password !== ''
    ) {
      return undefined
    }
    const rawPath = trimmed.slice(trimmed.indexOf(parsed.host) + parsed.host.length).split(/[?#]/, 1)[0] ?? ''
    if (/\/\.\.?(?:\/|$)/.test(rawPath))
      return undefined
    const match = GITHUB_RUN_PATH.exec(parsed.pathname)
    if (!match || !isValidPulldRepo(`${match[1]}/${match[2]}`))
      return undefined
    return parsed.toString()
  }
  catch {
    return undefined
  }
}

/** Computes a safe GitHub target URL for a Pulld job: runUrl -> PR -> Issue -> Actions. */
export function pulldJobUrl(job: Pick<PulldBridgeJob, 'repo' | 'prNumber' | 'issueNumber' | 'runUrl'>): string | null {
  const runUrl = normalizeGitHubRunUrl(job.runUrl)
  if (runUrl !== undefined)
    return runUrl
  if (!isValidPulldRepo(job.repo))
    return null
  if (isPositiveInt(job.prNumber))
    return `https://github.com/${job.repo}/pull/${job.prNumber}`
  if (isPositiveInt(job.issueNumber))
    return `https://github.com/${job.repo}/issues/${job.issueNumber}`
  return `https://github.com/${job.repo}/actions`
}
