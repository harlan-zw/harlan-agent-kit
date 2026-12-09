import { isInstructionPath, isProsePath, isProtectedPath, protectedPathReason } from './pull-request-triage.ts'

/**
 * Dual-signal Merge Risk assessment.
 *
 * Combines a deterministic path/size floor with an agent blast-radius verdict.
 * The more dangerous verdict always wins, so `Contained` requires both to agree.
 */
export type MergeRisk
  = | { _tag: 'Contained' }
    | { _tag: 'Reviewable', reason: string }
    | { _tag: 'Sensitive', reason: string }

export interface MergeRiskPolicy {
  maximumChangedFiles: number
  maximumChangedLines: number
  /** Any matching path forces `Sensitive`. Built-in instruction paths always apply on top. */
  sensitivePaths: readonly string[]
  /** When non-empty, any path outside this allowlist forces `Reviewable`. */
  containedPaths: readonly string[]
  /** When true, `Contained` requires at least one changed test file. */
  requireTestChange: boolean
}

function mergeRiskSeverity(risk: MergeRisk): number {
  return risk._tag === 'Contained'
    ? 0
    : risk._tag === 'Reviewable'
      ? 1
      : 2
}

/**
 * Matches `**` across directories, `*` within one segment, and literal characters.
 * Pulls in no external glob dependency so auto-merge routing remains auditable.
 */
export function matchesGlob(pattern: string, path: string): boolean {
  let expression = ''
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index]!
    if (character !== '*') {
      expression += character.replace(/[.+^${}()|[\]\\?]/, '\\$&')
      continue
    }
    if (pattern[index + 1] !== '*') {
      expression += '[^/]*'
      continue
    }
    if (pattern[index + 2] === '/') {
      expression += '(?:.*/)?'
      index += 2
      continue
    }
    expression += '.*'
    index += 1
  }
  return new RegExp(`^${expression}$`).test(path)
}

/** Combines deterministic floor and agent blast-radius claim; the more dangerous answer always wins. */
export function combineMergeRisk(floor: MergeRisk, claim: MergeRisk): MergeRisk {
  return mergeRiskSeverity(claim) > mergeRiskSeverity(floor)
    ? claim
    : floor
}

/** Deterministic Ease tier (`0` hardest / blocked .. `5` trivial). */
export type EaseTier = 0 | 1 | 2 | 3 | 4 | 5

/** One changed file, with the numbers GitHub already returns beside its name. */
export interface PullRequestFile {
  path: string
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions: number
  deletions: number
  previousFilename: string | null
}

export interface MergeRiskFloorOptions {
  /** True when GitHub reports merge conflicts on the pull request head. */
  hasMergeConflicts?: boolean
  /** True when the diff includes binary files that cannot be line-audited. */
  hasBinaryFiles?: boolean
}

export interface MergeRiskFloorResult {
  risk: MergeRisk
  easeFloor: EaseTier
  hasProtectedPaths: boolean
  hasSensitivePaths: boolean
  prodFiles: number
  prodLines: number
  testFiles: number
  lockFiles: number
  isProseOnly: boolean
  reasons: string[]
}

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i
const LOCKFILE_PATH = /(?:^|\/)(?:pnpm-lock\.ya?ml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock)$/i

/** Whether a single path belongs to a test file. */
export function isTestFilePath(path: string): boolean {
  return TEST_PATH.test(path)
}

/** Whether a single path is a dependency lockfile. */
export function isLockfilePath(path: string): boolean {
  return LOCKFILE_PATH.test(path)
}

/**
 * True only when BOTH the current path and any previous path are test files.
 * Prevents a rename from production code into `test/` from bypassing prod counts.
 */
export function isPureTestFile(file: PullRequestFile): boolean {
  return isTestFilePath(file.path) && (file.previousFilename === null || isTestFilePath(file.previousFilename))
}

/**
 * True only when BOTH the current path and any previous path are lockfiles.
 */
export function isPureLockfile(file: PullRequestFile): boolean {
  return isLockfilePath(file.path) && (file.previousFilename === null || isLockfilePath(file.previousFilename))
}

/** Every path one changed file touches: its name, and the name it had before a rename or copy. */
function touchedPaths(file: PullRequestFile): string[] {
  return file.previousFilename === null
    ? [file.path]
    : [file.path, file.previousFilename]
}

/**
 * Deterministic Merge risk + Ease floor computed strictly from paths and counts.
 *
 * - Always checks instruction, protected, and sensitive paths on ALL raw touched paths
 *   (including `previousFilename`) BEFORE excluding tests or lockfiles.
 * - Excludes pure test files and lockfiles from production file/line limits so
 *   adding thorough tests or refreshing lockfiles never penalizes Auto merge.
 * - Exempts pure prose-only pull requests from `requireTestChange`.
 */
