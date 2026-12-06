import { setTimeout as delay } from 'node:timers/promises'
import { DESKTOP_TURN_LEASE_MILLISECONDS, readDesktopResponse } from './desktop-protocol.ts'

export class DesktopControllerRejection extends Error {
  readonly path: string

  constructor(path: string, status: number, detail: string) {
    super(`The Controller rejected ${path} with HTTP ${status}.${detail === ''
      ? ''
      : ` ${detail}`}`)
    this.path = path
  }
}

export async function readDesktopControllerResponse<T>(response: Response, path: string): Promise<T | null> {
  if (response.ok)
    return await readDesktopResponse(response) as T | null

  const status = response.status
  if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
    const body: unknown = await response.json().catch(() => {
      // Some proxies send an empty or non-JSON response. The status is enough.
      return null
    })
    const detail = typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
      ? body.message.replace(/\s+/g, ' ').trim().slice(0, 500)
      : ''
    throw new DesktopControllerRejection(path, status, detail)
  }
  throw new Error(`Controller request failed with status ${status}.`)
}

/** Transient failures can retry while the turn holds authority. */
export function createDesktopTurnLease(options: { signal: AbortSignal, stop: () => void, now: () => number }) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const revoke = (reason = new Error('The desktop turn no longer holds its authority lease.')) => {
    if (controller.signal.aborted)
      return
    clearTimeout(timer)
    controller.abort(reason)
    options.stop()
  }
  const renew = (startedAt: number) => {
    if (controller.signal.aborted)
      return
    clearTimeout(timer)
    const remaining = startedAt + DESKTOP_TURN_LEASE_MILLISECONDS - options.now()
    if (remaining <= 0)
      revoke()
    else
      timer = setTimeout(revoke, remaining)
  }
  const onAbort = () => revoke()
  options.signal.addEventListener('abort', onAbort, { once: true })
  renew(options.now())
  if (options.signal.aborted)
    revoke()
  const request = async <T>(send: () => Promise<T>): Promise<T> => {
    while (true) {
      controller.signal.throwIfAborted()
      let abort: () => void = () => {}
      try {
        const cancelled = new Promise<never>((_, reject) => {
          abort = () => reject(controller.signal.reason)
          controller.signal.addEventListener('abort', abort, { once: true })
        })
        const answer = await Promise.race([
          send(),
          cancelled,
        ])
        controller.signal.throwIfAborted()
        return answer
      }
      catch (error) {
        controller.signal.throwIfAborted()
        if (error instanceof DesktopControllerRejection)
          throw error
        console.error('Desktop controller request will retry within its authority lease.', error)
      }
      finally {
        controller.signal.removeEventListener('abort', abort)
      }
      await delay(250, undefined, { signal: controller.signal }).catch((error: unknown) => {
        controller.signal.throwIfAborted()
        throw error
      })
    }
  }
  return {
    signal: controller.signal,
    request,
    heartbeat: async (send: () => Promise<{ active: boolean } | null>) => {
      await request(async () => {
        const startedAt = options.now()
        const answer = await send()
        if (answer?.active === true)
          renew(startedAt)
        else
          revoke()
        return answer
      }).catch((error: unknown) => {
        // Lease expiry and cancellation already stop the child. Surface unexpected failures.
        if (error instanceof DesktopControllerRejection)
          revoke(error)
        else if (!controller.signal.aborted)
          throw error
      })
    },
    close: () => {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', onAbort)
      controller.abort(new Error('The desktop turn finished.'))
    },
  }
}
