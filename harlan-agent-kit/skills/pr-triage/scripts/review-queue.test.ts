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
