import type { MergeRisk, MergeRiskPolicy } from '@harlan-zw/octorun'
import { combineMergeRisk, matchesGlob } from '@harlan-zw/octorun'
import { isInstructionPath, isProtectedPath, protectedPathReason } from './pull-request-triage.ts'

export type { MergeRisk, MergeRiskPolicy }
export { combineMergeRisk, matchesGlob }

/** One changed file, with the numbers GitHub already returns beside its name. */
export interface PullRequestFile {
  path: string
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions: number
  deletions: number
  previousFilename: string | null
}

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i

/** Every path one changed file touches: its name, and the name it had before a rename or copy. */
function touchedPaths(file: PullRequestFile): string[] {
  return file.previousFilename === null ? [file.path] : [file.path, file.previousFilename]
}

/**
 * The deterministic part of the verdict, from paths and counts alone.
 *
 * Delegates glob matching and risk combination to `@harlan-zw/octorun` while preserving
 * Harlan Agent Kit's repository-specific protected-path diagnostics.
 */
export function mergeRiskFloor(files: readonly PullRequestFile[], policy: MergeRiskPolicy): MergeRisk {
  if (files.length === 0)
    return { _tag: 'Reviewable', reason: 'The pull request changes no file.' }

  // An agent reads these as instructions, so a wrong merge changes how every
  // later agent behaves. That is never one revert commit. A rename away from
  // one changes it as much as an edit does.
  const touched = files.flatMap(touchedPaths)
  const protectedPath = touched.find(isInstructionPath) ?? touched.find(isProtectedPath)
  const protectedReason = protectedPath === undefined ? null : protectedPathReason(protectedPath)
  if (protectedReason !== null)
    return { _tag: 'Sensitive', reason: protectedReason }

  const sensitive = files.find(file => policy.sensitivePaths.some(pattern => matchesGlob(pattern, file.path)))
  if (sensitive !== undefined)
    return { _tag: 'Sensitive', reason: `\`${sensitive.path}\` is a sensitive path for this repository.` }

  if (files.length > policy.maximumChangedFiles)
    return { _tag: 'Reviewable', reason: `The pull request changes ${files.length} files, above ${policy.maximumChangedFiles}.` }

  const lines = files.reduce((total, file) => total + file.additions + file.deletions, 0)
  if (lines > policy.maximumChangedLines)
    return { _tag: 'Reviewable', reason: `The pull request changes ${lines} lines, above ${policy.maximumChangedLines}.` }

  const moved = files.find(file => file.status === 'removed' || file.status === 'renamed')
  if (moved !== undefined)
    return { _tag: 'Reviewable', reason: `\`${moved.path}\` is ${moved.status}, so something outside the diff may still reference it.` }

  if (policy.containedPaths.length > 0) {
    const outside = files.find(file => !policy.containedPaths.some(pattern => matchesGlob(pattern, file.path)))
    if (outside !== undefined)
      return { _tag: 'Reviewable', reason: `\`${outside.path}\` is outside the paths this repository lets Auto merge cover.` }
  }

  if (policy.requireTestChange && !files.some(file => TEST_PATH.test(file.path)))
    return { _tag: 'Reviewable', reason: 'No test changed beside the change.' }

  return { _tag: 'Contained' }
}
