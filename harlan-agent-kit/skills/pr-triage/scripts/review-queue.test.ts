import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { reviewQueue } from './review-queue.ts'

const pull = {
  url: 'https://github.com/example/app/pull/42',
  headRefOid: 'a'.repeat(40),
  baseRefOid: 'b'.repeat(40),
  state: 'OPEN',
}
const owner = {
  ...pull,
  session: 'alpha/42',
  role: 'owner',
  decision: 'Check wording',
  protectedPaths: ['COPY.md'],
}
const follower = { ...pull, session: 'bravo/42', role: 'follow' }

it('routes one decision to the owner and keeps other batches and repositories distinct', () => {
  const other = { ...pull, url: 'https://github.com/example/ui/pull/42' }
  expect(reviewQueue([pull, other], [
    follower,
    {
      ...owner,
      url: owner.url.replace('app', 'App'),
    },
    follower,
  ])).toMatchObject([
    {
      url: pull.url,
      owner: 'alpha/42',
      followers: ['bravo/42'],
      action: 'Check wording',
      protectedPaths: ['COPY.md'],
    },
    { url: other.url, owner: null },
  ])
})

it.each(['headRefOid', 'baseRefOid'])('drops the old decision after a change to %s', (key) => {
  const [row] = reviewQueue([
    {
      ...pull,
      [key]: 'f'.repeat(40),
    },
  ], [owner])
  expect(row.action).toMatch(/review again/i)
})

it('withholds conflicting handoffs until one owner remains', () => {
  const [row] = reviewQueue([pull], [
    owner,
    { ...owner, session: 'bravo/42' },
  ])
  expect(row).toMatchObject({
    owner: null,
    action: 'Resolve competing owners.',
    sessions: ['alpha/42', 'bravo/42'],
  })
})

it('keeps a missing snapshot visible without carrying forward its decision', () => {
  expect(reviewQueue([], [owner])).toMatchObject([
    { url: pull.url, action: 'Refresh GitHub state.' },
  ])
})

it('routes one merge commit for delivery verification across all linked batches', () => {
  const mergeCommit = {
    oid: 'c'.repeat(40),
  }
  expect(reviewQueue([
    { ...pull, state: 'MERGED', mergeCommit },
  ], [owner, follower])).toMatchObject([
    {
      owner: 'alpha/42',
      followers: ['bravo/42'],
      action: 'Verify delivery.',
      mergeCommit: mergeCommit.oid,
    },
  ])
})

it('rejects an invalid revision instead of matching it', () => {
  expect(() => reviewQueue([pull], [
    { ...owner, headRefOid: 'bad' },
  ])).toThrow(/revision/i)
})

it('shows outstanding batches in the same session without duplicating its owner', () => {
  expect(reviewQueue([pull], [
    {
      ...owner,
      batches: ['8', '10'],
    },
  ])).toMatchObject([
    {
      owner: owner.session,
      batches: ['8', '10'],
    },
  ])
})

it('distinguishes competing claims from follower sessions even without a snapshot', () => {
  const other = { ...owner, session: 'third/42' }
  expect(reviewQueue([], [owner, follower, other])).toMatchObject([
    {
      ownerClaims: [owner.session, other.session],
      followers: [follower.session],
    },
  ])
})

it('keeps explicitly requested pulls when GitHub is unavailable before any handoff', () => {
  expect(reviewQueue([
    { url: pull.url, state: 'UNAVAILABLE' },
  ], [])).toMatchObject([
    { url: pull.url, action: 'Refresh GitHub state.' },
  ])
})

function queueHome() {
  const home = mkdtempSync(join(tmpdir(), 'queue-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  return home
}

function runQueue(home: string, input: unknown, ...args: string[]) {
  return spawnSync(process.execPath, [
    '--experimental-strip-types',
    fileURLToPath(new URL('./review-queue.ts', import.meta.url)),
    ...args,
  ], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
    input: JSON.stringify(input),
  })
}

it('names the broken handoff file when its JSON is valid but the revision is missing', () => {
  const home = queueHome()
  const bad = join(home, 'broken-handoff.json')
  writeFileSync(bad, JSON.stringify({ ...owner, headRefOid: null }))
  const result = runQueue(home, [pull], bad)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(bad)
})

it('updates one session across repository casing changes and keeps the other agent’s handoff', () => {
  const home = queueHome()
  expect(runQueue(home, owner, 'record').status).toBe(0)
  expect(runQueue(home, follower, 'record').status).toBe(0)
  expect(runQueue(home, {
    ...owner,
    url: owner.url.replace('app', 'App'),
    decision: 'Check dates',
  }, 'record').status).toBe(0)
  const dir = join(home, 'scratch/pr-review')
  const files = readdirSync(dir).map(name => join(dir, name))
  expect(JSON.parse(runQueue(home, [pull], ...files).stdout)).toMatchObject([
    {
      action: 'Check dates',
      owner: owner.session,
      followers: [follower.session],
    },
  ])
})

it('reads the queue through a symlinked Skill directory', () => {
  const home = queueHome()
  const skill = join(home, 'pr-triage')
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), skill, 'dir')
  const result = spawnSync(process.execPath, [
    '--experimental-strip-types',
    join(skill, 'scripts/review-queue.ts'),
  ], {
    encoding: 'utf8',
    input: JSON.stringify([pull]),
  })
  expect(result.status).toBe(0)
  expect(result.stdout).toContain(pull.url)
})

