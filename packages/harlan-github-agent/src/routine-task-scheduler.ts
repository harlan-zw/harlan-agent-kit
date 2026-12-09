import type { AgentTokenUsage } from './agent-provider.ts'
import type { JournalStore } from './store.ts'
import type { ClaimedRoutineRun, PinnedAgentSelection } from './types.ts'
import type { WorkerTaskScheduler, WorkerTaskSchedulerOptions } from './worker-task-scheduler.ts'
import { createWorkerTaskScheduler } from './worker-task-scheduler.ts'

interface ScanResult { evidence: string, usage: AgentTokenUsage }

export interface RoutineTaskSchedulerOptions extends Omit<WorkerTaskSchedulerOptions<ClaimedRoutineRun, ScanResult>, 'claim'> {
  canStartAgent: (selection: PinnedAgentSelection | undefined, at: string) => boolean
  store: Pick<JournalStore, 'claimNextRoutineRun'>
}

export function createRoutineTaskScheduler(options: RoutineTaskSchedulerOptions): WorkerTaskScheduler {
  return createWorkerTaskScheduler({
    ...options,
    claim: (workerId, at, leaseMilliseconds) => options.store.claimNextRoutineRun(workerId, at, leaseMilliseconds, selection => options.canStartAgent(selection, at)),
  })
}
