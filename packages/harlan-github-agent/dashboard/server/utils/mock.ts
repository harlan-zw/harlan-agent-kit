import type { H3Event } from 'h3'
import type { DashboardSnapshot } from '../../../src/types.ts'
import { randomBytes } from 'node:crypto'
import { createError } from 'h3'
import { AGENT_MODELS, OPENCODE_AGENT_PROFILE } from '../../../src/agent-profile.ts'
import { DESKTOP_PROTOCOL } from '../../../src/desktop-protocol.ts'
import { dashboardSnapshot, pullRequestItem } from '../../../test/fixtures.ts'

/**
 * A dev-only stand-in for the service, so the dashboard has state to render
 * without the real controller. Never served from `.output/public`: the service
 * only ever serves that directory, and every handler here 404s outside dev.
 *
 * Scenario via `DASHBOARD_MOCK_SCENARIO`: `default`, `paused`, `stale`, `calm`, `rate-limited`.
 */
export function assertDevMock(event: H3Event): void {
  if (!import.meta.dev) {
    throw createError({
      statusCode: 404,
      statusMessage: 'Not Found',
      data: { path: event.path },
    })
  }
}

const hex = (seed: string): string => seed.repeat(64).slice(0, 64)

/** Task IDs are 64 hex characters, so Cancel validates them like the controller does. */
export const mockTaskId = (): string => randomBytes(32).toString('hex')
const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()
const daysAhead = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString()

