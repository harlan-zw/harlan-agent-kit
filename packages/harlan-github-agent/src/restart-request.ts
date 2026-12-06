import type { Result } from './result.ts'
import type { JournalStore } from './store.ts'
import type { RestartRequest } from './types.ts'

const DEFAULT_INTERVAL_MILLISECONDS = 2_000
const DEFAULT_MAXIMUM_WAIT_MILLISECONDS = 50 * 60_000

type RestartStore = Pick<JournalStore, 'beginRestart' | 'getRestartRequest' | 'prepareForRestart' | 'requireRestartAction'>

export interface RestartController {
  start: () => void
  stop: () => void
  waitForRestart: () => Promise<void>
}

export function restartAllowsTaskClaims(request: RestartRequest | null): boolean {
  return request?._tag !== 'Requested' && request?._tag !== 'Restarting'
}

export function createRestartController(options: {
  store: RestartStore
  processId: string
  now: () => Date
  onActionRequired: (reason: string) => void
  prepareUpdate: (targetCommit: string) => Promise<Result<void, string>>
  ready?: () => boolean
  intervalMilliseconds?: number
  maximumWaitMilliseconds?: number
}): RestartController {
  const intervalMilliseconds = options.intervalMilliseconds ?? DEFAULT_INTERVAL_MILLISECONDS
  const maximumWaitMilliseconds = options.maximumWaitMilliseconds ?? DEFAULT_MAXIMUM_WAIT_MILLISECONDS
  let interval: ReturnType<typeof setInterval> | undefined
  let checking = false
  // The store can refuse to begin after preparation, while a Publication that
  // started during it finishes. Preparing again would open that window again.
  let preparedUpdateId: string | undefined
  let resolveRestart: (() => void) | undefined
  const restart = new Promise<void>((resolve) => {
    resolveRestart = resolve
  })

  const check = async (): Promise<void> => {
    if (checking)
      return
    checking = true
    try {
      const request = options.store.getRestartRequest()
      if (request?._tag !== 'Requested')
        return

      const at = options.now().toISOString()
      if (Date.parse(at) - Date.parse(request.requestedAt) >= maximumWaitMilliseconds) {
        const minutes = Math.round(maximumWaitMilliseconds / 60_000)
        const reason = request.operation._tag === 'Update' && request.operation.preparation === 'Pending'
          ? `Update preparation did not finish within ${minutes} minutes.`
          : `Active work did not finish within ${minutes} minutes.`
        const required = options.store.requireRestartAction({ id: request.id, at, reason })
        if (required !== null)
          options.onActionRequired(reason)
        return
      }

      if (request.operation._tag === 'Update' && request.operation.preparation === 'Pending')
        return

      if (options.ready?.() === false || !options.store.prepareForRestart(at))
        return
      if (request.operation._tag === 'Update' && preparedUpdateId !== request.id) {
        const prepared = await options.prepareUpdate(request.operation.targetCommit)
        if (prepared._tag === 'Err') {
          const required = options.store.requireRestartAction({
            id: request.id,
            at: options.now().toISOString(),
            reason: prepared.error,
          })
          if (required !== null)
            options.onActionRequired(prepared.error)
          return
        }
        preparedUpdateId = request.id
      }
      const restarting = options.store.beginRestart({
        id: request.id,
        processId: options.processId,
        at: options.now().toISOString(),
      })
      if (restarting?._tag === 'Restarting')
        resolveRestart?.()
    }
    finally {
      checking = false
    }
  }

  return {
    start: () => {
      if (interval !== undefined)
        return
      void check()
      interval = setInterval(() => void check(), intervalMilliseconds)
      interval.unref()
    },
    stop: () => {
      if (interval === undefined)
        return
      clearInterval(interval)
      interval = undefined
    },
    waitForRestart: () => restart,
  }
}
