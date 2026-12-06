#!/usr/bin/env node
import type { AgentEvent, AgentProvider } from './agent-provider.ts'
import type { CodexProviderOptions } from './codex-provider.ts'
import type { DesktopTurn } from './desktop-broker.ts'
import type { DesktopWorktree } from './desktop-worktree.ts'
import type { ReviewProofAuthorityFactory } from './review-proof-authority.ts'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { defaultAgentContextPaths, loadAgentContext, opencodeAgentEnvironment } from './agent-context.ts'
import { DEFAULT_AGY_CACHED_CONTEXT_BUDGET, DEFAULT_CACHED_CONTEXT_BUDGET } from './agent-provider.ts'
import { createAgyProvider } from './agy-provider.ts'
import { createCodexProvider } from './codex-provider.ts'
import { desktopErrorCause, parseDesktopWorktree } from './desktop-protocol.ts'
import { desktopRepositoryPath, exportDesktopWorktree, prepareDesktopWorktree } from './desktop-worktree.ts'
import { parseAgentMedia } from './github-media.ts'
import { createOpencodeProvider } from './opencode-provider.ts'
import { createReviewProofDuplex } from './review-proof-duplex.ts'

export interface DesktopTurnOptions {
  turn: DesktopTurn
  directory: string
  /** Where cached control checkouts live, one per repository, across every task. */
  repositories: string
  provider: AgentProvider
  signal: AbortSignal
  emit: (event: AgentEvent) => void
  capture?: (worktree: DesktopWorktree) => Promise<void>
}

/** Run a provider in an isolated desktop Worktree and return its exact changes. */
export async function executeDesktopTurn(options: DesktopTurnOptions): Promise<DesktopWorktree> {
  const { turn, directory, signal } = options
  parseAgentMedia(turn.request.media)
  const snapshot = parseDesktopWorktree(turn.worktree)
  // Everything before the provider starts leaves the turn untouched, so a
  // failure here lets Hogwild run it instead of spending a Task attempt.
  const lease = await Promise.resolve()
    .then(() => prepareDesktopWorktree(snapshot, desktopRepositoryPath(options.repositories, snapshot.origin), join(directory, 'worktree'), turn.request.taskId ?? turn.id, signal))
    .catch((error: unknown) => {
      throw new Error(error instanceof Error
        ? error.message
        : 'The desktop Worktree setup failed.', { cause: desktopErrorCause(error) ?? 'desktop-setup' })
    })
  try {
    return await runDesktopProvider(options, snapshot, lease.workspace)
  }
  finally {
    await lease.release()
  }
}

async function runDesktopProvider(options: DesktopTurnOptions, snapshot: DesktopWorktree, workspace: string): Promise<DesktopWorktree> {
  const { turn, directory, provider, signal } = options
  const request = {
    ...turn.request,
    workspace,
    prompt: turn.request.prompt.replaceAll(turn.request.workspace, workspace),
    instructionPaths: [],
    signal,
  }
  const output = join(directory, 'output')
  await mkdir(output, { recursive: true })
  try {
    for await (const event of provider.runTurn(request)) {
      const mapped = JSON.parse(JSON.stringify(event).replaceAll(workspace, turn.request.workspace)) as AgentEvent
      options.emit(mapped._tag === 'Failed' && signal.aborted
        ? { ...mapped, cause: 'host-cancelled' }
        : mapped)
    }
    const result = await exportDesktopWorktree(workspace, output, { signal, against: snapshot.head })
    await options.capture?.(result)
    return result
  }
  catch (error) {
    // Keep edits when cancellation interrupts the provider, export, or capture.
    await exportDesktopWorktree(workspace, output, {
      signal: AbortSignal.timeout(30_000),
      against: snapshot.head,
    })
      .then(result => options.capture?.(result))
      .catch(() => {
        // Recovery is best effort: an export the desktop refuses, such as
        // partial edits over the size limits, cannot be delivered anyway.
        // Skip capture and rethrow the original error below.
      })
    throw error
  }
}

async function main(): Promise<void> {
  const input = process.argv[2]
  if (input === undefined)
    throw new Error('Desktop turn file is required.')
  const turn = JSON.parse(await readFile(input, 'utf8')) as DesktopTurn
  const controller = new AbortController()
  process.once('SIGTERM', () => controller.abort())
  process.once('SIGINT', () => controller.abort())
  const context = await loadAgentContext(defaultAgentContextPaths())
  if (context._tag === 'Err')
    throw new Error(context.error)
  const environment = opencodeAgentEnvironment({ context: context.value, environment: process.env })
  if (environment._tag === 'Err')
    throw new Error(environment.error)
  const proof = createReviewProofDuplex(process.stdin, process.stdout)
  const proofOptions: CodexProviderOptions & { reviewProofAuthority: ReviewProofAuthorityFactory } = {
    reviewProofAuthority: () => proof.authority,
  }
  const provider = turn.provider === 'codex'
    ? createCodexProvider(proofOptions)
    : turn.provider === 'agy'
      ? createAgyProvider({ ...proofOptions, cachedContextBudget: DEFAULT_AGY_CACHED_CONTEXT_BUDGET, environment: process.env })
      : createOpencodeProvider({ ...proofOptions, cachedContextBudget: DEFAULT_CACHED_CONTEXT_BUDGET, environment: environment.value })
  const setupFailed = (error: unknown): never => {
    // The desktop client reads this line and tells the controller that no
    // provider started. See `DesktopFailure`.
    if (desktopErrorCause(error) === 'desktop-setup') {
      process.stdout.write(`${JSON.stringify({
        _tag: 'SetupFailed',
        reason: error instanceof Error
          ? error.message
          : String(error),
      })}\n`)
    }
    throw error
  }
  await executeDesktopTurn({
    turn,
    directory: dirname(input),
    // One level above the task directory, so every task on a repository reuses
    // the same checkout.
    repositories: join(dirname(dirname(input)), 'repositories'),
    provider,
    signal: controller.signal,
    emit: event => process.stdout.write(`${JSON.stringify(event)}\n`),
    capture: result => writeFile(join(dirname(input), 'result.json'), JSON.stringify(result), { mode: 0o600 }),
  }).catch(setupFailed).finally(proof.close)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}
