import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a pull request record.')
  return value as Record<string, unknown>
}

function line(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))
    throw new Error('Expected a non-empty line.')
  return value.trim()
}

function sha(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value))
    throw new Error('Supply the full revision SHA.')
  return value
}

function pullUrl(row: Record<string, unknown>) {
  const url = line(row.url).toLowerCase()
  if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(url))
    throw new Error('Use the canonical GitHub pull request URL.')
  return url
}

function revision(row: Record<string, unknown>) {
  return {
    url: pullUrl(row),
    headRefOid: sha(row.headRefOid),
    baseRefOid: sha(row.baseRefOid),
  }
}

function snapshot(input: unknown) {
  const row = record(input)
  if (row.state === 'UNAVAILABLE') {
    return {
      url: pullUrl(row),
      state: 'UNAVAILABLE' as const,
    }
  }
  const current = revision(row)
  switch (row.state) {
    case 'OPEN':
    case 'CLOSED':
      return { ...current, state: row.state } as const
    case 'MERGED':
      return {
        ...current,
        state: row.state,
        mergeCommit: sha(record(row.mergeCommit).oid),
      } as const
    default:
      throw new Error('Refresh the pull request state.')
  }
}

function handoff(input: unknown) {
  const row = record(input)
  const batches = row.batches === undefined
    ? []
    : row.batches
  if (!Array.isArray(batches))
    throw new TypeError('Supply the linked batches as a list.')
  const link = {
    batches: batches.map(line),
    ...revision(row),
    session: line(row.session),
  }
  if (row.role === 'follow')
    return { ...link, role: 'follow' as const }
  if (row.role !== 'owner' || !Array.isArray(row.protectedPaths))
    throw new Error('Supply the owner decision and protected paths or follow the existing owner.')
  return {
    ...link,
    role: 'owner' as const,
    decision: line(row.decision),
    protectedPaths: row.protectedPaths.map(line),
  }
}

export function reviewQueue(snapshots: unknown, handoffs: unknown) {
  if (!Array.isArray(snapshots) || !Array.isArray(handoffs))
    throw new TypeError('Supply arrays of GitHub snapshots and session handoffs.')
  const pulls = new Map<string, ReturnType<typeof snapshot>>()
  for (const input of snapshots) {
    const pull = snapshot(input)
    if (pulls.has(pull.url))
      throw new Error(`Supply one current snapshot for ${pull.url}.`)
    pulls.set(pull.url, pull)
  }
  const links = handoffs.map(handoff)
  const urls = new Set([
    ...pulls.keys(),
    ...links.map(link => link.url),
  ])
  return Array.from(urls, (url) => {
    const pull = pulls.get(url)
    const related = links.filter(link => link.url === url)
    const sessions = [
      ...new Set(related.map(link => link.session)),
    ]
    const owners = related.filter(link => link.role === 'owner')
    const owner = owners.length === 1
      ? owners[0]
      : undefined
    const group = {
      url,
      sessions,
      owner: owner?.session ?? null,
      batches: [
        ...new Set(related.flatMap(link => link.batches)),
      ],
      ownerClaims: owners.map(link => link.session),
      followers: [
        ...new Set(related.filter(link => link.role === 'follow').map(link => link.session)),
      ],
    }
    if (!pull || pull.state === 'UNAVAILABLE')
      return { ...group, action: 'Refresh GitHub state.' }
    const current = {
      ...group,
      ...pull,
    }
    if (pull.state === 'CLOSED')
      return { ...current, action: 'Closed without merge.' }
    if (!owner) {
      return {
        ...current,
        action: owners.length ? 'Resolve competing owners.' : 'Identify the owning session.',
      }
    }
    if (pull.state === 'MERGED')
      return { ...current, action: 'Verify delivery.' }
    if (owner.headRefOid !== pull.headRefOid || owner.baseRefOid !== pull.baseRefOid)
      return { ...current, action: 'Revision changed. Review again.' }
    return { ...current, action: owner.decision, protectedPaths: owner.protectedPaths }
  })
}

function recordHandoff(input: unknown) {
  const link = handoff(input)
  const dir = join(homedir(), 'scratch', 'pr-review')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(JSON.stringify([link.url, link.session])).digest('hex')
  const tmp = join(dir, `.handoff.${randomUUID()}`)
  writeFileSync(tmp, JSON.stringify(link), { flag: 'wx', mode: 0o600 })
  const path = join(dir, `${key}.json`)
  renameSync(tmp, path)
  return path
}

function readHandoff(file: string) {
  try {
    return handoff(JSON.parse(readFileSync(file, 'utf8')))
  }
  catch (cause) {
    throw new Error(`Check the handoff in ${file}.`, { cause })
  }
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  const input: unknown = JSON.parse(readFileSync(0, 'utf8'))
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === 'record')
    process.stdout.write(`${recordHandoff(input)}\n`)
  else
    process.stdout.write(`${JSON.stringify(reviewQueue(input, args.map(readHandoff)), null, 2)}\n`)
}
