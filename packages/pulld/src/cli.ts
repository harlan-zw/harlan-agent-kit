import type { JsonValue, Result } from 'pulld'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { err, requestControl, startControlServer } from 'pulld'
import { kitExitCode, kitOperation, parseKitCommand } from './commands.ts'
import { createKitHost } from './host.ts'

const help = `Pulld workflows for Harlan Agent Kit

pnpm pulld serve
pnpm pulld doctor
pnpm pulld plan --pr NUMBER
pnpm pulld run --pr NUMBER [--workflow adversarial-review]
pnpm pulld poll [--backfill existing]
pnpm pulld status
pnpm pulld inspect RUN_ID
pnpm pulld logs [RUN_ID]
pnpm pulld pause|resume|drain
pnpm pulld cancel RUN_ID
pnpm pulld backup FILE

The default workflow writes change summaries.
Use @pulld review on GitHub for an explicit adversarial review.
The existing Service keeps automatic Review, Repair, and releases.

--config PATH selects the existing Service configuration.
PULLD_KIT_STATE_DIR selects separate Pulld state.
PULLD_KIT_MODEL selects the Claude model. Default: claude-opus-5-5.
`

function print(result: Result<JsonValue>): void {
  process.stdout.write(`${JSON.stringify(result)}\n`)
  process.exitCode = kitExitCode(result)
}

async function main(argv: string[]): Promise<void> {
  const parsed = parseKitCommand(argv)
  if (parsed._tag === 'Err') {
    print(parsed)
    return
  }
  if (parsed.value._tag === 'Help') {
    process.stdout.write(help)
    return
  }
  const stateDir = resolve(process.env.PULLD_KIT_STATE_DIR ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local/state'), 'pulld-kit'))
  const socketPath = join(stateDir, 'control.sock')
  const operation = parsed.value._tag === 'Serve'
    ? null
    : kitOperation(parsed.value)
  if (operation?._tag === 'Err') {
    print(operation)
    return
  }
  if (operation?._tag === 'Ok') {
    const response = await requestControl({ path: socketPath, ...operation.value, timeoutMs: 900000 })
    if (response !== null) {
      print(response)
      return
    }
  }
  const host = await createKitHost({
    configurationPath: parsed.value.configPath ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'harlan-github-agent/config.yml'),
    stateDir,
    model: process.env.PULLD_KIT_MODEL ?? 'claude-opus-5-5',
    env: process.env,
  })
  if (host._tag === 'Err') {
    print(host)
    return
  }
  const service = host.value
  try {
    if (operation?._tag === 'Ok') {
      print(await service.command(operation.value.command, operation.value.args))
      return
    }
    const control = await startControlServer({ path: socketPath, handle: service.command })
    const abort = new AbortController()
    const stop = () => abort.abort()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      await service.start()
      process.stdout.write(`${JSON.stringify({
        _tag: 'Ok',
        value: { serving: true, repository: 'harlan-zw/harlan-agent-kit', stateDir },
      })}\n`)
      await new Promise<void>((complete) => {
        if (abort.signal.aborted)
          complete()
        else
          abort.signal.addEventListener('abort', () => complete(), { once: true })
      })
    }
    finally {
      process.removeListener('SIGINT', stop)
      process.removeListener('SIGTERM', stop)
      await control.close()
    }
  }
  finally {
    await service.close()
  }
}

main(process.argv.slice(2)).catch(() => {
  print(err({ _tag: 'Transient', message: 'Pulld could not complete this operation. Check controller ownership, file permissions, and network access.' }))
})
