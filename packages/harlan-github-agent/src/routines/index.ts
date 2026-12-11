import { agentRetro } from './agent-retro.ts'
import { trialReport } from './trial-report.ts'

// Only compiled definitions grant Routine authority. YAML selects a name from this table.
const routines = {
  'agent-retro': agentRetro,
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
