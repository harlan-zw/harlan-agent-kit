import type { Result } from './result.ts'
import type { JournalStore } from './store.ts'
import type { ClaimedPublicationCommand } from './types.ts'
import { err, ok } from './result.ts'

export interface FinalizedPublication {
  evidence: string
  pullRequestNumber?: number
}

export interface PublicationRemote {
  /** Opens or confirms the pull request. The number lets a stacked unit find its base without a GitHub poll. */
  finalize: (command: ClaimedPublicationCommand, signal: AbortSignal, beforeCreate?: () => Promise<Result<void, string>>) => Promise<Result<FinalizedPublication, string>>
  getHeadSha: (command: ClaimedPublicationCommand, signal: AbortSignal) => Promise<Result<string | null, string>>
  push: (command: ClaimedPublicationCommand, signal: AbortSignal, beforeSend?: () => Promise<Result<void, string>>) => Promise<Result<void, string>>
  validateAuthority: (command: ClaimedPublicationCommand, signal: AbortSignal) => Promise<Result<void, string>>
}

export interface PublicationScheduler {
  runNow: () => Promise<void>
  start: () => void
  stop: () => Promise<void>
}

export interface PublicationSchedulerOptions {
  intervalMilliseconds: number
  leaseMilliseconds: number
  now: () => Date
  onError: (error: unknown) => void
  store: Pick<JournalStore, | 'authorizePublication'
  | 'claimNextPublication'
  | 'completePublication'
  | 'deferPublication'
  | 'failPublication'
  | 'heartbeatPublication'
  | 'supersedePublication'>
  publisher: PublicationRemote
  /** Read selected conversations after remote validation, immediately before local push authority. */
  beforeAuthorize?: (command: ClaimedPublicationCommand, signal: AbortSignal) => Promise<Result<void, string>>
  workerId: string
}

