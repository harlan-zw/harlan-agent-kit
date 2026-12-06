import type { AgentTurnRequest } from './agent-provider.ts'
import type { BrowserSetupRuntime } from './worker-browser-runtime.ts'
import type { HomeLayer, HomeOverlaySupport } from './worker-home-layer.ts'
import type { WorkerPackage } from './worker-package.ts'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createAgentEgress } from './agent-egress.ts'
import { AGENT_SKILL_CATALOG_PATH, loadAgentSkillCatalog } from './agent-skill-catalog.ts'
import { checkinEnvironment } from './checkin-environment.ts'
import { opencodeTaskKey, prepareOpencodeTaskDirectory } from './opencode-storage.ts'
import { VITALS_COMPARISON_GUEST_SCRIPT, VITALS_EVIDENCE_GUEST_DIRECTORY, vitalsComparisonScript } from './vitals-comparison-runtime.ts'
import { resolveBrowserSetupRuntime } from './worker-browser-runtime.ts'
import { resolveCodexKit } from './worker-codex-kit.ts'
import { homeOverlaySupport, prepareHomeLayer } from './worker-home-layer.ts'
import { isPnpmPackagePath, resolvePnpmPackage, resolvePnpmRuntimePackages, resolveWorkerHostTools } from './worker-host-tools.ts'
import { workerMemoryCommand } from './worker-memory.ts'
import { resolveWorkerNuxtseo, workerNuxtseoEnvironment, workerNuxtseoRoutine } from './worker-nuxtseo.ts'
import { resolveWorkerPackage } from './worker-package.ts'
import { workspaceEnvironment } from './workspace-environment.ts'

const execute = promisify(execFile)
const workerHome = '/home/agent'
const workerStateHome = `${workerHome}/.local/state`

const mutableGitFiles = [
  'HEAD',
  'index',
  'ORIG_HEAD',
  'MERGE_HEAD',
  'MERGE_MSG',
  'MERGE_MODE',
  'FETCH_HEAD',
  'AUTO_MERGE',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'SQUASH_MSG',
  'logs/HEAD',
] as const

/** Read an ordinary Git data file without following an untrusted file or directory alias. */
async function gitData(root: string, name: string): Promise<Buffer | null> {
  const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT')
      return null
    throw error
  })
  if (file === null)
    return null
  try {
    const canonicalRoot = await realpath(root)
    const path = await realpath(`/proc/self/fd/${file.fd}`)
    const metadata = await file.stat()
    const limit = name === 'index'
      ? 128 * 1024 * 1024
      : 16 * 1024 * 1024
    if (!path.startsWith(`${canonicalRoot}/`) || !metadata.isFile() || metadata.size > limit)
      throw new Error('The Agent Git data must use bounded regular files inside its task directory.')
    const buffer = Buffer.alloc(Math.min(metadata.size + 1, limit + 1))
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size)
      if (bytesRead === 0)
        break
      size += bytesRead
    }
    if (size > metadata.size)
      throw new Error('The Agent Git data changed while being read.')
    return buffer.subarray(0, size)
  }
  finally {
    await file.close()
  }
}

/** Keep atomic Git writes private. Copy back only index, head and merge data, never configuration. */
async function privateGitData(scratch: string, taskDirectory: string): Promise<{ directory: string, save: () => Promise<void> }> {
  const directory = join(scratch, 'git-task')
  await mkdir(join(directory, 'logs'), { recursive: true, mode: 0o700 })
  for (const name of [...mutableGitFiles, 'commondir', 'gitdir']) {
    const data = await gitData(taskDirectory, name)
    if (data !== null)
      await writeFile(join(directory, name), data, { mode: 0o600 })
  }
  return {
    directory,
    save: async () => {
    // Parse every source before changing trusted task data.
      const data = await Promise.all(mutableGitFiles.map(async name => ({ name, value: await gitData(directory, name) })))
      const staging = await mkdtemp(join(taskDirectory, '.agent-data-'))
      try {
        for (const { name, value } of data) {
          if (value === null) {
            await rm(join(taskDirectory, name), { force: true })
          }
          else {
            await mkdir(dirname(join(staging, name)), { recursive: true, mode: 0o700 })
            await writeFile(join(staging, name), value, { mode: 0o600 })
            await mkdir(dirname(join(taskDirectory, name)), { recursive: true, mode: 0o700 })
            await rename(join(staging, name), join(taskDirectory, name))
          }
        }
      }
      finally {
        await rm(staging, { recursive: true, force: true })
      }
    },
  }
}

/** Copy bounded trusted refs. The worker can mutate only this disposable copy. */
async function privateGitCommon(scratch: string, common: string): Promise<string> {
  const directory = join(scratch, 'git-common')
  await mkdir(join(directory, 'objects/info'), { recursive: true, mode: 0o700 })
  await mkdir(join(directory, 'refs'), { recursive: true, mode: 0o700 })
  await writeFile(join(directory, 'objects/info/alternates'), '/run/agent/base-objects\n', { mode: 0o600 })
  let count = 0
  const copyRefs = async (name: string, depth: number): Promise<void> => {
    if (depth > 32)
      throw new Error('The Agent Git refs exceed their directory limit.')
    for (const entry of await readdir(join(common, name), { withFileTypes: true })) {
      if (++count > 20_000)
        throw new Error('The Agent Git refs exceed their file limit.')
      const relative = join(name, entry.name)
      if (entry.isDirectory()) {
        await mkdir(join(directory, relative), { mode: 0o700 })
        await copyRefs(relative, depth + 1)
      }
      else if (entry.isFile()) {
        const data = await gitData(common, relative)
        if (data === null || data.length > 64 * 1024)
          throw new Error('The Agent Git ref must use a bounded regular file.')
        await writeFile(join(directory, relative), data, { mode: 0o600 })
      }
      else {
        throw new Error('The Agent Git refs must not use file aliases.')
      }
    }
  }
  await copyRefs('refs', 0)
  for (const name of ['HEAD', 'packed-refs', 'shallow']) {
    const data = await gitData(common, name)
    if (data !== null)
      await writeFile(join(directory, name), data, { mode: 0o600 })
  }
  return directory
}

