import type { AgentProvider, GitHubClient } from 'pulld'
import { mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { adversarialReviewPreset, changeSummaryPreset, createGitHubAppAuth, createGitHubClient, createPulld, err } from 'pulld'
import { createKitRunAuthorizer, loadKitAppPrivateKey, loadKitServiceSettings } from './authority.ts'
import { buildKitPulldConfig, KIT_PRIVATE_KEY_ENV, KIT_REPOSITORY } from './config.ts'
import { KIT_SUMMARY_INSTRUCTIONS } from './summary.ts'
import { createKitTaskTypes } from './tasks.ts'

/** Summarize with the kit brief and publish through the kit's head-checked comment task. */
function kitSummaryPreset() {
  const preset = changeSummaryPreset()
  return {
    ...preset,
    tasks: preset.tasks.map((task) => {
      if (task.uses === 'changes.summarize') {
        return {
          ...task,
          with: { ...task.with, instructions: KIT_SUMMARY_INSTRUCTIONS },
        }
      }
      return task.uses === 'changes.comment'
        ? { ...task, uses: 'kit.summary.publish' }
        : task
    }),
  }
}

export interface KitHostOptions {
  configurationPath: string
  stateDir: string
  model: string
  env: NodeJS.ProcessEnv
  client?: GitHubClient
  provider?: AgentProvider
}

export async function createKitHost(options: KitHostOptions) {
  const settings = await loadKitServiceSettings(options.configurationPath)
  if (settings._tag === 'Err')
    return settings
  const key = await loadKitAppPrivateKey(settings.value.github.privateKeyPath)
  if (key._tag === 'Err')
    return key
  const client = options.client ?? createGitHubClient({
    auth: createGitHubAppAuth({
      appId: Number(settings.value.github.appId),
      privateKey: key.value,
    }),
  })
  const repository = await client.repository(KIT_REPOSITORY)
  if (repository._tag === 'Err')
    return repository
  if (repository.value.archived)
    return err({ _tag: 'Authorization', message: 'The GitHub repository is archived. Pulld cannot start work there.' })
  const providerKind = (options.env.PULLD_KIT_PROVIDER ?? 'claude').trim().toLowerCase()
  const acpCommand = (options.env.PULLD_KIT_ACP_COMMAND ?? '').trim()
  const selectedProvider = providerKind === 'acp' && acpCommand
    ? {
        _tag: 'Acp' as const,
        command: acpCommand,
        args: (options.env.PULLD_KIT_ACP_ARGS ?? '').trim()
          ? (options.env.PULLD_KIT_ACP_ARGS ?? '').trim().split(/\s+/)
          : [],
        model: options.model,
        timeoutMs: 180000,
        maxResponseBytes: 1048576,
        maxInputBytes: 262144,
        allowTools: true,
      }
    : {
        _tag: 'Claude' as const,
        command: 'claude',
        model: options.model,
        timeoutMs: 180000,
        maxResponseBytes: 1048576,
        maxInputBytes: 262144,
      }
  const enableWorktreeReview = options.env.PULLD_KIT_WORKTREE_REVIEW === '1'
  const setup = {
    settings: settings.value,
    repository: repository.value.ref,
    stateDir: options.stateDir,
    provider: selectedProvider,
    presets: {
      summary: kitSummaryPreset(),
      review: adversarialReviewPreset(),
    },
    enableWorktreeReview,
  }
  const candidate = buildKitPulldConfig(setup)
  if (candidate._tag === 'Err')
    return candidate
  const paths = await mkdir(candidate.value.stateDir, { recursive: true, mode: 0o700 }).then(async () => {
    const [stateDir, legacyDirectory, checkout] = await Promise.all([
      realpath(candidate.value.stateDir),
      realpath(dirname(settings.value.storagePath)),
      realpath(settings.value.repository.checkout),
    ])
    return { stateDir, legacyDirectory, checkout }
  }).then(value => ({ _tag: 'Ok' as const, value }), () => err({ _tag: 'Configuration', message: 'Cannot resolve the Pulld state, Service database, or repository directories.' }))
  if (paths._tag === 'Err')
    return paths
  const config = buildKitPulldConfig({
    ...setup,
    stateDir: paths.value.stateDir,
    settings: {
      ...settings.value,
      repository: { ...settings.value.repository, checkout: paths.value.checkout },
      storagePath: join(paths.value.legacyDirectory, basename(settings.value.storagePath)),
    },
  })
  if (config._tag === 'Err')
    return config
  return createPulld({
    config: config.value,
    client,
    ...(options.provider
      ? { provider: options.provider }
      : {}),
    env: { ...options.env, [KIT_PRIVATE_KEY_ENV]: key.value },
    taskTypes: createKitTaskTypes(),
    authorizeRun: createKitRunAuthorizer({
      configurationPath: options.configurationPath,
      settings: settings.value,
      repository: repository.value.ref,
      client,
    }),
  })
}
