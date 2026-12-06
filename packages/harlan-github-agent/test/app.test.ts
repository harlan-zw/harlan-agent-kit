import type { AgentSelection } from '../src/agent-profile.ts'
import type { AgentAppOptions } from '../src/app.ts'
import type { StatsRange, StatsSnapshot } from '../src/stats.ts'
import type { RestartOperation, RestartRequestSource, SelectionMode } from '../src/types.ts'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentApp } from '../src/app.ts'
import { createDesktopBroker } from '../src/desktop-broker.ts'
import { readDesktopResponse } from '../src/desktop-protocol.ts'
import { dashboardSnapshot, pullRequestItem } from './fixtures.ts'

const allowedOrigin = 'https://harlan-github-agent.localhost'
const allowedHost = new URL(allowedOrigin).host
const dashboardPassword = 'test-password-with-at-least-32-bytes'
const authorization = `Basic ${Buffer.from(`agent:${dashboardPassword}`).toString('base64')}`
function now() {
  return new Date('2026-08-13T01:00:00.000Z')
}
const dashboardRoot = join(import.meta.dirname, 'fixtures', 'dashboard')
function statsSnapshot(range: StatsRange, generatedAt: string): StatsSnapshot {
  return {
    generatedAt,
    range,
    previousRange: { from: '2026-06-14T00:00:00.000Z', to: range.from },
    coverage: {
      pullRequestTriage: { _tag: 'Complete' },
    },
    summary: {
      changedPullRequests: { value: 0, previous: 0 },
      conflictResolutions: { value: 0, previous: 0 },
      fixCommits: { value: 0, previous: 0 },
      openedPullRequests: { value: 0, previous: 0 },
      reviewFindings: { value: 0, previous: 0 },
    },
    days: [],
    work: [],
    repositories: [],
  }
}
const agentControls = {
  getTask: () => null,
  listTasks: () => [],
  listCompletionTasks: () => [],
  listIncidents: () => [],
  getOpenPullRequest: () => null,
  finishUpdatePreparation: () => null,
  resolveIncident: () => ({
    _tag: 'Ok' as const,
    value: { _tag: 'Resolved' as const },
  }),
  getOpenIssueStatus: () => null,
  requestIssueTriageRerun: () => ({
    _tag: 'Rejected' as const,
    reason: { _tag: 'ItemNotFound' as const },
  }),
  stopReviewForHead: () => ({ _tag: 'Stopped' as const }),
  getOpenPullRequestStatus: (_repository: string, _number: number) => null,
  getStats: (range: StatsRange, generatedAt: string) => statsSnapshot(range, generatedAt),
  listRoutines: () => [],
  openRoutineRun: () => null,
  pauseAgents: (at: string) => ({ _tag: 'Paused' as const, pausedAt: at }),
  requestRestart: (input: { id: string, source: RestartRequestSource, operation: RestartOperation, at: string }) => ({
    _tag: 'Requested' as const,
    id: input.id,
    source: input.source,
    operation: input.operation,
    requestedAt: input.at,
  }),
  resumeAgents: (_at: string) => ({ _tag: 'Running' as const }),
  selectAgent: (selection: AgentSelection, _at: string) => selection,
  setRepositoryPaused: (_github: string, _paused: boolean) => true,
  setRepositoryWritesEnabled: (_github: string, _writesEnabled: boolean) => true,
  setSelectionMode: (mode: SelectionMode) => mode,
  dismissItem: () => ({ _tag: 'Dismissed' as const }),
  restoreItem: () => ({ _tag: 'Restored' as const }),
  listTrustedContributors: () => [],
  setTrustedContributor: () => ({ contributors: [], affectedRepositories: [] }),
  removeTrustedContributor: () => ({ contributors: [], affectedRepositories: [] }),
  recordAgentFeedback: () => ({
    _tag: 'Rejected' as const,
    reason: { _tag: 'ReviewRunNotFound' as const },
  }),
  listWorkflowEvents: () => [],
  listAgentTurns: () => [],
  listPaybackTasks: () => [],
  listPaybackRoutineRuns: () => [],
  listPaybackSignals: () => [],
  getTimelineHistory: () => {
    throw new Error('These app tests never read the Timeline.')
  },
}

afterEach(() => vi.useRealTimers())

function createApp(snapshot = dashboardSnapshot(), desktop?: ReturnType<typeof createDesktopBroker>, repairRecovery?: AgentAppOptions['repairRecovery'], root = dashboardRoot, overrides: Partial<AgentAppOptions['store']> = {}, appOptions: Pick<AgentAppOptions, 'pullRequestDiff' | 'contributorAnalysis' | 'wakeRepositories'> = {}) {
  return createAgentApp({
    ...(desktop === undefined
      ? {}
      : { desktop }),
    ...(repairRecovery === undefined
      ? {}
      : { repairRecovery }),
    ...appOptions,
    allowedOrigin,
    dashboardPassword,
    dashboardRoot: root,
    now,
    store: {
      ...agentControls,
      approveIssue: () => ({
        _tag: 'Rejected',
        reason: { _tag: 'RevisionMismatch' },
      }),
      approvePullRequest: () => ({
        _tag: 'Rejected',
        reason: { _tag: 'RevisionMismatch' },
      }),
      cancelTask: () => ({
        _tag: 'Rejected',
        reason: { _tag: 'TaskNotFound' },
      }),
      getDashboardSnapshot: () => snapshot,
      getOpenPullRequest: (repository, number) => snapshot.items.find(item => item.kind === 'pull_request' && item.repository === repository && item.number === number && item.state === 'open') as ReturnType<AgentAppOptions['store']['getOpenPullRequest']> ?? null,
      listReviewRuns: () => [],
      requestReviewRerun: () => ({
        _tag: 'Rejected',
        reason: { _tag: 'ItemNotFound' },
      }),
      ...overrides,
    },
  })
}

