// Drives the opencode plugin against the real hook scripts in ../../hooks.
//
// The plugin exports only its default, because opencode loads every exported
// function in a plugin file as a plugin. So every test goes through that.

import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import harlanHooks from './harlan-hooks.ts'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const hooksDirectory = join(pluginRoot, 'hooks')
const manifest = join(pluginRoot, '.claude-plugin', 'plugin.json')

/** Every PreToolUse Bash hook the manifest registers, in order. */
function manifestCommandHooks(): string[] {
  const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as {
    hooks: { PreToolUse: { matcher: string, hooks: { command: string }[] }[] }
  }
  return parsed.hooks.PreToolUse
    .filter(group => group.matcher.split('|').includes('Bash'))
    .flatMap(group => group.hooks.map(hook => hook.command.split('/').pop() ?? ''))
}

/** A hooks directory that holds the manifest but no hook scripts. */
function manifestWithoutScripts(): string {
  const root = mkdtempSync(join(tmpdir(), 'harlan-hooks-manifest-'))
  mkdirSync(join(root, '.claude-plugin'), { recursive: true })
  copyFileSync(manifest, join(root, '.claude-plugin', 'plugin.json'))
  return join(root, 'hooks')
}

/** A directory with no git repository, so merged-branch-guard.sh exits early. */
const workingDirectory = mkdtempSync(join(tmpdir(), 'harlan-hooks-'))

/** Hook decisions append to the hit log. Test runs write here, never to the real one. */
const stateDirectory = mkdtempSync(join(tmpdir(), 'harlan-hooks-state-'))
process.env.XDG_STATE_HOME = stateDirectory
const hitLog = join(stateDirectory, 'harlan-agent-kit', 'hook-hits.jsonl')

afterAll(() => {
  rmSync(workingDirectory, { recursive: true, force: true })
  rmSync(stateDirectory, { recursive: true, force: true })
})

interface Hooks {
  'tool.execute.before': (input: { tool: string, sessionID?: string }, output: { args: any }) => Promise<void>
  'tool.execute.after': (input: { tool: string, sessionID?: string, args: any }, output?: { title?: string, output?: string, metadata?: any }) => Promise<void>
}

/** Loads the plugin the way opencode does, over a chosen hooks directory. */
async function loadPlugin(directory: string, hooks = hooksDirectory): Promise<Hooks> {
  process.env.HARLAN_AGENT_HOOKS_DIR = hooks
  const callbacks: Record<string, (event: any) => Promise<void>> = {}
  await (harlanHooks as any).setup({
    location: { directory },
    tool: {
      hook: async (name: string, callback: (event: any) => Promise<void>) => {
        callbacks[name] = callback
      },
    },
  })
  return {
    'tool.execute.before': async (input, output) => callbacks['execute.before']!({
      ...input,
      tool: input.tool === 'bash'
        ? 'shell'
        : input.tool,
      input: output.args,
    }),
    'tool.execute.after': async (input, output) => {
      const result = {
        content: [
          { type: 'text', text: output?.output ?? '' },
        ],
      }
      const event = {
        ...input,
        tool: input.tool === 'bash'
          ? 'shell'
          : input.tool,
        input: input.args,
        status: 'completed',
        result,
      }
      await callbacks['execute.after']!(event)
      if (output)
        output.output = event.result.content.map(part => part.text).join('\n')
    },
  }
}

/** Runs the shell hook and returns the command opencode would then run. */
async function runShellHook(command: string): Promise<string> {
  const plugin = await loadPlugin(workingDirectory)
  const args = { command }
  await plugin['tool.execute.before']({ tool: 'bash' }, { args })
  return args.command
}