export function createPublicationScheduler(options: PublicationSchedulerOptions): PublicationScheduler {
  let stopped = true
  let timer: NodeJS.Timeout | undefined
  let controller: AbortController | undefined
  let active: Promise<void> = Promise.resolve()

  const fail = (command: ClaimedPublicationCommand, reason: string): void => {
    options.store.failPublication({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      reason,
    })
  }

  const complete = (command: ClaimedPublicationCommand, finalized: FinalizedPublication): void => {
    options.store.completePublication({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
      evidence: finalized.evidence,
      ...(finalized.pullRequestNumber === undefined
        ? {}
        : { pullRequestNumber: finalized.pullRequestNumber }),
    })
  }

  const authorizeCreate = async (command: ClaimedPublicationCommand, signal: AbortSignal): Promise<Result<void, string>> => {
    const refreshed = await options.beforeAuthorize?.(command, signal)
    if (refreshed?._tag === 'Err') {
      options.store.deferPublication({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: options.now().toISOString(),
        reason: refreshed.error,
        outcomeUnknown: command.outcomeUnknown,
      })
      return refreshed
    }
    if (signal.aborted || !options.store.authorizePublication({
      commandId: command.id,
      workerId: command.workerId,
      fence: command.fence,
      at: options.now().toISOString(),
    })) {
      return err('The pull request no longer authorizes publication.')
    }
    return ok(undefined)
  }

  const finalizeCommand = async (command: ClaimedPublicationCommand, signal: AbortSignal): Promise<void> => {
    if (command._tag === 'OpenPullRequest') {
      const authorized = await authorizeCreate(command, signal)
      if (authorized._tag === 'Err')
        return
    }
    let prevented = false
    const finalized = await options.publisher.finalize(
      command,
      signal,
      command._tag === 'OpenPullRequest'
        ? async () => {
          const authorized = await authorizeCreate(command, signal)
          if (authorized._tag === 'Err') {
            prevented = true
            return authorized
          }
          return ok(undefined)
        }
        : undefined,
    )
    if (prevented)
      return
    if (finalized._tag === 'Ok')
      complete(command, finalized.value)
    else
      fail(command, finalized.error)
  }

  async function execute(): Promise<void> {
    const command = options.store.claimNextPublication(options.workerId, options.now().toISOString(), options.leaseMilliseconds)
    if (command === null)
      return

    controller = new AbortController()
    const signal = controller.signal
    const heartbeat = setInterval(() => {
      const renewed = options.store.heartbeatPublication({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: options.now().toISOString(),
        leaseMilliseconds: options.leaseMilliseconds,
      })
      if (!renewed)
        controller?.abort()
    }, Math.max(1_000, Math.floor(options.leaseMilliseconds / 3)))
    heartbeat.unref()

    try {
      const head = await options.publisher.getHeadSha(command, controller.signal)
      if (head._tag === 'Err') {
        if (command.outcomeUnknown) {
          options.store.deferPublication({
            commandId: command.id,
            workerId: command.workerId,
            fence: command.fence,
            at: options.now().toISOString(),
            reason: `Remote outcome remains unknown: ${head.error}`,
          })
        }
        else {
          fail(command, head.error)
        }
        return
      }
      if (head.value === command.commitSha) {
        await finalizeCommand(command, controller.signal)
        return
      }
      // The branch as it stood before this attempt pushed. A later reconcile
      // compares against it to tell a failed push from a changed branch.
      const observedHead = head.value
      // An OpenPullRequest owns its branch, so a leftover branch from an earlier
      // attempt must not block every retry. validateAuthority still gates the write.
      if (command._tag !== 'OpenPullRequest' && observedHead !== command.expectedHeadSha) {
        options.store.supersedePublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
          reason: 'The remote branch changed before publication.',
        })
        return
      }
      const authority = await options.publisher.validateAuthority(command, controller.signal)
      if (authority._tag === 'Err') {
        options.store.supersedePublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
          reason: authority.error,
        })
        return
      }
      const refreshed = await options.beforeAuthorize?.(command, controller.signal)
      if (refreshed?._tag === 'Err') {
        options.store.deferPublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
          reason: refreshed.error,
          outcomeUnknown: command.outcomeUnknown,
        })
        return
      }
      if (!options.store.authorizePublication({
        commandId: command.id,
        workerId: command.workerId,
        fence: command.fence,
        at: options.now().toISOString(),
      })) {
        return
      }

      let prevented = false
      // Artifact reads and credentials can await. Recheck authority at the transport boundary.
      const pushed = await options.publisher.push(command, controller.signal, async () => {
        const refreshed = await options.beforeAuthorize?.(command, signal)
        if (refreshed?._tag === 'Err') {
          prevented = true
          options.store.deferPublication({
            commandId: command.id,
            workerId: command.workerId,
            fence: command.fence,
            at: options.now().toISOString(),
            reason: refreshed.error,
            outcomeUnknown: command.outcomeUnknown,
          })
          return refreshed
        }
        const authority = await options.publisher.validateAuthority(command, signal)
        if (authority._tag === 'Err') {
          prevented = true
          options.store.supersedePublication({
            commandId: command.id,
            workerId: command.workerId,
            fence: command.fence,
            at: options.now().toISOString(),
            reason: authority.error,
          })
          return authority
        }
        if (signal.aborted || !options.store.authorizePublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
        })) {
          prevented = true
          return err('The pull request no longer authorizes publication.')
        }
        return ok(undefined)
      })
      if (prevented)
        return
      if (pushed._tag === 'Err') {
        const reconciledHead = await options.publisher.getHeadSha(command, controller.signal)
        if (reconciledHead._tag === 'Err') {
          options.store.deferPublication({
            commandId: command.id,
            workerId: command.workerId,
            fence: command.fence,
            at: options.now().toISOString(),
            reason: `Push outcome is unknown: ${pushed.error} Remote check failed: ${reconciledHead.error}`,
          })
        }
        else if (reconciledHead.value === command.commitSha) {
          await finalizeCommand(command, controller.signal)
        }
        else if (reconciledHead.value === observedHead) {
          fail(command, pushed.error)
        }
        else {
          options.store.supersedePublication({
            commandId: command.id,
            workerId: command.workerId,
            fence: command.fence,
            at: options.now().toISOString(),
            reason: 'The remote branch changed while publication ran.',
          })
        }
        return
      }
      const publishedHead = await options.publisher.getHeadSha(command, controller.signal)
      if (publishedHead._tag === 'Err') {
        options.store.deferPublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
          reason: `Push completed but remote confirmation failed: ${publishedHead.error}`,
        })
        return
      }
      if (publishedHead.value !== command.commitSha) {
        options.store.supersedePublication({
          commandId: command.id,
          workerId: command.workerId,
          fence: command.fence,
          at: options.now().toISOString(),
          reason: 'The remote branch changed after publication.',
        })
        return
      }
      await finalizeCommand(command, controller.signal)
    }
    finally {
      clearInterval(heartbeat)
    }
  }

  function runNow(): Promise<void> {
    active = active.then(execute).catch(options.onError)
    return active
  }

  function schedule(): void {
    if (stopped)
      return
    timer = setTimeout(() => void runNow().finally(schedule), options.intervalMilliseconds)
    timer.unref()
  }

  function start(): void {
    if (!stopped)
      return
    stopped = false
    void runNow().finally(schedule)
  }

  async function stop(): Promise<void> {
    stopped = true
    if (timer !== undefined)
      clearTimeout(timer)
    controller?.abort()
    await active
  }

  return { runNow, start, stop }
}