describe('dashboard HTTP app', () => {
  it('accepts contributor trust only through the private authenticated dashboard', async () => {
    const approveIssue = vi.fn<AgentAppOptions['store']['approveIssue']>()
    const approvePullRequest = vi.fn<AgentAppOptions['store']['approvePullRequest']>()
    const change = vi.fn(async () => ({ _tag: 'Ok' as const, value: undefined }))
    const status = () => ({
      _tag: 'Enabled' as const,
      repository: 'harlan-zw/brundlefly',
      grants: [],
      runs: [],
      error: null,
    })
    const app = createApp(undefined, undefined, undefined, dashboardRoot, { approveIssue, approvePullRequest }, {
      contributorAnalysis: { change, status },
    })
    const url = `${allowedOrigin}/api/contributor-analysis`
    const headers = {
      authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }
    const body = JSON.stringify({ action: 'grant', login: 'octocat' })

    expect((await app.request(`${url}/trust`, {
      method: 'POST',
      body,
      headers: { ...headers, authorization: '' },
    })).status).toBe(401)
    expect((await app.request(`${url}/trust`, {
      method: 'POST',
      body,
      headers: { ...headers, origin: 'https://elsewhere.example' },
    })).status).toBe(403)
    const publicHeaders = { ...headers, 'x-harlan-agent-ingress': 'public' }
    expect((await app.request(`${url}/trust`, { method: 'POST', body, headers: publicHeaders })).status).toBe(404)
    expect(await (await app.request(url, { headers: publicHeaders })).json()).toEqual({ _tag: 'Off' })

    expect((await app.request(`${url}/trust`, { method: 'POST', body, headers })).status).toBe(200)
    expect(change).toHaveBeenCalledExactlyOnceWith({ action: 'grant', login: 'octocat' }, expect.any(AbortSignal))
    expect(approveIssue).not.toHaveBeenCalled()
    expect(approvePullRequest).not.toHaveBeenCalled()
  })

  it('toggles across-repository trusted contributors and wakes affected repositories', async () => {
    const contributors = [
      { login: 'tberk', enabled: true, updatedAt: '2026-08-12T00:00:00.000Z' },
    ]
    const setTrustedContributor = vi.fn(() => ({
      contributors,
      affectedRepositories: ['harlan-zw/nuxt-seo-utils', 'nuxt/scripts'],
    }))
    const removeTrustedContributor = vi.fn(() => ({ contributors: [], affectedRepositories: [] }))
    const wakeRepositories = vi.fn()
    const app = createApp(undefined, undefined, undefined, dashboardRoot, {
      listTrustedContributors: () => contributors,
      setTrustedContributor,
      removeTrustedContributor,
    }, { wakeRepositories })
    const url = `${allowedOrigin}/api/trusted-contributors`
    const headers = {
      authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }

    expect((await app.request(url, {
      method: 'POST',
      body: JSON.stringify({ action: 'set', login: 'tberk', enabled: true }),
      headers: { ...headers, authorization: '' },
    })).status).toBe(401)
    expect((await app.request(url, {
      method: 'POST',
      body: JSON.stringify({ action: 'set', login: 'tberk', enabled: true }),
      headers: { ...headers, origin: 'https://elsewhere.example' },
    })).status).toBe(403)
    expect((await app.request(url, {
      method: 'POST',
      body: JSON.stringify({ action: 'set', login: 'dependabot[bot]', enabled: true }),
      headers,
    })).status).toBe(400)

    const setResponse = await app.request(url, {
      method: 'POST',
      body: JSON.stringify({ action: 'set', login: '@tberk', enabled: true }),
      headers,
    })
    expect(setResponse.status).toBe(200)
    expect(await setResponse.json()).toEqual({ contributors })
    expect(setTrustedContributor).toHaveBeenCalledExactlyOnceWith('tberk', true, now().toISOString())
    expect(wakeRepositories).toHaveBeenCalledExactlyOnceWith(['harlan-zw/nuxt-seo-utils', 'nuxt/scripts'])

    const removeResponse = await app.request(url, {
      method: 'POST',
      body: JSON.stringify({ action: 'remove', login: 'tberk' }),
      headers,
    })
    expect(removeResponse.status).toBe(200)
    expect(removeTrustedContributor).toHaveBeenCalledExactlyOnceWith('tberk', now().toISOString())
    expect(wakeRepositories).toHaveBeenCalledTimes(1)
  })

  it('serves only tracked exact Revision diffs and refuses public ingress', async () => {
    const base = 'a'.repeat(40)
    const head = 'b'.repeat(40)
    const list = vi.fn(async () => ({ _tag: 'Err' as const, error: 'Unavailable' as const }))
    const file = vi.fn(async () => ({ _tag: 'Err' as const, error: 'Changed' as const }))
    const snapshot = dashboardSnapshot({
      items: [
        {
          ...pullRequestItem({ baseSha: base, headSha: head }),
          revisionId: 'revision',
          observedAt: now().toISOString(),
          dismissed: false,
          approval: { _tag: 'ReviewRequired' },
        },
      ],
    })
    const app = createApp(snapshot, undefined, undefined, dashboardRoot, {}, {
      pullRequestDiff: { list, file },
    })
    const url = `${allowedOrigin}/api/items/pull-request-diff?repository=harlan-zw/example&number=24&base=${base}&head=${head}`
    const headers = { authorization, host: allowedHost }
    const response = await app.request(url, { headers })
    expect(await response.json()).toEqual({ _tag: 'Err', error: 'Unavailable' })
    expect(list.mock.calls).toHaveLength(1)
    const changed = await app.request(url.replace(head, 'c'.repeat(40)), { headers })
    expect(await changed.json()).toEqual({ _tag: 'Err', error: 'Changed' })
    const unmapped = await app.request(url.replace('harlan-zw/example', 'other/private'), { headers })
    expect(await unmapped.json()).toEqual({ _tag: 'Err', error: 'Unavailable' })
    const publicResponse = await app.request(url, {
      headers: { ...headers, 'x-harlan-agent-ingress': 'public' },
    })
    expect(publicResponse.status).toBe(403)
    expect(list.mock.calls).toHaveLength(1)
    expect(file.mock.calls).toHaveLength(0)
  })
  it('serves a direct Session page and its hydration payload through the Service', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-session-page-'))
    mkdirSync(join(root, 'sessions'))
    writeFileSync(join(root, 'index.html'), 'Board')
    writeFileSync(join(root, 'sessions', 'index.html'), '<main>Agent conversation</main>')
    writeFileSync(join(root, 'sessions', '_payload.json'), '{"page":"sessions"}')
    const app = createApp(undefined, undefined, undefined, root)
    const headers = { authorization, host: allowedHost }
    try {
      const page = await app.request(`${allowedOrigin}/sessions?session=saved-session`, { headers })
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('Agent conversation')
      const payload = await app.request(`${allowedOrigin}/sessions/_payload.json`, { headers })
      expect(await payload.json()).toEqual({ page: 'sessions' })
    }
    finally {
      rmSync(root, { recursive: true })
    }
  })
  it('keeps maintenance desktop calls working while interactive sessions are disabled', async () => {
    const app = createApp()
    const headers = { authorization, host: allowedHost, origin: allowedOrigin }
    const report = await app.request(`${allowedOrigin}/api/desktop/sessions/report`, { method: 'POST', headers, body: '{}' })
    expect(await report.json()).toEqual({ accepted: false, stops: [] })
    const claim = await app.request(`${allowedOrigin}/api/desktop/sessions/claim`, { method: 'POST', headers, body: '{}' })
    expect(await readDesktopResponse(claim)).toBeNull()
    const browser = await app.request(`${allowedOrigin}/api/sessions`, { headers })
    expect(browser.status).toBe(503)
    expect(await browser.text()).toContain('Enable Agent sessions after installing the private ingress.')
  })
  it('keeps its dashboard generation while an update replaces files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-dashboard-'))
    const headers = { authorization, host: allowedHost }
    mkdirSync(join(root, '_nuxt'))
    writeFileSync(join(root, 'index.html'), '<script src="/_nuxt/old.js"></script>Old dashboard')
    writeFileSync(join(root, '_nuxt/old.js'), 'old controller client')
    const oldApp = createApp(undefined, undefined, undefined, root)
    rmSync(join(root, '_nuxt/old.js'))
    writeFileSync(join(root, 'index.html'), '<script src="/_nuxt/new.js"></script>New dashboard')
    writeFileSync(join(root, '_nuxt/new.js'), 'new controller client')
    const newApp = createApp(undefined, undefined, undefined, root)
    // Remove the build completely, as prepare-update does before generating it.
    rmSync(root, { recursive: true })

    const oldHtml = await oldApp.request(`${allowedOrigin}/`, { headers })
    expect(await oldHtml.text()).toContain('Old dashboard')
    const oldAsset = await oldApp.request(`${allowedOrigin}/_nuxt/old.js`, { headers })
    expect(oldAsset.status).toBe(200)
    expect(await oldAsset.text()).toBe('old controller client')
    expect((await oldApp.request(`${allowedOrigin}/_nuxt/new.js`, { headers })).status).toBe(404)
    const newHtml = await newApp.request(`${allowedOrigin}/`, { headers })
    expect(await newHtml.text()).toContain('New dashboard')
    const newAsset = await newApp.request(`${allowedOrigin}/_nuxt/new.js`, { headers })
    expect(await newAsset.text()).toBe('new controller client')
    expect((await newApp.request(`${allowedOrigin}/_nuxt/old.js`, { headers })).status).toBe(404)
    expect((await oldApp.request(`${allowedOrigin}/_nuxt/old.js`, {
      headers: { host: allowedHost },
    })).status).toBe(401)
  })

  it('accepts explicit Repair recovery only through authenticated control', async () => {
    const taskId = `logged-finding:${'a'.repeat(64)}`
    const recover = vi.fn(async () => ({
      _tag: 'Ok' as const,
      value: { _tag: 'Accepted' as const, taskId, fence: 4 },
    }))
    const app = createApp(undefined, undefined, recover)
    const path = `http://${allowedHost}/api/tasks/recover-repair`
    const body = JSON.stringify({
      _tag: 'Apply',
      taskId,
      commitSha: 'c'.repeat(40),
      expectedBase: 'b'.repeat(40),
    })
    const headers = {
      authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }
    const accepted = await app.request(path, { method: 'POST', headers, body })
    expect(accepted.status).toBe(202)
    expect(await accepted.json()).toEqual({ _tag: 'Accepted', taskId, fence: 4 })
    const denied = await app.request(path, {
      method: 'POST',
      headers: { ...headers, authorization: '' },
      body,
    })
    expect(denied.status).toBe(401)
    const invalid = await app.request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        _tag: 'Apply',
        taskId,
        commitSha: 'c'.repeat(40),
      }),
    })
    expect(invalid.status).toBe(400)
    expect(recover).toHaveBeenCalledTimes(1)
  })
  it('stops Service Review only for the requested head', async () => {
    const requests: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        stopReviewForHead: (input) => {
          requests.push(input)
          return { _tag: 'Stopped' }
        },
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const path = `http://${allowedHost}/api/reviews/stop`
    const body = JSON.stringify({
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      headSha: 'a'.repeat(40),
    })
    const response = await app.request(path, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ _tag: 'Stopped' })
    expect(requests).toEqual([
      {
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        headSha: 'a'.repeat(40),
        at: now().toISOString(),
      },
    ])
    const unauthorized = await app.request(path, {
      method: 'POST',
      headers: { 'host': allowedHost, 'origin': allowedOrigin, 'content-type': 'application/json' },
      body,
    })
    expect(unauthorized.status).toBe(401)
  })
  it('reads one tracked pull request status through the authenticated API', async () => {
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        getOpenPullRequestStatus: () => ({ headSha: 'abc123', dismissed: true }),
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const path = `http://${allowedHost}/api/items/pull-request-status?repository=harlan-zw%2Fexample&number=24`
    const response = await app.request(path, {
      headers: { authorization, host: allowedHost },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ headSha: 'abc123', dismissed: true })
    const unauthorized = await app.request(path, {
      headers: { host: allowedHost },
    })
    expect(unauthorized.status).toBe(401)
  })

  it('reports a pull request the service does not track', async () => {
    const response = await createApp().request(
      `http://${allowedHost}/api/items/pull-request-status?repository=harlan-zw%2Fexample&number=999`,
      {
        headers: { authorization, host: allowedHost },
      },
    )
    expect(response.status).toBe(404)
  })

  it('records parsed Agent feedback', async () => {
    const recorded: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
        recordAgentFeedback(input) {
          recorded.push(input)
          return {
            _tag: 'Recorded',
            feedback: { ...input.feedback, updatedAt: input.at },
          }
        },
      },
    })

    const response = await app.request(`http://${allowedHost}/api/reviews/feedback`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({
        reviewRunId: 'review-1',
        feedback: { _tag: 'Wrong', reason: 'It did not reproduce.' },
      }),
    })

    expect(response.status).toBe(200)
    expect(recorded).toEqual([
      {
        reviewRunId: 'review-1',
        feedback: { _tag: 'Wrong', reason: 'It did not reproduce.' },
        at: now().toISOString(),
      },
    ])
  })

  it('attaches live activity to a running Routine', async () => {
    const runId = 'routine-run-1'
    const snapshot = dashboardSnapshot({
      routineRuns: [
        {
          id: runId,
          routineId: 'harlan-zw/example:sentry-checkin',
          repository: 'harlan-zw/example',
          name: 'sentry-checkin',
          scheduledFor: '2026-08-13T00:00:00.000Z',
          specSha: 'abc123',
          mode: 'report',
          state: { _tag: 'Running', workerId: 'worker-1', leaseExpiresAt: '2026-08-13T02:00:00.000Z' },
          fence: 1,
          attempts: 1,
          progress: { percent: 55, label: 'Checking the repository' },
          usage: { _tag: 'Unavailable' },
          candidates: [],
          activity: [],
          reportState: null,
          report: null,
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: now().toISOString(),
        },
      ],
    })
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      activityLog: {
        read: id => id === runId
          ? [
              {
                _tag: 'Reasoning',
                at: now().toISOString(),
                text: 'Reading Sentry issues.',
              },
            ]
          : [],
      },
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => snapshot,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/state`, {
      headers: { authorization, host: allowedHost },
    })
    const body = await response.json() as { routineRuns: Array<{ activity: unknown[] }> }

    expect(body.routineRuns[0]?.activity).toEqual([
      {
        _tag: 'Reasoning',
        at: now().toISOString(),
        text: 'Reading Sentry issues.',
      },
    ])
  })

  it('streams live Agent activity when durable state does not change', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval'],
    })
    const shutdown = new AbortController()
    const taskId = 'a'.repeat(64)
    const activity: Array<{ _tag: 'Reasoning', at: string, text: string }> = []
    const snapshot = dashboardSnapshot({
      agents: [
        {
          _tag: 'ActiveAgent',
          id: taskId,
          provider: 'codex',
          role: 'adversarial_review',
          author: 'harlan-zw',
          session: { _tag: 'Starting' },
          repository: 'harlan-zw/example',
          repositoryUrl: 'https://github.com/harlan-zw/example',
          subjectKind: 'pull_request',
          itemNumber: 24,
          title: 'Fix parser',
          subjectUrl: 'https://github.com/harlan-zw/example/pull/24',
          startedAt: now().toISOString(),
          updatedAt: now().toISOString(),
          progress: { percent: 40, label: 'Reviewing' },
          activity: [],
          state: {
            _tag: 'Working',
            workerId: 'worker-1',
            fence: 1,
            leaseExpiresAt: '2026-08-13T02:00:00.000Z',
          },
        },
      ],
    })
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      eventIntervalMilliseconds: 1_000,
      now,
      shutdownSignal: shutdown.signal,
      activityLog: {
        read: id => id === taskId
          ? activity
          : [],
      },
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => snapshot,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/events`, {
      headers: { authorization, host: allowedHost },
    })
    const reader = response.body!.getReader()
    await reader.read()
    await reader.read() // initial state resync
    activity.push({
      _tag: 'Reasoning',
      at: now().toISOString(),
      text: 'Reading the changed files.',
    })
    await vi.advanceTimersByTimeAsync(1_000)

    const update = await Promise.race([
      reader.read(),
      new Promise<undefined>(resolve => setTimeout(resolve, 50, undefined)),
    ])
    shutdown.abort()
    await reader.cancel()
    expect(new TextDecoder().decode(update?.value)).toContain('Reading the changed files.')
  })

  it('samples one Dashboard per tick and preserves each live subscriber baseline', async () => {
    vi.useFakeTimers()
    const shutdown = new AbortController()
    let current = dashboardSnapshot({ status: 'ready' })
    const getDashboardSnapshot = vi.fn(() => current)
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      eventIntervalMilliseconds: 1_000,
      shutdownSignal: shutdown.signal,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const connect = async () => {
      const response = await app.request(`http://${allowedHost}/api/events`, {
        headers: { authorization, host: allowedHost },
      })
      const reader = response.body!.getReader()
      await reader.read()
      return reader
    }
    const readState = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      const frame = new TextDecoder().decode((await reader.read()).value)
      return JSON.parse(frame.split('\n').find(line => line.startsWith('data:'))!.slice(5))
    }
    const readEvent = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      const frame = new TextDecoder().decode((await reader.read()).value)
      return {
        event: frame.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim(),
        data: JSON.parse(frame.split('\n').find(line => line.startsWith('data:'))!.slice(5)),
      }
    }
    const first = await connect()
    expect((await readState(first)).status).toBe('ready')
    current = dashboardSnapshot({ status: 'starting' })
    const second = await connect()
    expect((await readState(second)).status).toBe('starting')
    const secondHeartbeat = readEvent(second)
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await readState(first)).status).toBe('starting')
    expect(await secondHeartbeat).toMatchObject({ event: 'heartbeat' })
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(3)

    current = dashboardSnapshot({ status: 'degraded' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await readEvent(second)).toMatchObject({ event: 'state', data: await readState(first) })
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(4)
    await first.cancel()
    current = dashboardSnapshot({ status: 'ready' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await readState(second)).status).toBe('ready')
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(5)

    await second.cancel()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(5)
    current = dashboardSnapshot({ status: 'degraded' })
    const reconnected = await connect()
    expect((await readState(reconnected)).status).toBe('degraded')
    current = dashboardSnapshot({ status: 'starting' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await readState(reconnected)).status).toBe('starting')
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(7)
    shutdown.abort()
    expect(await reconnected.read()).toEqual({ value: undefined, done: true })
    await reconnected.cancel()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(getDashboardSnapshot).toHaveBeenCalledTimes(7)
  })

  it('sends a freshness heartbeat when an unchanged Dashboard snapshot stays healthy', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-13T01:00:00.000Z'))
    const shutdown = new AbortController()
    const getDashboardSnapshot = vi.fn((generatedAt: string) => dashboardSnapshot({ generatedAt }))
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now: () => new Date(),
      eventIntervalMilliseconds: 2_000,
      shutdownSignal: shutdown.signal,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const response = await app.request(`http://${allowedHost}/api/events`, {
      headers: { authorization, host: allowedHost },
    })
    const reader = response.body!.getReader()
    try {
      await reader.read()
      const initialFrame = new TextDecoder().decode((await reader.read()).value)
      expect(initialFrame).toContain('event: state')
      let lastHeartbeat = ''
      for (let tick = 0; tick < 46; tick++) {
        const pending = reader.read()
        await vi.advanceTimersByTimeAsync(2_000)
        const heartbeat = await Promise.race([
          pending,
          Promise.resolve(undefined),
        ])
        expect(heartbeat).toBeDefined()
        const frame = new TextDecoder().decode(heartbeat?.value)
        expect(frame).toContain('event: heartbeat')
        expect(frame).not.toContain('event: state')
        lastHeartbeat = JSON.parse(frame.split('\n').find(line => line.startsWith('data:'))!.slice(5)) as string
        expect(lastHeartbeat).toBe(new Date().toISOString())
      }
      expect(Date.parse(lastHeartbeat) - Date.parse('2026-08-13T01:00:00.000Z')).toBeGreaterThan(90_000)
      expect(getDashboardSnapshot).toHaveBeenCalledTimes(47)

      const callsAtDisconnect = getDashboardSnapshot.mock.calls.length
      await reader.cancel()
      await vi.advanceTimersByTimeAsync(4_000)
      expect(getDashboardSnapshot).toHaveBeenCalledTimes(callsAtDisconnect)
    }
    finally {
      shutdown.abort()
      await reader.cancel()
    }
  })

  it('keeps live Dashboard updates flowing when another subscriber does not read', async () => {
    vi.useFakeTimers()
    const shutdown = new AbortController()
    let current = dashboardSnapshot({ status: 'ready' })
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      eventIntervalMilliseconds: 1_000,
      shutdownSignal: shutdown.signal,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => current,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const responses = await Promise.all([1, 2].map(() => app.request(`http://${allowedHost}/api/events`, {
      headers: { authorization, host: allowedHost },
    })))
    const stalled = responses[0]!.body!.getReader()
    const active = responses[1]!.body!.getReader()
    await active.read()
    await active.read() // initial state resync
    for (const status of ['starting', 'degraded', 'ready'] as const) {
      current = dashboardSnapshot({ status })
      await vi.advanceTimersByTimeAsync(1_000)
      const frame = new TextDecoder().decode((await active.read()).value)
      expect(JSON.parse(frame.split('\n').find(line => line.startsWith('data:'))!.slice(5)).status).toBe(status)
    }
    shutdown.abort()
    await Promise.all([
      stalled.cancel(),
      active.cancel(),
    ])
  })

  it('switches the Agent provider, model, and reasoning effort', async () => {
    const switches: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
        selectAgent(selection, at) {
          switches.push({ selection, at })
          return selection
        },
      },
    })
    const headers = { authorization, host: allowedHost, origin: allowedOrigin }

    const switched = await app.request(`http://${allowedHost}/api/agents/select`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        _tag: 'Pinned',
        provider: 'opencode',
        model: 'opencode-go/deepseek-v4-pro',
        reasoningEffort: 'medium',
      }),
    })
    const rejected = await app.request(`http://${allowedHost}/api/agents/select`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ _tag: 'Pinned', provider: 'opencode', model: 'gpt-5.6-sol' }),
    })

    expect(switched.status).toBe(200)
    await expect(switched.json()).resolves.toEqual({
      _tag: 'Pinned',
      provider: 'opencode',
      model: 'opencode-go/deepseek-v4-pro',
      reasoningEffort: 'medium',
    })
    expect(switches).toEqual([
      {
        selection: {
          _tag: 'Pinned',
          provider: 'opencode',
          model: 'opencode-go/deepseek-v4-pro',
          reasoningEffort: 'medium',
        },
        at: now().toISOString(),
      },
    ])
    expect(rejected.status).toBe(400)
    expect(switches).toHaveLength(1)
  })

  it('refuses an Agent switch from another origin', async () => {
    const app = createApp()

    const response = await app.request(`http://${allowedHost}/api/agents/select`, {
      method: 'POST',
      headers: { authorization, host: allowedHost, origin: 'http://evil.local' },
      body: JSON.stringify({ _tag: 'Pinned', provider: 'codex' }),
    })

    expect(response.status).toBe(403)
  })

  it('pauses and resumes new agent work', async () => {
    const controls: unknown[] = []
    const logAgentControlRequest = vi.fn()
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      logAgentControlRequest,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        pauseAgents(at) {
          controls.push({ _tag: 'Pause', at })
          return { _tag: 'Paused', pausedAt: at }
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
        resumeAgents(at) {
          controls.push({ _tag: 'Resume', at })
          return { _tag: 'Running' }
        },
      },
    })
    const headers = { authorization, host: allowedHost, origin: allowedOrigin }

    const unconfirmed = await app.request(`http://${allowedHost}/api/agents/pause`, { method: 'POST', headers })
    const paused = await app.request(`http://${allowedHost}/api/agents/pause`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'tray', confirmGlobal: true }),
    })
    const resumed = await app.request(`http://${allowedHost}/api/agents/resume`, { method: 'POST', headers })
    const refused = await app.request(`http://${allowedHost}/api/agents/pause`, {
      method: 'POST',
      headers: { ...headers, origin: 'http://evil.local' },
    })

    expect(unconfirmed.status).toBe(400)
    expect(await paused.json()).toEqual({
      _tag: 'Paused',
      pausedAt: now().toISOString(),
    })
    expect(await resumed.json()).toEqual({ _tag: 'Running' })
    expect(controls).toEqual([
      {
        _tag: 'Pause',
        at: now().toISOString(),
      },
      {
        _tag: 'Resume',
        at: now().toISOString(),
      },
    ])
    expect(refused.status).toBe(403)
    expect(logAgentControlRequest.mock.calls).toEqual([
      ['pause', 'tray'],
      ['resume', 'unknown'],
    ])
  })

  it('sends desktopMaintenanceReserve=0 to protocol 16 desktop clients and keeps active reserve for protocol 15', async () => {
    const reports: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      hostSlotPolicy: () => ({ hogwild: 4, desktop: 2, desktopMaintenanceReserve: 0 }),
      desktop: {
        report: (value: { memoryGiB: number }) => {
          reports.push(value)
          return { memoryGiB: value.memoryGiB }
        },
      } as never,
      store: { ...agentControls } as never,
    })
    const headers = {
      authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }
    const v16 = await app.request(`http://${allowedHost}/api/desktop/report`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocol: 16,
        memoryGiB: 16,
        reservedGiB: 0,
        agents: 0,
        actions: 0,
      }),
    })
    const v15 = await app.request(`http://${allowedHost}/api/desktop/report`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        protocol: 15,
        memoryGiB: 16,
        reservedGiB: 0,
        agents: 0,
        actions: 0,
      }),
    })
    expect(await v16.json()).toEqual({ memoryGiB: 16, agentSlots: 2, maintenanceReserve: 0 })
    expect(await v15.json()).toEqual({ memoryGiB: 16, agentSlots: 2, maintenanceReserve: 1 })
    expect(reports).toHaveLength(2)
  })

  it('opens a Routine run for the current minute on request', async () => {
    const opened: unknown[] = []
    const routine = {
      id: 'harlan-zw/example:daily-checkin',
      repository: 'harlan-zw/example',
      name: 'daily-checkin' as const,
      crons: ['0 7 * * *'],
      timeZone: 'UTC',
      mode: 'propose' as const,
      enabled: true,
      specSha: 'abc123',
      lastRunAt: null,
      trackingIssueNumber: null,
      updatedAt: now().toISOString(),
    }
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now: () => new Date('2026-09-03T04:10:42.000Z'),
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        listRoutines: () => [routine],
        openRoutineRun(input) {
          opened.push(input)
          return {
            id: `${input.routineId}:${input.scheduledFor}`,
            routineId: input.routineId,
            repository: routine.repository,
            name: routine.name,
            scheduledFor: input.scheduledFor,
            specSha: input.specSha,
            mode: routine.mode,
            state: { _tag: 'Queued' },
            fence: 0,
            attempts: 0,
            progress: { percent: 0, label: 'Starting' },
            usage: { _tag: 'Unavailable' },
            createdAt: input.at,
            updatedAt: input.at,
          }
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const headers = {
      'authorization': authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }

    const response = await app.request(`http://${allowedHost}/api/routines/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ routineId: routine.id }),
    })
    const unknown = await app.request(`http://${allowedHost}/api/routines/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ routineId: 'harlan-zw/example:pr-triage' }),
    })

    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      scheduledFor: '2026-09-03T04:10:00.000Z',
      state: { _tag: 'Queued' },
    })
    expect(opened).toEqual([
      {
        routineId: routine.id,
        scheduledFor: '2026-09-03T04:10:00.000Z',
        specSha: 'abc123',
        at: '2026-09-03T04:10:42.000Z',
      },
    ])
    expect(unknown.status).toBe(404)

    const agentSelection = { provider: 'codex', model: 'gpt-6.1-sol', reasoningEffort: 'medium' }
    const chosen = await app.request(`http://${allowedHost}/api/routines/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ routineId: routine.id, agentSelection }),
    })
    expect(chosen.status).toBe(202)
    expect(opened.at(-1)).toMatchObject({ agentSelection })

    const invalid = await app.request(`http://${allowedHost}/api/routines/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        routineId: routine.id,
        agentSelection: { ...agentSelection, model: 'zai-coding-plan/glm-5.3' },
      }),
    })
    expect(invalid.status).toBe(400)
    expect(opened).toHaveLength(2)
  })

  it('stores a dashboard Restart request', async () => {
    const requests: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestRestart(input) {
          requests.push(input)
          return {
            _tag: 'Requested',
            id: input.id,
            source: input.source,
            operation: input.operation,
            requestedAt: input.at,
          }
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/service/restart`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'dashboard' }),
    })

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual(expect.objectContaining({ _tag: 'Requested', source: 'dashboard' }))
    expect(requests).toEqual([
      expect.objectContaining({
        source: 'dashboard',
        at: now().toISOString(),
      }),
    ])
  })

  it('reloads external watches without a Restart request', async () => {
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      reloadExternalWatches: async () => ({
        _tag: 'Ok',
        value: { repositories: 3, issues: 12 },
      }),
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/external-watches/reload`, {
      method: 'POST',
      headers: { authorization, host: allowedHost, origin: allowedOrigin },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ repositories: 3, issues: 12 })
  })

  it('pins the available commit in a dashboard Update request', async () => {
    const latestCommit = 'b'.repeat(40)
    const requests: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot({
          serviceUpdate: {
            _tag: 'Available',
            deployedCommit: 'a'.repeat(40),
            latestCommit,
            checkedAt: now().toISOString(),
          },
        }),
        listReviewRuns: () => [],
        requestRestart(input) {
          requests.push(input)
          return {
            _tag: 'Requested',
            id: input.id,
            source: input.source,
            operation: input.operation,
            requestedAt: input.at,
          }
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/service/update`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'dashboard' }),
    })

    expect(response.status).toBe(202)
    expect(requests).toEqual([
      expect.objectContaining({
        source: 'dashboard',
        operation: { _tag: 'Update', targetCommit: latestCommit, preparation: 'Ready' },
      }),
    ])
  })

  it('pins the available commit in a CLI Update request', async () => {
    const latestCommit = 'b'.repeat(40)
    const requests: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot({
          serviceUpdate: {
            _tag: 'Available',
            deployedCommit: 'a'.repeat(40),
            latestCommit,
            checkedAt: now().toISOString(),
          },
        }),
        listReviewRuns: () => [],
        requestRestart(input) {
          requests.push(input)
          return {
            _tag: 'Requested',
            id: input.id,
            source: input.source,
            operation: input.operation,
            requestedAt: input.at,
          }
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/service/update`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'helper' }),
    })

    expect(response.status).toBe(202)
    expect(requests).toEqual([
      expect.objectContaining({
        source: 'helper',
        operation: { _tag: 'Update', targetCommit: latestCommit, preparation: 'Ready' },
      }),
    ])
  })

  it('pins an explicit helper Update even before the latest-commit check finishes', async () => {
    const targetCommit = 'c'.repeat(40)
    const response = await createApp().request(`http://${allowedHost}/api/service/update`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'helper', targetCommit }),
    })
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({
      operation: { _tag: 'Update', targetCommit },
    })
  })

  it.each([
    'main',
    '',
    'A'.repeat(40),
    123,
  ])('rejects an invalid helper Update commit: %s', async (targetCommit) => {
    const response = await createApp().request(`http://${allowedHost}/api/service/update`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'helper', targetCommit }),
    })
    expect(response.status).toBe(400)
  })

  it('does not give a competing helper ownership of existing preparation', async () => {
    const targetCommit = 'c'.repeat(40)
    const app = createApp(undefined, undefined, undefined, undefined, {
      requestRestart: input => ({
        _tag: 'Requested',
        ...input,
        id: 'another-helper',
        requestedAt: input.at,
      }),
    })
    const response = await app.request(`http://${allowedHost}/api/service/update`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'helper', targetCommit, preparation: 'Pending' }),
    })
    expect(response.status).toBe(409)
  })

  it.each(['null', '{', '{"id":"x","_tag":"Unknown"}'])('rejects malformed preparation receipts: %s', async (body) => {
    const response = await createApp().request(`http://${allowedHost}/api/service/update/preparation`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body,
    })
    expect(response.status).toBe(400)
  })

  it('passes the exact preparation receipt to the Journal', async () => {
    const finishUpdatePreparation = vi.fn(() => null)
    const app = createApp(undefined, undefined, undefined, undefined, { finishUpdatePreparation })
    const response = await app.request(`http://${allowedHost}/api/service/update/preparation`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: 'update-1', _tag: 'Failed', reason: 'Sync failed.' }),
    })
    expect(response.status).toBe(409)
    expect(finishUpdatePreparation).toHaveBeenCalledWith({
      id: 'update-1',
      _tag: 'Failed',
      reason: 'Sync failed.',
      at: now().toISOString(),
    })
  })

  it('reports read-only health', async () => {
    const response = await createApp().request(`http://${allowedHost}/health`, {
      headers: { authorization, host: allowedHost },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ready',
      mutationsEnabled: false,
      repositories: 0,
      issues: 0,
      pullRequests: 0,
      tasks: 0,
    })
  })

  it('rejects an unexpected host', async () => {
    const response = await createApp().request('http://attacker.invalid/health')

    expect(response.status).toBe(421)
  })

  it('accepts its own loopback address, so the control CLI works on the service host', async () => {
    // Hogwild cannot resolve its own tailnet name, so `control routine-run`
    // from that host failed with fetch failed, then 421 through 127.0.0.1.
    const listenOrigin = 'http://127.0.0.1:3210'
    const app = createAgentApp({
      allowedOrigin,
      listenOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: { ...agentControls } as never,
    })
    const response = await app.request(`${listenOrigin}/api/agents/pause`, {
      method: 'POST',
      headers: {
        authorization,
        'host': '127.0.0.1:3210',
        'origin': listenOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ source: 'cli', confirmGlobal: true }),
    })

    expect(response.status).toBe(200)
  })

  it('refuses a loopback host carrying the public origin, so each address keeps its own origin', async () => {
    const listenOrigin = 'http://127.0.0.1:3210'
    const app = createAgentApp({
      allowedOrigin,
      listenOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: { ...agentControls } as never,
    })
    const response = await app.request(`${listenOrigin}/api/agents/pause`, {
      method: 'POST',
      headers: { authorization, host: '127.0.0.1:3210', origin: allowedOrigin },
    })

    expect(response.status).toBe(403)
  })

  it('requires dashboard credentials', async () => {
    const response = await createApp().request(`http://${allowedHost}/health`, {
      headers: { host: allowedHost },
    })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('Basic')
  })

  it('renders the nonced Nuxt shell without embedding subject content', async () => {
    const snapshot = dashboardSnapshot({
      items: [
        {
          kind: 'issue',
          approvalLabels: [],
          contentDigest: '0'.repeat(64),
          routineFiled: false,
          routineTracking: false,
          dismissed: false,
          repository: 'harlan-zw/example',
          number: 12,
          state: 'open',
          title: '<script>alert(1)</script>',
          author: 'contributor',
          url: 'https://github.com/harlan-zw/example/issues/12',
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
          revisionId: 'revision',
          observedAt: now().toISOString(),
        },
      ],
    })
    const response = await createApp(snapshot).request(`http://${allowedHost}/`, {
      headers: { authorization, host: allowedHost },
    })
    const body = await response.text()

    expect(body).toContain('Agent activity')
    expect(body).not.toContain('<script>alert(1)</script>')
    const nonce = /<script nonce="([^"]+)"/.exec(body)?.[1]
    expect(nonce).toBeTruthy()
    expect(response.headers.get('content-security-policy')).toContain(`script-src 'self' 'nonce-${nonce}'`)
  })

  it('denies framing unless frame ancestors are configured', async () => {
    const denied = await createApp().request(`http://${allowedHost}/`, {
      headers: { authorization, host: allowedHost },
    })
    expect(denied.headers.get('content-security-policy')).toContain('frame-ancestors \'none\'')
    expect(denied.headers.get('x-frame-options')).toBe('DENY')

    const framed = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      frameAncestors: ['https://deck.example.com'],
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const allowed = await framed.request(`http://${allowedHost}/`, {
      headers: { authorization, host: allowedHost },
    })
    expect(allowed.headers.get('content-security-policy')).toContain('frame-ancestors \'self\' https://deck.example.com')
    expect(allowed.headers.get('x-frame-options')).toBeNull()
  })

  it('serves the workflow map directly', async () => {
    const response = await createApp().request(`http://${allowedHost}/flow`, {
      headers: { authorization, host: allowedHost },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('How GitHub work moves through the agent')
  })

  it('serves the Routines page', async () => {
    const response = await createApp().request(`http://${allowedHost}/routines`, {
      headers: { authorization, host: allowedHost },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Scheduled checks, soonest first.')
  })

  it('serves the skew protection service worker', async () => {
    const response = await createApp().request(`http://${allowedHost}/_nuxt-skew-sw.js`, {
      headers: { authorization, host: allowedHost },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.text()).toContain('loadedModules')
  })

  it('returns local review history for one pull request', async () => {
    const requests: Array<{ repository: string, pullRequestNumber: number }> = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns(repository, pullRequestNumber) {
          requests.push({ repository, pullRequestNumber })
          return []
        },
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(
      `http://${allowedHost}/api/reviews?repository=harlan-zw%2Fexample&pull_request=24`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ runs: [] })
    expect(requests).toEqual([
      { repository: 'harlan-zw/example', pullRequestNumber: 24 },
    ])
  })

  it('rejects an invalid review history query', async () => {
    const response = await createApp().request(
      `http://${allowedHost}/api/reviews?repository=harlan-zw%2Fexample&pull_request=zero`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(400)
  })

  it('returns Stats for one date range', async () => {
    const requests: Array<{ range: StatsRange, generatedAt: string }> = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        getStats(range, generatedAt) {
          requests.push({ range, generatedAt })
          return statsSnapshot(range, generatedAt)
        },
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(
      `http://${allowedHost}/api/stats?from=2026-07-14T00%3A00%3A00.000Z&to=2026-08-13T00%3A00%3A00.000Z&time_zone=Australia%2FMelbourne`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(200)
    expect(requests).toEqual([
      {
        generatedAt: now().toISOString(),
        range: {
          from: '2026-07-14T00:00:00.000Z',
          to: '2026-08-13T00:00:00.000Z',
          timeZone: 'Australia/Melbourne',
        },
      },
    ])
  })

  it('prices each kind of work for one date range with the configured rates', async () => {
    const ranges: Array<{ from: string, to: string }> = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      paybackPricing: {
        rates: {
          'gpt-6.1-sol': {
            input: 2,
            cachedInput: 0.1,
            cacheWrite: 2.5,
            output: 10,
          },
        },
        ratesCheckedOn: '2026-11-17',
        hourlyValue: null,
      },
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
        listAgentTurns: (range) => {
          ranges.push(range)
          return [
            {
              id: 'turn-1',
              taskId: 'task-1',
              role: 'issue_work',
              repository: 'harlan-zw/example',
              itemNumber: 7,
              provider: 'codex',
              model: 'gpt-6.1-sol',
              reasoningEffort: null,
              sessionId: 'thread-1',
              startedAt: '2026-08-01T00:00:00.000Z',
              completedAt: '2026-08-01T00:05:00.000Z',
              outcome: 'Answered',
              usage: {
                _tag: 'Available',
                input: 1_000_000,
                cachedInput: 1_000_000,
                cacheWrite: 0,
                output: 0,
                reasoning: 0,
              },
              sessionTotal: null,
            },
          ]
        },
        listPaybackTasks: () => [
          {
            taskId: 'task-1',
            state: 'Completed',
            published: true,
            pullRequest: 'Merged',
          },
        ],
      },
    })

    const response = await app.request(
      `http://${allowedHost}/api/stats/payback?from=2026-07-14T00%3A00%3A00.000Z&to=2026-08-13T00%3A00%3A00.000Z&time_zone=UTC`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(200)
    expect(ranges).toEqual([
      expect.objectContaining({ from: '2026-07-14T00:00:00.000Z', to: '2026-08-13T00:00:00.000Z' }),
    ])
    expect(await response.json()).toEqual({
      ratesCheckedOn: '2026-11-17',
      hourlyValue: null,
      kinds: [
        expect.objectContaining({
          work: { _tag: 'Role', role: 'issue_work' },
          cost: { _tag: 'Priced', usd: 0.1, unpricedTurns: 0 },
          outcomes: {
            useful: 1,
            wasted: 0,
            actionRequired: 0,
            open: 0,
            quiet: 0,
            unrecorded: 0,
          },
          verdict: { _tag: 'MeasureFirst', reason: 'Fewer than 5 settled in this range.' },
        }),
      ],
    })
  })

  it('rejects an invalid Stats date range', async () => {
    const response = await createApp().request(
      `http://${allowedHost}/api/stats?from=2026-08-13T00%3A00%3A00.000Z&to=2026-07-14T00%3A00%3A00.000Z&time_zone=UTC`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual(expect.objectContaining({ message: 'The end date must follow the start date.' }))
  })

  it.each(['review_status', 'incident'])('returns filtered %s workflow events for reliability analysis', async (stream) => {
    const requests: unknown[] = []
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        getStats: (range, generatedAt) => statsSnapshot(range, generatedAt),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
        listWorkflowEvents(input) {
          requests.push(input)
          return []
        },
      },
    })

    const response = await app.request(
      `http://${allowedHost}/api/workflow-events?stream=${stream}&limit=25`,
      {
        headers: { authorization, host: allowedHost },
      },
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ events: [] })
    expect(requests).toEqual([
      { stream, limit: 25 },
    ])
  })

  it('records a local Review and repair approval for the exact Revision', async () => {
    const approvals: unknown[] = []
    const revisionId = 'a'.repeat(64)
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest(input) {
          approvals.push(input)
          return {
            _tag: 'Approved',
            approval: { _tag: 'ReviewApproved', approvedAt: input.at },
          }
        },
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const response = await app.request(`http://${allowedHost}/api/approvals`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        revisionId,
        kind: 'review',
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      _tag: 'Approved',
      approval: {
        _tag: 'ReviewApproved',
        approvedAt: now().toISOString(),
      },
    })
    expect(approvals).toEqual([
      {
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        revisionId,
        kind: 'review',
        at: now().toISOString(),
      },
    ])
  })

  it('approves issue work for the exact issue state', async () => {
    const approvals: unknown[] = []
    const revisionId = 'a'.repeat(64)
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue(input) {
          approvals.push(input)
          return {
            _tag: 'Approved',
            work: 'issue_work',
            taskId: 'b'.repeat(64),
          }
        },
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const response = await app.request(`http://${allowedHost}/api/issues/approve`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({ repository: 'harlan-zw/example', issueNumber: 12, revisionId }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      _tag: 'Approved',
      work: 'issue_work',
      taskId: 'b'.repeat(64),
    })
    expect(approvals).toEqual([
      {
        repository: 'harlan-zw/example',
        issueNumber: 12,
        revisionId,
        at: now().toISOString(),
      },
    ])
  })

  it('rejects Approval requests from another origin', async () => {
    const response = await createApp().request(`http://${allowedHost}/api/approvals`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': 'https://attacker.invalid',
      },
      body: JSON.stringify({
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        revisionId: 'a'.repeat(64),
        kind: 'review',
      }),
    })

    expect(response.status).toBe(403)
  })

  it('cancels one task from the dashboard', async () => {
    const cancellations: unknown[] = []
    const taskId = 'a'.repeat(64)
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask(input) {
          cancellations.push(input)
          return { _tag: 'Cancelled' }
        },
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/tasks/cancel`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({ taskId }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ _tag: 'Cancelled' })
    expect(cancellations).toEqual([
      {
        taskId,
        at: now().toISOString(),
      },
    ])
  })

  it.each([
    ['codex', '018f3c70-7b79-7be9-9c26-1c94e3a33430'],
    ['opencode', 'ses_current123'],
    ['opencode', 'desktop:ses_current123'],
    ['codex', 'desktop:018f3c70-7b79-7be9-9c26-1c94e3a33430'],
  ] as const)('refuses the retired transfer endpoint for a running %s session %s', async (provider, sessionId) => {
    const taskId = 'a'.repeat(64)
    const cancellations: unknown[] = []
    const snapshot = dashboardSnapshot({
      agents: [
        {
          _tag: 'ActiveAgent',
          id: taskId,
          provider,
          role: 'adversarial_review',
          author: 'harlan-zw',
          session: { _tag: 'Connected', id: sessionId },
          repository: 'harlan-zw/example',
          repositoryUrl: 'https://github.com/harlan-zw/example',
          subjectKind: 'pull_request',
          itemNumber: 24,
          title: 'Fix parser',
          subjectUrl: 'https://github.com/harlan-zw/example/pull/24',
          headSha: 'abc123',
          commitUrl: 'https://github.com/harlan-zw/example/commit/abc123',
          startedAt: now().toISOString(),
          updatedAt: now().toISOString(),
          progress: { percent: 40, label: 'Reviewing' },
          activity: [],
          state: {
            _tag: 'Working',
            workerId: 'worker-1',
            fence: 1,
            leaseExpiresAt: '2026-08-13T02:00:00.000Z',
          },
        },
      ],
    })
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask(input) {
          cancellations.push(input)
          return { _tag: 'Cancelled' }
        },
        getDashboardSnapshot: () => snapshot,
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })

    const response = await app.request(`http://${allowedHost}/api/agents/eject`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({ taskId }),
    })

    expect(response.status).toBe(404)
    expect(cancellations).toEqual([])
  })

  it.each([
    undefined,
    'c'.repeat(40),
  ])('queues one review rerun from the dashboard with stopped head %s', async (resumeStoppedHead) => {
    const requests: unknown[] = []
    const revisionId = 'a'.repeat(64)
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun(input) {
          requests.push(input)
          return {
            _tag: 'Queued',
            taskId: 'b'.repeat(64),
          }
        },
      },
    })

    const response = await app.request(`http://${allowedHost}/api/reviews/rerun`, {
      method: 'POST',
      headers: {
        'authorization': authorization,
        'content-type': 'application/json',
        'host': allowedHost,
        'origin': allowedOrigin,
      },
      body: JSON.stringify({
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        revisionId,
        resumeStoppedHead,
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      _tag: 'Queued',
      taskId: 'b'.repeat(64),
    })
    expect(requests).toEqual([
      expect.objectContaining({
        repository: 'harlan-zw/example',
        pullRequestNumber: 24,
        revisionId,
        ...(resumeStoppedHead === undefined
          ? {}
          : { resumeStoppedHead }),
        source: 'dashboard',
        requestedBy: 'dashboard',
      }),
    ])
  })

  it('stops live updates before the store closes', async () => {
    vi.useFakeTimers()
    const shutdown = new AbortController()
    let reads = 0
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      eventIntervalMilliseconds: 1_000,
      now,
      shutdownSignal: shutdown.signal,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot() {
          reads += 1
          return dashboardSnapshot()
        },
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const response = await app.request(`http://${allowedHost}/api/events`, {
      headers: { authorization, host: allowedHost },
    })
    const readsBeforeShutdown = reads

    shutdown.abort()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(reads).toBe(readsBeforeShutdown)
    await response.body?.cancel()
  })
})