function fixture(): DashboardSnapshot {
  const nuxtSeo = 'harlan-zw/nuxt-seo'
  const unhead = 'unjs/unhead'
  const reviewPullRequest = pullRequestItem({
    repository: nuxtSeo,
    number: 412,
    title: 'fix(sitemap): honour trailing slash on nested routes',
    author: 'harlan-zw',
    url: `https://github.com/${nuxtSeo}/pull/412`,
    headSha: '2670f98e1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d',
    headRef: 'fix/sitemap-trailing-slash',
    mergeState: 'clean',
  })
  const contributorPullRequest = pullRequestItem({
    repository: nuxtSeo,
    number: 418,
    title: 'feat(robots): allow per-route disallow rules',
    author: 'octocat',
    url: `https://github.com/${nuxtSeo}/pull/418`,
    headSha: 'b348f3551a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d',
    headRef: 'feat/per-route-disallow',
    headRepository: 'octocat/nuxt-seo',
    mergeState: 'clean',
  })
  return dashboardSnapshot({
    agentModels: AGENT_MODELS,
    hostCapacity: {
      localActive: 1,
      localMaximum: 4,
      desktopActive: 1,
      desktopMaximum: 2,
      desktopAvailable: true,
      localMemory: {
        memoryGiB: 42,
        actionsMemoryGiB: 42,
        reservedGiB: 22,
        maintenanceReserve: 1,
        actions: 2,
        agents: 1,
      },
    },
    agentSlots: {
      hogwildCeiling: 4,
      hogwildMemoryMaximum: 4,
      desktopCeiling: 2,
      memoryPerAgentGiB: 8,
    },
    hostTasks: [
      {
        taskId: hex('1'),
        host: 'desktop',
      },
      { taskId: 'run-1', host: 'hogwild' },
    ],
    desktop: {
      connected: true,
      current: true,
      protocol: DESKTOP_PROTOCOL,
      report: {
        protocol: DESKTOP_PROTOCOL,
        memoryGiB: 16,
        reservedGiB: 12,
        agents: 1,
        actions: 1,
        jobs: {
          _tag: 'Available',
          jobs: [
            {
              runner: 'desktop-1',
              repository: nuxtSeo,
              name: 'Build and test sitemap fixtures across supported Nuxt versions',
              startedAt: Date.now() - 120_000,
            },
          ],
        },
      },
    },
    status: 'degraded',
    mutationsEnabled: true,
    serviceUpdate: {
      _tag: 'Available',
      deployedCommit: '4f57e66b7d1c2e3f4a5b6c7d8e9f001122334455',
      latestCommit: 'e98866d07987ca2390299382c1a8352bd016e741',
      checkedAt: minutesAgo(2),
    },
    agentStart: { _tag: 'Available' },
    openPullRequests: 5,
    providerCapacities: [
      {
        provider: 'codex',
        reservePercent: 20,
        capacity: {
          _tag: 'Available',
          usedPercent: 63.4,
          resetsAt: daysAhead(3),
        },
      },
      {
        provider: 'opencode',
        reservePercent: 0,
        capacity: { _tag: 'Unpublished' },
      },
      {
        provider: 'agy',
        reservePercent: 0,
        capacity: { _tag: 'Unpublished' },
      },
    ],
    repositories: [
      {
        github: nuxtSeo,
        enabled: true,
        writesEnabled: true,
        ownership: 'owned',
        lastAttemptAt: minutesAgo(1),
        lastSuccessAt: minutesAgo(1),
        lastError: null,
        paused: false,
        subjectCount: 4,
      },
      {
        github: unhead,
        enabled: true,
        writesEnabled: true,
        ownership: 'maintained',
        lastAttemptAt: minutesAgo(2),
        lastSuccessAt: minutesAgo(35),
        lastError: 'GitHub answered 403 for unjs/unhead.',
        paused: false,
        subjectCount: 2,
      },
      {
        github: 'harlan-zw/harlan-agent-kit',
        enabled: true,
        writesEnabled: false,
        ownership: 'owned',
        lastAttemptAt: minutesAgo(1),
        lastSuccessAt: minutesAgo(1),
        lastError: null,
        paused: false,
        subjectCount: 1,
      },
    ],
    items: [
      {
        ...reviewPullRequest,
        revisionId: hex('a'),
        observedAt: minutesAgo(3),
        dismissed: false,
        approval: { _tag: 'NotRequired' },
      },
      {
        ...contributorPullRequest,
        revisionId: hex('b'),
        observedAt: minutesAgo(8),
        dismissed: false,
        approval: { _tag: 'ReviewRequired' },
      },
    ],
    agents: [
      {
        _tag: 'ActiveAgent',
        id: hex('1'),
        provider: 'codex',
        role: 'review_fix',
        session: { _tag: 'Connected', id: '0f7d1c2e-1111-4222-8333-444455556666' },
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        subjectKind: 'pull_request',
        itemNumber: 412,
        title: reviewPullRequest.title,
        author: 'harlan-zw',
        subjectUrl: reviewPullRequest.url,
        headSha: reviewPullRequest.headSha,
        commitUrl: `https://github.com/${nuxtSeo}/commit/${reviewPullRequest.headSha}`,
        startedAt: minutesAgo(4),
        updatedAt: minutesAgo(0),
        progress: { percent: 40, label: 'Repair' },
        activity: [
          {
            _tag: 'Command',
            at: minutesAgo(3),
            command: 'pnpm test --filter sitemap',
            output: 'Tests  2 failed | 41 passed (43)',
            exitCode: 1,
          },
          {
            _tag: 'FileChange',
            at: minutesAgo(1),
            changes: [
              { path: 'src/runtime/sitemap/urlset.ts', kind: 'update' },
            ],
          },
        ],
        state: {
          _tag: 'Working',
          workerId: 'lease-1',
          fence: 3,
          leaseExpiresAt: daysAhead(0.01),
        },
      },
    ],
    incidents: [
      {
        id: 'retained-repair',
        scope: {
          _tag: 'Task',
          taskId: `logged-finding:${hex('d')}`,
          repository: nuxtSeo,
          itemNumber: 412,
        },
        kind: 'unknown',
        severity: 'error',
        message: 'Repair recovery was interrupted. Apply the retained commit again.',
        operation: 'publication',
        recovery: { _tag: 'ActionRequired' },
        occurrences: 1,
        firstSeenAt: minutesAgo(35),
        lastSeenAt: minutesAgo(2),
      },
      {
        id: 'incident-1',
        scope: { _tag: 'Repository', repository: unhead },
        kind: 'github_access',
        severity: 'error',
        message: 'GitHub answered 403 for unjs/unhead. The installation may have lost access.',
        operation: 'poll',
        recovery: {
          _tag: 'Retrying',
          attempt: 2,
          nextAttemptAt: daysAhead(0.002),
        },
        occurrences: 3,
        firstSeenAt: minutesAgo(35),
        lastSeenAt: minutesAgo(2),
      },
    ],
    repairRecoveryCandidates: [
      {
        _tag: 'Plan',
        taskId: `logged-finding:${hex('d')}`,
        commitSha: 'e'.repeat(40),
        repository: nuxtSeo,
        pullRequestNumber: 412,
        reason: 'Repair recovery was interrupted. Apply the retained commit again.',
      },
    ],
    queue: [
      {
        kind: 'pull_request',
        position: 1,
        revisionId: hex('a'),
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        number: 412,
        title: reviewPullRequest.title,
        author: 'harlan-zw',
        subjectUrl: reviewPullRequest.url,
        headSha: reviewPullRequest.headSha,
        commitUrl: `https://github.com/${nuxtSeo}/commit/${reviewPullRequest.headSha}`,
        createdAt: minutesAgo(40),
        updatedAt: minutesAgo(4),
        state: { _tag: 'Active', work: 'review_fix' },
      },
      {
        kind: 'pull_request',
        position: 2,
        revisionId: hex('b'),
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        number: 418,
        title: contributorPullRequest.title,
        author: 'octocat',
        subjectUrl: contributorPullRequest.url,
        headSha: contributorPullRequest.headSha,
        commitUrl: `https://github.com/${nuxtSeo}/commit/${contributorPullRequest.headSha}`,
        createdAt: minutesAgo(90),
        updatedAt: minutesAgo(8),
        state: { _tag: 'AwaitingApproval', kind: 'review' },
      },
      {
        kind: 'issue',
        position: 3,
        revisionId: hex('c'),
        repository: unhead,
        repositoryUrl: `https://github.com/${unhead}`,
        number: 731,
        title: 'useHead drops meta tags after client navigation',
        author: 'contributor',
        subjectUrl: `https://github.com/${unhead}/issues/731`,
        createdAt: minutesAgo(120),
        updatedAt: minutesAgo(15),
        state: { _tag: 'AwaitingApproval', kind: 'issue_triage' },
      },
      {
        kind: 'pull_request',
        position: 4,
        revisionId: hex('d'),
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        number: 420,
        title: 'chore(deps): bump vite to 7.2',
        author: 'renovate',
        subjectUrl: `https://github.com/${nuxtSeo}/pull/420`,
        headSha: 'ca5595d11a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d',
        commitUrl: `https://github.com/${nuxtSeo}/commit/ca5595d1`,
        createdAt: minutesAgo(30),
        updatedAt: minutesAgo(30),
        state: { _tag: 'Queued', work: 'adversarial_review' },
      },
      {
        kind: 'issue',
        position: 5,
        revisionId: hex('e'),
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        number: 399,
        title: 'Schema.org breadcrumbs miss the home crumb',
        author: 'harlan-zw',
        subjectUrl: `https://github.com/${nuxtSeo}/issues/399`,
        createdAt: minutesAgo(200),
        updatedAt: minutesAgo(20),
        state: { _tag: 'Queued', work: 'issue_work' },
      },
      {
        kind: 'pull_request',
        position: 6,
        revisionId: hex('f'),
        repository: nuxtSeo,
        repositoryUrl: `https://github.com/${nuxtSeo}`,
        number: 421,
        title: 'feat(og-image): satori font subsetting',
        author: 'harlan-zw',
        subjectUrl: `https://github.com/${nuxtSeo}/pull/421`,
        headSha: '4ffae6691a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d',
        commitUrl: `https://github.com/${nuxtSeo}/commit/4ffae669`,
        createdAt: minutesAgo(10),
        updatedAt: minutesAgo(10),
        state: { _tag: 'Pending', reason: 'Blocked on a draft.' },
      },
    ],
    tasks: [
      {
        id: hex('1'),
        kind: 'review_fix',
        repository: nuxtSeo,
        pullRequestNumber: 412,
        revisionId: hex('a'),
        state: {
          _tag: 'Running',
          workerId: 'lease-1',
          fence: 3,
          leaseExpiresAt: daysAhead(0.01),
        },
        updatedAt: minutesAgo(0),
        progress: { percent: 40, label: 'Repair' },
      },
      {
        id: hex('2'),
        kind: 'resolve_conflict',
        repository: nuxtSeo,
        pullRequestNumber: 405,
        revisionId: hex('9'),
        state: { _tag: 'Completed', evidence: 'Rebased onto main. 3 files, checks green.' },
        updatedAt: minutesAgo(50),
        progress: { percent: 100, label: 'Done' },
      },
      {
        id: hex('3'),
        kind: 'issue_work',
        repository: unhead,
        issueNumber: 702,
        revisionId: hex('8'),
        state: { _tag: 'Failed', reason: 'The verification command exited 1 twice.' },
        updatedAt: minutesAgo(140),
        progress: { percent: 100, label: 'Failed' },
      },
    ],
    routines: [
      {
        id: `${nuxtSeo}:pr-triage`,
        repository: nuxtSeo,
        name: 'pr-triage',
        crons: ['0 9 * * 1-5'],
        timeZone: 'Australia/Sydney',
        mode: 'report',
        enabled: true,
        specSha: hex('7'),
        lastRunAt: minutesAgo(600),
        trackingIssueNumber: 380,
        updatedAt: minutesAgo(600),
      },
    ],
    routineRuns: [
      {
        id: 'run-1',
        routineId: `${nuxtSeo}:pr-triage`,
        repository: nuxtSeo,
        name: 'pr-triage',
        scheduledFor: minutesAgo(600),
        specSha: hex('7'),
        mode: 'report',
        state: {
          _tag: 'Running',
          workerId: 'routine-agent',
          leaseExpiresAt: daysAhead(0.01),
        },
        fence: 1,
        attempts: 1,
        progress: { percent: 55, label: 'Reviewing pull requests' },
        usage: { _tag: 'Unavailable' },
        createdAt: minutesAgo(600),
        updatedAt: minutesAgo(590),
        candidates: [],
        activity: [
          {
            _tag: 'Command',
            at: minutesAgo(598),
            command: 'gh pr list --state open',
            output: '6 pull requests',
            exitCode: 0,
          },
        ],
        reportState: 'Published',
      },
    ],
    batches: [
      {
        id: hex('b1'),
        repository: nuxtSeo,
        state: {
          _tag: 'Running',
          workerId: 'lease-2',
          fence: 1,
          leaseExpiresAt: daysAhead(0.1),
        },
        issues: [
          {
            taskId: hex('c1'),
            issueNumber: 795,
            title: 'Runner doc misses the burst-registration DNS failure',
            body: '',
            triageSummary: null,
            relatedIssues: [796],
            target: 'docs/ops/github-actions-runner.md',
          },
          {
            taskId: hex('c2'),
            issueNumber: 796,
            title: 'DataForSEO refusals warn once per day',
            body: '',
            triageSummary: null,
            relatedIssues: [795],
            target: 'layers/pro/dataforseo/server/utils/pipeline.ts',
          },
          {
            taskId: hex('c3'),
            issueNumber: 797,
            title: 'Public token callers cannot resolve a Site by URL',
            body: '',
            triageSummary: null,
            relatedIssues: [],
            target: 'layers/pro/sites/server/utils/require-site-access.ts',
          },
        ],
        units: [
          {
            id: 'unit-0',
            position: 0,
            primaryTaskId: hex('c1'),
            issueNumbers: [795, 796],
            dependsOnUnitId: null,
            rationale: 'Both change the DataForSEO pipeline and its runbook.',
            state: {
              _tag: 'Published',
              pullRequestNumber: 801,
              headRef: 'fix/issue-795',
              headSha: hex('5'),
            },
          },
          {
            id: 'unit-1',
            position: 1,
            primaryTaskId: hex('c3'),
            issueNumbers: [797],
            dependsOnUnitId: 'unit-0',
            rationale: 'Reuses the site lookup the first unit extracts.',
            state: { _tag: 'Running' },
          },
        ],
        createdAt: minutesAgo(25),
        updatedAt: minutesAgo(1),
      },
      {
        id: hex('b2'),
        repository: unhead,
        state: {
          _tag: 'Running',
          workerId: 'lease-3',
          fence: 1,
          leaseExpiresAt: daysAhead(0.1),
        },
        issues: [
          {
            taskId: hex('c4'),
            issueNumber: 30,
            title: 'fetch-head throws for expected upstream failures',
            body: '',
            triageSummary: null,
            relatedIssues: [31],
            target: 'layers/tools/server/api/tools/fetch-head.get.ts',
          },
          {
            taskId: hex('c5'),
            issueNumber: 31,
            title: 'fetch-head 5xx mapping',
            body: '',
            triageSummary: null,
            relatedIssues: [30],
            target: 'layers/tools/server/api/tools/fetch-head.get.ts',
          },
        ],
        units: null,
        createdAt: minutesAgo(2),
        updatedAt: minutesAgo(2),
      },
    ],
  })
}

