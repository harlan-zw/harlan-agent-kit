import type { ActiveAgent, AgentStartState, Incident, QueueEntry } from '../src/types.ts'
import { describe, expect, it } from 'vitest'
import { systemState } from '../dashboard/app/utils/dashboard.ts'
import { hostTasks } from '../dashboard/app/utils/host-tasks.ts'
import {
  capacityRow,
  circuitNotice,
  desktopPresentation,
  documentTitle,
  faviconTone,
  formatElapsed,
  githubRateLimitRow,
  hostPauseScalingNote,
  memoryUtilizationTone,
  nextRoutineInstant,
  pulldBridgePresentation,
  restartNotice,
  retryDeadline,
  serviceUpdatePresentation,
  systemChipState,
} from '../dashboard/app/utils/system.ts'
import { dashboardSnapshot } from './fixtures.ts'

it('withholds desktop activity when its connected protocol cannot accept work', () => {
  const desktop = {
    connected: true,
    current: false,
    protocol: 11,
    seenAt: 0,
    report: {
      protocol: 10,
      memoryGiB: 16,
      reservedGiB: 0,
      agents: 0,
      actions: 0,
    },
  }
  expect(desktopPresentation(desktop, true)).toMatchObject({ label: 'Update required', tone: 'warning', report: null })
  expect(desktopPresentation({ ...desktop, current: true }, false)).toMatchObject({ label: 'Unavailable', report: null })
  expect(desktopPresentation({ ...desktop, current: true }, true)).toMatchObject({ label: 'Idle', report: desktop.report })
})

it('warns about an incompatible desktop while Hogwild can still start work', () => {
  const snapshot = dashboardSnapshot({
    agentStart: { _tag: 'Available' },
    desktop: {
      connected: true,
      current: false,
      protocol: 11,
      seenAt: 0,
      report: {
        protocol: 10,
        memoryGiB: 16,
        reservedGiB: 0,
        agents: 0,
        actions: 0,
      },
    },
  })
  expect(systemChipState(snapshot, new Date(snapshot.generatedAt))).toMatchObject({ _tag: 'DesktopUpdateRequired' })
})

it('shows circuit recovery as due instead of promising a retry in the past', () => {
  expect(retryDeadline('2026-10-08T00:00:00Z', new Date('2026-10-11T00:00:00Z'))).toBe('Retry due')
})

it('names the GitHub credential and counts down without claiming recovery', () => {
  const hold = {
    quota: { _tag: 'User' as const, login: 'harlan-zw' },
    kind: 'Secondary' as const,
    retryAt: '2026-10-10T16:06:45.000Z',
  }
  expect(githubRateLimitRow(hold, new Date('2026-10-10T16:05:00Z'))).toMatchObject({
    credential: 'GitHub account',
    owner: 'harlan-zw',
    limit: 'Secondary rate limit',
    retry: 'Retry in 1m 45s',
  })
  expect(githubRateLimitRow(hold, new Date('2026-10-10T16:07:00Z'))).toMatchObject({
    retry: 'Retry due',
    detail: 'The next GitHub request will check whether the rate limit still applies.',
  })
})

it('surfaces GitHub rate limits before generic Incidents and retains other Incident counts', () => {
  const snapshot = dashboardSnapshot({
    githubRateLimits: [
      {
        quota: { _tag: 'Installation', owner: 'harlan-zw' },
        kind: 'Primary',
        retryAt: '2026-10-10T16:06:45.000Z',
      },
    ],
    incidents: [
      incident(),
      incident({ id: 'rate-limit', operation: 'github_rate_limit' }),
    ],
  })
  expect(systemChipState(snapshot, new Date(snapshot.generatedAt))).toMatchObject({ _tag: 'GitHubRateLimited', incidents: 1 })
})

function activeAgent(overrides: Partial<ActiveAgent> = {}): ActiveAgent {
  return {
    _tag: 'ActiveAgent',
    id: 'agent-1',
    provider: 'codex',
    role: 'review_fix',
    session: { _tag: 'Connected', id: '0f7d1c2e-1111-4222-8333-444455556666' },
    author: 'harlan-zw',
    repository: 'harlan-zw/nuxt-seo',
    repositoryUrl: 'https://github.com/harlan-zw/nuxt-seo',
    subjectKind: 'pull_request',
    itemNumber: 412,
    title: 'A pull request',
    subjectUrl: 'https://github.com/harlan-zw/nuxt-seo/pull/412',
    startedAt: '2026-08-14T11:00:00.000Z',
    updatedAt: '2026-08-14T11:59:30.000Z',
    progress: { percent: 50, label: 'Working' },
    activity: [],
    state: {
      _tag: 'Working',
      workerId: 'worker-1',
      fence: 1,
      leaseExpiresAt: '2026-08-14T12:30:00.000Z',
    },
    ...overrides,
  }
}

