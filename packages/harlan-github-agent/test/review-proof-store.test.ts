import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { createReviewProofAuthority } from '../src/review-proof-controller.ts'
import { createReviewProofStore } from '../src/review-proof-store.ts'
import { openJournalStore } from '../src/store.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: ReturnType<typeof openJournalStore>[] = []
const roots: string[] = []
const at = '2026-10-07T00:00:00.000Z'
afterEach(() => {
  stores.splice(0).forEach(store => store.close())
  roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }))
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'review-proof-store-'))
  roots.push(root)
  const path = join(root, 'journal.sqlite')
  const store = openJournalStore(path)
  stores.push(store)
  store.syncRepositories([
    repositoryMapping(),
  ], at)
  const item = pullRequestItem({
    mergeState: 'clean',
    headSha: 'd'.repeat(40),
  })
  store.recordObservation({
    externalId: 'proof',
    observedAt: at,
    source: 'poll',
    subject: item,
  })
  const task = store.claimNextAdversarialReviewTask('reviewer', at, 60_000)!
  const ownership = {
    taskId: task.id,
    headSha: item.headSha,
    workerId: task.state.workerId,
    fence: task.state.fence,
  }
  const request = {
    ...ownership,
    sourceSha256: 'a'.repeat(64),
    startedAt: at,
    at,
  }
  return {
    path,
    store,
    item,
    ownership,
    request,
  }
}

it('allows up to three reservations across controller restart, records each receipt, and refuses the fourth', () => {
  const { path, store, request } = fixture()
  const first = store.reserveReviewProof(request)
  const second = store.reserveReviewProof({
    ...request,
    sourceSha256: 'b'.repeat(64),
  })
  expect(first._tag).toBe('Reserved')
  expect(second._tag).toBe('Reserved')
  const restarted = openJournalStore(path)
  stores.push(restarted)
  const third = restarted.reserveReviewProof({
    ...request,
    sourceSha256: 'c'.repeat(64),
  })
  expect(third._tag).toBe('Reserved')
  expect(restarted.reserveReviewProof(request)._tag).toBe('Refused')
  if (first._tag !== 'Reserved' || second._tag !== 'Reserved' || third._tag !== 'Reserved')
    throw new Error('Expected three reservations.')
  expect(new Set([first.reservationId, second.reservationId, third.reservationId]).size).toBe(3)
  const firstReceipt = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: request.sourceSha256,
    startedAt: at,
    outcome: { _tag: 'Exited' as const, exitCode: 1, output: 'typo in import' },
  }
  const thirdReceipt = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: 'c'.repeat(64),
    startedAt: at,
    outcome: { _tag: 'Exited' as const, exitCode: 1, output: 'actual failure' },
  }
  expect(restarted.finishReviewProof({ ...request, reservationId: first.reservationId, receipt: firstReceipt })).toBe(true)
  expect(restarted.getReviewProofReceipt(request.taskId)).toEqual(firstReceipt)
  expect(restarted.finishReviewProof({ ...request, reservationId: third.reservationId, receipt: thirdReceipt })).toBe(true)
  expect(restarted.getReviewProofReceipt(request.taskId)).toEqual(thirdReceipt)
  expect(restarted.getReviewProofReceipts(request.taskId)).toEqual([firstReceipt, thirdReceipt])
  expect(restarted.finishReviewProof({ ...request, reservationId: third.reservationId, receipt: thirdReceipt })).toBe(false)
})

it('rejects wrong head, wrong fence, expired lease and changed current head', () => {
  const { store, request, item } = fixture()
  expect(store.reserveReviewProof({
    ...request,
    headSha: 'b'.repeat(40),
  })._tag).toBe('Refused')
  expect(store.reserveReviewProof({ ...request, fence: request.fence + 1 })._tag).toBe('Refused')
  expect(store.reserveReviewProof({ ...request, at: '2026-10-07T00:01:00.000Z' })._tag).toBe('Refused')
  store.recordObservation({
    externalId: 'new-head',
    observedAt: '2026-10-07T00:00:01.000Z',
    source: 'poll',
    subject: {
      ...item,
      headSha: 'c'.repeat(40),
    },
  })
  expect(store.reserveReviewProof(request)._tag).toBe('Refused')
})

it('keeps disconnected or expired reservations spent and rejects fabricated receipt identity', () => {
  const { store, request } = fixture()
  const first = store.reserveReviewProof(request)
  if (first._tag !== 'Reserved')
    throw new Error('Expected reservation.')
  const receipt = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: request.sourceSha256,
    startedAt: at,
    outcome: { _tag: 'TimedOut' as const, output: 'bounded timeout' },
  }
  expect(store.finishReviewProof({
    ...request,
    reservationId: first.reservationId,
    receipt: {
      ...receipt,
      sourceSha256: 'b'.repeat(64),
    },
  })).toBe(false)
  expect(store.finishReviewProof({
    ...request,
    at: '2026-10-07T00:01:00.000Z',
    reservationId: first.reservationId,
    receipt,
  })).toBe(false)
  expect(store.reserveReviewProof(request)._tag).toBe('Reserved')
  expect(store.reserveReviewProof(request)._tag).toBe('Reserved')
  expect(store.reserveReviewProof(request)._tag).toBe('Refused')
  expect(store.getReviewProofReceipt(request.taskId)).toBeNull()
})

