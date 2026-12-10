import { agentRetro } from './agent-retro.ts'
import { d1QueryReview } from './d1-query-review.ts'
import { dailyCheckin } from './daily-checkin.ts'
import { perfReview } from './perf-review.ts'
import { seoReview } from './seo-review.ts'
import { trialReport } from './trial-report.ts'
import { vitalsReview } from './vitals-review.ts'

// Only compiled definitions grant Routine authority. YAML selects a name from this table.
const routines = {
  'agent-retro': agentRetro,
  'daily-checkin': dailyCheckin,
  'd1-query-review': d1QueryReview,
  'perf-review': perfReview,
  'seo-review': seoReview,
  'vitals-review': vitalsReview,
  'trial-report': trialReport,
}

export type RoutineName = keyof typeof routines
export const ROUTINE_NAMES: readonly RoutineName[] = Object.keys(routines) as RoutineName[]

export function isRoutineName(name: string): name is RoutineName {
  return Object.hasOwn(routines, name)
}

export function findRoutine(name: string) {
  return isRoutineName(name)
    ? routines[name]
    : undefined
}

export function getRoutine(name: RoutineName) {
  return routines[name]
}