describe('agent slot HTTP boundary', () => {
  const limits = {
    hogwildCeiling: 4,
    hogwildMemoryMaximum: 2,
    desktopCeiling: 2,
    memoryPerAgentGiB: 8,
  }
  const capacity = {
    localActive: 0,
    localMaximum: 2,
    desktopActive: 0,
    desktopMaximum: 1,
    desktopAvailable: true,
  }

  function createSlotApp() {
    const written: Array<{ host: string, slots: number }> = []
    const app = createAgentApp({
      agentSlots: limits,
      setAgentSlots: (host, slots) => {
        written.push({ host, slots })
        return {
          ...capacity,
          localMaximum: host === 'hogwild'
            ? slots
            : capacity.localMaximum,
        }
      },
      hostCapacity: () => capacity,
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const send = (body: unknown) => app.request(`http://${allowedHost}/api/agents/slots`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    return { app, send, written }
  }

  it('sets the slot count and answers with the capacity in force', async () => {
    const { send, written } = createSlotApp()

    const response = await send({ host: 'hogwild', slots: 4 })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ localMaximum: 4 })
    expect(written).toEqual([
      { host: 'hogwild', slots: 4 },
    ])
  })

  it('refuses a count above the ceiling and writes nothing', async () => {
    const { send, written } = createSlotApp()

    expect((await send({ host: 'hogwild', slots: 5 })).status).toBe(400)
    expect((await send({ host: 'desktop', slots: 3 })).status).toBe(400)
    expect((await send({ slots: 1 })).status).toBe(400)
    expect(written).toEqual([])
  })

  it('reports the control as unavailable while the service exposes no hosts', async () => {
    const app = createApp()

    const response = await app.request(`http://${allowedHost}/api/agents/slots`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ host: 'hogwild', slots: 1 }),
    })

    expect(response.status).toBe(503)
  })

  it('carries the slot bounds in the snapshot, so the tray offers the counts the controller allows', async () => {
    const { app } = createSlotApp()

    const response = await app.request(`http://${allowedHost}/api/state`, {
      headers: { authorization, host: allowedHost },
    })

    await expect(response.json()).resolves.toMatchObject({ agentSlots: limits, hostCapacity: capacity })
  })
})