it('shows only current host assignments with their Item and progress', () => {
  const snapshot = dashboardSnapshot({
    agents: [
      activeAgent(),
      activeAgent({ id: 'desktop-task', title: 'Desktop work' }),
    ],
    hostTasks: [
      { taskId: 'agent-1', host: 'hogwild' },
      { taskId: 'desktop-task', host: 'desktop' },
    ],
  })
  expect(hostTasks(snapshot, 'desktop')).toMatchObject([
    { title: 'Desktop work', url: 'https://github.com/harlan-zw/nuxt-seo/pull/412', progress: 'Working' },
  ])
  expect(hostTasks(snapshot, 'hogwild')).toMatchObject([
    { title: 'A pull request' },
  ])
  expect(hostTasks({ ...snapshot, hostTasks: [] }, 'desktop')).toEqual([])
})

function incident(overrides: Partial<Incident> = {}): Incident {
  return {
    id: 'incident-1',
    scope: { _tag: 'Repository', repository: 'harlan-zw/unhead' },
    kind: 'github_access',
    severity: 'error',
    message: 'GitHub answered 403.',
    operation: 'poll',
    recovery: { _tag: 'Retrying', attempt: 2, nextAttemptAt: '2026-08-14T12:05:00.000Z' },
    occurrences: 3,
    firstSeenAt: '2026-08-14T11:00:00.000Z',
    lastSeenAt: '2026-08-14T11:58:00.000Z',
    ...overrides,
  }
}

function queueEntry(state: QueueEntry['state'], number = 1): QueueEntry {
  return {
    kind: 'pull_request',
    position: number,
    revisionId: 'a'.repeat(64),
    repository: 'harlan-zw/nuxt-seo',
    repositoryUrl: 'https://github.com/harlan-zw/nuxt-seo',
    number,
    title: `Pull request ${number}`,
    author: 'contributor',
    subjectUrl: `https://github.com/harlan-zw/nuxt-seo/pull/${number}`,
    headSha: 'abc123',
    commitUrl: 'https://github.com/harlan-zw/nuxt-seo/commit/abc123',
    createdAt: '2026-08-14T10:00:00.000Z',
    updatedAt: '2026-08-14T10:00:00.000Z',
    state,
  }
}

describe('documentTitle', () => {
  it('leads with the Needs you count on every page', () => {
    expect(documentTitle(2)).toBe('(2) Harlan GitHub Agent')
    expect(documentTitle(2, 'Stats')).toBe('(2) Stats · Harlan GitHub Agent')
    expect(documentTitle(0, 'How it works')).toBe('How it works · Harlan GitHub Agent')
  })
})

