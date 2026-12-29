import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { reviewQueue } from './review-queue.ts'

const pull = {
  url: 'https://github.com/example/app/pull/42',
  headRefOid: 'a'.repeat(40),
  baseRefOid: 'b'.repeat(40),
  state: 'OPEN',
}
const owner = {
  ...pull,
  chat: 'batch 10',
  role: 'owner',
  decision: 'Check wording',
  protectedPaths: ['COPY.md'],
}
const follower = { ...pull, chat: 'batch 8', role: 'follow' }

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
      owner: 'batch 10',
      followers: ['batch 8'],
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
    { ...owner, chat: 'batch 8' },
  ])
  expect(row).toMatchObject({
    owner: null,
    action: 'Resolve competing owners.',
    chats: ['batch 10', 'batch 8'],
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
      owner: 'batch 10',
      followers: ['batch 8'],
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

it('shows outstanding batches in the same chat without duplicating its owner', () => {
  expect(reviewQueue([pull], [
    {
      ...owner,
      batches: ['8', '10'],
    },
  ])).toMatchObject([
    {
      owner: owner.chat,
      batches: ['8', '10'],
    },
  ])
})

it('distinguishes competing claims from follower chats even without a snapshot', () => {
  const other = { ...owner, chat: 'batch 9' }
  expect(reviewQueue([], [owner, follower, other])).toMatchObject([
    {
      ownerClaims: [owner.chat, other.chat],
      followers: [follower.chat],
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

it('names the broken handoff file when its JSON is valid but the revision is missing', ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), 'queue-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const bad = join(home, 'broken-handoff.json')
  writeFileSync(bad, JSON.stringify({ ...owner, headRefOid: null }))
  const result = runQueue(home, [pull], bad)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(bad)
})

it('replaces the same chat handoff when the repository casing changes', ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), 'queue-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  expect(runQueue(home, owner, 'record').status).toBe(0)
  expect(runQueue(home, {
    ...owner,
    url: owner.url.replace('app', 'App'),
    decision: 'Check dates',
  }, 'record').status).toBe(0)
  const dir = join(home, 'scratch/codex-review')
  const files = readdirSync(dir).map(name => join(dir, name))
  expect(JSON.parse(runQueue(home, [pull], ...files).stdout)).toMatchObject([
    { action: 'Check dates', owner: owner.chat },
  ])
})