describe('desktop capacity HTTP boundary', () => {
  it('decodes an idle claim from the controller as an empty Queue', async () => {
    const app = createApp(dashboardSnapshot(), createDesktopBroker({
      now: () => now().getTime(),
    }))
    const response = await app.request(`http://${allowedHost}/api/desktop/claim`, {
      method: 'POST',
      headers: { authorization, host: allowedHost, origin: allowedOrigin },
    })
    expect(response.ok).toBe(true)
    await expect(readDesktopResponse(response)).resolves.toBeNull()
  })

  it('rejects Agent writes to the root-owned budget without changing reported capacity', async () => {
    const desktop = createDesktopBroker({
      now: () => now().getTime(),
    })
    desktop.report({
      protocol: 12,
      memoryGiB: 16,
      reservedGiB: 8,
      agents: 1,
      actions: 0,
    })
    const app = createApp(dashboardSnapshot(), desktop)
    const send = (body: unknown) => app.request(`http://${allowedHost}/api/desktop/capacity`, {
      method: 'POST',
      headers: {
        authorization,
        'host': allowedHost,
        'origin': allowedOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const refused = await send({ memoryGiB: 20 })
    expect(refused.status).toBe(403)
    expect(await refused.text()).toContain('Change Desktop memory in the host configuration.')
    expect((await send({ memoryGiB: 0 })).status).toBe(403)
    expect(desktop.read().report?.memoryGiB).toBe(16)
  })
})

describe('authenticated incident resolution', () => {
  it.each([
    'Resolved',
    'AlreadyResolved',
    'NotFound',
    'Changed',
    'TaskActive',
  ] as const)('returns %s without accepting invalid or unauthenticated evidence', async (_tag) => {
    const resolveIncident = vi.fn<AgentAppOptions['store']['resolveIncident']>(() => _tag === 'Resolved' || _tag === 'AlreadyResolved'
      ? {
          _tag: 'Ok',
          value: { _tag },
        }
      : {
          _tag: 'Err',
          error: { _tag },
        })
    const app = createAgentApp({
      allowedOrigin,
      dashboardPassword,
      dashboardRoot,
      now,
      store: {
        ...agentControls,
        resolveIncident,
        approveIssue: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        approvePullRequest: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'RevisionMismatch' },
        }),
        cancelTask: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'TaskNotFound' },
        }),
        getDashboardSnapshot: () => dashboardSnapshot(),
        listReviewRuns: () => [],
        requestReviewRerun: () => ({
          _tag: 'Rejected',
          reason: { _tag: 'ItemNotFound' },
        }),
      },
    })
    const path = `http://${allowedHost}/api/incidents/resolve`
    const input = {
      incidentId: 'a'.repeat(64),
      lastSeenAt: '2026-10-12T00:00:00.000Z',
      evidence: 'Verified merged fix.',
    }
    const headers = {
      authorization,
      'host': allowedHost,
      'origin': allowedOrigin,
      'content-type': 'application/json',
    }
    const response = await app.request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    })
    expect(response.status).toBe(_tag === 'Resolved' || _tag === 'AlreadyResolved'
      ? 200
      : _tag === 'NotFound'
        ? 404
        : 409)
    expect(resolveIncident).toHaveBeenCalledWith({
      ...input,
      at: now().toISOString(),
    })
    expect((await app.request(path, {
      method: 'POST',
      headers: { ...headers, authorization: '' },
      body: JSON.stringify(input),
    })).status).toBe(401)
    expect((await app.request(path, {
      method: 'POST',
      headers: { ...headers, origin: 'https://other.example' },
      body: JSON.stringify(input),
    })).status).toBe(403)
    expect((await app.request(path, { method: 'POST', headers, body: '{' })).status).toBe(400)
    expect((await app.request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input, evidence: ' ' }),
    })).status).toBe(400)
    expect(resolveIncident).toHaveBeenCalledTimes(1)
  })
})
