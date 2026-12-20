import type { ProviderState } from './agent-plugins.ts'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { planPluginSync, pluginStateProblems, runPluginCommand } from './agent-plugins.ts'

const checkout = '/home/harlan/pkg/harlan-agent-kit'
const absent: ProviderState = { _tag: 'Absent' }
const current = (plugin: 'Missing' | 'Enabled' | 'Disabled'): ProviderState => ({ _tag: 'Present', marketplaceRoot: checkout, plugin })

it('respects a disabled Codex plugin when another marketplace is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-sync-'))
  try {
    await writeFile(join(dir, 'codex'), `#!/bin/sh
case "$*" in
  "--version") echo codex ;;
  "plugin marketplace list --json") echo '{"marketplaces":[{"name":"harlan-agent-kit","root":"${dir}"}]}' ;;
  "plugin list --json --marketplace harlan-agent-kit") echo '{"installed":[{"pluginId":"harlan-agent-kit@harlan-agent-kit","enabled":false}]}' ;;
  "plugin list --json") echo 'unrelated marketplace unavailable' >&2; exit 1 ;;
  *) echo "Unexpected mutation: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 })
    await expect(promisify(execFile)(process.execPath, [
      join(import.meta.dirname, 'agent-plugins.ts'),
      '--checkout',
      dir,
    ], {
      env: { ...process.env, PATH: dir },
    })).resolves.toMatchObject({
      stdout: expect.stringContaining('Synced'),
    })
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reports missing or stale installed Skills and ignores untracked files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-drift-'))
  const repo = join(dir, 'repo')
  const source = join(repo, 'harlan-agent-kit')
  const cache = join(dir, 'cache')
  const skill = 'skills/pr/SKILL.md'
  const exec = promisify(execFile)
  const env = { HOME: dir, CODEX_HOME: cache, PATH: dir }
  const runCheck = () => exec(process.execPath, [
    join(import.meta.dirname, 'agent-plugins.ts'),
    '--checkout',
    repo,
    '--check',
  ], { env })
  try {
    const { stdout } = await exec('sh', ['-c', 'command -v git'])
    await symlink(stdout.trim(), join(dir, 'git'))
    await mkdir(join(source, '.codex-plugin'), { recursive: true })
    await writeFile(join(source, '.codex-plugin/plugin.json'), '{"version":"1"}')
    await mkdir(join(source, 'skills/pr'), { recursive: true })
    await writeFile(join(source, skill), 'current')
    await exec('git', ['init', '-q', repo], { env })
    await exec('git', ['-C', repo, 'add', 'harlan-agent-kit'], { env })
    const cached = join(cache, 'plugins/cache/harlan-agent-kit/harlan-agent-kit/1')
    await cp(source, cached, { recursive: true })
    await writeFile(join(dir, 'codex'), `#!/bin/sh
case "$*" in
  "--version") echo codex ;;
  "plugin marketplace list --json") echo '{"marketplaces":[{"name":"harlan-agent-kit","root":"${repo}"}]}' ;;
  "plugin list --json --marketplace harlan-agent-kit") echo '{"installed":[{"pluginId":"harlan-agent-kit@harlan-agent-kit","enabled":true}]}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
    await writeFile(join(source, 'untracked'), 'ignored')
    await expect(runCheck()).resolves.toMatchObject({ stdout: '' })
    const drift = {
      code: 1,
      stdout: expect.stringContaining(skill),
    }
    await rm(join(cached, skill))
    await expect(runCheck()).rejects.toMatchObject(drift)
    await writeFile(join(cached, skill), 'old guidance')
    await expect(runCheck()).rejects.toMatchObject(drift)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('runPluginCommand', () => {
  it('stops a command that hangs with a child holding its output open', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'plugin-timeout-'))
    const marker = join(dir, 'child-survived')
    const childScript = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 800)`
    const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`
    try {
      await expect(runPluginCommand(process.execPath, ['-e', script], 300))
        .rejects
        .toThrow('timed out after 300ms')
      await new Promise(resolve => setTimeout(resolve, 1000))
      await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns output and preserves command failures', async () => {
    await expect(runPluginCommand(process.execPath, ['-e', 'process.stdout.write("ok")'], 2000)).resolves.toBe('ok')
    await expect(runPluginCommand(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(3)'], 2000))
      .rejects
      .toMatchObject({ code: 3, stderr: 'bad' })
    await expect(runPluginCommand('/nonexistent/agent-provider', [], 2000))
      .rejects
      .toMatchObject({ code: 'ENOENT' })
  })
})