describe('systemChipState', () => {
  it('keeps operation-based recovery out of the Action required state', () => {
    const snapshot = dashboardSnapshot({
      incidents: [
        incident({
          recovery: { _tag: 'OnNextOperation' },
        }),
      ],
    })
    expect(systemState(snapshot)).toEqual({ label: 'Retrying', tone: 'warning' })
  })
  it('withholds live counts after the last confirmed update expires', () => {
    const snapshot = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      agents: [
        activeAgent(),
      ],
    })
    expect(systemChipState(snapshot, new Date('2026-08-13T01:01:31Z'))).toEqual({ _tag: 'Unavailable', lastUpdatedAt: snapshot.generatedAt })
  })

  it('reports nothing before the first snapshot, so placeholder state never reads as amber', () => {
    expect(systemChipState(dashboardSnapshot({
      generatedAt: '',
      agentStart: { _tag: 'WritesDisabled' },
    }), new Date('2026-08-13T01:00:00Z'))).toEqual({ _tag: 'Loading' })
  })

  it('reads grey with the running count and pulses only while an agent runs', () => {
    const idle = systemChipState(dashboardSnapshot({
      agentStart: { _tag: 'Available' },
    }), new Date('2026-08-13T01:00:00Z'))
    expect(idle).toEqual({
      _tag: 'Normal',
      active: 0,
      maximum: 4,
      live: false,
    })

    const busy = systemChipState(dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      agents: [
        activeAgent(),
      ],
    }), new Date('2026-08-13T01:00:00Z'))
    expect(busy).toMatchObject({ _tag: 'Normal', active: 1, live: true })
  })

  it('counts the Agent slots each host holds, so the chip follows the control', () => {
    const capacity = {
      localActive: 1,
      localMaximum: 3,
      desktopActive: 0,
      desktopMaximum: 1,
      desktopAvailable: true,
    }
    const connected = systemChipState(dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      hostCapacity: capacity,
    }), new Date('2026-08-13T01:00:00Z'))
    expect(connected).toMatchObject({ maximum: 4 })

    const alone = systemChipState(dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      hostCapacity: { ...capacity, desktopAvailable: false },
    }), new Date('2026-08-13T01:00:00Z'))
    expect(alone).toMatchObject({ maximum: 3 })
  })

  it('names the one reason work cannot start', () => {
    const reasons: Array<[AgentStartState, string]> = [
      [
        { _tag: 'Paused' },
        'Paused',
      ],
      [
        { _tag: 'WritesDisabled' },
        'Writes off',
      ],
      [
        { _tag: 'ReserveReached' },
        'Reserve reached',
      ],
      [
        { _tag: 'CapacityUnavailable' },
        'No capacity',
      ],
      [
        { _tag: 'RestartRequested' },
        'Restarting after current work',
      ],
    ]
    reasons.forEach(([agentStart, reason]) => {
      expect(systemChipState(dashboardSnapshot({ agentStart }), new Date('2026-08-13T01:00:00Z'))).toMatchObject({ _tag: 'CannotStart', reason })
    })
  })

  it('names Manual only when every candidate waits on an Approval', () => {
    const waiting = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      selectionMode: 'manual',
      queue: [
        queueEntry({ _tag: 'AwaitingApproval', kind: 'review' }),
      ],
    })
    expect(systemChipState(waiting, new Date(waiting.generatedAt))).toMatchObject({ _tag: 'CannotStart', reason: 'Manual' })

    const flowing = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      selectionMode: 'manual',
      queue: [
        queueEntry({ _tag: 'AwaitingApproval', kind: 'review' }),
        queueEntry({ _tag: 'Queued', work: 'review_fix' }, 2),
      ],
    })
    expect(systemChipState(flowing, new Date(flowing.generatedAt))._tag).toBe('Normal')

    const empty = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      selectionMode: 'manual',
    })
    expect(systemChipState(empty, new Date(empty.generatedAt))._tag).toBe('Normal')
  })

  it('turns red with the count once an Incident is open, even while paused', () => {
    const snapshot = dashboardSnapshot({
      agentStart: { _tag: 'Paused' },
      incidents: [
        incident(),
        incident({ id: 'incident-2', severity: 'warning' }),
      ],
      agents: [
        activeAgent(),
      ],
    })
    expect(systemChipState(snapshot, new Date(snapshot.generatedAt))).toEqual({
      _tag: 'Incident',
      incidents: 2,
      active: 1,
      maximum: 4,
      live: true,
    })
  })

  it('pulses and surfaces live Pulld runs even when local agents are idle, and warns when Pulld is offline', () => {
    const activePulld = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      pulldBridge: {
        _tag: 'Connected',
        relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
        connectedWorkers: 1,
        activeJobs: 2,
        providers: [],
        jobs: [
          {
            id: 'j1',
            repo: 'harlan-zw/pulld',
            trigger: 'pr_review',
            backend: 'claude',
            state: 'running',
            createdAt: '2026-08-13T00:59:00.000Z',
            updatedAt: '2026-08-13T00:59:30.000Z',
          },
          {
            id: 'j2',
            repo: 'harlan-zw/harlan-agent-kit',
            trigger: 'repair',
            backend: 'codex',
            state: 'queued',
            createdAt: '2026-08-13T00:59:40.000Z',
            updatedAt: '2026-08-13T00:59:40.000Z',
          },
        ],
        checkedAt: '2026-08-13T01:00:00.000Z',
      },
    })
    expect(systemChipState(activePulld, new Date(activePulld.generatedAt))).toEqual({
      _tag: 'Normal',
      active: 0,
      maximum: 4,
      live: true,
      pulld: {
        running: 2,
        queued: 1,
        offline: false,
        label: 'Pulld 2 · 1q',
      },
    })

    const offlinePulld = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      pulldBridge: {
        _tag: 'NoWorkers',
        relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
        activeJobs: 0,
        providers: [],
        checkedAt: '2026-08-13T01:00:00.000Z',
      },
    })
    expect(systemChipState(offlinePulld, new Date(offlinePulld.generatedAt))).toMatchObject({
      _tag: 'PulldOffline',
      reason: 'Pulld offline',
      live: false,
    })

    const unavailablePulld = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      pulldBridge: {
        _tag: 'Unavailable',
        relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
        reason: 'HTTP 503',
        checkedAt: '2026-08-13T01:00:00.000Z',
      },
    })
    expect(systemChipState(unavailablePulld, new Date(unavailablePulld.generatedAt))).toMatchObject({
      _tag: 'PulldOffline',
      reason: 'Pulld unavailable',
      live: false,
    })

    const unauthenticatedPulld = dashboardSnapshot({
      agentStart: { _tag: 'Available' },
      pulldBridge: {
        _tag: 'Connected',
        relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
        connectedWorkers: 1,
        activeJobs: 0,
        providers: [
          {
            kind: 'claude',
            id: 'local:claude',
            ready: false,
            detail: 'Claude authentication failed. Run claude auth login, then retry doctor.',
          },
          {
            kind: 'codex',
            id: 'local:codex',
            ready: true,
          },
        ],
        daemons: [
          {
            daemonId: 'daemon-hogwild',
            hostname: 'hogwild',
            maxConcurrency: 4,
            activeJobs: 0,
            drivers: [
              {
                kind: 'claude',
                id: 'local:claude',
                ready: false,
                detail: 'Claude authentication failed. Run claude auth login, then retry doctor.',
              },
              {
                kind: 'codex',
                id: 'local:codex',
                ready: true,
              },
            ],
          },
        ],
        jobs: [],
        checkedAt: '2026-08-13T01:00:00.000Z',
      },
    })
    expect(systemChipState(unauthenticatedPulld, new Date(unauthenticatedPulld.generatedAt))).toMatchObject({
      _tag: 'PulldDriverWarning',
      reason: 'Pulld: claude auth',
      detail: 'claude: Claude authentication failed. Run claude auth login, then retry doctor.',
      live: false,
    })
  })
})

