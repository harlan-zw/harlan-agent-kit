import type { DesktopTurn } from '../../src/desktop-broker.ts'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { executeDesktopTurn } from '../../src/desktop-execute.ts'
import { desktopCommand } from '../../src/desktop-worktree.ts'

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
      if (process.argv.includes('--export')) {
        const git = await desktopCommand('sh', ['-c', 'command -v git'], request.workspace)
        const bin = join(dirname(input), 'bin')
        const marker = process.argv.at(-2)!
        await mkdir(bin)
        // Hold the first export command until cancellation. Recovery uses real Git.
        await writeFile(join(bin, 'git'), `#!/bin/sh\nif [ ! -e '${marker}' ]; then\n  touch '${marker}'\n  exec sleep 60\nfi\nexec '${git}' "$@"\n`)
        await chmod(join(bin, 'git'), 0o700)
        process.env.PATH = `${bin}:${process.env.PATH}`
        yield { _tag: 'Message', text: 'edited' }
        return
      }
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
