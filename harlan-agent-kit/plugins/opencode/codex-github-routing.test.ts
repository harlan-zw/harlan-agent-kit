import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const manifest = JSON.parse(readFileSync(resolve(root, 'hooks/codex.json'), 'utf8')) as {
  hooks: { PreToolUse: { matcher: string, hooks: { command: string }[] }[] }
}

// Hook decisions append to the hit log. Test runs write here, never to the real one.
const stateDirectory = mkdtempSync(join(tmpdir(), 'codex-routing-state-'))
afterAll(() => rmSync(stateDirectory, { recursive: true, force: true }))

// Execute the registered Codex definitions with the documented Bash input.
function evaluate(command: string, key = 'command'): { decision: 'deny', reason: string } | { decision: 'rewrite', command: string } | undefined {
  for (const group of manifest.hooks.PreToolUse) {
    if (!new RegExp(group.matcher).test('Bash'))
      continue
    for (const hook of group.hooks) {
      const result = spawnSync('bash', [
        hook.command.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/, root),
      ], {
        input: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { [key]: command },
        }),
        encoding: 'utf8',
        env: { ...process.env, XDG_STATE_HOME: stateDirectory },
      })
      if (result.status !== 0)
        throw new Error(result.stderr)
      if (result.stdout.trim() === '')
        continue
      const output = JSON.parse(result.stdout)
      if (output.hookSpecificOutput?.permissionDecision === 'deny')
        return { decision: 'deny', reason: output.hookSpecificOutput.permissionDecisionReason }
      const updated = output.hookSpecificOutput?.updatedInput?.[key]
      if (output.hookSpecificOutput?.permissionDecision === 'allow' && typeof updated === 'string')
        return { decision: 'rewrite', command: updated }
    }
  }
  return undefined
}

function decision(command: string, key = 'command'): string | undefined {
  const result = evaluate(command, key)
  return result?.decision === 'deny'
    ? result.reason
    : undefined
}

describe('registered Codex GitHub routing', () => {
  it.each(['command', 'cmd'])('rewrites simple public reads through %s input', (key) => {
    expect(evaluate('gh api repos/owner/public/issues', key)).toEqual({
      decision: 'rewrite',
      command: 'agent-gh api repos/owner/public/issues',
    })
  })

  it('allows public reads through the isolated CLI', () => {
    expect(decision('agent-gh api repos/owner/public/issues')).toBeUndefined()
  })

  it('preserves a private exception on its matching invocation only', () => {
    const privateRead = 'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/private'
    expect(decision(privateRead)).toBeUndefined()
    expect(decision(`${privateRead}; gh api repos/owner/public/issues`)).toMatch(/agent-gh/)
  })

  it('retains the PR skill requirement for writes', () => {
    const validBody = '### ❓ Type of change\n\n- [x] 🐞 Bug fix\n\n### 📚 Description\n\nFixes x.\n\n> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).'
    expect(decision('gh pr create --fill')).toMatch(/PR skill/)
    expect(decision('HARLAN_AGENT_PR_SKILL=1 gh pr create --fill')).toMatch(/PR skill/)
    expect(decision(`HARLAN_AGENT_PR_SKILL=1 gh pr create --title "fix: x" --body "${validBody}"`)).toBeUndefined()
  })

  it.each([
    'run watch 123',
    'run watch 123 --interval 3',
    'run watch 123 --interval=59',
    'run watch 123 -i 0',
    'run watch 123 --interval 60 --interval 3',
    'run watch 123 --interval nope',
    'run watch 123 --interval',
    'pr checks 1 --watch',
    'pr checks 1 --watch --interval 10',
  ])('rejects rapid private CI watching: %s', (command) => {
    expect(decision(`HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh ${command} --repo owner/private`)).toMatch(/60/)
  })

  it.each([
    'run watch 123 --interval 60',
    'run watch 123 --interval=120',
    'run watch 123 -i 60',
    'run watch 123 -i60',
    'run watch 123 --interval 060',
    'pr checks 1 --watch --interval 60',
    'pr checks 1',
  ])('allows bounded private CI watching: %s', (command) => {
    expect(decision(`HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh ${command} --repo owner/private`)).toBeUndefined()
  })

  it('checks watches with global repository arguments', () => {
    expect(decision('HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh --repo owner/private run watch 123')).toMatch(/60/)
    expect(decision('HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh -R owner/private run watch 123 --interval 60')).toBeUndefined()
    expect(decision('gh --repo owner/public pr view 1')).toMatch(/agent-gh/)
  })
})
