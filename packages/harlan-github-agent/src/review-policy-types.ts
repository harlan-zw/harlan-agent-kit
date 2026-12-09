import type { Result } from './result.ts'
import type { SpecialistRole } from './risk-profile.ts'
import { err, ok } from './result.ts'
import { cleanLine } from './text.ts'

/** Why a pull request pulls against the repository's base values or architecture. */
export type DirectionBasis = 'vision' | 'architecture' | 'simplicity'

/** One of three deterministic bands derived from the 0 to 100 Direction score. */
export type DirectionStatus = 'Aligned' | 'Reconsider' | 'Misaligned'

/** Which trusted repository filter documents were available when Direction ran. */
export type ValuesSource = 'vision' | 'agents_only' | 'none'

/** Whether Direction logs only (`shadow`) or gates Stage 2, Repair, and Auto merge (`live`). */
export type DirectionMode = 'off' | 'shadow' | 'live'

/**
 * Practical direction assessment for one pull request, separate from bug findings and Merge risk.
 *
 * Score bands derive the status deterministically:
 * - 80 to 100: Aligned
 * - 50 to 79: Reconsider (requires a concrete alternative)
 * - 0 to 49: Misaligned
 */
export type DirectionAssessment
  = | {
    _tag: 'Aligned'
    score: number
    reason: string
    valuesSource?: ValuesSource
  }
  | {
    _tag: 'Reconsider'
    score: number
    basis: DirectionBasis
    reason: string
    alternative: string
    citedDoc: string | null
    valuesSource?: ValuesSource
  }
  | {
    _tag: 'Misaligned'
    score: number
    basis: DirectionBasis
    reason: string
    alternative: string | null
    citedDoc: string | null
    valuesSource?: ValuesSource
  }

/** Specialized check ids that a pull request review plan may record. */
export type SpecializedCheckId = 'bundle-cpu' | 'visual-ui' | 'd1-queries'

/** Every check id a stored review plan summary may list. */
export type PlannedCheckId = 'direction' | 'sanity' | 'adversarial' | SpecializedCheckId

export interface ReviewPlanSummary {
  checksRun: PlannedCheckId[]
  skippedByGate: boolean
  skipReason: string | null
  shortCircuitedByDirection: boolean
  mergeProofEligible: boolean
  reviewers?: readonly SpecialistRole[]
  multiAgentPool?: boolean
}

const DIRECTION_ALIGNED_FLOOR = 80
const DIRECTION_RECONSIDER_FLOOR = 50
const VALID_BASES = new Set<DirectionBasis>(['vision', 'architecture', 'simplicity'])
const VALID_VALUES_SOURCES = new Set<ValuesSource>(['vision', 'agents_only', 'none'])

/** Derives the canonical Direction status from a 0 to 100 integer score. */
export function directionStatusFromScore(score: number): DirectionStatus {
  if (score >= DIRECTION_ALIGNED_FLOOR)
    return 'Aligned'
  if (score >= DIRECTION_RECONSIDER_FLOOR)
    return 'Reconsider'
  return 'Misaligned'
}

/** Parses a stored tagged `DirectionAssessment` from a report or journal row. */
export function parseStoredDirection(value: unknown): Result<DirectionAssessment, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return err('Stored direction must be an object.')
  const record = value as Record<string, unknown>
  const score = record.score
  if (typeof score !== 'number' || !Number.isSafeInteger(score) || score < 0 || score > 100)
    return err('Stored direction score must be an integer from 0 to 100.')
  if (typeof record.reason !== 'string' || cleanLine(record.reason).length === 0 || record.reason.length > 1000)
    return err('Stored direction reason must be a non-empty string.')
  const reason = cleanLine(record.reason)
  const expectedStatus = directionStatusFromScore(score)
  if (record._tag !== expectedStatus)
    return err(`Stored direction _tag (${String(record._tag)}) does not match score ${score}.`)

  const valuesSource = typeof record.valuesSource === 'string' && VALID_VALUES_SOURCES.has(record.valuesSource as ValuesSource)
    ? record.valuesSource as ValuesSource
    : undefined
  const sourceField = valuesSource === undefined
    ? {}
    : { valuesSource }

  if (record._tag === 'Aligned') {
    return ok({
      _tag: 'Aligned',
      score,
      reason,
      ...sourceField,
    })
  }

  if (typeof record.basis !== 'string' || !VALID_BASES.has(record.basis as DirectionBasis))
    return err('Stored non-aligned direction requires a valid basis.')
  const basis = record.basis as DirectionBasis
  const citedDoc = typeof record.citedDoc === 'string' && cleanLine(record.citedDoc).length > 0
    ? cleanLine(record.citedDoc)
    : null
  const alternative = typeof record.alternative === 'string' && cleanLine(record.alternative).length > 0
    ? cleanLine(record.alternative)
    : null
  if (record._tag === 'Reconsider') {
    if (alternative === null)
      return err('Stored Reconsider direction requires an alternative.')
    return ok({
      _tag: 'Reconsider',
      score,
      basis,
      reason,
      alternative,
      citedDoc,
      ...sourceField,
    })
  }
  return ok({
    _tag: 'Misaligned',
    score,
    basis,
    reason,
    alternative,
    citedDoc,
    ...sourceField,
  })
}

/** True when Live Direction holds automatic merge or automatic Repair until a human decides. */
export function directionHoldsAutomation(direction: DirectionAssessment | null | undefined, mode: DirectionMode): boolean {
  return mode === 'live' && (direction?._tag === 'Reconsider' || direction?._tag === 'Misaligned')
}

/**
 * Renders visible comment lines for a Live non-aligned Direction verdict.
 *
 * Returns an empty array for Aligned, Shadow mode, or absent Direction so
 * ordinary pull request comments stay unchanged.
 */
export function formatDirectionLines(direction: DirectionAssessment | null | undefined, mode: DirectionMode = 'live'): string[] {
  if (mode !== 'live' || direction === null || direction === undefined || direction._tag === 'Aligned')
    return []
  const tag = direction.citedDoc === null
    ? `\`${direction.basis}\``
    : `\`${direction.basis}\` · \`${direction.citedDoc}\``
  const lines = [
    `Direction: **${direction._tag}** \`${direction.score}/100\` (${tag}). ${cleanLine(direction.reason)}`,
  ]
  if (direction.alternative !== null)
    lines.push(`Alternative: ${cleanLine(direction.alternative)}`)
  return lines
}
