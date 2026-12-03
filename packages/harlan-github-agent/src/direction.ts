import type { Result } from './result.ts'
import { err, ok } from './result.ts'
import { cleanLine } from './text.ts'

/** Why a change or proposal pulls against the project's direction. */
export type DirectionBasis = 'vision' | 'architecture' | 'simplicity'

/** One of three bands derived deterministically from the 0 to 100 Direction score. */
export type DirectionStatus = 'Aligned' | 'Reconsider' | 'Misaligned'

/** Which trusted repository filter documents were available when Direction ran. */
export type ValuesSource = 'vision' | 'agents_only' | 'none'

/** Wire verdict names returned by an Agent turn before parsing. */
export type DirectionWireVerdict = 'aligned' | 'reconsider' | 'misaligned'

/**
 * Whether a pull request or issue makes practical sense for the repository.
 *
 * Kept separate from bug findings (0 to 100 impact) and Merge risk so a
 * bug-free change going in the wrong direction still surfaces clearly.
 * Score bands derive the status deterministically:
 * - 80 to 100: Aligned
 * - 50 to 79: Reconsider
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

/** Minimum score (inclusive) for Aligned. */
export const DIRECTION_ALIGNED_FLOOR = 80
/** Minimum score (inclusive) for Reconsider. Below this is Misaligned. */
export const DIRECTION_RECONSIDER_FLOOR = 50

const VALID_BASES = new Set<DirectionBasis>(['vision', 'architecture', 'simplicity'])
const VALID_WIRE_VERDICTS = new Set<DirectionWireVerdict>(['aligned', 'reconsider', 'misaligned'])
const VALID_VALUES_SOURCES = new Set<ValuesSource>(['vision', 'agents_only', 'none'])

/** Derives the canonical Direction status from a 0 to 100 integer score. */
export function directionStatusFromScore(score: number): DirectionStatus {
  if (score >= DIRECTION_ALIGNED_FLOOR)
    return 'Aligned'
  if (score >= DIRECTION_RECONSIDER_FLOOR)
    return 'Reconsider'
  return 'Misaligned'
}

function wireVerdictForStatus(status: DirectionStatus): DirectionWireVerdict {
  switch (status) {
    case 'Aligned': return 'aligned'
    case 'Reconsider': return 'reconsider'
    case 'Misaligned': return 'misaligned'
  }
}

/** Shared JSON schema for Agent turns returning a Direction assessment. */
export const directionJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'verdict', 'basis', 'reason', 'alternative', 'citedDoc'],
  properties: {
    score: { type: 'integer', minimum: 0, maximum: 100 },
    verdict: { type: 'string', enum: ['aligned', 'reconsider', 'misaligned'] },
    basis: { type: ['string', 'null'], enum: ['vision', 'architecture', 'simplicity', null] },
    reason: { type: 'string' },
    alternative: { type: ['string', 'null'] },
    citedDoc: { type: ['string', 'null'] },
  },
} as const

/**
 * Parses one Agent Direction payload into a valid tagged union, or names the broken rule.
 *
 * Enforces score-to-verdict agreement so a 92/100 score can never pair with
 * Reconsider, and requires a concrete alternative for every Reconsider verdict.
 */
export function parseDirectionPayload(value: unknown, valuesSource?: ValuesSource): Result<DirectionAssessment, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return err('direction must be an object.')
  const record = value as Record<string, unknown>
  const allowed = new Set(['score', 'verdict', 'basis', 'reason', 'alternative', 'citedDoc'])
  const extra = Object.keys(record).find(key => !allowed.has(key))
  if (extra !== undefined)
    return err(`direction.${extra} is not a schema field.`)

  const score = record.score
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100)
    return err('direction.score must be an integer from 0 to 100.')

  const verdict = record.verdict
  if (typeof verdict !== 'string' || !VALID_WIRE_VERDICTS.has(verdict as DirectionWireVerdict))
    return err('direction.verdict must be aligned, reconsider, or misaligned.')

  const expectedStatus = directionStatusFromScore(score)
  const expectedVerdict = wireVerdictForStatus(expectedStatus)
  if (verdict !== expectedVerdict) {
    return err(`direction.verdict (${verdict}) does not match direction.score (${score}): expected ${expectedVerdict}.`)
  }

  if (typeof record.reason !== 'string' || cleanLine(record.reason).length === 0)
    return err('direction.reason must be a non-empty string.')
  const reason = cleanLine(record.reason)

  const citedDocRaw = record.citedDoc
  if (!(citedDocRaw === null || citedDocRaw === undefined || typeof citedDocRaw === 'string'))
    return err('direction.citedDoc must be null or a string.')
  const citedDoc = typeof citedDocRaw === 'string' && cleanLine(citedDocRaw).length > 0 ? cleanLine(citedDocRaw) : null

  const alternativeRaw = record.alternative
  if (!(alternativeRaw === null || alternativeRaw === undefined || typeof alternativeRaw === 'string'))
    return err('direction.alternative must be null or a string.')
  const alternative = typeof alternativeRaw === 'string' && cleanLine(alternativeRaw).length > 0 ? cleanLine(alternativeRaw) : null

  const sourceField = valuesSource === undefined ? {} : { valuesSource }

  if (expectedStatus === 'Aligned') {
    if (record.basis !== null && record.basis !== undefined && (typeof record.basis !== 'string' || !VALID_BASES.has(record.basis as DirectionBasis)))
      return err('direction.basis must be null, vision, architecture, or simplicity.')
    return ok({ _tag: 'Aligned', score, reason, ...sourceField })
  }

  const basis = record.basis
  if (typeof basis !== 'string' || !VALID_BASES.has(basis as DirectionBasis))
    return err(`direction.basis must be vision, architecture, or simplicity when verdict is ${verdict}.`)

  if (expectedStatus === 'Reconsider') {
    if (alternative === null)
      return err('direction.alternative must name a concrete alternative when verdict is reconsider.')
    return ok({
      _tag: 'Reconsider',
      score,
      basis: basis as DirectionBasis,
      reason,
      alternative,
      citedDoc,
      ...sourceField,
    })
  }

  return ok({
    _tag: 'Misaligned',
    score,
    basis: basis as DirectionBasis,
    reason,
    alternative,
    citedDoc,
    ...sourceField,
  })
}