function scenario(base: DashboardSnapshot): DashboardSnapshot {
  switch (process.env.DASHBOARD_MOCK_SCENARIO) {
    case 'desktop-incompatible': return {
      ...base,
      incidents: [],
      repairRecoveryCandidates: [],
      desktop: base.desktop === undefined
        ? undefined
        : {
            ...base.desktop,
            current: false,
            report: base.desktop.report === null
              ? null
              : { ...base.desktop.report, protocol: DESKTOP_PROTOCOL - 1 },
          },
    }
    case 'health': return {
      ...base,
      desktop: base.desktop === undefined
        ? undefined
        : {
            ...base.desktop,
            current: false,
            report: base.desktop.report === null
              ? null
              : { ...base.desktop.report, protocol: DESKTOP_PROTOCOL - 1 },
          },
      incidents: [
        ...base.incidents,
        ...Array.from({ length: 51 }, (_value, index) => ({
          ...base.incidents[0]!,
          id: `burst-${index}`,
          severity: 'warning' as const,
          message: `Network request ${index + 1} could not complete.`,
          recovery: index === 0
            ? {
                _tag: 'Retrying' as const,
                attempt: 1,
                nextAttemptAt: minutesAgo(5),
              }
            : { _tag: 'OnNextOperation' as const },
          firstSeenAt: minutesAgo(6),
          lastSeenAt: minutesAgo(5),
        })),
      ],
    }
    case 'rate-limited': return {
      ...base,
      githubRateLimits: [
        {
          quota: { _tag: 'Installation', owner: 'harlan-zw' },
          kind: 'Primary',
          retryAt: new Date(Date.now() + 25 * 60_000).toISOString(),
        },
        {
          quota: { _tag: 'User', login: 'harlan-zw' },
          kind: 'Secondary',
          retryAt: new Date(Date.now() + 30_000).toISOString(),
        },
      ],
    }
    case 'routine-choice':
      return {
        ...base,
        agentProfile: OPENCODE_AGENT_PROFILE,
        agentSelection: {
          _tag: 'Pinned',
          provider: 'opencode',
          model: 'zai-coding-plan/glm-5.3-flash',
          reasoningEffort: 'high',
        },
        providerCapacities: [
          {
            provider: 'codex',
            reservePercent: 20,
            capacity: {
              _tag: 'Available',
              usedPercent: 5,
              resetsAt: daysAhead(6),
            },
          },
          {
            provider: 'opencode',
            reservePercent: 0,
            capacity: {
              _tag: 'Available',
              usedPercent: 100,
              resetsAt: daysAhead(2),
            },
          },
        ],
        agentModelCapacities: {
          opencodeGo: { _tag: 'Unpublished' },
          zaiCodingPlan: {
            _tag: 'Available',
            usedPercent: 100,
            resetsAt: daysAhead(2),
          },
        },
      }
    case 'routine-ux': {
      const routine = base.routines[0]!
      const template = base.routineRuns[0]!
      const other = {
        ...routine,
        id: 'unjs/unhead:daily-checkin',
        repository: 'unjs/unhead',
        name: 'daily-checkin' as const,
        trackingIssueNumber: 200,
      }
      const report = `<!-- routine-run:internal-marker -->
# [BLOCKED] Routine report

Coverage is incomplete. [Existing issue](https://github.com/harlan-zw/nuxt-seo/issues/380).

| Check | Result |
| --- | --- |
| Deployment | Passed |
| Provider | Usage limit reached |

<details>
<summary>Evidence</summary>

The deployment answered. The provider did not complete the scan.

\`\`\`text
Weekly/Monthly Limit Exhausted
\`\`\`

</details>

<img src=x onerror="window.reportUnsafe=true">
`
      return {
        ...base,
        agentProfile: OPENCODE_AGENT_PROFILE,
        agentSelection: {
          _tag: 'Pinned',
          provider: 'opencode',
          model: 'zai-coding-plan/glm-5.3-flash',
          reasoningEffort: 'high',
        },
        agentStart: { _tag: 'ReserveReached' },
        providerCircuits: [],
        providerCapacities: [
          {
            provider: 'codex',
            reservePercent: 20,
            capacity: {
              _tag: 'Available',
              usedPercent: 8,
              resetsAt: daysAhead(6),
            },
          },
          {
            provider: 'opencode',
            reservePercent: 0,
            capacity: {
              _tag: 'Available',
              usedPercent: 100,
              resetsAt: daysAhead(2),
            },
          },
        ],
        agentModelCapacities: {
          opencodeGo: { _tag: 'Unpublished' },
          zaiCodingPlan: {
            _tag: 'Available',
            usedPercent: 100,
            resetsAt: daysAhead(2),
          },
        },
        routines: [routine, other],
        routineRuns: [
          {
            ...template,
            id: 'latest-queued',
            state: { _tag: 'Queued' },
            report: null,
            scheduledFor: minutesAgo(5),
          },
          {
            ...template,
            id: 'last-blocked',
            state: { _tag: 'Completed', evidence: 'Coverage incomplete.' },
            report: {
              body: report,
              verdict: { severity: 'AMBER', coverage: 'incomplete' },
            },
            scheduledFor: minutesAgo(60),
          },
          {
            ...template,
            id: 'other-queued',
            routineId: other.id,
            repository: other.repository,
            name: other.name,
            state: { _tag: 'Queued' },
            agentSelection: { provider: 'opencode', model: 'opencode-go/glm-5.3-flash', reasoningEffort: 'high' },
            report: null,
            scheduledFor: minutesAgo(10),
          },
          {
            ...template,
            id: 'other-failed',
            routineId: other.id,
            repository: other.repository,
            name: other.name,
            state: { _tag: 'Failed', reason: 'The deployment did not answer.' },
            report: null,
            scheduledFor: minutesAgo(120),
          },
          ...Array.from({ length: 24 }, (_, index) => ({
            ...template,
            id: `older-${index}`,
            scheduledFor: minutesAgo(180 + index * 60),
            updatedAt: minutesAgo(178 + index * 60),
            state: { _tag: 'Completed' as const, evidence: 'Checks passed.' },
            report: {
              body: '# Clear\n\nAll checks passed.',
              verdict: { severity: 'GREEN' as const, coverage: 'complete' as const },
            },
          })),
        ],
      }
    }
    case 'paused':
      return {
        ...base,
        agentControl: {
          _tag: 'Paused',
          pausedAt: minutesAgo(5),
          safeToRestart: true,
        },
        agentStart: { _tag: 'Paused' },
        hostCapacity: {
          localActive: 0,
          localMaximum: 4,
          desktopActive: 0,
          desktopMaximum: 2,
          desktopAvailable: true,
          localMemory: {
            memoryGiB: 42,
            actionsMemoryGiB: 52,
            reservedGiB: 32,
            maintenanceReserve: 0,
            actions: 5,
            agents: 0,
          },
        },
        hostTasks: [],
      }
    case 'calm':
      return {
        ...base,
        status: 'ready',
        incidents: [],
        repairRecoveryCandidates: [],
        queue: base.queue.filter(entry => entry.state._tag !== 'AwaitingApproval'),
        repositories: base.repositories.map(repository => ({ ...repository, lastError: null })),
      }
    case 'recovery':
      return { ...base, status: 'degraded', incidents: [] }
    default:
      return base
  }
}