export function evaluateMergeRiskFloor(
  files: readonly PullRequestFile[],
  policy: MergeRiskPolicy,
  options: MergeRiskFloorOptions = {},
): MergeRiskFloorResult {
  const reasons: string[] = []
  if (files.length === 0) {
    const reason = 'The pull request changes no file.'
    return {
      risk: { _tag: 'Reviewable', reason },
      easeFloor: 3,
      hasProtectedPaths: false,
      hasSensitivePaths: false,
      prodFiles: 0,
      prodLines: 0,
      testFiles: 0,
      lockFiles: 0,
      isProseOnly: false,
      reasons: [reason],
    }
  }

  // Check instruction, protected, and sensitive paths on EVERY touched path first,
  // including renames away from protected or sensitive paths.
  const touched = files.flatMap(touchedPaths)
  const protectedPath = touched.find(isInstructionPath) ?? touched.find(isProtectedPath)
  const protectedReason = protectedPath === undefined
    ? null
    : protectedPathReason(protectedPath)
  const hasProtectedPaths = protectedReason !== null

  const sensitivePath = touched.find(path => policy.sensitivePaths.some(pattern => matchesGlob(pattern, path)))
  const hasSensitivePaths = sensitivePath !== undefined

  const testFileEntries = files.filter(isPureTestFile)
  const lockFileEntries = files.filter(isPureLockfile)
  const prodFileEntries = files.filter(file => !isPureTestFile(file) && !isPureLockfile(file))
  const prodLines = prodFileEntries.reduce((total, file) => total + file.additions + file.deletions, 0)
  const isProseOnly = touched.length > 0 && touched.every(isProsePath)

  const testDeletions = testFileEntries.reduce((total, file) => total + file.deletions, 0)
  const removedAnyTest = testFileEntries.some(file => file.status === 'removed')
  const testDeletionRisk = removedAnyTest || (prodFileEntries.length === 0 && testDeletions > 20)
  const addedOrUpdatedTests = testFileEntries.filter(file => file.status !== 'removed' && file.additions > 0)

  let risk: MergeRisk = { _tag: 'Contained' }
  if (protectedReason !== null) {
    risk = { _tag: 'Sensitive', reason: protectedReason }
    reasons.push(protectedReason)
  }
  else if (sensitivePath !== undefined) {
    const reason = `\`${sensitivePath}\` is a sensitive path for this repository.`
    risk = { _tag: 'Sensitive', reason }
    reasons.push(reason)
  }
  else if (prodFileEntries.length > policy.maximumChangedFiles) {
    const reason = `The pull request changes ${prodFileEntries.length} files, above ${policy.maximumChangedFiles}.`
    risk = { _tag: 'Reviewable', reason }
    reasons.push(reason)
  }
  else if (prodLines > policy.maximumChangedLines) {
    const reason = `The pull request changes ${prodLines} lines, above ${policy.maximumChangedLines}.`
    risk = { _tag: 'Reviewable', reason }
    reasons.push(reason)
  }
  else {
    const moved = files.find(file => (file.status === 'removed' && isPureLockfile(file))
      || (!isPureTestFile(file) && !isPureLockfile(file) && (file.status === 'removed' || file.status === 'renamed')))
    if (moved !== undefined) {
      const reason = `\`${moved.path}\` is ${moved.status}, so something outside the diff may still reference it.`
      risk = { _tag: 'Reviewable', reason }
      reasons.push(reason)
    }
    else if (policy.containedPaths.length > 0) {
      const outside = touched.find(path => !policy.containedPaths.some(pattern => matchesGlob(pattern, path)))
      if (outside !== undefined) {
        const reason = `\`${outside}\` is outside the paths this repository lets Auto merge cover.`
        risk = { _tag: 'Reviewable', reason }
        reasons.push(reason)
      }
    }
    if (risk._tag === 'Contained' && testDeletionRisk) {
      const reason = 'Removing test coverage requires human review.'
      risk = { _tag: 'Reviewable', reason }
      reasons.push(reason)
    }
    if (risk._tag === 'Contained' && policy.requireTestChange && !isProseOnly && prodFileEntries.length > 0 && addedOrUpdatedTests.length === 0) {
      const reason = 'No test changed beside the change.'
      risk = { _tag: 'Reviewable', reason }
      reasons.push(reason)
    }
  }

  let easeFloor: EaseTier = 5
  if (prodFileEntries.length > 4 || prodLines > 150)
    easeFloor = Math.min(easeFloor, 4) as EaseTier
  if (risk._tag === 'Reviewable')
    easeFloor = Math.min(easeFloor, 3) as EaseTier
  if (prodFileEntries.length > policy.maximumChangedFiles * 2 || prodLines > policy.maximumChangedLines * 2)
    easeFloor = Math.min(easeFloor, 2) as EaseTier
  if (risk._tag === 'Sensitive' || hasProtectedPaths || hasSensitivePaths)
    easeFloor = Math.min(easeFloor, 2) as EaseTier
  if (options.hasBinaryFiles) {
    easeFloor = Math.min(easeFloor, 2) as EaseTier
    reasons.push('Binary file changes require manual review.')
  }
  if (options.hasMergeConflicts) {
    easeFloor = 0
    reasons.push('Pull request has merge conflicts.')
  }

  return {
    risk,
    easeFloor,
    hasProtectedPaths,
    hasSensitivePaths,
    prodFiles: prodFileEntries.length,
    prodLines,
    testFiles: testFileEntries.length,
    lockFiles: lockFileEntries.length,
    isProseOnly,
    reasons,
  }
}

/**
 * The deterministic part of the verdict, from paths and counts alone.
 *
 * Delegates to `evaluateMergeRiskFloor` while preserving Harlan Agent Kit's
 * repository-specific protected-path diagnostics.
 */
export function mergeRiskFloor(files: readonly PullRequestFile[], policy: MergeRiskPolicy): MergeRisk {
  return evaluateMergeRiskFloor(files, policy).risk
}
