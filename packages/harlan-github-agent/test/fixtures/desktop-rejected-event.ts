import type { DesktopTurn } from '../../src/desktop-broker.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { executeDesktopTurn } from '../../src/desktop-execute.ts'

const input = process.argv.at(-1)!
const turn = JSON.parse(await readFile(input, 'utf8')) as DesktopTurn
const controller = new AbortController()
process.once('SIGTERM', () => controller.abort())
await executeDesktopTurn({
  turn,
  directory: dirname(input),
  repositories: join(dirname(input), 'repositories'),
  signal: controller.signal,
  emit: event => process.stdout.write(`${JSON.stringify(event)}\n`),
  capture: result => writeFile(join(dirname(input), 'result.json'), JSON.stringify(result)),
  provider: {
    name: 'codex',
    async* runTurn(request) {
      await writeFile(join(request.workspace, 'recovered.txt'), 'recover this edit\n')
      yield { _tag: 'Message', text: 'edited' }
      await delay(60_000, undefined, { signal: request.signal })
    },
  },
}).catch((error: unknown) => {
  // The fixture expects cancellation after its event is rejected.
  if (!controller.signal.aborted)
    throw error
  process.exitCode = 1
})