let state: DashboardSnapshot = scenario(fixture())

export function currentMockSnapshot(): DashboardSnapshot {
  const generatedAt = process.env.DASHBOARD_MOCK_SCENARIO === 'stale'
    ? minutesAgo(2)
    : new Date().toISOString()
  return { ...state, generatedAt }
}

export function updateMock(patch: (current: DashboardSnapshot) => DashboardSnapshot): DashboardSnapshot {
  state = patch(state)
  return currentMockSnapshot()
}

/*
 * Finished Review runs, so History has evidence to open and Agent feedback to
 * record. Appended for the History page; the fixture above is unchanged.
 */
type MockReviewAgent = Extract<DashboardSnapshot['agents'][number], { _tag: 'ReviewAgent' }>

function historyReviewAgents(): MockReviewAgent[] {
  const nuxtSeo = 'harlan-zw/nuxt-seo'
  const kit = 'harlan-zw/harlan-agent-kit'
  const currentHead = '2670f98e1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d'
  const oldHead = 'b348f3550000000000000000000000000000000d'
  const kitHead = '4ffae66900000000000000000000000000000000'
  return [
    {
      _tag: 'ReviewAgent',
      role: 'adversarial_review',
      id: 'review-1',
      repository: nuxtSeo,
      repositoryUrl: `https://github.com/${nuxtSeo}`,
      pullRequestNumber: 412,
      revisionId: hex('a'),
      headSha: currentHead,
      provider: 'codex',
      sessionId: '0f7d1c2e-1111-4222-8333-444455556666',
      model: 'gpt-5.6-sol',
      agentVersion: '1.4.2',
      skillDigest: hex('5'),
      startedAt: minutesAgo(31),
      completedAt: minutesAgo(25),
      updatedAt: minutesAgo(25),
      title: 'fix(sitemap): honour trailing slash on nested routes',
      author: 'harlan-zw',
      subjectUrl: `https://github.com/${nuxtSeo}/pull/412`,
      commitUrl: `https://github.com/${nuxtSeo}/commit/${currentHead}`,
      pullRequestStatus: { _tag: 'Open' },
      usage: {
        _tag: 'Available',
        input: 184_200,
        cachedInput: 121_000,
        cacheWrite: 9_400,
        output: 6_100,
        reasoning: 22_800,
      },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Passed', evidence: [] },
      },
      outcome: { _tag: 'Ready', confidence: 92 },
      findings: [
        { _tag: 'Fixed', summary: 'Nested routes lost their trailing slash in the sitemap index.' },
      ],
      feedback: null,
      publications: [
        {
          id: 'publication-1',
          reviewRunId: 'review-1',
          body: '',
          bodySha256: hex('6'),
          at: minutesAgo(25),
          result: { _tag: 'Published', githubCommentId: 3312001, url: `https://github.com/${nuxtSeo}/pull/412#issuecomment-3312001` },
        },
      ],
    },
    {
      _tag: 'ReviewAgent',
      role: 'adversarial_review',
      id: 'review-2',
      repository: nuxtSeo,
      repositoryUrl: `https://github.com/${nuxtSeo}`,
      pullRequestNumber: 418,
      revisionId: hex('0'),
      headSha: oldHead,
      provider: 'opencode',
      sessionId: 'ses_4c1d9e2f7a6b8c3d',
      model: 'zai-coding-plan/glm-5.3',
      agentVersion: '1.4.2',
      skillDigest: hex('5'),
      startedAt: minutesAgo(103),
      completedAt: minutesAgo(95),
      updatedAt: minutesAgo(95),
      title: 'feat(robots): allow per-route disallow rules',
      author: 'octocat',
      subjectUrl: `https://github.com/${nuxtSeo}/pull/418`,
      commitUrl: `https://github.com/${nuxtSeo}/commit/${oldHead}`,
      pullRequestStatus: { _tag: 'Open' },
      usage: {
        _tag: 'Available',
        input: 96_400,
        cachedInput: 40_100,
        cacheWrite: 3_200,
        output: 4_800,
        reasoning: 15_300,
      },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Failed', reason: 'One open finding requires Repair.', evidence: [] },
        ci: { _tag: 'Pending', reason: 'Two required check runs are still running.', evidence: [] },
      },
      outcome: { _tag: 'Blocked' },
      findings: [
        {
          _tag: 'Open',
          summary: 'Disallow rules ignore route rules declared in nuxt.config.',
          nextAction: 'Read routeRules before building the robots entries.',
          resolution: 'Repair',
        },
        { _tag: 'Fixed', summary: 'The new option was missing from the module type.' },
      ],
      feedback: null,
      publications: [
        {
          id: 'publication-2',
          reviewRunId: 'review-2',
          body: '',
          bodySha256: hex('6'),
          at: minutesAgo(95),
          result: { _tag: 'Published', githubCommentId: 3311870, url: `https://github.com/${nuxtSeo}/pull/418#issuecomment-3311870` },
        },
      ],
    },
    {
      _tag: 'ReviewAgent',
      role: 'adversarial_review',
      id: 'review-3',
      repository: kit,
      repositoryUrl: `https://github.com/${kit}`,
      pullRequestNumber: 122,
      revisionId: hex('3'),
      headSha: kitHead,
      provider: 'codex',
      sessionId: '7b2e4d10-2222-4333-8444-555566667777',
      model: 'gpt-5.6-terra',
      agentVersion: '1.4.1',
      skillDigest: hex('4'),
      startedAt: minutesAgo(426),
      completedAt: minutesAgo(420),
      updatedAt: minutesAgo(400),
      title: 'fix(agent): unblock automated PR repairs',
      author: 'harlan-zw',
      subjectUrl: `https://github.com/${kit}/pull/122`,
      commitUrl: `https://github.com/${kit}/commit/${kitHead}`,
      pullRequestStatus: {
        _tag: 'Merged',
        mergedAt: minutesAgo(380),
      },
      usage: { _tag: 'Unavailable' },
      gates: {
        merge: { _tag: 'Passed', evidence: [] },
        review: { _tag: 'Passed', evidence: [] },
        ci: { _tag: 'Pending', reason: 'The lint check run had not reported.', evidence: [] },
      },
      outcome: { _tag: 'Pending' },
      findings: [],
      feedback: {
        _tag: 'Useful',
        reason: 'Caught the missing null guard before merge.',
        updatedAt: minutesAgo(400),
      },
      publications: [],
    },
  ]
}

