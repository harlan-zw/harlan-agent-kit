import { realpathSync } from 'node:fs'
import process from 'node:process'
import { text } from 'node:stream/consumers'

const promptCounts = {
  continue: 0,
  mergeContinue: 0,
  whatsNext: 0,
  mergeAsReady: 0,
}
const phrases = new Map<string, keyof typeof promptCounts>([
  ['continue', 'continue'],
  ['merge continue', 'mergeContinue'],
  ['whats next', 'whatsNext'],
  ['merge as ready', 'mergeAsReady'],
])

function prompt(text: string) {
  const words = text.toLowerCase().replace(/['’]/g, '').replace(/[.,!?\s]+/gu, ' ').trim()
  return phrases.get(words)
}

export function measureCoordination(input: Iterable<unknown>) {
  const sessions = new Set<string>()
  const matching = new Set<string>()
  const prompts = { ...promptCounts }
  const merges: { time: number, session: string }[] = []
  let turns = 0
  let matchingTurns = 0
  for (const value of input) {
    turns++
    const { session, time, text } = (value ?? {}) as Record<string, unknown>
    if (typeof session !== 'string' || !session.trim() || typeof text !== 'string'
      || typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) {
      throw new TypeError(`Invalid turn ${turns}. Supply a session ID, Unix milliseconds and text.`)
    }
    sessions.add(session)
    const key = prompt(text)
    if (!key)
      continue
    matching.add(session)
    matchingTurns++
    prompts[key]++
    if (key === 'mergeContinue' || key === 'mergeAsReady')
      merges.push({ time, session })
  }

  let multiSessionGroups = 0
  let groupedMergeTurns = 0
  merges.sort((a, b) => a.time - b.time)
  for (let i = 0; i < merges.length;) {
    const first = merges[i]!
    const start = i
    i++
    let multiple = false
    while (i < merges.length && merges[i]!.time - first.time <= 180_000) {
      multiple ||= merges[i]!.session !== first.session
      i++
    }
    if (multiple) {
      multiSessionGroups++
      groupedMergeTurns += i - start
    }
  }
  return {
    turns,
    sessions: sessions.size,
    matchingTurns,
    matchingSessions: matching.size,
    prompts,
    multiSessionGroups,
    groupedMergeTurns,
  }
}

function* readTurns(input: string) {
  for (const [index, line] of input.split('\n').entries()) {
    if (!line.trim())
      continue
    try {
      yield JSON.parse(line)
    }
    catch (error) {
      if (!(error instanceof SyntaxError))
        throw error
      throw new SyntaxError(`Invalid JSON on line ${index + 1}.`)
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename)
  console.log(JSON.stringify(measureCoordination(readTurns(await text(process.stdin)))))