describe('planPluginSync', () => {
  it('does nothing for a provider that is not installed', () => {
    expect(planPluginSync(checkout, { claude: absent, codex: absent })).toEqual([])
  })

  it('adds the marketplace and installs the Claude plugin on a fresh host', () => {
    expect(planPluginSync(checkout, {
      claude: { _tag: 'Present', marketplaceRoot: undefined, plugin: 'Missing' },
      codex: absent,
    })).toEqual([
      {
        provider: 'claude',
        args: [
          'plugin',
          'marketplace',
          'add',
          checkout,
        ],
      },
      {
        provider: 'claude',
        args: [
          'plugin',
          'install',
          'harlan-agent-kit@harlan-agent-kit',
          '--scope',
          'user',
        ],
      },
    ])
  })

  it('leaves a current Claude install alone, because Claude reads the checkout in place', () => {
    expect(planPluginSync(checkout, {
      claude: current('Enabled'),
      codex: absent,
    })).toEqual([])
  })

  it('refreshes the Codex copy on every sync', () => {
    expect(planPluginSync(checkout, {
      claude: absent,
      codex: current('Enabled'),
    })).toEqual([
      {
        provider: 'codex',
        args: ['plugin', 'add', 'harlan-agent-kit@harlan-agent-kit'],
      },
    ])
  })

  it('moves a marketplace that points at another folder, such as a removed worktree', () => {
    const moved: ProviderState = { _tag: 'Present', marketplaceRoot: '/home/harlan/pkg/harlan-agent-kit.feat-x', plugin: 'Enabled' }
    expect(planPluginSync(checkout, { claude: moved, codex: moved })).toEqual([
      {
        provider: 'claude',
        args: [
          'plugin',
          'marketplace',
          'remove',
          'harlan-agent-kit',
        ],
      },
      {
        provider: 'claude',
        args: [
          'plugin',
          'marketplace',
          'add',
          checkout,
        ],
      },
      {
        provider: 'claude',
        args: [
          'plugin',
          'install',
          'harlan-agent-kit@harlan-agent-kit',
          '--scope',
          'user',
        ],
      },
      {
        provider: 'codex',
        args: [
          'plugin',
          'marketplace',
          'remove',
          'harlan-agent-kit',
        ],
      },
      {
        provider: 'codex',
        args: [
          'plugin',
          'marketplace',
          'add',
          checkout,
        ],
      },
      {
        provider: 'codex',
        args: ['plugin', 'add', 'harlan-agent-kit@harlan-agent-kit'],
      },
    ])
  })

  it('keeps a plugin the user disabled', () => {
    expect(planPluginSync(checkout, {
      claude: current('Disabled'),
      codex: current('Disabled'),
    })).toEqual([])
  })
})

describe('pluginStateProblems', () => {
  // A settings rewrite once dropped the kit's enable flag, and the check stayed green.
  it('reports a disabled plugin, because a settings rewrite can disable it without anyone choosing to', () => {
    expect(pluginStateProblems(checkout, {
      claude: current('Disabled'),
      codex: absent,
    })).toEqual([
      'The claude kit plugin is disabled. If that was not deliberate, run: claude plugin enable harlan-agent-kit@harlan-agent-kit',
    ])
  })

  it('reports nothing for a current, enabled install', () => {
    expect(pluginStateProblems(checkout, {
      claude: current('Enabled'),
      codex: current('Enabled'),
    })).toEqual([])
  })
})