interface WorkerConfiguration {
  home: string
  tools: string[]
  readOnlyPaths: string[]
  codex: string
  opencode: string
  agy?: string
}

export interface AgentSandbox {
  binary: string
  /**
   * Mounts this sandbox's own home layer. Start its processes one at a time.
   * A helper beside a live process uses `besideHomeLayer(args)`.
   */
  args: string[]
  environment: NodeJS.ProcessEnv
  /** The worker's state root, separate from the host process environment. */
  workerStateHome: string
  providerBinary: string
  adapterPath: string
  /** Present only where this namespace serves ordinary model tools. */
  skillCatalogPath?: string
  memoryExceeded: () => Promise<boolean>
  release: () => Promise<void>
}

function configuration(value: unknown): WorkerConfiguration {
  if (typeof value !== 'object' || value === null)
    throw new Error('The Agent worker configuration must contain an object.')
  const record = value as Record<string, unknown>
  for (const key of ['home', 'codex', 'opencode']) {
    if (typeof record[key] !== 'string' || !isAbsolute(record[key]))
      throw new Error(`The Agent worker ${key} path must be absolute.`)
  }
  if (record.agy !== undefined && (typeof record.agy !== 'string' || !isAbsolute(record.agy)))
    throw new Error('The Agent worker agy path must be absolute.')
  for (const key of ['tools', 'readOnlyPaths']) {
    if (!Array.isArray(record[key]) || !record[key].every(item => typeof item === 'string' && isAbsolute(item)))
      throw new Error(`The Agent worker ${key} must contain absolute paths.`)
  }
  return record as unknown as WorkerConfiguration
}

