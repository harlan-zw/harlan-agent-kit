import type { ReviewProofAuthority, ReviewProofReceipt } from '../src/review-proof-authority.ts'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createReviewProof } from '../src/review-proof.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function fixture(maximumAttempts = 3) {
  const root = await mkdtemp(join(tmpdir(), 'review-proof-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  let attempts = 0
  const receipts: ReviewProofReceipt[] = []
  const authority: ReviewProofAuthority = {
    async reserve() {
      if (attempts >= maximumAttempts)
        return { _tag: 'Refused', reason: `The central Task already reserved all ${maximumAttempts} proofs.` }
      attempts += 1
      return { _tag: 'Reserved', reservationId: `reservation-${attempts}` }
    },
    async finish({ receipt }) {
      receipts.push(receipt)
    },
  }
  return {
    root,
    workspace,
    ledger: join(root, 'ledger'),
    authority,
    receipts,
  }
}

it('reserves up to three invocations across concurrent calls and controller restarts and refuses the fourth', async () => {
  const { workspace, ledger, authority, receipts } = await fixture(3)
  const launched: string[] = []
  const options = {
    workspace,
    ledger,
    authority,
    taskId: 'review-task',
    headSha: 'a'.repeat(40),
    now: () => new Date('2026-10-07T00:00:00Z'),
    launch: async (input: { sourcePath: string }) => {
      launched.push(await readFile(input.sourcePath, 'utf8'))
      return { _tag: 'Exited' as const, exitCode: 1, output: 'split bytes lost' }
    },
  }
  const proof = createReviewProof(options)
  const concurrent = await Promise.all([
    proof.run({ planId: 'node-typescript', source: 'throw new Error("attempt 1")' }),
    proof.run({ planId: 'node-typescript', source: 'throw new Error("attempt 2")' }),
  ])
  expect(concurrent.filter(value => value._tag === 'Finished')).toHaveLength(2)
  const third = await createReviewProof(options).run({ planId: 'node-typescript', source: 'throw new Error("attempt 3")' })
  expect(third._tag).toBe('Finished')
  const fourth = await createReviewProof(options).run({ planId: 'node-typescript', source: 'console.log("attempt 4")' })
  expect(fourth._tag).toBe('Refused')
  expect(launched).toHaveLength(3)
  expect(receipts).toHaveLength(3)
})

it('refuses arbitrary commands and oversized source before any invocation', async () => {
  const { workspace, ledger, authority } = await fixture()
  let launches = 0
  const proof = createReviewProof({
    workspace,
    ledger,
    authority,
    taskId: 'review-task',
    headSha: 'a'.repeat(40),
    now: () => new Date('2026-10-07T00:00:00Z'),
    launch: async () => {
      launches += 1
      return { _tag: 'Exited' as const, exitCode: 0, output: '' }
    },
  })
  expect((await proof.run({ planId: 'bash', source: 'cat /etc/passwd' }))._tag).toBe('Refused')
  expect((await proof.run({
    planId: 'node-typescript',
    source: 'x'.repeat(20_001),
  }))._tag).toBe('Refused')
  expect(launches).toBe(0)
})

it('binds the receipt to immutable source and retains signal failure', async () => {
  const { workspace, ledger, authority } = await fixture()
  const proof = createReviewProof({
    workspace,
    ledger,
    authority,
    taskId: 'review-task',
    headSha: 'a'.repeat(40),
    now: () => new Date('2026-10-07T00:00:00Z'),
    launch: async ({ sourcePath }) => {
      expect(await readFile(sourcePath, 'utf8')).toBe('while (true) {}')
      return { _tag: 'Signaled' as const, signal: 'SIGKILL' as const, output: 'timed out' }
    },
  })
  const result = await proof.run({ planId: 'node-typescript', source: 'while (true) {}' })
  expect(result._tag).toBe('Finished')
  expect(JSON.stringify(result)).toContain('SIGKILL')
  expect(JSON.stringify(result)).toContain('a'.repeat(40))
})