describe('capacityRow', () => {
  it('shows what is left and whether the Reserve holds it', () => {
    const open = capacityRow({
      provider: 'codex',
      reservePercent: 20,
      capacity: { _tag: 'Available', usedPercent: 63.26, resetsAt: '2026-08-17T00:00:00.000Z' },
    })
    expect(open).toMatchObject({
      name: 'Codex',
      value: '36.7% left',
      detail: 'Reserve 20%',
      resetsAt: '2026-08-17T00:00:00.000Z',
      tone: 'neutral',
    })

    const held = capacityRow({
      provider: 'codex',
      reservePercent: 20,
      capacity: { _tag: 'Available', usedPercent: 85, resetsAt: '2026-08-17T00:00:00.000Z' },
    })
    expect(held).toMatchObject({ value: '15% left', detail: 'Reserve 20% reached', tone: 'warning' })
  })

  it('says when a provider publishes no limit or cannot be read', () => {
    expect(capacityRow({
      provider: 'opencode',
      reservePercent: 0,
      capacity: { _tag: 'Unpublished' },
    }))
      .toMatchObject({
        name: 'opencode',
        value: 'Not published',
        resetsAt: null,
        tone: 'neutral',
      })
    expect(capacityRow({
      provider: 'codex',
      reservePercent: 20,
      capacity: { _tag: 'Unavailable', reason: 'Login expired.' },
    }))
      .toMatchObject({ value: 'Unavailable', detail: 'Login expired.', tone: 'warning' })
  })
})

describe('circuitNotice', () => {
  const base = {
    id: 'circuit-1',
    provider: 'codex' as const,
    credential: 'chatgpt',
    model: 'gpt-5.6-sol',
    failureClass: 'network' as const,
    failures: 3,
    lastDetail: 'ECONNRESET',
    updatedAt: '2026-08-14T11:00:00.000Z',
  }

  it('stays silent while the circuit is closed', () => {
    expect(circuitNotice({
      ...base,
      state: { _tag: 'Closed' },
    })).toBeUndefined()
  })

  it('names the provider, the failure count, and when the next attempt happens', () => {
    const open = circuitNotice({
      ...base,
      state: { _tag: 'Open', retryAt: '2026-08-14T11:30:00.000Z' },
    })
    expect(open).toEqual({ _tag: 'Open', text: 'Codex circuit is open after 3 failures (network).', retryAt: '2026-08-14T11:30:00.000Z' })

    const half = circuitNotice({
      ...base,
      failures: 1,
      state: {
        _tag: 'HalfOpen',
        workerId: 'w',
        fence: 1,
        leaseExpiresAt: '2026-08-14T11:40:00.000Z',
      },
    })
    expect(half?._tag).toBe('HalfOpen')
  })
})

