import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readHookTrust } from './codex-hook-trust.ts'

let home: string
let codex: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'codex-hook-trust-'))
  codex = join(home, 'codex')
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex/hooks.json'), JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: '^Bash$',
          hooks: [
            { command: '/kit/a.sh' },
            { command: '/kit/b.sh' },
          ],
        },
      ],
    },
  }))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** Installs a codex that answers hooks/list with this message. */
function fakeCodex(message: unknown): void {
  writeFileSync(codex, `#!/usr/bin/env node
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id } = JSON.parse(line)
  if (id === 1) console.log(JSON.stringify({ id, result: {} }))
  if (id === 2) console.log(JSON.stringify({ id, ...${JSON.stringify(message)} }))
})
`)
  chmodSync(codex, 0o755)
}

function listed(...hooks: { command: string, trustStatus: string, sourcePath?: string, enabled?: boolean }[]): unknown {
  return {
    result: {
      data: [
        {
          hooks: hooks.map(hook => ({
            sourcePath: join(home, '.codex/hooks.json'),
            enabled: true,
            ...hook,
          })),
        },
      ],
    },
  }
}

it('reports no inactive Hooks when Codex trusts every one', async () => {
  fakeCodex(listed({ command: '/kit/a.sh', trustStatus: 'trusted' }, { command: '/kit/b.sh', trustStatus: 'trusted' }))
  expect(await readHookTrust(home, codex)).toEqual({ _tag: 'Ok', inactive: [] })
})

it.each(['modified', 'untrusted'])('reports a Hook that Codex marks %s', async (trustStatus) => {
  fakeCodex(listed({ command: '/kit/a.sh', trustStatus: 'trusted' }, { command: '/kit/b.sh', trustStatus }))
  expect(await readHookTrust(home, codex)).toEqual({
    _tag: 'Ok',
    inactive: ['b.sh'],
  })
})

it('reports a Hook that Codex does not list, or lists only from another file', async () => {
  fakeCodex(listed({ command: '/kit/a.sh', trustStatus: 'trusted' }, { command: '/kit/b.sh', trustStatus: 'trusted', sourcePath: '/elsewhere/hooks.json' }))
  expect(await readHookTrust(home, codex)).toEqual({
    _tag: 'Ok',
    inactive: ['b.sh'],
  })
})

it('reports a trusted Hook that is turned off', async () => {
  fakeCodex(listed({ command: '/kit/a.sh', trustStatus: 'trusted' }, { command: '/kit/b.sh', trustStatus: 'trusted', enabled: false }))
  expect(await readHookTrust(home, codex)).toEqual({
    _tag: 'Ok',
    inactive: ['b.sh'],
  })
})

it('returns Err when Codex refuses the request', async () => {
  fakeCodex({
    error: { message: 'unknown method' },
  })
  expect(await readHookTrust(home, codex)).toEqual({ _tag: 'Err', reason: 'unknown method' })
})

it('returns Err when Codex never answers', async () => {
  writeFileSync(codex, '#!/bin/sh\nexec sleep 30\n')
  chmodSync(codex, 0o755)
  expect(await readHookTrust(home, codex, 200)).toMatchObject({
    _tag: 'Err',
    reason: expect.stringContaining('timed out'),
  })
})

it('returns NotInstalled without a codex command', async () => {
  expect(await readHookTrust(home, join(home, 'missing'))).toEqual({ _tag: 'NotInstalled' })
})

it('exits when a codex wrapper leaves a child holding the output', () => {
  // An npm install of Codex is a wrapper that runs the real binary as a child.
  writeFileSync(codex, '#!/bin/sh\nsleep 20 &\nwait\n')
  chmodSync(codex, 0o755)
  const script = `import { readHookTrust } from ${JSON.stringify(new URL('./codex-hook-trust.ts', import.meta.url).href)}
console.log((await readHookTrust(${JSON.stringify(home)}, ${JSON.stringify(codex)}, 200))._tag)`
  const run = spawnSync(process.execPath, [
    '--experimental-strip-types',
    '--input-type=module',
    '-e',
    script,
  ], { encoding: 'utf8', timeout: 4_000 })
  expect({
    status: run.status,
    output: run.stdout.trim(),
  }).toEqual({ status: 0, output: 'Err' })
})

it('returns Err for a missing or invalid Hook file', async () => {
  fakeCodex(listed())
  writeFileSync(join(home, '.codex/hooks.json'), '{')
  expect(await readHookTrust(home, codex)).toMatchObject({ _tag: 'Err' })
  rmSync(join(home, '.codex/hooks.json'))
  expect(await readHookTrust(home, codex)).toMatchObject({ _tag: 'Err' })
})

it.each([
  { result: null },
  {
    result: { data: {} },
  },
  {
    result: {
      data: [{}],
    },
  },
])('returns Err for the unexpected reply %j', async (message) => {
  fakeCodex(message)
  expect(await readHookTrust(home, codex)).toMatchObject({
    _tag: 'Err',
    reason: expect.stringContaining('unexpected'),
  })
})