/** Builds a project whose local eslint records the arguments it received. */
function projectWithRecordingEslint(): { directory: string, log: string } {
  const directory = mkdtempSync(join(tmpdir(), 'harlan-hooks-project-'))
  const log = join(directory, 'eslint.log')
  mkdirSync(join(directory, 'node_modules', '.bin'), { recursive: true })
  const binary = join(directory, 'node_modules', '.bin', 'eslint')
  writeFileSync(binary, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> '${log}'\n`)
  chmodSync(binary, 0o755)
  return { directory, log }
}

describe('tool.execute.before', () => {
  it.each([
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh run watch 123 --repo owner/private',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh -R owner/private run watch 123 -i 3',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr checks 1 --watch --repo owner/private',
  ])('blocks rapid private CI watches: %s', async (command) => {
    await expect(runShellHook(command)).rejects.toThrow(/60/)
  })

  it.each([
    ['gh api repos/owner/public/issues', 'agent-gh api repos/owner/public/issues'],
    ['gh api "repos/owner/public/issues"', 'agent-gh api "repos/owner/public/issues"'],
    ['gh pr view 1 --repo owner/public', 'agent-gh pr view 1 --repo owner/public'],
    ['gh pr list --repo owner/public --json number --jq \'.[] | .number\'', 'agent-gh pr list --repo owner/public --json number --jq \'.[] | .number\''],
    ['gh run watch 123 --repo owner/public --interval 60', 'agent-gh run watch 123 --repo owner/public --interval 60'],
  ])('rewrites simple public GitHub reads to agent-gh: %s', async (command, expected) => {
    await expect(runShellHook(command)).resolves.toBe(expected)
  })

  it.each([
    '"/usr/bin/gh" api repos/owner/public/issues',
    'bash -c \'gh api repos/owner/public/issues\'',
    'for number in 1 2; do gh pr view "$number" --repo owner/public; done',
    '/usr/bin/gh api repos/owner/public/issues',
    'env FOO=1 timeout 30 gh run list --repo owner/public',
    'env -u GH_TOKEN /usr/bin/gh api repos/owner/public/issues',
    'gh pr view 1 --repo owner/private HARLAN_AGENT_GITHUB_PRIVATE=owner/private',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/private; gh api repos/owner/public/issues',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/public',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/private --repo owner/public',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh api repos/owner/public -f api repos/owner/private/issues',
    'gh api graphql -f query=query',
    'g\\\nh api repos/owner/public/issues',
    'gh pr view 1 --repo owner/public | head -5',
    'gh pr view 1 --repo owner/public > /tmp/pr.txt',
  ])('routes complex GitHub reads through the public CLI: %s', async (command) => {
    await expect(runShellHook(command)).rejects.toThrow(/agent-gh/)
  })

  it.each([
    'agent-gh api repos/owner/public/issues',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo owner/private',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh api repos/owner/private/actions/runs',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh api /repos/owner/private/actions/runs',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo=owner/private',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr view 1 --repo "owner/private"',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh -R owner/private run watch 123 --interval 60',
    'HARLAN_AGENT_GITHUB_PRIVATE=owner/private gh pr checks 1 --watch --repo owner/private --interval 60',
    'gh api user --jq .login',
    'gh auth status',
    'gh api repos/owner/public/issues/1 -X PATCH --input body.json',
    'printf "gh api repos/owner/public/issues"',
    'printf "example; gh api repos/owner/public/issues"',
    'cat <<\'EOF\'\ngh api repos/owner/public/issues\nEOF',
  ])('preserves deliberate GitHub access and command examples: %s', async (command) => {
    await expect(runShellHook(command)).resolves.toBe(command)
  })

  it('rewrites npm to pnpm', async () => {
    await expect(runShellHook('npm install --frozen-lockfile')).resolves.toBe('pnpm install --frozen-lockfile')
  })

  it('rewrites npx to pnpm dlx', async () => {
    await expect(runShellHook('npx tsx script.ts')).resolves.toBe('pnpm dlx tsx script.ts')
  })

  it('denies a raw git worktree add', async () => {
    await expect(runShellHook('git worktree add ../copy feature'))
      .rejects
      .toThrow(/Use wt, not git worktree/)
  })

  it('denies a bare gh pr create', async () => {
    await expect(runShellHook('gh pr create --fill')).rejects.toThrow(/PR skill/)
  })

  it('allows gh pr create from the PR skill with a valid body', async () => {
    const command = 'HARLAN_AGENT_PR_SKILL=1 gh pr create --title "fix: x" --body "> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source)."'
    await expect(runShellHook(command))
      .resolves
      .toBe(command)
  })

  it('leaves a tool that is not the shell alone', async () => {
    const plugin = await loadPlugin(workingDirectory)
    const args = { command: 'npm install' }
    await plugin['tool.execute.before']({ tool: 'read' }, { args })
    expect(args.command).toBe('npm install')
  })

  it('denies a himalaya call that changes mail', async () => {
    await expect(runShellHook('himalaya message delete 12')).rejects.toThrow(/read only/)
  })

  // opencode inherits the variables of the shell that started it, so it names itself.
  it('logs a deny under the opencode surface, even inside a Claude Code hook environment', async () => {
    rmSync(hitLog, { force: true })
    vi.stubEnv('CLAUDECODE', '1')
    vi.stubEnv('CLAUDE_PROJECT_DIR', workingDirectory)
    await expect(runShellHook('git worktree add ../copy feature')).rejects.toThrow(/Use wt/)
    vi.unstubAllEnvs()
    const lines = readFileSync(hitLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(lines).toEqual([
      expect.objectContaining({ hook: 'wt-only.sh', decision: 'deny', surface: 'opencode' }),
    ])
  })

  it('logs a rewrite once and logs nothing for an allowed command', async () => {
    rmSync(hitLog, { force: true })
    await expect(runShellHook('ls')).resolves.toBe('ls')
    expect(() => readFileSync(hitLog, 'utf8')).toThrow()
    await expect(runShellHook('npm install')).resolves.toBe('pnpm install')
    const lines = readFileSync(hitLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(lines).toEqual([
      expect.objectContaining({ hook: 'pnpm-only.sh', decision: 'rewrite', surface: 'opencode' }),
    ])
  })

  it('runs every PreToolUse Bash hook the manifest registers', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const plugin = await loadPlugin(workingDirectory, manifestWithoutScripts())
    const args = { command: 'npm install' }
    await plugin['tool.execute.before']({ tool: 'bash' }, { args })
    // Every script is absent, so each one reports and none of them denies.
    expect(args.command).toBe('npm install')
    expect(stderr.mock.calls).toHaveLength(manifestCommandHooks().length)
    stderr.mockRestore()
  })

  // Claude Code reads a hook timeout in seconds. Read as milliseconds, this hook would time out and allow the call.
  it('reads a manifest timeout in seconds, as Claude Code does', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harlan-hooks-timeout-'))
    mkdirSync(join(root, 'hooks'))
    mkdirSync(join(root, '.claude-plugin'))
    const hook = join(root, 'hooks', 'slow-deny.sh')
    writeFileSync(hook, `#!/usr/bin/env bash\nsleep 1\nprintf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"slow guard"}}'\n`)
    chmodSync(hook, 0o755)

    writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              // eslint-disable-next-line no-template-curly-in-string -- the manifest stores this placeholder literally
              { type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/hooks/slow-deny.sh', timeout: 5 },
            ],
          },
        ],
      },
    }))
    const plugin = await loadPlugin(workingDirectory, join(root, 'hooks'))
    await expect(plugin['tool.execute.before']({ tool: 'bash' }, {
      args: { command: 'ls' },
    })).rejects.toThrow(/slow guard/)
    rmSync(root, { recursive: true, force: true })
  })

  it('allows the command and reports when the manifest is missing', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const plugin = await loadPlugin(workingDirectory, join(workingDirectory, 'absent'))
    const args = { command: 'npm install' }
    await plugin['tool.execute.before']({ tool: 'bash' }, { args })
    expect(args.command).toBe('npm install')
    expect(stderr.mock.calls).toHaveLength(1)
    expect(String(stderr.mock.calls[0][0])).toContain('no hook manifest at')
    stderr.mockRestore()
  })
})

