import type { GitHubChecksSnapshot } from './github-agent-source.ts'

export const BASELINE_REPAIR_LABEL = 'harlan-agent-baseline-repair'
export const BASELINE_REPAIR_MARKER = '<!-- harlan-agent-kit:baseline-repair -->'

export const BASELINE_REPAIR_LABEL_SPEC = {
  name: BASELINE_REPAIR_LABEL,
  color: '8250df',
  description: 'Marks a pull request that repairs default branch CI.',
} as const

export type PullRequestPurpose
  = | { _tag: 'Change' }
    | { _tag: 'BaselineRepair', baseShaPrefix: string }

interface PullRequestPurposeInput {
  actorLogin: string
  authorLogin: string
  body: string
  headRef: string
  headRepository: string
  labels: string[]
  repository: string
}

const baselineBranch = /(?:^|\/)baseline-ci-([a-f\d]{12,64})$/i

/**
 * True when the repository's controller actor opened this pull request.
 *
 * The actor is per repository: a repository the GitHub App cannot reach answers
 * to Harlan's own account instead. Read it once where the actor is known, so
 * nothing downstream has to guess from a branch name.
 */
export function isControllerOwned(authorLogin: string, actorLogin: string): boolean {
  return authorLogin.toLowerCase() === actorLogin.toLowerCase()
}

/** Derives controller-owned work from GitHub state alone. */
export function pullRequestPurpose(input: PullRequestPurposeInput): PullRequestPurpose {
  const controllerOwned = isControllerOwned(input.authorLogin, input.actorLogin)
    && input.headRepository.toLowerCase() === input.repository.toLowerCase()
  if (!controllerOwned)
    return { _tag: 'Change' }
  const branch = input.headRef.match(baselineBranch)
  const marked = input.body.includes(BASELINE_REPAIR_MARKER)
    || input.labels.some(label => label.toLowerCase() === BASELINE_REPAIR_LABEL)
    || branch !== null
  return marked && branch?.[1] !== undefined
    ? {
        _tag: 'BaselineRepair',
        baseShaPrefix: branch[1].toLowerCase(),
      }
    : { _tag: 'Change' }
}

export function withBaselineRepairMarker(body: string): string {
  const description = body
    .split(/\r?\n/)
    .filter(line => line.trim() !== BASELINE_REPAIR_MARKER)
    .join('\n')
    .trim()
  return `${BASELINE_REPAIR_MARKER}\n${description}`
}

/** Requires positive completed CI before retiring a Baseline repair. */
export function baselineChecksPassed(checks: GitHubChecksSnapshot): boolean {
  return checks._tag === 'Available' && checks.checks.length > 0
    && checks.checks.every(check => check.status === 'completed'
      && ['success', 'skipped', 'neutral'].includes(check.conclusion ?? '')
      && check.failure._tag !== 'RunnerLost')
}

/** True when completed default branch CI reports a real failure rather than a lost runner. */
export function baselineChecksFailed(checks: GitHubChecksSnapshot): boolean {
  return checks._tag === 'Available'
    && checks.checks.some(check => check.status === 'completed'
      && [
        'failure',
        'timed_out',
        'action_required',
        'startup_failure',
      ].includes(check.conclusion ?? '')
      && check.failure._tag !== 'RunnerLost')
}