/*
 * Pull requests triage skipped. They queue no Task and run no Review, so
 * History is the only place they appear and the mock needs its own.
 */
function historyTriageSkips(): DashboardSnapshot['triageSkips'] {
  return [
    {
      key: 'triage-skip:harlan-zw/nuxt-seo#601@rev-skip-1',
      repository: 'harlan-zw/nuxt-seo',
      pullRequestNumber: 601,
      title: 'docs: rework the README header and pitch',
      url: 'https://github.com/harlan-zw/nuxt-seo/pull/601',
      decidedBy: 'model',
      confidence: 0.95,
      reason: 'model: classification chose skip with confidence 0.95.',
      decidedAt: minutesAgo(90),
    },
    {
      key: 'triage-skip:unjs/unhead#318@rev-skip-2',
      repository: 'unjs/unhead',
      pullRequestNumber: 318,
      title: 'docs: fix a broken link in the migration guide',
      url: 'https://github.com/unjs/unhead/pull/318',
      decidedBy: 'rule',
      confidence: null,
      reason: 'rule: every changed path is inside the prose set.',
      decidedAt: minutesAgo(260),
    },
  ]
}

state = {
  ...state,
  agents: [
    ...state.agents,
    ...historyReviewAgents(),
  ],
  triageSkips: historyTriageSkips(),
}