describe('restartNotice', () => {
  const base = {
    id: 'restart-1',
    source: 'dashboard' as const,
    operation: { _tag: 'Restart' as const },
    requestedAt: '2026-08-14T11:00:00.000Z',
  }

  it('renders nothing for no request or a finished one', () => {
    expect(restartNotice(null)).toBeUndefined()
    expect(restartNotice({
      ...base,
      _tag: 'Completed',
      restartingAt: '2026-08-14T11:05:00.000Z',
      completedAt: '2026-08-14T11:06:00.000Z',
    })).toBeUndefined()
  })

  it('carries the reason when the restart needs a person', () => {
    expect(restartNotice({ ...base, _tag: 'Requested' })?._tag).toBe('Requested')
    expect(restartNotice({ ...base, _tag: 'Restarting', restartingAt: '2026-08-14T11:05:00.000Z' })?._tag).toBe('Restarting')
    expect(restartNotice({
      ...base,
      _tag: 'ActionRequired',
      actionRequiredAt: '2026-08-14T11:07:00.000Z',
      reason: 'The new process never answered /health.',
    }))
      .toEqual({ _tag: 'ActionRequired', text: 'Restart did not complete: The new process never answered /health.' })
  })

  it('names an Update separately from a plain restart', () => {
    const request = {
      ...base,
      _tag: 'Requested' as const,
      operation: {
        _tag: 'Update' as const,
        targetCommit: 'b'.repeat(40),
        preparation: 'Ready' as const,
      },
    }
    expect(restartNotice(request)).toEqual({ _tag: 'Requested', text: 'Update requested. Active work finishes first.' })
    expect(restartNotice({ ...request, source: 'schedule' })).toEqual({ _tag: 'Requested', text: 'Scheduled update requested. Active work finishes first.' })
  })
})

describe('serviceUpdatePresentation', () => {
  const deployedCommit = 'a'.repeat(40)
  const latestCommit = 'b'.repeat(40)

  it('makes an available Update the exception', () => {
    expect(serviceUpdatePresentation({
      _tag: 'Available',
      deployedCommit,
      latestCommit,
      checkedAt: '2026-09-02T03:00:00.000Z',
    })).toEqual({
      label: 'Update available',
      tone: 'warning',
      deployedCommit: 'aaaaaaa',
      latestCommit: 'bbbbbbb',
      checkedAt: '2026-09-02T03:00:00.000Z',
      detail: undefined,
    })
  })

  it('keeps current and unavailable checks explicit', () => {
    expect(serviceUpdatePresentation({
      _tag: 'Current',
      deployedCommit,
      latestCommit: deployedCommit,
      checkedAt: '2026-09-02T03:00:00.000Z',
    }).label).toBe('Current')
    const unavailable = serviceUpdatePresentation({
      _tag: 'Unavailable',
      deployedCommit,
      checkedAt: '2026-09-02T03:00:00.000Z',
      reason: 'The latest commit could not be checked. Retry later.',
    })
    expect(unavailable).toMatchObject({ label: 'Check failed', tone: 'warning' })
    expect(unavailable.latestCommit).toBeUndefined()
  })
})

describe('nextRoutineInstant', () => {
  it('finds the next weekday morning in the Routine time zone', () => {
    // Friday 14 August 2026, 02:00 UTC is 12:00 in Sydney, past the 09:00 slot.
    const from = new Date('2026-08-14T02:00:00.000Z')
    const next = nextRoutineInstant({
      crons: ['0 9 * * 1-5'],
      timeZone: 'Australia/Sydney',
      enabled: true,
    }, from)
    // Monday 17 August 09:00 AEST is 23:00 UTC on Sunday 16 August.
    expect(next?.toISOString()).toBe('2026-08-16T23:00:00.000Z')
  })

  it('takes the earliest of several expressions and skips a disabled Routine', () => {
    const from = new Date('2026-08-14T02:00:00.000Z')
    const next = nextRoutineInstant({
      crons: ['0 9 * * 1-5', '30 14 * * *'],
      timeZone: 'Australia/Sydney',
      enabled: true,
    }, from)
    expect(next?.toISOString()).toBe('2026-08-14T04:30:00.000Z')
    expect(nextRoutineInstant({
      crons: ['0 9 * * *'],
      timeZone: 'UTC',
      enabled: false,
    }, from)).toBeUndefined()
  })
})

