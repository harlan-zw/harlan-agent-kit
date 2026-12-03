import { describe, expect, it } from 'vitest'
import {
  directionAutoMergeHold,
  directionBlocksReview,
  directionPausesRepair,
  directionStatusFromScore,
  formatDirectionCommentLines,
  parseDirectionPayload,
  parseStoredDirection,
} from '../src/direction.ts'

describe('directionStatusFromScore', () => {
  it.each([
    [100, 'Aligned'],
    [80, 'Aligned'],
    [79, 'Reconsider'],
    [50, 'Reconsider'],
    [49, 'Misaligned'],
    [0, 'Misaligned'],
  ] as const)('maps score %i to %s', (score, expected) => {
    expect(directionStatusFromScore(score)).toBe(expected)
  })
})

describe('parseDirectionPayload', () => {
  it('parses an Aligned assessment', () => {
    const parsed = parseDirectionPayload({
      score: 92,
      verdict: 'aligned',
      basis: null,
      reason: 'Fits the thin-proxy boundary and fixes the reported parser bug directly.',
      alternative: null,
      citedDoc: 'VISION.md',
    }, 'vision')

    expect(parsed).toEqual({
      _tag: 'Ok',
      value: {
        _tag: 'Aligned',
        score: 92,
        reason: 'Fits the thin-proxy boundary and fixes the reported parser bug directly.',
        valuesSource: 'vision',
      },
    })
  })

  it('parses a Reconsider assessment with basis and concrete alternative', () => {
    const parsed = parseDirectionPayload({
      score: 64,
      verdict: 'reconsider',
      basis: 'simplicity',
      reason: 'Adds a custom runtime config cache layer for a cold path.',
      alternative: 'Normalize config keys once at server startup without a cache layer.',
      citedDoc: null,
    }, 'agents_only')

    expect(parsed).toEqual({
      _tag: 'Ok',
      value: {
        _tag: 'Reconsider',
        score: 64,
        basis: 'simplicity',
        reason: 'Adds a custom runtime config cache layer for a cold path.',
        alternative: 'Normalize config keys once at server startup without a cache layer.',
        citedDoc: null,
        valuesSource: 'agents_only',
      },
    })
  })

  it('parses a Misaligned assessment even with null alternative', () => {
    const parsed = parseDirectionPayload({
      score: 25,
      verdict: 'misaligned',
      basis: 'vision',
      reason: 'Adds crawler observability, which VISION.md lists under What it is not.',
      alternative: null,
      citedDoc: 'VISION.md',
    }, 'vision')

    expect(parsed).toEqual({
      _tag: 'Ok',
      value: {
        _tag: 'Misaligned',
        score: 25,
        basis: 'vision',
        reason: 'Adds crawler observability, which VISION.md lists under What it is not.',
        alternative: null,
        citedDoc: 'VISION.md',
        valuesSource: 'vision',
      },
    })
  })

  it('rejects score and verdict disagreement', () => {
    const parsed = parseDirectionPayload({
      score: 88,
      verdict: 'reconsider',
      basis: 'simplicity',
      reason: 'Could be simpler.',
      alternative: 'Use the existing helper.',
      citedDoc: null,
    })

    expect(parsed._tag).toBe('Err')
    if (parsed._tag === 'Err')
      expect(parsed.error).toContain('does not match direction.score')
  })

  it('rejects Reconsider without a concrete alternative', () => {
    const parsed = parseDirectionPayload({
      score: 65,
      verdict: 'reconsider',
      basis: 'architecture',
      reason: 'Touches the wrong layer.',
      alternative: null,
      citedDoc: null,
    })

    expect(parsed._tag).toBe('Err')
    if (parsed._tag === 'Err')
      expect(parsed.error).toContain('direction.alternative')
  })

  it('rejects non-aligned verdict without a basis', () => {
    const parsed = parseDirectionPayload({
      score: 30,
      verdict: 'misaligned',
      basis: null,
      reason: 'Violates project values.',
      alternative: null,
      citedDoc: 'VISION.md',
    })

    expect(parsed._tag).toBe('Err')
    if (parsed._tag === 'Err')
      expect(parsed.error).toContain('direction.basis')
  })
})

describe('direction controller rules and formatting', () => {
  it('keeps Aligned silent and allows Auto merge and Repair', () => {
    const aligned = { _tag: 'Aligned' as const, score: 90, reason: 'Matches repo direction.' }
    expect(formatDirectionCommentLines(aligned)).toEqual([])
    expect(directionAutoMergeHold(aligned)).toBeNull()
    expect(directionPausesRepair(aligned)).toBe(false)
    expect(directionBlocksReview(aligned)).toBe(false)
  })

  it('holds Auto merge, pauses Repair, and prints callout for Reconsider', () => {
    const reconsider = {
      _tag: 'Reconsider' as const,
      score: 62,
      basis: 'simplicity' as const,
      reason: 'Adds a cache layer for a single cold path.',
      alternative: 'Memoize at the existing loader.',
      citedDoc: null,
    }
    expect(directionAutoMergeHold(reconsider)?.cause).toBe('DirectionReconsider')
    expect(directionPausesRepair(reconsider)).toBe(true)
    expect(directionBlocksReview(reconsider)).toBe(false)
    expect(formatDirectionCommentLines(reconsider)).toEqual([
      'Direction: **Reconsider** `62/100` (`simplicity`). Adds a cache layer for a single cold path.',
      'Alternative: Memoize at the existing loader.',
      '',
    ])
  })

  it('blocks Review, holds Auto merge, and cites doc for Misaligned', () => {
    const misaligned = {
      _tag: 'Misaligned' as const,
      score: 20,
      basis: 'vision' as const,
      reason: 'Adds engine sync logic owned by gscdump.',
      alternative: 'Read sync status from the gscdump v1 protocol.',
      citedDoc: 'VISION.md',
    }
    expect(directionAutoMergeHold(misaligned)?.cause).toBe('DirectionMisaligned')
    expect(directionPausesRepair(misaligned)).toBe(true)
    expect(directionBlocksReview(misaligned)).toBe(true)
    expect(formatDirectionCommentLines(misaligned)).toEqual([
      'Direction: **Misaligned** `20/100` (`vision` · `VISION.md`). Adds engine sync logic owned by gscdump.',
      'Alternative: Read sync status from the gscdump v1 protocol.',
      '',
    ])
  })

  it('round-trips stored direction records and rejects malformed input', () => {
    const stored = {
      _tag: 'Reconsider',
      score: 70,
      basis: 'architecture',
      reason: 'Duplicates existing route parser.',
      alternative: 'Reuse parseRoute in src/router.ts.',
      citedDoc: 'docs/adr/002-router.md',
      valuesSource: 'vision',
    }
    expect(parseStoredDirection(stored)).toEqual(stored)
    expect(parseStoredDirection({ _tag: 'Reconsider', score: 70, basis: 'architecture', reason: 'Missing alt', alternative: null, citedDoc: null })).toBeNull()
    expect(parseStoredDirection(null)).toBeNull()
  })
})
