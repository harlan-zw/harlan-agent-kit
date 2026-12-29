import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { measureCoordination } from './coordination.ts'

function turn(session: string, text: string, seconds = 0) {
  return { session, text, time: seconds * 1000 }
}

it('counts only whole prompts and returns no session IDs or user content', () => {
  const result = measureCoordination([
    turn('private', '  CONTINUE!'),
    turn('private', 'Merge, continue.'),
    turn('private', 'What’s next?'),
    turn('other', 'Merge as ready'),
    turn('third', 'Continue the release'),
    turn('third', 'Do not merge as ready'),
  ])
  expect(result).toEqual({
    turns: 6,
    sessions: 3,
    matchingTurns: 4,
    matchingSessions: 2,
    prompts: {
      continue: 1,
      mergeContinue: 1,
      whatsNext: 1,
      mergeAsReady: 1,
    },
    multiSessionGroups: 1,
    groupedMergeTurns: 2,
  })
})

it('groups merge prompts by the first timestamp, regardless of input order', () => {
  const result = measureCoordination([
    turn('a/42', 'merge continue', 181),
    turn('b/42', 'merge as ready', 180),
    turn('a/42', 'merge continue', 0),
    turn('a/42', 'merge as ready', 200),
  ])
  expect(result).toMatchObject({ multiSessionGroups: 1, groupedMergeTurns: 2 })
})

it('reports no groups for empty input', () => {
  expect(measureCoordination([])).toMatchObject({ turns: 0, matchingTurns: 0, multiSessionGroups: 0 })
})

it.each([
  null,
  turn(' ', 'continue'),
  turn('a', 'continue', Number.NaN),
  { session: 'a', time: 1 },
])('rejects malformed turns', (value) => {
  expect(() => measureCoordination([value])).toThrow(/turn 1/i)
})

it('keeps separate actions out of the exact phrase count', () => {
  expect(measureCoordination([
    turn('a', 'merge - continue'),
  ])).toMatchObject({ matchingTurns: 0 })
})

it('fails on malformed input without printing private text or a partial report', () => {
  const result = spawnSync(process.execPath, [
    '--experimental-strip-types',
    fileURLToPath(new URL('./coordination.ts', import.meta.url)),
  ], {
    input: `${JSON.stringify(turn('private', 'continue'))}\n{private`,
    encoding: 'utf8',
  })
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('line 2')
  expect(result.stderr).not.toContain('private')
})
