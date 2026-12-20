import { lstatSync } from 'node:fs'
import { dirname } from 'node:path'

/** Imports require an existing Journal. Only the controller can create one. */
export function checkJournalPath(path: string, mode: 'create' | 'existing'): void {
  if (lstatSync(dirname(path)).isSymbolicLink())
    throw new Error('Database directory must not be a symbolic link.')
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (file?.isSymbolicLink())
    throw new Error('Database path must not be a symbolic link.')
  if (mode === 'existing' && !file?.isFile())
    throw new Error('The Journal does not exist.')
}
