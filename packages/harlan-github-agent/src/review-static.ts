import type { Dirent } from 'node:fs'
import { Buffer } from 'node:buffer'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'

export type ReviewStaticRead = { _tag: 'Read', text: string, truncated: boolean, nextOffset?: number } | { _tag: 'Refused', reason: string }
export type ReviewStaticSearch = { _tag: 'Matches', matches: { path: string, line: number, text: string }[], truncated: boolean } | { _tag: 'Refused', reason: string }
export interface ReviewStaticSearchOptions {
  path?: unknown
  glob?: unknown
  regex?: unknown
}
export const REVIEW_READ_PAGE_BYTES = 64_000
const maximumSearchFileBytes = 1_000_000
const maximumFiles = 400
const maximumMatches = 60
const maximumEntries = 4000

type ParsedSearch
  = | {
    _tag: 'Ok'
    matcher: (line: string) => boolean
    path?: string
    globMatcher?: (relativePath: string) => boolean
  }
  | { _tag: 'Refused', reason: string }

function contained(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`)
}

function parseSearchQuery(input: unknown, options?: ReviewStaticSearchOptions): ParsedSearch {
  if (typeof input !== 'string' || input.length === 0 || input.length > 200)
    return { _tag: 'Refused', reason: 'Search requires 1 to 200 characters.' }
  if (options?.regex !== undefined && typeof options.regex !== 'boolean')
    return { _tag: 'Refused', reason: 'The regex option must be a boolean.' }
  let matcher: (line: string) => boolean
  if (options?.regex === true) {
    let expression: RegExp
    try {
      expression = new RegExp(input)
    }
    catch (error: unknown) {
      const detail = error instanceof Error
        ? error.message
        : String(error)
      return { _tag: 'Refused', reason: `Invalid search regular expression: ${detail}` }
    }
    matcher = line => expression.test(line)
  }
  else {
    matcher = line => line.includes(input)
  }
  let path: string | undefined
  if (options?.path !== undefined) {
    if (typeof options.path !== 'string' || options.path.length > 500 || isAbsolute(options.path))
      return { _tag: 'Refused', reason: 'Use a relative path inside the Review worktree.' }
    path = options.path
  }
  let globMatcher: ((relativePath: string) => boolean) | undefined
  if (options?.glob !== undefined) {
    if (typeof options.glob !== 'string' || options.glob.length === 0 || options.glob.length > 200)
      return { _tag: 'Refused', reason: 'The search glob must be 1 to 200 characters.' }
    const pattern = options.glob
    const hasSeparator = pattern.includes('/')
    globMatcher = (relativePath: string) => {
      const normalized = sep === '/'
        ? relativePath
        : relativePath.split(sep).join('/')
      return posix.matchesGlob(normalized, pattern)
        || (!hasSeparator && posix.matchesGlob(posix.basename(normalized), pattern))
    }
  }
  return {
    _tag: 'Ok',
    matcher,
    ...(path === undefined
      ? {}
      : { path }),
    ...(globMatcher === undefined
      ? {}
      : { globMatcher }),
  }
}

async function verifyNoSymlinks(root: string, target: string): Promise<{ _tag: 'Ok', kind: 'file' | 'directory' } | { _tag: 'Refused', reason: string }> {
  const rel = relative(root, target)
  const parts = rel === ''
    ? []
    : rel.split(sep)
  let component = root
  if (parts.length === 0) {
    const metadata = await lstat(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        return null
      throw error
    })
    if (metadata === null || metadata.isSymbolicLink() || !metadata.isDirectory())
      return { _tag: 'Refused', reason: 'The directory is missing or uses a symlink.' }
    return { _tag: 'Ok', kind: 'directory' }
  }
  let finalKind: 'file' | 'directory' | null = null
  for (const part of parts) {
    component = join(component, part)
    const metadata = await lstat(component).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        return null
      throw error
    })
    if (metadata === null || metadata.isSymbolicLink())
      return { _tag: 'Refused', reason: 'The file is missing or uses a symlink.' }
    if (component === target) {
      if (metadata.isFile())
        finalKind = 'file'
      else if (metadata.isDirectory())
        finalKind = 'directory'
      else
        return { _tag: 'Refused', reason: 'The file is missing or uses a symlink.' }
    }
  }
  return finalKind === null
    ? { _tag: 'Refused', reason: 'The file is missing or uses a symlink.' }
    : { _tag: 'Ok', kind: finalKind }
}

/** Run this reader inside the worker namespace. It never reads controller paths. */
export function createReviewStaticReader(workspace: string): {
  read: (path: unknown, offset?: unknown) => Promise<ReviewStaticRead>
  search: (text: unknown, options?: ReviewStaticSearchOptions) => Promise<ReviewStaticSearch>
} {
  const root = resolve(workspace)
  const readBounded = async (input: unknown, offset: unknown, maximumBytes: number): Promise<ReviewStaticRead> => {
    if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 32_000_000)
      return { _tag: 'Refused', reason: 'The read offset must be between 0 and 32000000 bytes.' }
    if (typeof input !== 'string' || input.length > 500 || isAbsolute(input))
      return { _tag: 'Refused', reason: 'Use a relative file path inside the Review worktree.' }
    const path = resolve(root, input)
    if (!contained(path, root))
      return { _tag: 'Refused', reason: 'The file path leaves the Review worktree.' }
    // Reject every symlink component. Recheck the opened descriptor before reading to close directory replacement races.
    const verified = await verifyNoSymlinks(root, path)
    if (verified._tag === 'Refused' || verified.kind !== 'file')
      return { _tag: 'Refused', reason: 'The file is missing or uses a symlink.' }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
      if (['ENOENT', 'ELOOP', 'EISDIR'].includes(error.code ?? ''))
        return null
      throw error
    })
    if (file === null)
      return { _tag: 'Refused', reason: 'The file is missing or uses a symlink.' }
    try {
      const openedPath = await realpath(`/proc/self/fd/${file.fd}`)
      const metadata = await file.stat()
      if (!contained(openedPath, root) || !metadata.isFile())
        return { _tag: 'Refused', reason: 'The opened file leaves the Review worktree.' }
      const startOffset = Number(offset)
      const targetBytes = Math.min(Math.max(0, metadata.size - startOffset), maximumBytes) + 1
      const bytes = Buffer.allocUnsafe(targetBytes)
      let totalRead = 0
      while (totalRead < targetBytes) {
        const { bytesRead } = await file.read(bytes, totalRead, targetBytes - totalRead, startOffset + totalRead)
        if (bytesRead === 0)
          break
        totalRead += bytesRead
      }
      let end = Math.min(totalRead, maximumBytes)
      while (end > 0 && end < totalRead && (bytes[end]! & 0xC0) === 0x80)
        end--
      return {
        _tag: 'Read',
        text: bytes.subarray(0, end).toString('utf8'),
        truncated: totalRead > end,
        ...(totalRead > end
          ? { nextOffset: startOffset + end }
          : {}),
      }
    }
    finally {
      await file.close()
    }
  }
  const read = async (input: unknown, offset: unknown = 0): Promise<ReviewStaticRead> =>
    readBounded(input, offset, REVIEW_READ_PAGE_BYTES)
  return {
    read,
    async search(input, options) {
      const parsed = parseSearchQuery(input, options)
      if (parsed._tag === 'Refused')
        return parsed
      const matches: { path: string, line: number, text: string }[] = []
      const collectMatches = (filePath: string, text: string): boolean => {
        const lines = text.split('\n')
        for (let index = 0; index < lines.length; index++) {
          if (parsed.matcher(lines[index]!)) {
            if (matches.length >= maximumMatches)
              return true
            matches.push({
              path: filePath,
              line: index + 1,
              text: lines[index]!.slice(0, 300),
            })
          }
        }
        return false
      }
      let startDirectory = ''
      if (parsed.path !== undefined && parsed.path !== '') {
        const target = resolve(root, parsed.path)
        if (!contained(target, root))
          return { _tag: 'Refused', reason: 'The search path leaves the Review worktree.' }
        const rel = relative(root, target)
        if (rel !== '' && rel.split(sep).some(part => part === '.git' || part === 'node_modules'))
          return { _tag: 'Refused', reason: 'Search cannot enter .git or node_modules.' }
        const verified = await verifyNoSymlinks(root, target)
        if (verified._tag === 'Refused')
          return verified
        if (verified.kind === 'file') {
          if (parsed.globMatcher !== undefined && !parsed.globMatcher(rel))
            return { _tag: 'Matches', matches: [], truncated: false }
          const result = await readBounded(rel, 0, maximumSearchFileBytes)
          if (result._tag === 'Refused')
            return result
          const hitMatchLimit = collectMatches(rel, result.text)
          return { _tag: 'Matches', matches, truncated: result.truncated || hitMatchLimit }
        }
        startDirectory = rel
      }
      const directories = [startDirectory]
      let files = 0
      let visitedDirectories = 0
      let visitedEntries = 0
      let truncated = false
      while (directories.length > 0 && visitedDirectories++ < maximumFiles && visitedEntries < maximumEntries && files < maximumFiles && matches.length < maximumMatches) {
        const directory = directories.shift()!
        const directoryHandle = await open(join(root, directory), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch((error: NodeJS.ErrnoException) => {
          if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code ?? ''))
            return null
          throw error
        })
        if (directoryHandle === null) {
          truncated = true
          continue
        }
        const entries = await (async () => {
          try {
            const descriptorPath = `/proc/self/fd/${directoryHandle.fd}`
            if (!contained(await realpath(descriptorPath), root))
              return null
            const entries: Dirent[] = []
            const cursor = await opendir(descriptorPath, { bufferSize: 32 })
            for await (const entry of cursor) {
              if (visitedEntries++ >= maximumEntries) {
                truncated = true
                break
              }
              entries.push(entry)
            }
            return entries
          }
          finally {
            await directoryHandle.close()
          }
        })()
        if (entries === null)
          return { _tag: 'Refused', reason: 'The search directory leaves the Review worktree.' }
        for (const entry of entries) {
          if (entry.name === '.git' || entry.name === 'node_modules' || entry.isSymbolicLink())
            continue
          const path = join(directory, entry.name)
          if (entry.isDirectory()) {
            if (directories.length < maximumFiles)
              directories.push(path)
            else
              truncated = true
            continue
          }
          if (!entry.isFile())
            continue
          if (parsed.globMatcher !== undefined && !parsed.globMatcher(path))
            continue
          if (++files > maximumFiles || matches.length >= maximumMatches) {
            truncated = true
            break
          }
          const result = await readBounded(path, 0, maximumSearchFileBytes)
          if (result._tag === 'Refused')
            continue
          truncated ||= result.truncated
          if (collectMatches(path, result.text)) {
            truncated = true
            break
          }
        }
      }
      return { _tag: 'Matches', matches, truncated: truncated || directories.length > 0 || matches.length >= maximumMatches }
    },
  }
}