async function currentWorkerConfiguration(home: string, profilePath: string) {
  const profile = configuration(JSON.parse(await readFile(profilePath, 'utf8')))
  const hostTools = await resolveWorkerHostTools(home, profile.tools)
  const obsoleteProviderDirectories: string[] = []
  for (const provider of ['codex', 'opencode', 'agy'] as const) {
    const current = hostTools[provider]
    if (current === undefined)
      continue
    const configured = profile[provider]
    if (configured !== undefined) {
      const previous = dirname(configured)
      // Versioned Codex vendor directories must not keep a pruned package mandatory.
      if (previous.includes('/vendor/') || previous.includes('/releases/'))
        obsoleteProviderDirectories.push(previous)
    }
    profile[provider] = current
  }
  profile.tools = [
    ...new Set([
      ...profile.tools.filter(path => !obsoleteProviderDirectories.includes(path)),
      ...(['codex', 'opencode', 'agy'] as const).flatMap(provider => hostTools[provider] === undefined
        ? []
        : [
            dirname(hostTools[provider]),
          ]),
    ]),
  ]
  const pnpmPackage = await resolvePnpmPackage(home, profile.tools)
  if (pnpmPackage !== undefined) {
    profile.readOnlyPaths = [
      ...new Set(profile.readOnlyPaths.map(path => isPnpmPackagePath(path)
        ? pnpmPackage
        : path)),
    ]
  }
  // A pnpm upgrade can move the runtime that a mounted pnpm shim runs. Find it again for each turn.
  const runtimePackages = await resolvePnpmRuntimePackages(profile.tools)
  return { profile, hostTools, runtimePackages }
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`)
}

/** Refuse broad mounts and the controller's credential stores, including symlink aliases. */
async function permittedPath(path: string, controllerHome: string): Promise<string> {
  const canonical = await realpath(path)
  const forbidden = [
    '.ssh',
    '.config',
    '.git-credentials',
    '.gitconfig',
    '.netrc',
    '.local/share/harlan-github-agent',
    '.codex/auth.json',
    '.local/share/opencode/auth.json',
    '.gemini/antigravity-cli/antigravity-oauth-token',
    '.config/antigravity/plugin-secrets.json',
  ]
  if ([
    '/',
    '/home',
    '/root',
    '/tmp',
    '/run',
    '/proc',
    '/sys',
    '/etc',
    '/var',
  ].includes(canonical)
  || within(controllerHome, canonical)
  || forbidden.some((suffix) => {
    const protectedPath = join(controllerHome, suffix)
    // These are tracked plugin instructions, not the adjacent Service state.
    if (suffix === '.local/share/harlan-github-agent'
      && within(canonical, join(protectedPath, 'service/harlan-agent-kit'))) {
      return false
    }
    return within(canonical, protectedPath) || within(protectedPath, canonical)
  })) {
    throw new Error(`The Agent worker mount exposes controller credentials: ${path}`)
  }
  return canonical
}

/** Trusted instruction and Skill paths, supplied by the controller rather than the repository. */
export function opencodeSandboxPaths(environment: NodeJS.ProcessEnv): string[] {
  if (environment.OPENCODE_CONFIG_CONTENT === undefined)
    return []
  const value = JSON.parse(environment.OPENCODE_CONFIG_CONTENT) as { instructions?: string[], skills?: { paths?: string[] } }
  return [
    ...(value.instructions ?? []),
    ...(value.skills?.paths ?? []),
  ]
}

/**
 * Every path an Agent's home has: inside the sandbox, and the host directory bound to it.
 *
 * An Agent answer that quotes its own home names a private path, so the
 * publish boundary redacts both.
 */
export async function agentWorkerHomes(environment: NodeJS.ProcessEnv, profilePath?: string): Promise<string[]> {
  const controllerHome = resolve(environment.HOME ?? '/home/harlan')
  const profile = configuration(JSON.parse(await readFile(profilePath ?? join(controllerHome, '.config/harlan-github-agent/worker.json'), 'utf8')))
  return [workerHome, profile.home]
}

/** Refuse an update before restarting a host that cannot isolate its Agents. */
export async function checkAgentWorker(environment: NodeJS.ProcessEnv, profilePath?: string, options: {
  /** Overrides the cached probe of this host's overlay support. */
  homeOverlay?: HomeOverlaySupport
} = {}): Promise<void> {
  const controllerHome = resolve(environment.HOME ?? '/home/harlan')
  const { profile, runtimePackages } = await currentWorkerConfiguration(controllerHome, profilePath ?? join(controllerHome, '.config/harlan-github-agent/worker.json'))
  const providerBinaries = [
    profile.codex,
    profile.opencode,
    ...(profile.agy === undefined
      ? []
      : [profile.agy]),
  ]
  for (const path of [
    profile.home,
    ...profile.tools,
    ...profile.readOnlyPaths,
    ...runtimePackages,
    ...providerBinaries,
  ])
    await permittedPath(path, controllerHome)
  for (const path of providerBinaries) {
    const metadata = await stat(path)
    if (!metadata.isFile() || (metadata.mode & 0o111) === 0)
      throw new Error(`The Agent provider binary must be executable: ${path}`)
  }
  await execute('/usr/bin/bwrap', [
    '--die-with-parent',
    '--new-session',
    '--unshare-user',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--unshare-cgroup',
    '--unshare-net',
    '--cap-drop',
    'ALL',
    '--ro-bind',
    '/usr',
    '/usr',
    '--ro-bind',
    '/lib',
    '/lib',
    '--ro-bind',
    '/lib64',
    '/lib64',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '/usr/bin/true',
  ], {
    timeout: 10_000,
    env: { PATH: '/usr/bin:/bin' },
  })
  const overlay = options.homeOverlay ?? await homeOverlaySupport(controllerHome)
  if (overlay._tag === 'Unsupported')
    throw new Error(overlay.reason)
}

/**
 * Launch every tool under an allowlist mount namespace and a private process namespace.
 * The host home, credential helpers, sockets, and controller environment are absent.
 * Network traffic can leave only through the trusted public-address egress broker.
 */
export async function prepareAgentSandbox(input: {
  workspace: string
  environment: NodeJS.ProcessEnv
  profilePath?: string
  provider: 'codex' | 'opencode' | 'agy'
  memoryPerAgentGiB?: number
  readOnlyPaths?: readonly string[]
  writablePaths?: readonly string[]
  /** Controller-owned retained reports for this trusted vitals comparison only. */
  vitalsEvidenceDirectory?: string
  taskId?: string
  routineContext?: AgentTurnRequest['routineContext']
  networkMode?: 'command' | 'opencode-server' | 'opencode-client'
  transportDirectory?: string
  readOnly?: boolean
  /** Task-owned home with only named provider login and trusted Review configuration. */
  reviewHome?: string
  /** Finds the managed Node 24 runtime for browser setup. Defaults to the controller tool receipt. */
  resolveBrowserRuntime?: (home: string) => Promise<BrowserSetupRuntime>
  /** Overrides the cached probe of this host's overlay support. */
  homeOverlay?: HomeOverlaySupport
}): Promise<AgentSandbox> {
  const controllerHome = resolve(input.environment.HOME ?? '/home/harlan')
  const profilePath = input.profilePath ?? join(controllerHome, '.config/harlan-github-agent/worker.json')
  const { profile, hostTools, runtimePackages } = await currentWorkerConfiguration(controllerHome, profilePath)
  const readOnly = input.readOnly === true || input.reviewHome !== undefined
  const isolatedHome = await permittedPath(input.reviewHome ?? profile.home, controllerHome)
  if (within(controllerHome, isolatedHome) || isolatedHome === '/home' || isolatedHome === '/')
    throw new Error('The Agent worker home must not contain the controller home.')
  // Never fall back to the writable shared home.
  if (input.reviewHome === undefined) {
    const overlay = input.homeOverlay ?? await homeOverlaySupport(controllerHome)
    if (overlay._tag === 'Unsupported')
      throw new Error(overlay.reason)
  }
  const scratch = await mkdtemp(join(tmpdir(), 'agent-sandbox-'))
  const egressDirectory = join(scratch, 'egress')
  await mkdir(egressDirectory, { mode: 0o700 })
  const egress = await createAgentEgress(join(egressDirectory, 'proxy.sock'))
  let homeLayer: HomeLayer | undefined
  try {
    const args = [
      '--die-with-parent',
      '--new-session',
      '--unshare-user',
      '--unshare-pid',
      '--unshare-ipc',
      '--unshare-uts',
      '--unshare-cgroup',
      '--unshare-net',
      '--cap-drop',
      'ALL',
    ]
    for (const path of [
      '/usr',
      '/lib',
      '/lib64',
      '/bin',
      '/sbin',
    ]) {
      if (await stat(path).then(() => true).catch(error => error.code === 'ENOENT'
        ? false
        : Promise.reject(error))) {
        args.push('--ro-bind', path, path)
      }
    }
    args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/run', '--dir', '/etc')
    const runtime = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
      ? './agent-sandbox-runtime.ts'
      : '../agent-sandbox-runtime.mjs', import.meta.url))
    const adapterSource = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
      ? './agent-sandbox-cli.ts'
      : '../agent-sandbox-cli.mjs', import.meta.url))
    const adapterPath = join(scratch, import.meta.url.endsWith('.ts')
      ? 'codex-adapter.ts'
      : 'codex-adapter.mjs')
    await writeFile(adapterPath, `#!${process.execPath} --experimental-strip-types\n${(await readFile(adapterSource, 'utf8')).replace(/^#![^\n]*\n/, '')}`, { mode: 0o700 })
    // Git export runs system Git alone. It omits every mount between these marks and the tool marks below,
    // because an upgrade can prune a mounted executable during the turn. A missing source must not block the export.
    const serviceMountsFrom = args.length
    args.push('--ro-bind', await realpath(process.execPath), '/run/agent/node', '--ro-bind', runtime, '/run/agent/runtime.ts', '--ro-bind', egressDirectory, '/run/agent/egress')
    if (input.transportDirectory !== undefined)
      args.push('--bind', input.transportDirectory, '/run/agent/transport')
    const serviceMountsTo = args.length
    for (const path of [
      '/etc/resolv.conf',
      '/etc/hosts',
      '/etc/nsswitch.conf',
      '/etc/ssl/certs',
      '/etc/ca-certificates',
      '/etc/ld.so.cache',
    ]) {
      if (await stat(path).then(() => true).catch(error => error.code === 'ENOENT'
        ? false
        : Promise.reject(error))) {
        args.push('--ro-bind', path, path)
      }
    }
    // Git export needs no home. Omitting it also keeps the export from mounting this turn's layer a second time.
    const homeMountsFrom = args.length
    // The kit comes only from the controller's read-only mounts, never from the shared worker home.
    const codexKit = input.reviewHome === undefined && input.provider === 'codex'
      ? await resolveCodexKit(await Promise.all(profile.readOnlyPaths.map(async path => ({ path, source: await permittedPath(path, controllerHome) }))))
      : undefined
    if (input.reviewHome === undefined) {
      const workerInstructionsCandidate = join(controllerHome, '.local/share/harlan-agent-kit/worker.md')
      const workerInstructionsPath = await stat(workerInstructionsCandidate).then(metadata => metadata.isFile()).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT')
          return false
        throw error
      })
        ? await permittedPath(workerInstructionsCandidate, controllerHome)
        : undefined
      homeLayer = await prepareHomeLayer({
        controllerHome,
        sharedHome: isolatedHome,
        ...(input.taskId === undefined
          ? {}
          : { taskId: input.taskId }),
        ...(codexKit === undefined
          ? {}
          : { codexKit }),
        ...(workerInstructionsPath === undefined
          ? {}
          : { instructionsPath: workerInstructionsPath }),
      })
      args.push(...homeLayer.args)
    }
    else {
      args.push('--bind', isolatedHome, workerHome)
    }
    const homeMountsTo = args.length
    if (input.provider === 'opencode') {
      // Attached clients use no local conversation data. Their incidental writes stay disposable.
      const databaseDirectory = input.networkMode === 'opencode-client'
        ? await mkdir(join(scratch, 'opencode-client'), { mode: 0o700 }).then(() => join(scratch, 'opencode-client'))
        : await prepareOpencodeTaskDirectory(controllerHome, opencodeTaskKey(input.taskId ?? randomUUID()))
      args.push('--bind', databaseDirectory, '/run/agent/opencode-database')
    }
    const toolMountsFrom = args.length
    // The sandbox omits /etc/alternatives, so `awk` resolves nowhere. Lighthouse and the kit guards parse with it.
    let awkMounted = false
    const mountAwk = async () => {
      if (awkMounted)
        return
      const awk = await realpath('/usr/bin/awk')
      if (!awk.startsWith('/usr/'))
        throw new Error('The awk command must stay inside system tools.')
      args.push('--ro-bind', awk, '/run/agent/host-tools/awk')
      awkMounted = true
    }
    // A guard that cannot parse its command allows it, so the guards need awk.
    if (codexKit !== undefined)
      await mountAwk()
    const skillRoots = []
    const packageTools = []
    if (input.reviewHome === undefined && input.networkMode !== 'opencode-client'
      && workerNuxtseoRoutine(input) !== undefined) {
      const cli = await resolveWorkerNuxtseo(controllerHome)
      packageTools.push({ ...cli, command: 'nuxtseo' as const })
      skillRoots.push({ path: cli.skills, agentPath: cli.skills })
      if (workerNuxtseoRoutine(input)?.routineName === 'vitals-review') {
        const lighthouse = await resolveWorkerPackage(controllerHome, {
          name: 'lighthouse',
          package: 'lighthouse',
          label: 'Lighthouse',
          maximumPackages: 256,
        })
        if (lighthouse !== undefined) {
          packageTools.push({ ...lighthouse, command: 'lighthouse' })
          await mountAwk()
        }
      }
    }
    if (input.reviewHome === undefined && input.networkMode !== 'opencode-client') {
      const browser = await resolveWorkerPackage(controllerHome, { name: 'dev-browser', package: 'dev-browser', label: 'browser' })
      if (browser !== undefined)
        packageTools.push({ ...browser, command: 'dev-browser' as const })
      const npm = await resolveWorkerPackage(controllerHome, {
        name: 'npm',
        package: 'npm',
        label: 'npm',
        maximumPackages: 256,
      })
      if (npm !== undefined)
        packageTools.push({ ...npm, command: 'npm' as const })
    }
    const mountedPackages = new Set<string>()
    const packageLinks = new Map<string, string>()
    for (const cli of packageTools) {
      for (const path of cli.packages) {
        if (!mountedPackages.has(path)) {
          args.push('--ro-bind', await permittedPath(path, controllerHome), path)
          mountedPackages.add(path)
        }
      }
      for (const link of cli.links) {
        const previous = packageLinks.get(link.path)
        if (previous !== undefined && previous !== link.target)
          throw new Error('The Agent package alias changed while preparing its tools.')
        if (previous === undefined) {
          args.push('--dir', dirname(link.path), '--symlink', link.target, link.path)
          packageLinks.set(link.path, link.target)
        }
      }
      const launcher = join(scratch, cli.command)
      if (cli.command === 'dev-browser') {
        const setup = await (input.resolveBrowserRuntime ?? resolveBrowserSetupRuntime)(controllerHome)
        const npm = packageTools.find((tool): tool is WorkerPackage & { command: 'npm' } => 'root' in tool && tool.command === 'npm')
        const runtime = npm === undefined
          ? { _tag: 'Unavailable' as const, reason: 'Browser setup needs the installed npm command.' }
          : setup
        const bootstrap = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
          ? './worker-browser-bootstrap.ts'
          : '../worker-browser-bootstrap.mjs', import.meta.url))
        const configuration = join(scratch, 'browser-bootstrap.json')
        const manifests = [
          await readFile(join(cli.root, 'package.json'), 'utf8'),
          npm === undefined
            ? null
            : await readFile(join(npm.root, 'package.json'), 'utf8'),
        ]
        const fingerprint = createHash('sha256').update(JSON.stringify({
          manifests,
          runtime: setup._tag === 'Available'
            ? { version: setup.version, digest: setup.digest }
            : setup,
        })).digest('hex')
        await writeFile(configuration, JSON.stringify({
          entry: cli.entry,
          fingerprint,
          runtime: runtime._tag === 'Available'
            ? { _tag: 'Available' }
            : runtime,
        }), { mode: 0o600 })
        args.push('--ro-bind', bootstrap, '/run/agent/browser-bootstrap.ts', '--ro-bind', configuration, '/run/agent/browser-bootstrap.json')
        if (setup._tag === 'Available' && npm !== undefined) {
          const node = await permittedPath(setup.path, controllerHome)
          const npmLauncher = join(scratch, 'browser-setup-npm')
          await writeFile(npmLauncher, `#!/bin/sh\nexec /run/agent/browser-node '${npm.entry.replaceAll('\'', '\'\\\'\'')}' "$@"\n`, { mode: 0o700 })
          args.push('--ro-bind', node, '/run/agent/browser-node', '--ro-bind', node, '/run/agent/browser-setup/node', '--ro-bind', npmLauncher, '/run/agent/browser-setup/npm')
        }
        await writeFile(launcher, '#!/bin/sh\nexec /run/agent/node --experimental-strip-types /run/agent/browser-bootstrap.ts /run/agent/browser-bootstrap.json run "$@"\n', { mode: 0o700 })
      }
      else {
        await writeFile(launcher, `#!/bin/sh\nexec /run/agent/node '${cli.entry.replaceAll('\'', '\'\\\'\'')}' "$@"\n`, { mode: 0o700 })
      }
      args.push('--ro-bind', launcher, `/run/agent/host-tools/${cli.command}`)
    }
    for (const path of [
      ...profile.tools,
      ...profile.readOnlyPaths,
    ]) {
      const canonical = await permittedPath(path, controllerHome)
      args.push('--ro-bind', canonical, path)
      if (profile.readOnlyPaths.includes(path)) {
        skillRoots.push({
          path: join(canonical, 'skills'),
          agentPath: join(path, 'skills'),
        })
      }
    }
    // A tool directory inside the shared home is also reachable through the
    // home mount. Without this, one turn could replace a command that every
    // later turn runs from PATH.
    if (input.reviewHome === undefined) {
      for (const path of profile.tools) {
        if (within(path, profile.home) && path !== profile.home)
          args.push('--ro-bind', await permittedPath(path, controllerHome), join(workerHome, relative(profile.home, path)))
      }
    }
    // A pnpm shim names its runtime through a hashed alias. Mount the package at that exact path.
    for (const path of runtimePackages)
      args.push('--ro-bind', await permittedPath(path, controllerHome), path)
    const skillCatalogPath = input.reviewHome === undefined && input.networkMode !== 'opencode-client'
      ? AGENT_SKILL_CATALOG_PATH
      : undefined
    if (skillCatalogPath !== undefined) {
      const relativeRoots = ['.local/share/harlan-agent-kit/skilld/skills', '.agents/skills']
      skillRoots.push(...relativeRoots.map(path => ({
        path: join(isolatedHome, path),
        agentPath: join(workerHome, path),
      })))
      const catalog = join(scratch, 'SKILLS.md')
      await writeFile(catalog, await loadAgentSkillCatalog(skillRoots), { mode: 0o600 })
      args.push('--ro-bind', catalog, skillCatalogPath)
    }
    for (const [name, path] of Object.entries(hostTools)) {
      const canonical = await permittedPath(path, controllerHome)
      // Preserve installation paths for scripts that resolve adjacent package files.
      args.push('--ro-bind', canonical, canonical, '--ro-bind', canonical, `/run/agent/host-tools/${name}`)
    }
    // The first PATH entry. Mount the controller's directory read only, so the
    // worker sees its current commands and nothing an earlier turn left there.
    const publicBin = join(controllerHome, '.local/share/harlan-agent-kit/github-bin')
    const trustedBin = await stat(publicBin).then(metadata => metadata.isDirectory()).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        return false
      throw error
    })
      ? await permittedPath(publicBin, controllerHome)
      : await mkdir(join(scratch, 'github-bin'), { mode: 0o700 }).then(() => join(scratch, 'github-bin'))
    args.push('--ro-bind', trustedBin, `${workerHome}/.local/share/harlan-agent-kit/github-bin`)
    for (const path of input.readOnlyPaths ?? []) {
      const metadata = await stat(path)
      // A memory index links to sibling notes. Grant that memory directory,
      // never its project directory, transcripts, or neighbouring databases.
      const memory = metadata.isFile() && basename(path) === 'MEMORY.md' && basename(dirname(path)) === 'memory'
      if (memory)
        args.push('--ro-bind', await permittedPath(dirname(path), controllerHome), dirname(path))
      else
        args.push('--ro-bind', await permittedPath(path, controllerHome), path)
    }
    for (const path of input.writablePaths ?? [])
      args.push('--bind', await permittedPath(path, controllerHome), path)
    if (input.vitalsEvidenceDirectory !== undefined) {
      if (input.routineContext?.routineName !== 'vitals-review' || input.reviewHome !== undefined || input.networkMode === 'opencode-client')
        throw new Error('Only trusted vitals Issue work may write performance evidence.')
      args.push('--ro-bind', vitalsComparisonScript(), VITALS_COMPARISON_GUEST_SCRIPT)
      args.push('--bind', await permittedPath(input.vitalsEvidenceDirectory, controllerHome), VITALS_EVIDENCE_GUEST_DIRECTORY)
    }
    const toolMountsTo = args.length
    const workspace = await realpath(input.workspace)
    const repositoryBind = readOnly ? '--ro-bind' : '--bind'
    if (input.reviewHome === undefined) {
      args.push(repositoryBind, workspace, workspace)
    }
    else {
      // A private root omits configuration paths without following their aliases or assuming their file type.
      // Keep ordinary symlinks intact, so hiding a config alias never masks its repository target.
      args.push('--tmpfs', workspace)
      const projectConfiguration = new Set([
        '.codex',
        '.opencode',
        'opencode.json',
        'opencode.jsonc',
        '.gemini',
        '.agents',
      ])
      for (const entry of await readdir(workspace, { withFileTypes: true })) {
        if (projectConfiguration.has(entry.name))
          continue
        const path = join(workspace, entry.name)
        if (entry.isSymbolicLink())
          args.push('--symlink', await readlink(path), path)
        else
          args.push('--ro-bind', path, path)
      }
      args.push('--remount-ro', workspace)
    }
    if (input.reviewHome !== undefined) {
      for (const name of [
        '.codex/config.toml',
        '.config/opencode/opencode.json',
        '.gemini/config/mcp_config.json',
        '.gemini/antigravity-cli/settings.json',
      ]) {
        const path = join(isolatedHome, name)
        if (await stat(path).then(() => true).catch(error => error.code === 'ENOENT'
          ? false
          : Promise.reject(error))) {
          args.push('--ro-bind', path, join(workerHome, name))
        }
      }
    }
    const { stdout } = await execute('git', [
      '-C',
      workspace,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ])
    const common = await realpath(stdout.trim())
    const objects = join(common, 'objects')
    if (await realpath(objects) !== objects || !(await stat(objects)).isDirectory())
      throw new Error('The Agent host object store must use its own ordinary directory.')
    // No writable host Git storage enters the worker namespace.
    const privateCommon = await privateGitCommon(scratch, common)
    args.push(repositoryBind, privateCommon, common)
    args.push('--ro-bind', objects, '/run/agent/base-objects')
    args.push('--ro-bind', join(privateCommon, 'objects/info/alternates'), join(common, 'objects/info/alternates'))
    const taskDirectory = await execute('git', [
      '-C',
      workspace,
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
    ]).then(result => realpath(result.stdout.trim()))
    if (!within(taskDirectory, join(common, 'worktrees')) || taskDirectory === join(common, 'worktrees'))
      throw new Error('The Agent worker needs a prepared linked worktree.')
    await mkdir(join(privateCommon, taskDirectory.slice(common.length + 1)), { recursive: true, mode: 0o700 })
    const privateGit = await privateGitData(scratch, taskDirectory)
    const originalHead = await gitData(taskDirectory, 'HEAD')
    if (originalHead === null || !/^ref: refs\/heads\/[^\r\n]+\n?$/.test(originalHead.toString('utf8')))
      throw new Error('The Agent worker needs an approved local Git branch.')
    const branch = originalHead.toString('utf8').trim().slice('ref: '.length)
    const originalSha = (await execute('git', [
      '-C',
      workspace,
      'rev-parse',
      '--verify',
      'HEAD',
    ])).stdout.trim()
    args.push(repositoryBind, privateGit.directory, taskDirectory)
    // Administrative pointers remain immutable. Only explicit Git data returns to the host.
    for (const name of ['commondir', 'gitdir'])
      args.push('--ro-bind', join(privateGit.directory, name), join(taskDirectory, name))
    args.push('--ro-bind', join(workspace, '.git'), join(workspace, '.git'))
    const gitConfig = join(scratch, 'gitconfig')
    const origin = await execute('git', [
      '-C',
      workspace,
      'remote',
      'get-url',
      'origin',
    ]).then(result => result.stdout.trim()).catch(() => '')
    const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)
    if (origin !== '' && match === null)
      throw new Error('The Agent worker origin must use a GitHub URL without credentials.')
    const checkinValues = input.reviewHome === undefined
      ? await checkinEnvironment({ controllerHome, repository: match?.[1], taskId: input.taskId })
      : {}
    const nuxtseoValues = input.reviewHome === undefined && input.networkMode !== 'opencode-client'
      ? await workerNuxtseoEnvironment({
          configurationPath: join(controllerHome, '.config/harlan-github-agent/nuxtseo-worker.json'),
          repository: match?.[1],
          taskId: input.taskId,
          ...(input.routineContext === undefined
            ? {}
            : { routineContext: input.routineContext }),
        })
      : {}
    await writeFile(gitConfig, `[core]\n repositoryformatversion = 0\n bare = false\n hooksPath = /home/agent/.config/git/hooks\n${match
      ? `[remote "origin"]\n url = https://github.com/${match[1]}.git\n fetch = +refs/heads/*:refs/remotes/origin/*\n`
      : ''}`, { mode: 0o600 })
    await writeFile(join(privateCommon, 'config'), '', { mode: 0o600 })
    await writeFile(join(privateGit.directory, 'config.worktree'), '', { mode: 0o600 })
    args.push('--ro-bind', gitConfig, join(common, 'config'))
    args.push('--ro-bind', gitConfig, join(taskDirectory, 'config.worktree'))
    const omittedFromExport = [
      [serviceMountsFrom, serviceMountsTo],
      [homeMountsFrom, homeMountsTo],
      [toolMountsFrom, toolMountsTo],
    ] as const
    const exportArgs = [
      ...args.filter((_, index) => !omittedFromExport.some(([from, to]) => index >= from && index < to)),
      '--chdir',
      workspace,
      '--',
    ]
    args.push('--chdir', workspace, '--', '/run/agent/node', '--experimental-strip-types', '/run/agent/runtime.ts', input.networkMode ?? 'command')
    const baseEnvironment: NodeJS.ProcessEnv = {
      HOME: workerHome,
      PATH: `${workerHome}/.local/share/harlan-agent-kit/github-bin:/run/agent/host-tools:${profile.tools.join(':')}:/usr/local/bin:/usr/bin:/bin`,
      LANG: input.environment.LANG ?? 'C.UTF-8',
      ...(input.environment.CI === undefined
        ? {}
        : { CI: input.environment.CI }),
      XDG_CONFIG_HOME: `${workerHome}/.config`,
      XDG_DATA_HOME: `${workerHome}/.local/share`,
      XDG_STATE_HOME: workerStateHome,
      CODEX_HOME: `${workerHome}/.codex`,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      ...(input.reviewHome === undefined
        ? {}
        : { OPENCODE_DISABLE_PROJECT_CONFIG: 'true' }),
      ...(input.environment.OPENCODE_CONFIG_CONTENT === undefined
        ? {}
        : { OPENCODE_CONFIG_CONTENT: input.environment.OPENCODE_CONFIG_CONTENT }),
      ...(input.environment.OPENCODE_SERVER_USERNAME === undefined
        ? {}
        : { OPENCODE_SERVER_USERNAME: input.environment.OPENCODE_SERVER_USERNAME }),
      ...(input.environment.OPENCODE_SERVER_PASSWORD === undefined
        ? {}
        : { OPENCODE_SERVER_PASSWORD: input.environment.OPENCODE_SERVER_PASSWORD }),
    }
    // Review tools use only controller configuration. Repository loader variables can restore execution.
    const environment = {
      ...(input.reviewHome === undefined
        ? workspaceEnvironment(baseEnvironment, workspace, input.taskId)
        : baseEnvironment),
      ...checkinValues,
      ...nuxtseoValues,
      // Bind mounts prevent hardlinks to HOME. Keep pnpm's copy fallback outside the repository.
      PNPM_CONFIG_STORE_DIR: `${workerHome}/.local/share/pnpm/store`,
      // Nested workspace and test pools share the service's process cap.
      PNPM_CONFIG_WORKSPACE_CONCURRENCY: '1',
      VITEST_MAX_WORKERS: '2',
      // Native watcher startup can block OpenCode's event loop. Controller turns use tools to read current files.
      ...(input.provider === 'opencode'
        ? { OPENCODE_FILEWATCHER_DISABLE: 'true', OPENCODE_DB: '/run/agent/opencode-database/opencode.db' }
        : {}),
    }
    // Keep secrets out of launcher arguments and files. Decode the opaque
    // environment only inside the guest, after host loaders have started.
    const guestEnvironment = {
      PATH: '/usr/bin:/bin',
      HARLAN_AGENT_SANDBOX_ENVIRONMENT: JSON.stringify(environment),
    }
    let released: Promise<void> | undefined
    const saveGit = async () => {
      const finalHead = await gitData(privateGit.directory, 'HEAD')
      if (finalHead === null || !finalHead.equals(originalHead))
        throw new Error('The Agent changed its approved Git branch.')
      const safeGit = [
        '/usr/bin/git',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'credential.helper=',
        '-C',
        workspace,
      ]
      // Export Git reads neither worker configuration nor the worker environment and its secrets.
      const gitEnvironment = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
      const guest = [
        ...exportArgs,
        ...safeGit,
      ]
      const newSha = (await execute('/usr/bin/bwrap', [
        ...guest,
        'rev-parse',
        '--verify',
        'HEAD',
      ], { env: gitEnvironment, timeout: 30_000 })).stdout.trim()
      if (!/^[a-f0-9]{40}$/.test(newSha) || !/^[a-f0-9]{40}$/.test(originalSha))
        throw new Error('The Agent Git head must use a complete commit SHA.')
      if (newSha !== originalSha) {
        const exporting = execute('/usr/bin/bwrap', [
          ...guest,
          'pack-objects',
          '--stdout',
          '--revs',
          '--thin',
        ], {
          env: gitEnvironment,
          encoding: 'buffer',
          maxBuffer: 128 * 1024 * 1024,
          timeout: 30_000,
        })
        exporting.child.stdin!.end(`${newSha}\n^${originalSha}\n`)
        const pack = (await exporting).stdout
        // Host Git reads only a pack stream. It never reads worker configuration or aliases.
        const importing = execute('/usr/bin/git', [
          ...safeGit.slice(1),
          'index-pack',
          '--stdin',
          '--fix-thin',
        ], {
          env: gitEnvironment,
          encoding: 'buffer',
          maxBuffer: 1024 * 1024,
          timeout: 30_000,
        })
        importing.child.stdin!.end(pack)
        await importing
      }
      await execute('/usr/bin/git', [
        ...safeGit.slice(1),
        'update-ref',
        branch,
        newSha,
        originalSha,
      ], { env: gitEnvironment, timeout: 30_000 })
      await privateGit.save()
    }
    const memory = input.memoryPerAgentGiB === undefined
      ? undefined
      : await workerMemoryCommand({
          binary: '/usr/bin/bwrap',
          args,
          memoryGiB: input.memoryPerAgentGiB,
          ...(input.taskId === undefined
            ? {}
            : { taskId: input.taskId }),
        })
    const launchEnvironment = {
      ...guestEnvironment,
      ...(memory === undefined
        ? {}
        : { XDG_RUNTIME_DIR: input.environment.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: input.environment.DBUS_SESSION_BUS_ADDRESS }),
    }
    const configuredProviderBinary = profile[input.provider]
    if (configuredProviderBinary === undefined && hostTools[input.provider] === undefined)
      throw new Error(`The Agent worker configuration needs a ${input.provider} executable.`)
    return {
      binary: memory?.binary ?? '/usr/bin/bwrap',
      args: memory?.args ?? args,
      environment: launchEnvironment,
      workerStateHome,
      adapterPath,
      ...(skillCatalogPath === undefined
        ? {}
        : { skillCatalogPath }),
      providerBinary: hostTools[input.provider] === undefined
        ? configuredProviderBinary!
        : `/run/agent/host-tools/${input.provider}`,
      memoryExceeded: memory?.memoryExceeded ?? (async () => false),
      release: () => {
        released ??= (async () => {
          try {
            if (!readOnly)
              await saveGit()
          }
          finally {
            try {
              await egress.close()
            }
            finally {
              try {
                await rm(scratch, { recursive: true, force: true })
              }
              finally {
                try {
                  await memory?.release()
                }
                finally {
                  await homeLayer?.release()
                }
              }
            }
          }
        })()
        return released
      },
    }
  }
  catch (error) {
    await egress.close()
    await rm(scratch, { recursive: true, force: true })
    await homeLayer?.release()
    throw error
  }
}

/** Run repository checks through the same boundary used by implementation Agents. */
export async function runAgentSandboxCommand(input: {
  workspace: string
  command: string
  args: string[]
  signal: AbortSignal
  environment: NodeJS.ProcessEnv
  profilePath?: string
  readOnlyPaths?: readonly string[]
  writablePaths?: readonly string[]
}): Promise<{ exitCode: number, stdout: string, stderr: string }> {
  const sandbox = await prepareAgentSandbox({ ...input, provider: 'codex' })
  try {
    return await execute(sandbox.binary, [
      ...sandbox.args,
      input.command,
      ...input.args,
    ], {
      cwd: input.workspace,
      env: sandbox.environment,
      signal: input.signal,
      maxBuffer: 10 * 1024 * 1024,
    }).then(result => ({ exitCode: 0, ...result })).catch((error: Error & { code?: string | number, stdout: string, stderr: string }) => {
      if (typeof error.code === 'number')
        return { exitCode: error.code, stdout: error.stdout, stderr: error.stderr }
      throw error
    })
  }
  finally {
    await sandbox.release()
  }
}