describe('tool.execute.after', () => {
  it('lints the written file in a single pass', async () => {
    const project = projectWithRecordingEslint()
    const plugin = await loadPlugin(project.directory)
    await plugin['tool.execute.after']({
      tool: 'write',
      args: { filePath: 'src/index.ts' },
    })
    const lines = readFileSync(project.log, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/src\/index\.ts --fix/)
    rmSync(project.directory, { recursive: true, force: true })
  })

  it('ignores a tool that wrote no file', async () => {
    const project = projectWithRecordingEslint()
    const plugin = await loadPlugin(project.directory)
    await plugin['tool.execute.after']({
      tool: 'bash',
      args: { command: 'ls' },
    })
    expect(() => readFileSync(project.log, 'utf8')).toThrow()
    rmSync(project.directory, { recursive: true, force: true })
  })

  it('appends a command-not-found suggestion to the shell output', async () => {
    const command = `harlan-missing-${randomUUID()}`
    const plugin = await loadPlugin(workingDirectory)
    const output = { title: 'bash', output: `bash: ${command}: command not found`, metadata: {} }
    await plugin['tool.execute.after']({
      tool: 'bash',
      sessionID: randomUUID(),
      args: { command },
    }, output)
    expect(output.output).toContain(`\`${command}\` is not installed`)
  })

  it('leaves shell output without a known failure alone', async () => {
    const plugin = await loadPlugin(workingDirectory)
    const output = { title: 'bash', output: 'src', metadata: {} }
    await plugin['tool.execute.after']({
      tool: 'bash',
      sessionID: randomUUID(),
      args: { command: 'ls' },
    }, output)
    expect(output.output).toBe('src')
  })
})
