import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import { parseTimelineHistory, timelineSections } from '../dashboard/app/utils/timeline.ts'
import { createAgentApp, openJournalStore } from '../src/index.ts'
import { createTerminalControllerObserver } from '../src/terminal-controller-observer.ts'
import { createTerminalManager, createTerminalServer } from '../src/terminal.ts'
import { dashboardSnapshot, pullRequestItem, repositoryMapping } from './fixtures.ts'

const cleanup: (() => Promise<void>)[] = []
// Each restart probe opens a fresh client connection. Existing transports may close during an API restart.
function request(url: string, options?: Parameters<typeof fetch>[1]) {
  const headers = new Headers(options?.headers)
  headers.set('connection', 'close')
  return fetch(url, { ...options, headers })
}
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})
it('pairs once, reads controller Timeline history, and preserves authentication across API restart', async () => {
  const root = join(homedir(), 'scratch')
  await mkdir(root, { recursive: true })
  const directory = await mkdtemp(join(root, 'terminal-server-test-'))
  await writeFile(
    join(directory, 'index.html'),
    '<!doctype html><title>Terminal proof</title><script>window.bootstrap=true</script>',
  )
  const manager = await createTerminalManager({
    directory,
    bootId: 'boot',
    hostLabel: 'Fixture',
    controller: true,
    controllerReadOnly: true,
    projects: [],
    providers: {
      codex: { executable: '/missing', argv: [], available: false },
      claude: { executable: '/missing', argv: [], available: false },
      opencode: { executable: '/missing', argv: [], available: false },
    },
    artifact: {
      entry: '/artifact',
      digest: 'digest',
      wasm: '/wasm',
      wasmDigest: 'wasm',
      claimScript: '/claim',
      claimDigest: 'claim-digest',
    },
    admissionCli: '/capacity',
    claimScript: '/claim',
    memoryGiB: 1,
    admission: {
      completedReceipt: async () => ({ _tag: 'Missing' }),
      status: async () => ({ _tag: 'Unavailable', reason: 'Fixture' }),
      capacity: async () => ({ _tag: 'Unavailable', reason: 'Fixture' }),
      reserve: async () => ({ _tag: 'Unavailable', reason: 'Fixture' }),
      bind: async () => ({ _tag: 'Missing' }),
      reconcile: async () => ({ _tag: 'Empty' }),
      release: async () => ({ _tag: 'Empty' }),
      cancel: async () => ({ _tag: 'Empty' }),
    },
    processHost: {
      inspect: async () => {
        throw new Error('Unexpected process inspection')
      },
      start: async () => {
        throw new Error('Unexpected provider launch')
      },
      stop: async () => 'Unknown',
    },
    recoverWorktree: async () => null,
    releaseWorktree: async () => {},
    renewWorktree: async () => {},
    ready: async () => false,
    now: () => new Date(),
    log: () => {},
  })
  const origin = 'http://localhost:43627'
  const now = '2026-11-21T12:00:00.000Z'
  const store = openJournalStore(':memory:', true)
  cleanup.push(async () => store.close())
  store.syncRepositories([
    repositoryMapping(),
  ], now)
  store.setRepositoryWritesEnabled('harlan-zw/example', true)
  store.recordPollObservation({
    observedAt: now,
    subject: pullRequestItem(),
  })
  const task = store.claimNextConflictTask('worker', '2026-11-21T09:00:00.000Z', 3_600_000)
  if (!task)
    throw new Error('Expected a conflict Task')
  store.completeTask({
    taskId: task.id,
    workerId: 'worker',
    fence: task.state.fence,
    at: '2026-11-21T09:20:00.000Z',
    evidence: 'Resolved.',
  })
  const controllerOrigin = 'https://controller.example'
  const controller = createAgentApp({
    allowedOrigin: controllerOrigin,
    dashboardPassword: 'fixture-controller-password',
    now: () => new Date(now),
    store,
  })
  const observer = createTerminalControllerObserver({
    origin: controllerOrigin,
    password: 'fixture-controller-password',
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers)
      headers.set('host', new URL(String(url)).host)
      return controller.request(String(url), { ...init, headers })
    },
    log: () => {},
  })
  const options = {
    manager,
    observer,
    origin,
    staticDirectory: directory,
    now: Date.now,
    log: () => {},
  }
  let api = createTerminalServer(options)
  await new Promise<void>(resolve =>
    api.server.listen(43627, '127.0.0.1', resolve),
  )
  cleanup.push(async () => {
    await api.close()
    manager.close()
    await rm(directory, { recursive: true })
  })
  const home = await request(origin)
  expect(home.headers.get('content-type')).toBe('text/html; charset=utf-8')
  const html = await home.text()
  expect(html).toContain('<title>Terminal proof</title>')
  const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1]
  expect(nonce).toBeTruthy()
  expect(home.headers.get('content-security-policy')).toContain(
    `'nonce-${nonce}'`,
  )
  expect((await request(`${origin}/api/terminal/capabilities`)).status).toBe(
    401,
  )
  const historyUrl = `${origin}/api/maintenance/timeline?from=2026-11-21T08:00:00.000Z&to=2026-11-21T13:00:00.000Z`
  expect((await request(historyUrl)).status).toBe(401)
  expect(
    (
      await request(`${origin}/api/terminal/pair`, {
        method: 'POST',
        headers: { origin: 'https://wrong.example' },
        body: JSON.stringify({ code: api.pairCode }),
      })
    ).status,
  ).toBe(403)
  const paired = await request(`${origin}/api/terminal/pair`, {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify({ code: api.pairCode }),
  })
  expect(await paired.json()).toEqual({ _tag: 'Ok', value: true })
  const cookie = paired.headers.get('set-cookie')!.split(';')[0]!
  const historyResponse = await request(historyUrl, {
    headers: { cookie },
  })
  expect(historyResponse.status).toBe(200)
  const history = parseTimelineHistory(await historyResponse.json())
  expect(history?.tasks).toEqual([
    expect.objectContaining({ id: task.id, title: 'Fix the broken thing' }),
  ])
  const sections = timelineSections({
    snapshot: dashboardSnapshot(),
    history,
    now: Date.parse(now),
    from: Date.parse('2026-11-21T08:00:00.000Z'),
    to: Date.parse('2026-11-21T13:00:00.000Z'),
  })
  expect(sections.flatMap(section => [
    ...section.rows,
    ...section.folded,
  ]).some(row => row._tag === 'Item' && row.item.title === 'Fix the broken thing' && row.marks.some(mark => mark._tag === 'Span'))).toBe(true)
  expect((await request(historyUrl, {
    method: 'POST',
    headers: { cookie, origin },
  })).status).toBe(405)
  const forcedBrowser = await request(`${origin}/api/terminal/sessions`, {
    method: 'POST',
    headers: { origin, cookie },
    body: JSON.stringify({
      requestId: 'forced-browser',
      projectId: 'project',
      provider: 'codex',
      mode: 'Force',
    }),
  })
  expect(forcedBrowser.status).toBe(200)
  expect(await forcedBrowser.json()).toEqual({ _tag: 'Err', reason: 'ProjectUnavailable' })
  expect(
    (
      await request(`${origin}/api/terminal/pair`, {
        method: 'POST',
        headers: { origin },
        body: JSON.stringify({ code: api.pairCode }),
      })
    ).status,
  ).toBe(401)
  expect(
    await (
      await request(`${origin}/api/terminal/capabilities`, {
        headers: { cookie },
      })
    ).json(),
  ).toMatchObject({ controller: true, controllerReadOnly: true, hostLabel: 'Fixture' })
  await api.close()
  api = createTerminalServer(options)
  await new Promise<void>(resolve =>
    api.server.listen(43627, '127.0.0.1', resolve),
  )
  expect(
    (
      await request(`${origin}/api/terminal/capabilities`, {
        headers: { cookie, connection: 'close' },
      })
    ).status,
  ).toBe(200)
  const stranded = connect({
    host: '127.0.0.1',
    port: 43627,
    allowHalfOpen: true,
  })
  cleanup.unshift(async () => {
    stranded.destroy()
  })
  await new Promise<void>((resolve, reject) => {
    stranded.once('error', reject)
    stranded.once('data', () => resolve())
    stranded.once('connect', () =>
      stranded.write(
        `GET /unknown-upgrade HTTP/1.1\r\nHost: 127.0.0.1:43627\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      ))
  })
  expect(
    await Promise.race([
      api.close().then(() => true),
      delay(500).then(() => false),
    ]),
  ).toBe(true)
  api = createTerminalServer({
    ...options,
    authorize: request => request.headers.authorization === 'Basic machine-fixture',
  })
  await new Promise<void>(resolve => api.server.listen(43627, '127.0.0.1', resolve))
  const forcedMachine = await request(`${origin}/api/terminal/sessions`, {
    method: 'POST',
    headers: { origin, authorization: 'Basic machine-fixture' },
    body: JSON.stringify({
      requestId: 'forced-machine',
      projectId: 'project',
      provider: 'codex',
      mode: 'Force',
    }),
  })
  expect(forcedMachine.status).toBe(401)
  expect(await forcedMachine.json()).toEqual({ _tag: 'Err', reason: 'AuthenticationRequired' })
  const forcedQueuedMachine = await request(`${origin}/api/terminal/sessions/123456789012345678901234/force`, {
    method: 'POST',
    headers: { origin, authorization: 'Basic machine-fixture' },
    body: JSON.stringify({ requestId: 'queued-machine' }),
  })
  expect(forcedQueuedMachine.status).toBe(401)
  const normalMachine = await request(`${origin}/api/terminal/sessions`, {
    method: 'POST',
    headers: { origin, authorization: 'Basic machine-fixture' },
    body: JSON.stringify({
      requestId: 'normal-machine',
      projectId: 'project',
      provider: 'codex',
      mode: 'Regular',
    }),
  })
  expect(normalMachine.status).toBe(200)
  expect(await normalMachine.json()).toEqual({ _tag: 'Err', reason: 'ProjectUnavailable' })
})
