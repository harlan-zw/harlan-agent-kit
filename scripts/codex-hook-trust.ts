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
interface Reply { id?: number, result?: { data?: { hooks: ListedHook[] }[] }, error?: { message: string } }

/** Asks Codex which Hooks in this home's ~/.codex/hooks.json it will run. */
export function readHookTrust(home: string, codex = 'codex', timeoutMs = 15_000): Promise<HookTrust> {
  const sourcePath = join(home, '.codex/hooks.json')
  const file = JSON.parse(readFileSync(sourcePath, 'utf8')) as HookFile
  const commands = Object.values(file.hooks).flat().flatMap(group => group.hooks.map(hook => hook.command))
  return new Promise((settle) => {
    const child = spawn(codex, ['app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const timer = setTimeout(finish, timeoutMs, { _tag: 'Err', reason: `codex app-server timed out after ${timeoutMs}ms` })
    function finish(trust: HookTrust): void {
      clearTimeout(timer)
      child.kill('SIGKILL')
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
      let reply: Reply
      try {
        reply = JSON.parse(line) as Reply
      }
      catch {
        // Codex can print notices between protocol messages. The timeout covers a missing reply.
        return
      }
      if (reply.error)
        return finish({ _tag: 'Err', reason: reply.error.message })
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
        const running = new Set((reply.result?.data ?? [])
          .flatMap(entry => entry.hooks)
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
