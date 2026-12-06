import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

interface HookGroup { matcher?: string, hooks: { command: string }[] }
interface HookFile { hooks: { PreToolUse?: HookGroup[] } }

function read(path: string): HookFile {
  return JSON.parse(readFileSync(new URL(`../harlan-agent-kit/${path}`, import.meta.url), 'utf8')) as HookFile
}

function matchesBash(matcher: string | undefined, provider: 'claude' | 'codex'): boolean {
  if (!matcher || matcher === '*')
    return true
  if (provider === 'claude' && /^[\w|, -]+$/.test(matcher))
    return matcher.split(/[|,]/).some(name => name.trim() === 'Bash')
  if (provider === 'codex' && /^[\w|]+$/.test(matcher))
    return matcher.split('|').includes('Bash')
  return new RegExp(matcher).test('Bash')
}

function bashGuards(file: HookFile, provider: 'claude' | 'codex'): string[] {
  return (file.hooks.PreToolUse ?? [])
    .filter(group => matchesBash(group.matcher, provider))
    .flatMap(group => group.hooks.map(hook => hook.command))
}

// Codex reads its own hook file, so a guard added to the Claude manifest alone never runs in Codex.
it('runs every Claude Code Bash guard in Codex, in the same order', () => {
  expect(bashGuards(read('hooks/codex.json'), 'codex'))
    .toEqual(bashGuards(read('.claude-plugin/plugin.json'), 'claude'))
})

it('detects a missing Codex Hook when Claude Code matches Bash or Edit', () => {
  const claude = {
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            { command: 'check-package-manager' },
          ],
        },
        {
          matcher: 'Bash|Edit',
          hooks: [
            { command: 'check-changes' },
          ],
        },
        {
          matcher: 'Edit',
          hooks: [
            { command: 'check-edits' },
          ],
        },
      ],
    },
  }
  const codex = {
    hooks: {
      PreToolUse: [
        {
          matcher: '^Bash$',
          hooks: [
            { command: 'check-package-manager' },
          ],
        },
      ],
    },
  }

  expect(bashGuards(claude, 'claude')).toEqual(['check-package-manager', 'check-changes'])
  expect(bashGuards(codex, 'codex')).toEqual(['check-package-manager'])
})