describe('faviconTone', () => {
  it('goes red for a failing repository or an Incident nobody retries', () => {
    expect(faviconTone(dashboardSnapshot({
      incidents: [
        incident({
          recovery: { _tag: 'Exhausted' },
        }),
      ],
    }), 0)).toBe('error')
    expect(faviconTone(dashboardSnapshot({
      repositories: [
        {
          github: 'harlan-zw/unhead',
          enabled: true,
          writesEnabled: true,
          ownership: 'owned',
          lastAttemptAt: null,
          lastSuccessAt: null,
          lastError: 'boom',
          paused: false,
          subjectCount: 0,
        },
      ],
    }), 0)).toBe('error')
  })

  it('goes amber when a decision waits or a retry is under way, else green', () => {
    expect(faviconTone(dashboardSnapshot(), 2)).toBe('warning')
    expect(faviconTone(dashboardSnapshot({
      incidents: [
        incident(),
      ],
    }), 0)).toBe('warning')
    expect(faviconTone(dashboardSnapshot(), 0)).toBe('success')
  })
})

describe('host capacity presentation', () => {
  it('formats elapsed job runtime concisely', () => {
    const now = new Date('2026-11-26T05:00:00Z')
    expect(formatElapsed(now.getTime() - 42_000, now)).toBe('42s')
    expect(formatElapsed(now.getTime() - 195_000, now)).toBe('3m 15s')
    expect(formatElapsed(now.getTime() - 4_500_000, now)).toBe('1h 15m')
  })

  it('describes pause-time memory expansion and reserve release for each host', () => {
    expect(hostPauseScalingNote({
      host: 'hogwild',
      paused: false,
      memoryGiB: 42,
      actionsMemoryGiB: 52,
      maintenanceReserve: 0,
    })).toBeNull()
    expect(hostPauseScalingNote({
      host: 'hogwild',
      paused: true,
      memoryGiB: 42,
      actionsMemoryGiB: 52,
      maintenanceReserve: 0,
    }))
      .toBe('Paused: maintenance slot released. Actions memory expanded from 42 to 52 GiB.')
    expect(hostPauseScalingNote({
      host: 'hogwild',
      paused: true,
      memoryGiB: 42,
      actionsMemoryGiB: 42,
      maintenanceReserve: 0,
    }))
      .toBe('Paused: maintenance slot released to GitHub Actions.')
    expect(hostPauseScalingNote({
      host: 'desktop',
      paused: true,
      memoryGiB: 16,
      desktopCurrent: true,
    }))
      .toBe('Paused: maintenance slot released. All 16 GiB open to GitHub Actions.')
    expect(hostPauseScalingNote({
      host: 'desktop',
      paused: true,
      memoryGiB: 16,
      desktopCurrent: false,
    })).toBeNull()
  })

  it('signals warning only when host memory or CPU utilisation reaches 85 percent', () => {
    expect(memoryUtilizationTone(32, 52)).toBe('neutral')
    expect(memoryUtilizationTone(45, 52)).toBe('warning')
    expect(memoryUtilizationTone(0, 0)).toBe('neutral')
  })

  it('formats Pulld Bridge status across Connected, NoWorkers, and Unavailable states with daemons and deep-linked jobs', () => {
    const at = '2026-12-04T00:00:00.000Z'
    expect(pulldBridgePresentation(undefined)).toBeNull()
    expect(pulldBridgePresentation({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 2,
      providers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: true,
          detail: 'Authenticated.',
        },
        {
          kind: 'agy',
          id: 'local:agy',
          ready: false,
          detail: 'Run agy login.',
        },
      ],
      daemons: [
        {
          daemonId: 'daemon-hogwild',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 2,
          drivers: [
            {
              kind: 'claude',
              id: 'local:claude',
              ready: true,
              detail: 'Authenticated.',
            },
            {
              kind: 'agy',
              id: 'local:agy',
              ready: false,
              detail: 'Run agy login.',
            },
          ],
        },
      ],
      jobs: [
        {
          id: 'job-1',
          repo: 'harlan-zw/pulld',
          trigger: 'pr_review',
          backend: 'claude',
          state: 'running',
          daemonId: 'daemon-hogwild',
          prNumber: 125,
          createdAt: '2026-12-03T23:58:00.000Z',
          updatedAt: '2026-12-03T23:59:30.000Z',
        },
        {
          id: 'job-2',
          repo: 'harlan-zw/harlan-agent-kit',
          trigger: 'daily-checkin',
          backend: 'codex',
          state: 'queued',
          runUrl: 'https://github.com/harlan-zw/harlan-agent-kit/actions/runs/99',
          createdAt: '2026-12-03T23:59:00.000Z',
          updatedAt: '2026-12-03T23:59:00.000Z',
        },
        {
          id: 'job-3',
          repo: 'harlan-zw/mdream',
          trigger: 'issue_triage',
          backend: 'claude',
          state: 'failed',
          issueNumber: 19,
          createdAt: '2026-12-03T23:40:00.000Z',
          updatedAt: '2026-12-03T23:45:00.000Z',
        },
      ],
      checkedAt: at,
    })).toEqual({
      _tag: 'Connected',
      label: '1 driver auth issue',
      tone: 'warning',
      relayHost: 'pulld-relay.harlanzw.workers.dev',
      connectedBridges: 1,
      activeJobs: 2,
      runningCount: 2,
      queuedCount: 1,
      totalConcurrency: 4,
      capacitySummary: 'hogwild · 2 / 4 active',
      providers: [
        {
          id: 'local:claude',
          kind: 'claude',
          label: 'Claude',
          ready: true,
          tone: 'success',
          statusLabel: 'Ready',
          detail: 'Authenticated.',
        },
        {
          id: 'local:agy',
          kind: 'agy',
          label: 'Antigravity',
          ready: false,
          tone: 'warning',
          statusLabel: 'Login needed',
          detail: 'Run agy login.',
        },
      ],
      daemons: [
        {
          daemonId: 'daemon-hogwild',
          name: 'hogwild',
          activeJobs: 2,
          maxConcurrency: 4,
          readyDriverCount: 1,
          drivers: [
            {
              id: 'local:claude',
              kind: 'claude',
              label: 'Claude',
              ready: true,
              tone: 'success',
              statusLabel: 'Ready',
              detail: 'Authenticated.',
            },
            {
              id: 'local:agy',
              kind: 'agy',
              label: 'Antigravity',
              ready: false,
              tone: 'warning',
              statusLabel: 'Login needed',
              detail: 'Run agy login.',
            },
          ],
          pausedLanes: [],
          pauseLabel: null,
          pauseReason: null,
        },
      ],
      unhealthyDrivers: [
        {
          id: 'local:agy',
          kind: 'agy',
          label: 'Antigravity',
          daemonId: 'daemon-hogwild',
          daemonName: 'hogwild',
          detail: 'Run agy login.',
          isAuthError: true,
        },
      ],
      activeJobRows: [
        {
          id: 'job-1',
          repo: 'harlan-zw/pulld',
          trigger: 'pr_review',
          backend: 'claude',
          state: 'running',
          stateLabel: 'Running',
          tone: 'success',
          live: true,
          daemonId: 'daemon-hogwild',
          daemonName: 'hogwild',
          prNumber: 125,
          issueNumber: null,
          reference: '#125',
          url: 'https://github.com/harlan-zw/pulld/pull/125',
          createdAt: '2026-12-03T23:58:00.000Z',
          updatedAt: '2026-12-03T23:59:30.000Z',
        },
        {
          id: 'job-2',
          repo: 'harlan-zw/harlan-agent-kit',
          trigger: 'daily-checkin',
          backend: 'codex',
          state: 'queued',
          stateLabel: 'Queued',
          tone: 'neutral',
          live: false,
          daemonId: null,
          daemonName: null,
          prNumber: null,
          issueNumber: null,
          reference: null,
          url: 'https://github.com/harlan-zw/harlan-agent-kit/actions/runs/99',
          createdAt: '2026-12-03T23:59:00.000Z',
          updatedAt: '2026-12-03T23:59:00.000Z',
        },
      ],
      recentJobRows: [
        {
          id: 'job-3',
          repo: 'harlan-zw/mdream',
          trigger: 'issue_triage',
          backend: 'claude',
          state: 'failed',
          stateLabel: 'Failed',
          tone: 'error',
          live: false,
          daemonId: null,
          daemonName: null,
          prNumber: null,
          issueNumber: 19,
          reference: '#19',
          url: 'https://github.com/harlan-zw/mdream/issues/19',
          createdAt: '2026-12-03T23:40:00.000Z',
          updatedAt: '2026-12-03T23:45:00.000Z',
        },
      ],
      detail: 'agy: Run agy login.',
      checkedAt: at,
    })

    expect(pulldBridgePresentation({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: false,
          detail: 'Claude authentication failed. Run claude auth login, then retry doctor.',
        },
        {
          kind: 'ollama',
          id: 'local:ollama',
          ready: false,
          detail: 'Ollama server is not reachable.',
        },
      ],
      checkedAt: at,
    })).toMatchObject({
      _tag: 'Connected',
      label: '2 drivers need attention',
      tone: 'warning',
      unhealthyDrivers: [
        {
          id: 'local:claude',
          kind: 'claude',
          label: 'Claude',
          daemonId: null,
          daemonName: null,
          detail: 'Claude authentication failed. Run claude auth login, then retry doctor.',
          isAuthError: true,
        },
        {
          id: 'local:ollama',
          kind: 'ollama',
          label: 'Ollama',
          daemonId: null,
          daemonName: null,
          detail: 'Ollama server is not reachable.',
          isAuthError: false,
        },
      ],
      detail: 'claude: Claude authentication failed. Run claude auth login, then retry doctor. · ollama: Ollama server is not reachable.',
    })

    // Multi-daemon: catches unhealthy driver on one daemon even when aggregate providers marks it ready, and disambiguates duplicate kinds.
    expect(pulldBridgePresentation({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 2,
      activeJobs: 0,
      providers: [
        {
          kind: 'claude',
          id: 'local:claude',
          ready: true,
          detail: 'Authenticated.',
        },
      ],
      daemons: [
        {
          daemonId: 'd1',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 0,
          drivers: [
            {
              kind: 'claude',
              id: 'local:claude',
              ready: false,
              detail: 'Run claude auth login.',
            },
          ],
        },
        {
          daemonId: 'd2',
          hostname: 'desktop',
          maxConcurrency: 2,
          activeJobs: 0,
          drivers: [
            {
              kind: 'claude',
              id: 'local:claude',
              ready: false,
              detail: 'Token expired.',
            },
          ],
        },
      ],
      jobs: [],
      checkedAt: at,
    })).toMatchObject({
      label: '2 driver auth issues',
      tone: 'warning',
      detail: 'claude (hogwild): Run claude auth login. · claude (desktop): Token expired.',
    })

    expect(pulldBridgePresentation({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [],
      daemons: [
        {
          daemonId: 'd1',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 0,
          drivers: [],
          pausedLanes: ['review', 'patch'],
          pauseReason: 'All ready providers reached their usage limit.',
        },
      ],
      jobs: [],
      checkedAt: at,
    })).toMatchObject({
      label: 'Connected',
      tone: 'success',
      capacitySummary: 'hogwild · idle (0 / 4)',
      runningCount: 0,
      queuedCount: 0,
      totalConcurrency: 4,
      unhealthyDrivers: [],
      daemons: [
        {
          daemonId: 'd1',
          pausedLanes: ['review', 'patch'],
          pauseLabel: 'Review + Patch lanes paused',
          pauseReason: 'All ready providers reached their usage limit.',
        },
      ],
      detail: null,
    })
    expect(pulldBridgePresentation({
      _tag: 'Connected',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      connectedWorkers: 1,
      activeJobs: 0,
      providers: [],
      daemons: [
        {
          daemonId: 'd1',
          hostname: 'hogwild',
          maxConcurrency: 4,
          activeJobs: 0,
          drivers: [],
          pausedLanes: ['review'],
        },
      ],
      jobs: [],
      checkedAt: at,
    })).toMatchObject({
      daemons: [
        {
          pausedLanes: ['review'],
          pauseLabel: 'Review lane paused',
          pauseReason: null,
        },
      ],
    })

    expect(pulldBridgePresentation({
      _tag: 'NoWorkers',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      activeJobs: 0,
      providers: [],
      checkedAt: at,
    })).toMatchObject({
      _tag: 'NoWorkers',
      label: 'No bridges',
      tone: 'warning',
      connectedBridges: 0,
      capacitySummary: 'No bridges connected',
      providers: [],
      daemons: [],
      activeJobRows: [],
      recentJobRows: [],
    })
    expect(pulldBridgePresentation({
      _tag: 'Unavailable',
      relayUrl: 'https://pulld-relay.harlanzw.workers.dev',
      reason: 'Relay health returned HTTP 503.',
      checkedAt: at,
    })).toMatchObject({
      _tag: 'Unavailable',
      label: 'Unavailable',
      tone: 'warning',
      connectedBridges: null,
      activeJobs: null,
      providers: [],
      daemons: [],
      activeJobRows: [],
      recentJobRows: [],
      detail: 'Relay health returned HTTP 503.',
    })
  })
})
