// Reports the kit Hooks that Codex skips because nobody trusted them.
// Codex skips an untrusted Hook without a warning, so an installed guard can be off.
// This only reads. Trusting a Hook is Harlan's decision, made in Codex with /hooks.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export type HookTrust
  = | { _tag: 'Ok', inactive: string[] }
    | { _tag: 'NotInstalled' }
    | { _tag: 'Err', reason: string }

interface HookFile { hooks: Record<string, { hooks: { command: string }[] }[]> }
interface ListedHook { command?: string | null, sourcePath: string, enabled: boolean, trustStatus: string }
interface Reply { id?: number, result?: unknown, error?: { message?: string } }

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}

/** Reads the Hooks from a hooks/list result. Throws on any other shape. */
function listedHooks(result: unknown): ListedHook[] {
  const data = (result as { data?: { hooks?: ListedHook[] }[] } | null | undefined)?.data
  if (!Array.isArray(data) || !data.every(entry => Array.isArray(entry?.hooks)))
    throw new Error('codex app-server sent an unexpected hooks/list result')
  return data.flatMap(entry => entry.hooks!)
}

/** Asks Codex which Hooks in this home's ~/.codex/hooks.json it will run. */
export async function readHookTrust(home: string, codex = 'codex', timeoutMs = 15_000): Promise<HookTrust> {
  const sourcePath = join(home, '.codex/hooks.json')
  let commands: string[]
  try {
    const file = JSON.parse(readFileSync(sourcePath, 'utf8')) as HookFile
    commands = Object.values(file.hooks).flat().flatMap(group => group.hooks.map(hook => hook.command))
  }
  catch (error) {
    return { _tag: 'Err', reason: `cannot read ${sourcePath}: ${errorMessage(error)}` }
  }
  return new Promise((settle) => {
    const child = spawn(codex, ['app-server'], {
      // An npm install of Codex is a wrapper around the real binary. Its own group lets one signal stop both.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const timer = setTimeout(finish, timeoutMs, { _tag: 'Err', reason: `codex app-server timed out after ${timeoutMs}ms` })
    let settled = false
    function finish(trust: HookTrust): void {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      try {
        if (child.pid !== undefined && process.platform !== 'win32')
          process.kill(-child.pid, 'SIGKILL')
        else
          child.kill('SIGKILL')
      }
      catch (error) {
        // ESRCH means the group already exited, which is the goal.
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          process.stderr.write(`Could not stop codex app-server: ${errorMessage(error)}\n`)
      }
      child.stdin.destroy()
      child.stdout.destroy()
      child.unref()
      settle(trust)
    }
    child.on('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ENOENT'
      ? { _tag: 'NotInstalled' }
      : { _tag: 'Err', reason: error.message }))
    child.on('close', code => finish({ _tag: 'Err', reason: `codex app-server exited ${code} before it answered` }))
    // The exit or spawn error above carries the cause of a closed pipe.
    child.stdin.on('error', () => {})
    const send = (message: unknown): boolean => child.stdin.write(`${JSON.stringify(message)}\n`)
    createInterface({ input: child.stdout }).on('line', (line) => {
      let reply: Reply | null
      try {
        reply = JSON.parse(line) as Reply | null
      }
      catch {
        // Codex can print notices between protocol messages. The timeout covers a missing reply.
        return
      }
      if (settled || typeof reply !== 'object' || reply === null)
        return
      if (reply.error)
        return finish({ _tag: 'Err', reason: reply.error.message ?? 'codex app-server refused the request' })
      if (reply.id === 1) {
        send({ method: 'initialized' })
        send({
          id: 2,
          method: 'hooks/list',
          params: {
            cwds: [home],
          },
        })
      }
      if (reply.id === 2) {
        let hooks: ListedHook[]
        try {
          hooks = listedHooks(reply.result)
        }
        catch (error) {
          return finish({
            _tag: 'Err',
            reason: errorMessage(error),
          })
        }
        const running = new Set(hooks
          .filter(hook => hook.sourcePath === sourcePath && hook.enabled && hook.trustStatus === 'trusted')
          .map(hook => hook.command))
        finish({
          _tag: 'Ok',
          inactive: commands.filter(command => !running.has(command)).map(command => basename(command)),
        })
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'harlan-agent-kit', version: '1' },
      },
    })
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const trust = await readHookTrust(homedir())
  if (trust._tag === 'Err') {
    process.stderr.write(`FAIL  Codex did not report its Hook trust: ${trust.reason}\n`)
    process.exitCode = 1
  }
  if (trust._tag === 'Ok' && trust.inactive.length > 0) {
    process.stderr.write(`FAIL  Codex skips these Hooks until you trust them: ${trust.inactive.join(', ')}. Open Codex and run /hooks.\n`)
    process.exitCode = 1
  }
}