it('binds trusted callbacks to their captured owner, enforces three attempts, and rejects pass claims or oversized output', async () => {
  const { store, request, ownership } = fixture()
  const authority = createReviewProofAuthority(store, () => new Date(at))(ownership)
  const reservation = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: request.sourceSha256,
    startedAt: at,
  }
  expect((await authority.reserve({ ...reservation, taskId: 'another-task' }))._tag).toBe('Refused')
  const first = await authority.reserve(reservation)
  if (first._tag !== 'Reserved')
    throw new Error('Expected reservation.')
  const receipt = {
    ...reservation,
    outcome: { _tag: 'Exited' as const, exitCode: 1, output: 'real process failure' },
  }
  await expect(authority.finish({
    reservationId: first.reservationId,
    receipt: {
      ...receipt,
      outcome: {
        ...receipt.outcome,
        output: 'x'.repeat(12_001),
      },
    },
  })).rejects.toThrow('output is invalid')
  await expect(authority.finish({
    reservationId: first.reservationId,
    receipt: { ...receipt, pass: true } as typeof receipt,
  })).rejects.toThrow('receipt is invalid')
  await authority.finish({ reservationId: first.reservationId, receipt })

  const second = await authority.reserve(reservation)
  if (second._tag !== 'Reserved')
    throw new Error('Expected second reservation.')
  const secondReceipt = {
    ...reservation,
    outcome: { _tag: 'Exited' as const, exitCode: 0, output: 'second attempt' },
  }
  await authority.finish({ reservationId: second.reservationId, receipt: secondReceipt })

  const third = await authority.reserve(reservation)
  if (third._tag !== 'Reserved')
    throw new Error('Expected third reservation.')
  const thirdReceipt = {
    ...reservation,
    outcome: { _tag: 'Exited' as const, exitCode: 1, output: 'third attempt' },
  }
  await authority.finish({ reservationId: third.reservationId, receipt: thirdReceipt })

  expect(await authority.reserve(reservation)).toEqual({
    _tag: 'Refused',
    reason: 'This Review already spent all 3 proof invocations.',
    receipt: thirdReceipt,
  })
})

it('rejects the old worker fence after takeover and keeps its disconnected attempt spent', () => {
  const { store, request } = fixture()
  const reserved = store.reserveReviewProof(request)
  if (reserved._tag !== 'Reserved')
    throw new Error('Expected reservation.')
  const takeoverAt = '2026-10-07T00:01:01.000Z'
  const next = store.claimNextAdversarialReviewTask('replacement', takeoverAt, 60_000)!
  expect(next.id).toBe(request.taskId)
  expect(next.state.fence).toBeGreaterThan(request.fence)
  const receipt = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: request.sourceSha256,
    startedAt: at,
    outcome: { _tag: 'Exited' as const, exitCode: 0, output: 'late result' },
  }
  expect(store.finishReviewProof({
    ...request,
    at: takeoverAt,
    reservationId: reserved.reservationId,
    receipt,
  })).toBe(false)
  const replacementRequest = {
    ...request,
    workerId: next.state.workerId,
    fence: next.state.fence,
    at: takeoverAt,
  }
  expect(store.reserveReviewProof(replacementRequest)._tag).toBe('Reserved')
  expect(store.reserveReviewProof(replacementRequest)._tag).toBe('Reserved')
  expect(store.reserveReviewProof(replacementRequest)._tag).toBe('Refused')
  expect(store.getReviewProofReceipt(request.taskId)).toBeNull()
})

it('migrates legacy single-attempt review_proof_reservations tables without losing existing receipts', () => {
  const { path, request } = fixture()
  stores.pop()!.close()
  const legacyReceipt = {
    taskId: request.taskId,
    headSha: request.headSha,
    sourceSha256: request.sourceSha256,
    startedAt: at,
    outcome: { _tag: 'Exited' as const, exitCode: 1, output: 'legacy attempt' },
  }
  const raw = new DatabaseSync(path)
  try {
    raw.exec('DROP TABLE review_proof_reservations')
    raw.exec(`CREATE TABLE review_proof_reservations (
      task_id TEXT PRIMARY KEY REFERENCES worker_tasks(id), reservation_id TEXT NOT NULL UNIQUE,
      head_sha TEXT NOT NULL, worker_id TEXT NOT NULL, fence INTEGER NOT NULL,
      source_sha256 TEXT NOT NULL, started_at TEXT NOT NULL, receipt TEXT
    )`)
    raw.prepare(`INSERT INTO review_proof_reservations
      (task_id,reservation_id,head_sha,worker_id,fence,source_sha256,started_at,receipt)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      request.taskId,
      'legacy-reservation',
      request.headSha,
      request.workerId,
      request.fence,
      request.sourceSha256,
      at,
      JSON.stringify(legacyReceipt),
    )
    const migrated = createReviewProofStore(raw)
    expect(migrated.getReviewProofReceipt(request.taskId)).toEqual(legacyReceipt)
    expect(migrated.reserveReviewProof(request)._tag).toBe('Reserved')
    expect(migrated.reserveReviewProof(request)._tag).toBe('Reserved')
    expect(migrated.reserveReviewProof(request)).toEqual({
      _tag: 'Refused',
      reason: 'This Review already spent all 3 proof invocations.',
      receipt: legacyReceipt,
    })
  }
  finally {
    raw.close()
  }
})