const merged = {
  ...pull,
  state: 'MERGED',
  mergeCommit: {
    oid: 'c'.repeat(40),
  },
}

it('completes each linked batch once and leaves other revisions and pull requests alone', () => {
  const home = queueHome()
  const records = [
    {
      ...owner,
      batches: ['8'],
    },
    {
      ...follower,
      batches: ['8', '10'],
    },
    {
      ...owner,
      session: 'other',
      baseRefOid: 'd'.repeat(40),
    },
    {
      ...owner,
      url: pull.url.replace('app', 'ui'),
    },
  ]
  const paths = records.map(item => runQueue(home, item, 'record').stdout.trim())
  const finish = () => runQueue(home, merged, 'complete', 'VERIFIED', merged.mergeCommit.oid)
  const result = JSON.parse(finish().stdout)
  expect(result.sessions.toSorted()).toEqual([owner.session, follower.session])
  expect(result.batches.toSorted()).toEqual(['10', '8'])
  expect(paths.map(path => existsSync(path))).toEqual([false, false, true, true])
  expect(JSON.parse(finish().stdout)).toEqual(result)
})

it('recovers the receipt with late batches only for the same merge and revision', () => {
  const home = queueHome()
  const finish = (snapshot = merged) => JSON.parse(runQueue(home, snapshot, 'complete', 'VERIFIED', snapshot.mergeCommit.oid).stdout)
  runQueue(home, {
    ...owner,
    batches: ['8'],
  }, 'record')
  finish()
  runQueue(home, {
    ...follower,
    batches: ['8', '10'],
  }, 'record')
  expect(finish()).toMatchObject({
    sessions: [owner.session, follower.session],
    batches: ['8', '10'],
  })
  expect(finish({
    ...merged,
    headRefOid: 'd'.repeat(40),
  }).sessions).toEqual([])
  expect(finish({
    ...merged,
    mergeCommit: {
      oid: 'e'.repeat(40),
    },
  }).sessions).toEqual([])
})

it('keeps the handoff if the receipt cannot be saved', () => {
  const home = queueHome()
  const path = runQueue(home, owner, 'record').stdout.trim()
  writeFileSync(join(home, 'scratch/pr-review/completed'), 'unavailable')
  const result = runQueue(home, merged, 'complete', 'VERIFIED', merged.mergeCommit.oid)
  expect(result.status).not.toBe(0)
  expect(existsSync(path)).toBe(true)
})

it.each([
  [merged, 'BLOCKED', merged.mergeCommit.oid],
  [merged, 'PARTIAL', merged.mergeCommit.oid],
  [
    merged,
    'VERIFIED',
    'f'.repeat(40),
  ],
  [pull, 'VERIFIED', merged.mergeCommit.oid],
] as const)('keeps handoffs without verified delivery of the exact merge (case %#)', (snapshot, status, sha) => {
  const home = queueHome()
  const path = runQueue(home, owner, 'record').stdout.trim()
  const result = runQueue(home, snapshot, 'complete', status, sha)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('Supply verified delivery of the current merge commit.')
  expect(existsSync(path)).toBe(true)
})

it('preserves a concurrent replacement with a newer head in the same session', async () => {
  const home = queueHome()
  const path = runQueue(home, owner, 'record').stdout.trim()
  const newer = {
    ...owner,
    headRefOid: 'd'.repeat(40),
    decision: 'Check new wording',
  }
  const snapshot = join(home, 'snapshot.json')
  writeFileSync(snapshot, JSON.stringify(merged))
  const fd = openSync(snapshot, 'r')
  const finish = spawn(process.execPath, [
    '--experimental-strip-types',
    fileURLToPath(new URL('./review-queue.ts', import.meta.url)),
    'complete',
    'VERIFIED',
    merged.mergeCommit.oid,
  ], {
    env: { ...process.env, HOME: home },
    stdio: [fd, 'ignore', 'inherit'],
  })
  closeSync(fd)
  const exit = once(finish, 'close')
  expect(runQueue(home, newer, 'record').status).toBe(0)
  expect((await exit)[0]).toBe(0)
  expect(JSON.parse(runQueue(home, [newer], path).stdout)).toMatchObject([
    { action: newer.decision },
  ])
})
