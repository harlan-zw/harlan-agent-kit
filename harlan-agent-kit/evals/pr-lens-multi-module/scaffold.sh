#!/usr/bin/env bash
set -e
mkdir -p server/utils
cat > server/utils/d1-provisioner.ts <<'TS'
export interface Env {
  CF: { createDatabase: (name: string) => Promise<{ ok: boolean, id: string }> }
}

export async function provisionUserDb(userId: string, env: Env): Promise<string> {
  const r = await env.CF.createDatabase(`gsc-user-${userId}`)
  if (!r.ok)
    throw new Error(`Failed to provision D1 database for ${userId}`)
  return r.id
}
TS
cat > server/utils/sync-runner.ts <<'TS'
export interface SyncJob {
  userId: string
  siteUrl: string
}

export type SyncResult = { _tag: 'Ok' } | { _tag: 'Err', reason: string }

export async function runSync(_job: SyncJob, _dbId: string): Promise<SyncResult> {
  return { _tag: 'Ok' }
}
TS
cat > server/utils/job-dispatcher.ts <<'TS'
import type { Env } from './d1-provisioner'
import type { SyncJob, SyncResult } from './sync-runner'
import { provisionUserDb } from './d1-provisioner'
import { runSync } from './sync-runner'

export async function dispatch(job: SyncJob, env: Env): Promise<SyncResult> {
  const dbId = await provisionUserDb(job.userId, env)
  return runSync(job, dbId)
}
TS
cat > server/utils/job-consumer.ts <<'TS'
import type { Env } from './d1-provisioner'
import type { SyncJob } from './sync-runner'
import { dispatch } from './job-dispatcher'

export interface QueueMessage {
  body: SyncJob
  ack: () => void
  retry: () => void
}

export async function processJobBatch(batch: { messages: QueueMessage[] }, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const res = await dispatch(msg.body, env)
    if (res._tag === 'Err')
      throw new Error(`Sync failed: ${res.reason}`)
    msg.ack()
  }
}
TS
git init -q -b main
git config user.email eval@example.com
git config user.name Eval
git add -A
git commit -qm "chore: add the sync path"

cat > server/utils/d1-provisioner.ts <<'TS'
export interface Env {
  CF: { createDatabase: (name: string) => Promise<{ ok: boolean, id: string }> }
}

export type ProvisionResult = { _tag: 'Ok', value: string } | { _tag: 'Err', reason: 'cf-api' }

export async function provisionUserDb(userId: string, env: Env): Promise<ProvisionResult> {
  const r = await env.CF.createDatabase(`gsc-user-${userId}`)
  if (!r.ok)
    return { _tag: 'Err', reason: 'cf-api' }
  return { _tag: 'Ok', value: r.id }
}
TS
cat > server/utils/job-dispatcher.ts <<'TS'
import type { Env } from './d1-provisioner'
import type { SyncJob, SyncResult } from './sync-runner'
import { provisionUserDb } from './d1-provisioner'
import { runSync } from './sync-runner'

export async function dispatch(job: SyncJob, env: Env): Promise<SyncResult> {
  const db = await provisionUserDb(job.userId, env)
  if (db._tag === 'Err')
    return { _tag: 'Err', reason: 'provision' }
  return runSync(job, db.value)
}
TS
cat > server/utils/job-consumer.ts <<'TS'
import type { Env } from './d1-provisioner'
import type { SyncJob } from './sync-runner'
import { dispatch } from './job-dispatcher'

export interface QueueMessage {
  body: SyncJob
  ack: () => void
  retry: () => void
}

export async function processJobBatch(batch: { messages: QueueMessage[] }, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const res = await dispatch(msg.body, env)
    if (res._tag === 'Err')
      msg.retry()
    else
      msg.ack()
  }
}
TS
