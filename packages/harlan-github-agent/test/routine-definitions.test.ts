import { describe, expect, it } from 'vitest'
import { getRoutine } from '../src/routines/index.ts'

const candidate = {
  fingerprint: 'one',
  title: 'Fix one',
  target: 'src/one.ts',
  claim: 'One defect.',
  verification: 'check',
  estimatedChangedFiles: 1,
}

const verdict = { severity: 'GREEN' as const, coverage: 'complete' as const }

describe('built-in Routine contracts', () => {
  it('rejects malformed candidates before the ledger sees them', () => {
    expect(getRoutine('daily-checkin').parseResponse({
      report: 'Checked production.',
      verdict,
      candidates: [
        { ...candidate, estimatedChangedFiles: -1 },
      ],
    })._tag).toBe('Err')
    expect(getRoutine('daily-checkin').parseResponse(null)._tag).toBe('Err')
  })

  it('uses the claim when a Candidate title is unusable', () => {
    expect(getRoutine('daily-checkin').parseResponse({
      report: 'Checked production.',
      verdict,
      candidates: [
        { ...candidate, title: 42 },
      ],
    }))
      .toMatchObject({
        _tag: 'Ok',
        value: {
          candidates: [
            { title: candidate.claim },
          ],
        },
      })
  })

  it('keeps each candidate fingerprint as its issue identity', () => {
    expect(getRoutine('daily-checkin').issueFingerprint('src/one.ts')).toBe('src/one.ts')
  })
})

describe('candidate fingerprint canonicalisation', () => {
  const parse = (fingerprint: string): string => {
    const result = getRoutine('daily-checkin').parseResponse({
      report: 'Checked production.',
      verdict,
      candidates: [
        { ...candidate, fingerprint },
      ],
    })
    if (result._tag === 'Err')
      throw new Error(result.error)
    return result.value.candidates[0]!.fingerprint
  }

  // The six scripts.nuxt.com Candidates that opened four pull requests for one
  // Sentry event. Three distinct defects, six spellings.
  it.each([
    ['nuxt.config.ts:nuxtSentry.policy.ignoreErrors', 'nuxt.config.ts#nuxtSentry.policy.ignoreErrors'],
    ['nuxt.config.ts#nuxtSentry.policy.ignoreErrors', 'nuxt.config.ts#nuxtSentry.policy.ignoreErrors'],
    ['nuxt.config.ts#nuxtSentry.policy.dropStacklessErrors', 'nuxt.config.ts#nuxtSentry.policy.dropStacklessErrors'],
    ['nuxt.config.ts:nuxtSentry.policy.dropStacklessErrors', 'nuxt.config.ts#nuxtSentry.policy.dropStacklessErrors'],
  ])('reads %s as %s', (spelling, canonical) => {
    expect(parse(spelling)).toBe(canonical)
  })

  it('collapses the six real spellings to three identities', () => {
    const seen = new Set([
      'nuxt.config.ts:nuxtSentry.policy.ignoreErrors',
      'nuxt.config.ts#nuxtSentry.policy.ignoreErrors',
      'nuxt.config.ts#nuxtSentry.policy.ignoreErrors#receiving-end-does-not-exist',
      'nuxt.config.ts#nuxtSentry.policy.dropStacklessErrors',
      'nuxt.config.ts:nuxtSentry.policy.dropStacklessErrors',
      'nuxt.config.ts:nuxtSentry.policy.ignoreErrors',
    ].map(parse))
    expect(seen.size).toBe(3)
  })

  it.each([
    ['  src/one.ts#probe  ', 'src/one.ts#probe'],
    ['src/one.ts::probe', 'src/one.ts#probe'],
    ['src/one.ts#', 'src/one.ts'],
    ['src/one.ts  #  probe', 'src/one.ts#probe'],
  ])('trims and collapses %s to %s', (spelling, canonical) => {
    expect(parse(spelling)).toBe(canonical)
  })

  it('keeps two genuinely different symbols in one file apart', () => {
    expect(parse('src/one.ts#alpha')).not.toBe(parse('src/one.ts#beta'))
  })

  it('leaves case alone, so the ledger stays readable', () => {
    expect(parse('src/store.ts:openRoutineRun')).toBe('src/store.ts#openRoutineRun')
  })

  it('refuses a fingerprint that canonicalises to nothing', () => {
    expect(getRoutine('daily-checkin').parseResponse({
      report: 'Checked production.',
      candidates: [
        { ...candidate, fingerprint: ' ## ' },
      ],
    })._tag).toBe('Err')
  })
})