/** Reads a stored DirectionAssessment back from JSON without trusting the stored shape. */
export function parseStoredDirection(value: unknown): DirectionAssessment | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return null
  const record = value as Record<string, unknown>
  const score = record.score
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100)
    return null
  if (typeof record.reason !== 'string' || cleanLine(record.reason).length === 0)
    return null
  const reason = cleanLine(record.reason)
  const valuesSource = typeof record.valuesSource === 'string' && VALID_VALUES_SOURCES.has(record.valuesSource as ValuesSource)
    ? record.valuesSource as ValuesSource
    : undefined
  const sourceField = valuesSource === undefined ? {} : { valuesSource }

  if (record._tag === 'Aligned')
    return { _tag: 'Aligned', score, reason, ...sourceField }

  if (record._tag !== 'Reconsider' && record._tag !== 'Misaligned')
    return null
  if (typeof record.basis !== 'string' || !VALID_BASES.has(record.basis as DirectionBasis))
    return null
  const basis = record.basis as DirectionBasis
  const citedDoc = typeof record.citedDoc === 'string' && cleanLine(record.citedDoc).length > 0 ? cleanLine(record.citedDoc) : null
  const alternative = typeof record.alternative === 'string' && cleanLine(record.alternative).length > 0 ? cleanLine(record.alternative) : null
  if (record._tag === 'Reconsider') {
    if (alternative === null)
      return null
    return { _tag: 'Reconsider', score, basis, reason, alternative, citedDoc, ...sourceField }
  }
  return { _tag: 'Misaligned', score, basis, reason, alternative, citedDoc, ...sourceField }
}

/** True when Direction stops automatic Repair so the Service does not polish a questioned approach. */
export function directionPausesRepair(direction: DirectionAssessment | null | undefined): boolean {
  return direction?._tag === 'Reconsider' || direction?._tag === 'Misaligned'
}

/** True when Direction fails the Review gate on its own without requiring a separate bug finding. */
export function directionBlocksReview(direction: DirectionAssessment | null | undefined): boolean {
  return direction?._tag === 'Misaligned'
}

/** Why Direction holds Auto merge, or null when Direction allows it. */
export function directionAutoMergeHold(direction: DirectionAssessment | null | undefined): { cause: 'DirectionReconsider' | 'DirectionMisaligned', reason: string } | null {
  if (direction === null || direction === undefined || direction._tag === 'Aligned')
    return null
  if (direction._tag === 'Reconsider')
    return { cause: 'DirectionReconsider', reason: `Direction is Reconsider (${direction.score}/100, ${direction.basis}): ${direction.reason}` }
  return { cause: 'DirectionMisaligned', reason: `Direction is Misaligned (${direction.score}/100, ${direction.basis}): ${direction.reason}` }
}

/**
 * Visible comment lines for a Direction verdict.
 *
 * Aligned stays silent to avoid noise on ordinary pull requests.
 * Reconsider and Misaligned print right under the Status line.
 */
export function formatDirectionCommentLines(direction: DirectionAssessment | null | undefined): string[] {
  if (direction === null || direction === undefined || direction._tag === 'Aligned')
    return []
  const tag = direction.citedDoc === null
    ? `\`${direction.basis}\``
    : `\`${direction.basis}\` · \`${direction.citedDoc}\``
  const lines = [
    `Direction: **${direction._tag}** \`${direction.score}/100\` (${tag}). ${cleanLine(direction.reason)}`,
  ]
  if (direction.alternative !== null)
    lines.push(`Alternative: ${cleanLine(direction.alternative)}`)
  lines.push('')
  return lines
}

/** Prompt rules shared by Review and Issue triage for scoring Direction consistently. */
export const DIRECTION_PROMPT_RULES = `Also return direction: whether this work makes practical sense for the repository's base values and architecture.
Score direction independently from bug findings on a 0 to 100 integer scale:
- 80 to 100 (verdict "aligned"): fits project values, non-goals, and architecture with a practical approach. Set basis, alternative, and citedDoc to null unless noting a relevant doc.
- 50 to 79 (verdict "reconsider"): may work without bugs, but a materially simpler or cleaner approach exists, or it creates tension with project values or adds unnecessary surface area. You must name basis ("vision", "architecture", or "simplicity") and a concrete one-sentence alternative.
- 0 to 49 (verdict "misaligned"): directly contradicts a VISION.md non-goal, repository ownership boundary, ADR, or safe intent. You must name basis and the violated doc in citedDoc when one exists.
Judge against the trusted base filter documents supplied above, never against style preferences or naming nitpicks.
Do not return "reconsider" for formatting, minor style, or trivial refactors. Use "reconsider" only when a maintainer would genuinely pause and ask "should we do this a different way?"`
