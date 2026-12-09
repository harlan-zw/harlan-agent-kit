import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadGitHubAppPrivateKey, normalizeGitHubRemote, parseConfigText, validateRepositoryMappings } from '../src/config.ts'
import { ok } from '../src/result.ts'
import { BUILTIN_REVIEW_POLICIES, BUILTIN_SENSITIVE_PATHS } from '../src/scoring-policy.ts'
import { verifyCompletion } from '../src/take-ownership-completion.ts'

const temporaryDirectories: string[] = []

afterEach(() => {
  temporaryDirectories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }))
})

const configText = `
github:
  app_id: 12345
  private_key_path: /home/harlan/.config/harlan-github-agent/app.pem
  allowed_owners: [harlan-zw]
server:
  host: 127.0.0.1
  port: 3210
  allowed_origin: https://harlan-github-agent.localhost
storage:
  path: ${homedir()}/.local/share/harlan-github-agent/state.sqlite
mutations_enabled: false
poll_interval_seconds: 60
issue_cutoff: 2026-07-14
external_repositories:
  - github: nuxt-modules/sitemap
    issues: [658]
repositories:
  - github: harlan-zw/example
    checkout: ${homedir()}/pkg/example
    enabled: true
    ownership: owned
    default_branch: main
    writable_pr_authors: [harlan-zw]
    writable_pr_head_prefixes: [fix/, feat/, chore/]
    issue_work: true
    pr_review: true
    conflict_resolution: true
    take_ownership:
      enabled: false
`

describe('configuration boundary', () => {
  it('configures one optional contributor analysis repository', () => {
    const enabled = parseConfigText(`${configText}\ncontributor_analysis_repository: harlan-zw/brundlefly\n`)
    expect(enabled._tag === 'Ok' && enabled.value.contributorAnalysisRepository).toBe('harlan-zw/brundlefly')
    const multiple = parseConfigText(`${configText}\ncontributor_analysis_repository: [harlan-zw/brundlefly, harlan-zw/example]\n`)
    expect(multiple._tag === 'Err' && multiple.error.map(issue => issue.path)).toContain('$.contributor_analysis_repository')
  })
  it('requires private Agent sessions and one public origin before enabling public terminals', () => {
    const configured = configText.replace('server:', 'server:\n  public_terminal_sessions: true\n  agent_sessions: true\n  browser_origins: [https://agent.example.com]')
    const valid = parseConfigText(configured)
    expect(valid._tag === 'Ok' && valid.value.server.publicTerminalSessions).toBe(true)
    for (const text of [
      configured.replace('agent_sessions: true', 'agent_sessions: false'),
      configured.replace('  browser_origins: [https://agent.example.com]', ''),
      configured.replace(`path: ${homedir()}/.local/share/harlan-github-agent/state.sqlite`, 'path: ":memory:"'),
    ]) {
      const result = parseConfigText(text)
      expect(result._tag === 'Err' && result.error.map(issue => issue.path)).toContain('$.server.public_terminal_sessions')
    }
  })
  it('accepts a configuration that still names the retired public_browser_password_login key', () => {
    // The previous revision required this key with public terminals, so Hogwild keeps it until the deploy lands.
    for (const value of ['false', 'true']) {
      const result = parseConfigText(configText.replace('server:', `server:\n  public_browser_password_login: ${value}\n  public_terminal_sessions: true\n  agent_sessions: true\n  browser_origins: [https://agent.example.com]`))
      expect(result._tag === 'Ok' && result.value.server.publicTerminalSessions).toBe(true)
    }
  })
  it('accepts one explicit public Passkey origin and rejects ambiguous or insecure authorities', () => {
    const configured = (origins: string) => parseConfigText(configText.replace('server:', `server:\n  browser_origins: ${origins}`))
    const valid = configured('[https://agent.example.com]')
    expect(valid._tag === 'Ok' && valid.value.server.browserOrigins).toEqual(['https://agent.example.com'])
    for (const origins of [
      '[https://one.example, https://two.example]',
      '[http://agent.example.com]',
      '[https://agent.example.com/path]',
      '[https://harlan-github-agent.localhost]',
    ]) {
      const result = configured(origins)
      expect(result._tag === 'Err' && result.error.map(issue => issue.path)).toContain('$.server.browser_origins')
    }
  })
  it('reads a dedicated GitHub account for one repository', () => {
    const text = configText.replace('    enabled: true', `    enabled: true
    github_account:
      login: im-brundlefly
      token_path: /home/harlan/.config/harlan-github-agent/brundlefly-token
      name: Brundlefly
      url: https://github.com/harlan-zw/brundlefly
      instructions: Use short, clear sentences.`)
    const result = parseConfigText(text)
    expect(result._tag === 'Ok' && result.value.repositories[0]?.githubAccount).toEqual({
      login: 'im-brundlefly',
      tokenPath: '/home/harlan/.config/harlan-github-agent/brundlefly-token',
      name: 'Brundlefly',
      url: 'https://github.com/harlan-zw/brundlefly',
      instructions: 'Use short, clear sentences.',
    })
  })

  it('requires an explicit opt-in before Agent sessions can use host credentials', () => {
    const disabled = parseConfigText(configText)
    expect(disabled._tag === 'Ok' && disabled.value.server.agentSessions === true).toBe(false)
    const enabled = parseConfigText(configText.replace('server:', 'server:\n  agent_sessions: true'))
    expect(enabled._tag === 'Ok' && enabled.value.server.agentSessions).toBe(true)
    const invalid = parseConfigText(configText.replace('server:', 'server:\n  agent_sessions: yes'))
    expect(invalid._tag === 'Err' && invalid.error.map(issue => issue.path)).toContain('$.server.agent_sessions')
    const retired = parseConfigText(configText.replace('server:', 'server:\n  desktop_sessions: true'))
    expect(retired._tag === 'Err' && retired.error.map(issue => issue.path)).toContain('$.server.desktop_sessions')
  })
  it('keeps Codex Session permissions restricted unless full access is explicitly enabled with Sessions', () => {
    const defaultMode = parseConfigText(configText)
    expect(defaultMode._tag === 'Ok' && defaultMode.value.server.agentSessionsCodexMode).toBe('restricted')

    const fullWithoutSessions = parseConfigText(configText.replace('server:', 'server:\n  agent_sessions_codex_mode: full_access'))
    expect(fullWithoutSessions._tag === 'Err' && fullWithoutSessions.error.map(issue => issue.path)).toContain('$.server.agent_sessions_codex_mode')

    const fullAccess = parseConfigText(configText.replace('server:', 'server:\n  agent_sessions: true\n  agent_sessions_codex_mode: full_access'))
    expect(fullAccess._tag === 'Ok' && fullAccess.value.server.agentSessionsCodexMode).toBe('full_access')

    const invalid = parseConfigText(configText.replace('server:', 'server:\n  agent_sessions_codex_mode: unrestricted'))
    expect(invalid._tag === 'Err' && invalid.error.map(issue => issue.path)).toContain('$.server.agent_sessions_codex_mode')
  })
  it('scopes release defaults to an allowed owner and trusted checkout root', () => {
    const block = `release_defaults:\n  owner: harlan-zw\n  checkout_root: ${homedir()}/pkg\n  manifest: package.json\n  version_files: [package.json]\n  tag_prefix: v\n  workflow: release.yml\n  checks: all\n`
    const parsed = parseConfigText(`${block}${configText}`)
    expect(parsed._tag === 'Ok' && parsed.value.releaseDefaults).toEqual({
      owner: 'harlan-zw',
      checkoutRoot: `${homedir()}/pkg`,
      policy: {
        manifest: 'package.json',
        versionFiles: ['package.json'],
        tagPrefix: 'v',
        workflow: 'release.yml',
        checks: 'all',
        credential: { _tag: 'Repository' },
      },
    })
    const outside = parseConfigText(`${block.replace(`${homedir()}/pkg`, '/tmp')}${configText}`)
    expect(outside._tag === 'Err' && outside.error.map(issue => issue.path)).toContain('$.release_defaults.checkout_root')
  })

  it('allows one repository to disable inherited release defaults', () => {
    const parsed = parseConfigText(configText.replace('    enabled: true', '    enabled: true\n    release: false'))
    expect(parsed._tag === 'Ok' && Object.hasOwn(parsed.value.repositories[0]!, 'release')).toBe(true)
    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.release).toBeUndefined()
  })

  it('reads Reasoning effort for one repository without changing the global overrides', () => {
    const parsed = parseConfigText(configText.replace('    enabled: true', `    enabled: true
    reasoning_effort:
      opencode:
        adversarial_review: medium`))

    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.reasoningEffort).toEqual({
      opencode: { adversarial_review: 'medium' },
    })
    expect(parsed._tag === 'Ok' && parsed.value.agent.reasoningEffort).toEqual({})
  })

  it.each([
    ['medium', '$.repositories[0].reasoning_effort'],
    ['{other: {adversarial_review: medium}}', '$.repositories[0].reasoning_effort.other'],
    ['{opencode: medium}', '$.repositories[0].reasoning_effort.opencode'],
    ['{opencode: {review: medium}}', '$.repositories[0].reasoning_effort.opencode.review'],
    ['{opencode: {adversarial_review: extreme}}', '$.repositories[0].reasoning_effort.opencode.adversarial_review'],
  ])('rejects invalid repository Reasoning effort %s at its own path', (value, path) => {
    const parsed = parseConfigText(configText.replace('    enabled: true', `    enabled: true\n    reasoning_effort: ${value}`))

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain(path)
  })

  it('reads repository priority and its polling interval', () => {
    const parsed = parseConfigText(configText.replace('    enabled: true', '    enabled: true\n    priority: 100\n    poll_interval_seconds: 15'))
    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.priority).toBe(100)
    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.pollIntervalSeconds).toBe(15)
  })

  it.each([
    'priority: -1',
    'priority: 1.5',
    'priority: high',
    'poll_interval_seconds: 1',
  ])('refuses invalid repository scheduling: %s', (setting) => {
    const parsed = parseConfigText(configText.replace('    enabled: true', `    enabled: true\n    ${setting}`))
    expect(parsed._tag).toBe('Err')
  })

  it('accepts explicit conflict resolution on a maintained repository', () => {
    const parsed = parseConfigText(configText.replace('ownership: owned', 'ownership: maintained'))

    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.conflictResolution).toBe(true)
  })

  it('accepts conflict resolution when pull request review is handled externally', () => {
    const parsed = parseConfigText(configText.replace('pr_review: true', 'pr_review: false'))

    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.conflictResolution).toBe(true)
    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.pullRequestReview).toBe(false)
  })

  it('refuses conflict resolution on an external repository', () => {
    const parsed = parseConfigText(configText.replace('ownership: owned', 'ownership: external'))

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.repositories[0].conflict_resolution')
  })

  it('accepts the Portless dashboard origin', () => {
    const parsed = parseConfigText(configText)

    expect(parsed._tag === 'Ok' && parsed.value.server.allowedOrigin).toBe('https://harlan-github-agent.localhost')
  })

  it('keeps the path rule shadow off unless the file turns it on', () => {
    const off = parseConfigText(configText)
    const on = parseConfigText(`${configText}path_rule_shadow: true\n`)
    const invalid = parseConfigText(`${configText}path_rule_shadow: shadow\n`)

    expect(off._tag === 'Ok' && off.value.pathRuleShadow).toBe(false)
    expect(on._tag === 'Ok' && on.value.pathRuleShadow).toBe(true)
    expect(invalid._tag === 'Err' && invalid.error.map(issue => issue.path)).toContain('$.path_rule_shadow')
  })

  it('reads the Discussion route band and mode independently of the triage band', () => {
    const classified = (lines: string) => parseConfigText(`${configText}classification:
  account_id: account
  token_path: /keys/classification
  model: typesafe/jev
${lines}`)
    const discussion = (lines: string) => {
      const parsed = classified(lines)
      return parsed._tag === 'Ok' && parsed.value.classification._tag === 'Enabled'
        ? parsed.value.classification
        : parsed
    }

    expect(discussion('')).toMatchObject({
      issueTriageBand: null,
      issueDiscussion: { _tag: 'Off' },
    })
    expect(discussion('  issue_discussion_band: 0.9\n')).toMatchObject({
      issueTriageBand: null,
      issueDiscussion: { _tag: 'Shadow', band: 0.9 },
    })
    expect(discussion('  issue_discussion_band: 0.95\n  issue_discussion_mode: live\n')).toMatchObject({
      issueDiscussion: { _tag: 'Live', band: 0.95 },
    })
    expect(discussion('  issue_triage_band: 0.8\n  issue_discussion_band: 0.9\n  issue_discussion_mode: shadow\n')).toMatchObject({
      issueTriageBand: 0.8,
      issueDiscussion: { _tag: 'Shadow', band: 0.9 },
    })
    for (const [lines, path] of [
      ['  issue_discussion_mode: live\n', '$.classification.issue_discussion_mode'],
      ['  issue_discussion_band: 0.9\n  issue_discussion_mode: on\n', '$.classification.issue_discussion_mode'],
      ['  issue_discussion_band: 1\n', '$.classification.issue_discussion_band'],
      ['  issue_discussion_band: "0.9"\n', '$.classification.issue_discussion_band'],
    ] as const) {
      const parsed = classified(lines)
      expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain(path)
    }
  })

  it('keeps the Agent provider default when the file names no agent count', () => {
    const parsed = parseConfigText(configText)

    expect(parsed._tag === 'Ok' && parsed.value.agent.maximumActiveAgents).toBeNull()
  })

  it('reads how many Agents may hold a Task at once', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  maximum_active_agents: 6
`)

    expect(parsed._tag === 'Ok' && parsed.value.agent.maximumActiveAgents).toBe(6)
  })

  it('refuses an agent count that would spend the whole host', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  maximum_active_agents: 40
`)

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.agent.maximum_active_agents')
  })

  it('refuses an agent count below one, which would start nothing', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  maximum_active_agents: 0
`)

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.agent.maximum_active_agents')
  })

  it('reads one Reasoning effort override per Agent provider and role', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  reasoning_effort:
    opencode:
      review_fix: medium
      issue_triage: low
`)

    expect(parsed._tag === 'Ok' && parsed.value.agent.reasoningEffort).toEqual({
      opencode: { review_fix: 'medium', issue_triage: 'low' },
    })
  })

  it('keeps every provider default when the file names no Reasoning effort override', () => {
    const parsed = parseConfigText(configText)

    expect(parsed._tag === 'Ok' && parsed.value.agent.reasoningEffort).toEqual({})
  })

  it('refuses a Reasoning effort override for a role no Agent has', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  reasoning_effort:
    opencode:
      repair: medium
`)

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.agent.reasoning_effort.opencode.repair')
  })

  it('refuses a Reasoning effort no Agent provider offers', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  reasoning_effort:
    opencode:
      review_fix: ultra
`)

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.agent.reasoning_effort.opencode.review_fix')
  })

  it('refuses a Reasoning effort override for an unknown Agent provider', () => {
    const parsed = parseConfigText(`${configText}
agent:
  provider: opencode
  reasoning_effort:
    claude:
      review_fix: medium
`)

    expect(parsed._tag === 'Err' && parsed.error.map(issue => issue.path)).toContain('$.agent.reasoning_effort.claude')
  })

  it('accepts an HTTPS Tailscale dashboard origin', () => {
    const parsed = parseConfigText(configText.replace(
      'https://harlan-github-agent.localhost',
      'https://hogwild.tailcad325.ts.net',
    ))

    expect(parsed._tag === 'Ok' && parsed.value.server.allowedOrigin).toBe('https://hogwild.tailcad325.ts.net')
  })

  it('rejects a public or unencrypted dashboard origin', () => {
    const publicOrigin = parseConfigText(configText.replace(
      'https://harlan-github-agent.localhost',
      'https://example.com',
    ))
    const unencrypted = parseConfigText(configText.replace(
      'https://harlan-github-agent.localhost',
      'http://hogwild.tailcad325.ts.net',
    ))

    expect(publicOrigin._tag === 'Err' && publicOrigin.error).toContainEqual({
      path: '$.server.allowed_origin',
      message: 'Expected the local dashboard or an HTTPS Tailscale origin.',
    })
    expect(unencrypted._tag === 'Err' && unencrypted.error).toContainEqual({
      path: '$.server.allowed_origin',
      message: 'Expected the local dashboard or an HTTPS Tailscale origin.',
    })
  })

  it('accepts HTTPS and loopback HTTP origins as frame ancestors', () => {
    const framed = parseConfigText(configText.replace(
      'allowed_origin: https://harlan-github-agent.localhost',
      'allowed_origin: https://harlan-github-agent.localhost\n  frame_ancestors: [https://deck.example.com, http://localhost:3000]',
    ))
    const unencrypted = parseConfigText(configText.replace(
      'allowed_origin: https://harlan-github-agent.localhost',
      'allowed_origin: https://harlan-github-agent.localhost\n  frame_ancestors: [http://deck.example.com]',
    ))

    const unframed = parseConfigText(configText)

    expect(framed._tag === 'Ok' && framed.value.server.frameAncestors).toEqual(['https://deck.example.com', 'http://localhost:3000'])
    expect(unframed._tag === 'Ok' && unframed.value.server.frameAncestors).toEqual([])
    expect(unencrypted._tag === 'Err' && unencrypted.error).toContainEqual({
      path: '$.server.frame_ancestors',
      message: 'Expected HTTPS or loopback HTTP origins without a path.',
    })
  })

  it('parses a precise repository policy', () => {
    const result = parseConfigText(configText)

    expect(result).toEqual({
      _tag: 'Ok',
      value: expect.objectContaining({
        github: {
          appId: 12345,
          privateKeyPath: '/home/harlan/.config/harlan-github-agent/app.pem',
          allowedOwners: ['harlan-zw'],
        },
        pollIntervalSeconds: 60,
        issueCutoff: '2026-07-14',
        externalRepositories: [
          {
            github: 'nuxt-modules/sitemap',
            issues: [658],
          },
        ],
        repositories: [
          expect.objectContaining({
            github: 'harlan-zw/example',
            takeOwnership: { _tag: 'Disabled' },
          }),
        ],
      }),
    })
  })

  it('leaves auto merge off and caps open pull requests until configured', () => {
    const parsed = parseConfigText(configText)
    expect(parsed._tag === 'Ok' && parsed.value.autoMerge).toEqual({ _tag: 'Disabled' })
    expect(parsed._tag === 'Ok' && parsed.value.maxOpenPullRequests).toBe(8)
    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.maxOpenPullRequests).toBeNull()
  })

  it('parses a repository pull request limit', () => {
    const parsed = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    max_open_pull_requests: 4',
    ))

    expect(parsed._tag === 'Ok' && parsed.value.repositories[0]?.maxOpenPullRequests).toBe(4)

    const invalid = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    max_open_pull_requests: 0',
    ))
    expect(invalid._tag === 'Err' && invalid.error).toContainEqual({
      path: '$.repositories[0].max_open_pull_requests',
      message: 'Expected an integer from 1 to 100.',
    })
  })

  it('scopes auto merge to labelled pull requests unless a repository widens it', () => {
    const labelled = parseConfigText(configText)
    expect(labelled._tag === 'Ok' && labelled.value.repositories[0]?.autoMerge).toEqual({ _tag: 'Labelled', minimumConfidence: null })

    const every = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    auto_merge:\n      pull_requests: every\n      minimum_confidence: 80',
    ))
    expect(every._tag === 'Ok' && every.value.repositories[0]?.autoMerge).toEqual({ _tag: 'Every', minimumConfidence: 80 })

    const strict = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    auto_merge:\n      pull_requests: labelled\n      minimum_confidence: 100',
    ))
    expect(strict._tag === 'Ok' && strict.value.repositories[0]?.autoMerge).toEqual({ _tag: 'Labelled', minimumConfidence: 100 })

    const invalid = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    auto_merge:\n      pull_requests: labelled\n      minimum_confidence: 101',
    ))
    expect(invalid._tag === 'Err' && invalid.error).toContainEqual({ path: '$.repositories[0].auto_merge.minimum_confidence', message: 'Expected an integer from 0 to 100.' })
  })

  it('reads a contained pull request scope with its Merge risk policy', () => {
    const contained = parseConfigText(configText.replace(
      'issue_work: true',
      `issue_work: true
    auto_merge:
      pull_requests: contained
      minimum_confidence: 95
      merge_risk:
        max_changed_files: 6
        max_changed_lines: 120
        sensitive_paths: ["**/migrations/**"]
        contained_paths: ["src/**", "test/**"]
        require_test_change: true
        label_overrides_risk: false`,
    ))
    expect(contained._tag === 'Ok' && contained.value.repositories[0]?.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: false,
      minimumConfidence: 95,
      policy: {
        containedPaths: ['src/**', 'test/**'],
        maximumChangedFiles: 6,
        maximumChangedLines: 120,
        requireTestChange: true,
        sensitivePaths: ['**/migrations/**'],
      },
    })
  })

  it('gives a contained scope conservative limits when it names none', () => {
    const bare = parseConfigText(configText.replace(
      'issue_work: true',
      'issue_work: true\n    auto_merge:\n      pull_requests: contained\n      minimum_confidence: 95',
    ))
    expect(bare._tag === 'Ok' && bare.value.repositories[0]?.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: true,
      minimumConfidence: 95,
      policy: {
        containedPaths: [],
        maximumChangedFiles: 12,
        maximumChangedLines: 300,
        requireTestChange: false,
        sensitivePaths: [],
      },
    })
  })

  it.each([
    ['owned', '', 'true'],
    ['owned', '', 'false'],
    ['maintained', '\n      credential: user', 'true'],
    ['maintained', '\n      credential: user', 'false'],
    ['owned', '\n      credential: user', 'true'],
  ])('accepts a package release policy on an %s repository (pr_review=%s)', (ownership, credential, prReview) => {
    const parsed = parseConfigText(configText
      .replace('ownership: owned', `ownership: ${ownership}`)
      .replace('pr_review: true', `pr_review: ${prReview}`)
      .replace('    take_ownership:', `    release:\n      manifest: package.json\n      version_files: [package.json]\n      tag_prefix: v\n      workflow: release.yml\n      checks: [test]${credential}\n    take_ownership:`))
    expect(parsed._tag).toBe('Ok')
  })

  it.each([
    ['maintained', '', 'Package releases in a maintained repository need the explicit opt in credential: user.'],
    ['external', '\n      credential: user', 'Package releases require an owned or maintained repository.'],
  ])('refuses a package release policy on a %s repository without the user credential opt in', (ownership, credential, message) => {
    const parsed = parseConfigText(configText
      .replace('ownership: owned', `ownership: ${ownership}`)
      .replace('conflict_resolution: true', 'conflict_resolution: false')
      .replace('    take_ownership:', `    release:\n      manifest: package.json\n      version_files: [package.json]\n      tag_prefix: v\n      workflow: release.yml\n      checks: [test]${credential}\n    take_ownership:`))
    expect(parsed._tag === 'Err' && parsed.error).toContainEqual({ path: '$.repositories[0].release', message })
  })

  it('refuses a contained scope on a repository the service does not own or review', () => {
    const maintained = parseConfigText(configText
      .replace('ownership: owned', 'ownership: maintained')
      .replace('conflict_resolution: true', 'conflict_resolution: false')
      .replace('issue_work: true', 'issue_work: true\n    auto_merge:\n      pull_requests: contained\n      minimum_confidence: 95'))
    expect(maintained._tag === 'Err' && maintained.error).toContainEqual({
      path: '$.repositories[0].auto_merge.pull_requests',
      message: 'Auto merge for a Contained pull request requires an owned repository.',
    })
  })

  it('rejects an every pull request scope without its own minimum, on a maintained repository, or without review', () => {
    const missing = parseConfigText(configText.replace('issue_work: true', 'issue_work: true\n    auto_merge:\n      pull_requests: every'))
    expect(missing._tag === 'Err' && missing.error).toContainEqual({
      path: '$.repositories[0].auto_merge.minimum_confidence',
      message: 'Expected an integer from 0 to 100.',
    })

    const maintained = parseConfigText(configText
      .replace('ownership: owned', 'ownership: maintained')
      .replace('conflict_resolution: true', 'conflict_resolution: false')
      .replace('issue_work: true', 'issue_work: true\n    auto_merge:\n      pull_requests: every\n      minimum_confidence: 80'))
    expect(maintained._tag === 'Err' && maintained.error).toContainEqual({
      path: '$.repositories[0].auto_merge.pull_requests',
      message: 'Auto merge for every pull request requires an owned repository.',
    })

    const unreviewed = parseConfigText(configText
      .replace('pr_review: true', 'pr_review: false')
      .replace('conflict_resolution: true', 'conflict_resolution: false')
      .replace('issue_work: true', 'issue_work: true\n    auto_merge:\n      pull_requests: every\n      minimum_confidence: 80'))
    expect(unreviewed._tag === 'Err' && unreviewed.error).toContainEqual({
      path: '$.repositories[0].auto_merge.pull_requests',
      message: 'Auto merge for every pull request requires pull request review.',
    })
  })

  it('parses an enabled auto merge policy with its defaults', () => {
    const enabled = parseConfigText(`auto_merge:\n  enabled: true\nmax_open_pull_requests: 3\n${configText}`)
    expect(enabled._tag === 'Ok' && enabled.value.autoMerge).toEqual({
      _tag: 'Enabled',
      minimumConfidence: 100,
      method: 'squash',
    })
    expect(enabled._tag === 'Ok' && enabled.value.maxOpenPullRequests).toBe(3)
  })

  it('rejects an out of range confidence, an unknown merge method, and an invalid limit', () => {
    const confidence = parseConfigText(`auto_merge:\n  enabled: true\n  minimum_confidence: 101\n${configText}`)
    expect(confidence._tag === 'Err' && confidence.error.map(issue => issue.path)).toContain('$.auto_merge.minimum_confidence')

    const method = parseConfigText(`auto_merge:\n  enabled: true\n  method: rocket\n${configText}`)
    expect(method._tag === 'Err' && method.error.map(issue => issue.path)).toContain('$.auto_merge.method')

    const limit = parseConfigText(`max_open_pull_requests: 0\n${configText}`)
    expect(limit._tag === 'Err' && limit.error.map(issue => issue.path)).toContain('$.max_open_pull_requests')
  })

  it('runs Codex until the configuration names another agent provider', () => {
    const parsed = parseConfigText(configText)
    expect(parsed._tag === 'Ok' && parsed.value.agent.provider).toBe('codex')
    expect(parsed._tag === 'Ok' && parsed.value.agent.order).toEqual(['opencode', 'codex', 'agy'])

    const opencode = parseConfigText(`agent:\n  provider: opencode\n${configText}`)
    expect(opencode._tag === 'Ok' && opencode.value.agent.provider).toBe('opencode')

    const agy = parseConfigText(`agent:\n  provider: agy\n${configText}`)
    expect(agy._tag === 'Ok' && agy.value.agent.provider).toBe('agy')
  })

  it('rejects an unknown agent provider', () => {
    const parsed = parseConfigText(`agent:\n  provider: gemini\n${configText}`)
    expect(parsed).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path: '$.agent.provider', message: 'Expected codex, opencode, or agy.' },
      ]),
    })
  })

  it('allows GitHub App permissions to define repository scope', () => {
    const result = parseConfigText(configText.replace(/\nrepositories:[\s\S]*$/, '\nrepositories: []\n'))

    expect(result).toEqual({
      _tag: 'Ok',
      value: expect.objectContaining({ repositories: [] }),
    })
  })

  it('accepts an explicitly allowed GitHub App pull request author', () => {
    const result = parseConfigText(configText.replace(
      'writable_pr_authors: [harlan-zw]',
      'writable_pr_authors: [harlan-zw, "harlan-github-agent[bot]"]',
    ))

    expect(result).toEqual({
      _tag: 'Ok',
      value: expect.objectContaining({
        repositories: [
          expect.objectContaining({
            writablePullRequestAuthors: ['harlan-zw', 'harlan-github-agent[bot]'],
          }),
        ],
      }),
    })
  })

  it('rejects broad or invalid external repository watches', () => {
    const result = parseConfigText(configText.replace(
      'issues: [658]',
      'issues: []',
    ))

    expect(result).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path: '$.external_repositories[0].issues', message: 'Expected all or at least one positive issue number.' },
      ]),
    })
  })

  it('rejects an invalid GitHub App boundary', () => {
    const result = parseConfigText(configText
      .replace('app_id: 12345', 'app_id: 0')
      .replace('/home/harlan/.config/harlan-github-agent/app.pem', 'app.pem'))

    expect(result).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path: '$.github.app_id', message: 'Expected a positive safe integer.' },
        { path: '$.github.private_key_path', message: 'Expected an absolute path.' },
      ]),
    })
  })

  it('requires an explicit GitHub installation owner allowlist', () => {
    const result = parseConfigText(configText.replace('  allowed_owners: [harlan-zw]\n', ''))

    expect(result).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path: '$.github.allowed_owners', message: 'Expected at least one GitHub owner.' },
      ]),
    })
  })

  it('rejects a rolling or invalid issue cutoff', () => {
    const result = parseConfigText(configText.replace('issue_cutoff: 2026-07-14', 'issue_cutoff: 30 days ago'))

    expect(result).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path: '$.issue_cutoff', message: 'Expected a valid YYYY-MM-DD date.' },
      ]),
    })
  })

  it('reads a daily service update time on its own clock', () => {
    const result = parseConfigText(configText.replace('issue_cutoff: 2026-07-14', 'issue_cutoff: 2026-07-14\nservice_update:\n  at: "03:00"\n  time_zone: Australia/Melbourne'))

    expect(result).toMatchObject({
      _tag: 'Ok',
      value: {
        serviceUpdate: { minuteOfDay: 180, timeZone: 'Australia/Melbourne' },
      },
    })
    const absent = parseConfigText(configText)
    expect(absent._tag === 'Ok' && absent.value.serviceUpdate).toBeUndefined()
  })

  it.each([
    [
      '3am',
      'Australia/Melbourne',
      '$.service_update.at',
      'Expected a 24 hour HH:MM time.',
    ],
    [
      '24:00',
      'Australia/Melbourne',
      '$.service_update.at',
      'Expected a 24 hour HH:MM time.',
    ],
    [
      '03:00',
      'Melbourne',
      '$.service_update.time_zone',
      'Expected an IANA time zone, such as Australia/Melbourne.',
    ],
  ])('rejects service update time %s in %s', (at, timeZone, path, message) => {
    const result = parseConfigText(configText.replace('issue_cutoff: 2026-07-14', `issue_cutoff: 2026-07-14\nservice_update:\n  at: "${at}"\n  time_zone: ${timeZone}`))

    expect(result).toEqual({
      _tag: 'Err',
      error: expect.arrayContaining([
        { path, message },
      ]),
    })
  })

  it('loads only a private GitHub App PEM file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harlan-github-key-'))
    temporaryDirectories.push(root)
    const path = join(root, 'app.pem')
    writeFileSync(path, '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n', { mode: 0o600 })

    expect(await loadGitHubAppPrivateKey(path)).toEqual({
      _tag: 'Ok',
      value: '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n',
    })

    chmodSync(path, 0o644)
    expect(await loadGitHubAppPrivateKey(path)).toEqual({
      _tag: 'Err',
      error: [
        { path: '$.github.private_key_path', message: 'GitHub App private key must use mode 0600.' },
      ],
    })
  })

  it('accepts smoke checks beside plain HTTP smoke paths', () => {
    const result = parseConfigText(configText.replace('take_ownership:\n      enabled: false', `take_ownership:
      enabled: true
      production_url: https://example.com
      required_workflows: [deploy.yml]
      smoke_paths: [/health]
      smoke_checks:
        - path: /guides
          revision_header: X-Release-SHA
          body_contains: Find a guide`))
    expect(result._tag === 'Ok' && result.value.repositories[0]?.takeOwnership).toMatchObject({
      smokePaths: ['/health'],
      smokeChecks: [
        {
          path: '/guides',
          assertions: [
            { _tag: 'Revision', header: 'x-release-sha' },
            { _tag: 'BodyText', text: 'Find a guide' },
          ],
        },
      ],
    })
  })

  it.each([
    { body: 'not_ready', expected: 'ActionRequired' },
    { body: 'Service ready now', expected: 'Completed' },
  ])('requires the configured spaces in smoke response text ($expected)', async ({ body, expected }) => {
    const config = parseConfigText(configText.replace('take_ownership:\n      enabled: false', `take_ownership:
      enabled: true
      production_url: https://example.com
      required_workflows: []
      smoke_paths: []
      smoke_checks:
        - path: /health
          body_contains: " ready "`))
    expect(config._tag).toBe('Ok')
    if (config._tag !== 'Ok')
      return

    const result = await verifyCompletion(config.value.repositories[0]!, {
      pullRequestNumber: 24,
      headSha: 'a'.repeat(40),
      mergeSha: 'b'.repeat(40),
      mergedAt: '2026-10-05T00:00:00Z',
    }, {
      isAncestor: async () => ok(false),
      workflows: async () => ok([]),
      smoke: async () => ok(new Response(body)),
    }, new AbortController().signal)

    expect(result._tag).toBe(expected)
  })

  it('rejects a smoke check on another origin', () => {
    const result = parseConfigText(configText.replace('take_ownership:\n      enabled: false', `take_ownership:
      enabled: true
      production_url: https://example.com
      required_workflows: []
      smoke_paths: []
      smoke_checks:
        - path: //other.example/guides
          revision_header: x-release-sha`))
    expect(result._tag === 'Err' && result.error.map(issue => issue.path)).toContain('$.repositories[0].take_ownership.smoke_checks[0].path')
  })

  it('rejects non-loopback servers and unsafe ownership', () => {
    const result = parseConfigText(configText
      .replace('127.0.0.1', '0.0.0.0')
      .replace('ownership: owned', 'ownership: external')
      .replace('take_ownership:\n      enabled: false', 'take_ownership:\n      enabled: true\n      production_url: http://example.com\n      required_workflows: []\n      smoke_paths: [health]'))

    expect(result._tag).toBe('Err')
    if (result._tag === 'Err') {
      expect(result.error.map(issue => issue.path)).toEqual(expect.arrayContaining([
        '$.server.host',
        '$.repositories[0].take_ownership.enabled',
        '$.repositories[0].take_ownership.production_url',
        '$.repositories[0].take_ownership.smoke_paths',
      ]))
    }
  })

  it('validates the checkout root and origin', async () => {
    const parsed = parseConfigText(configText)
    expect(parsed._tag).toBe('Ok')
    if (parsed._tag === 'Err')
      return

    const result = await validateRepositoryMappings(parsed.value, {
      currentUserId: 1000,
      getOwnerId: () => Promise.resolve(1000),
      readGitCommonDirectory: checkout => Promise.resolve(`${checkout}/.git`),
      resolvePath: path => Promise.resolve(path),
      readOrigin: () => Promise.resolve('git@github.com:harlan-zw/example.git'),
    })

    expect(result._tag).toBe('Ok')
  })

  it.each([
    ['git@github.com:harlan-zw/example.git'],
    ['https://github.com/harlan-zw/example.git'],
    ['ssh://git@github.com/harlan-zw/example.git'],
  ])('normalizes GitHub remote %s', (remote) => {
    expect(normalizeGitHubRemote(remote)).toBe('harlan-zw/example')
  })
})

describe('payback pricing', () => {
  it('leaves every cost unpriced when the configuration names no rates', () => {
    const parsed = parseConfigText(configText)

    expect(parsed._tag === 'Ok' && parsed.value.payback).toEqual({ rates: {}, ratesCheckedOn: null, hourlyValue: null })
  })

  it('reads dated rates per model and prices cache writes at the input rate unless named', () => {
    const parsed = parseConfigText(`${configText}
payback:
  rates_checked_on: "2026-11-17"
  hourly_value: 150
  rates:
    gpt-6.1-sol: { input: 2, cached_input: 0.1, output: 10 }
`)

    expect(parsed._tag === 'Ok' && parsed.value.payback).toEqual({
      rates: {
        'gpt-6.1-sol': {
          input: 2,
          cachedInput: 0.1,
          cacheWrite: 2,
          output: 10,
        },
      },
      ratesCheckedOn: '2026-11-17',
      hourlyValue: 150,
    })
  })

  it('refuses rates that nobody dated', () => {
    const parsed = parseConfigText(`${configText}
payback:
  rates:
    gpt-6.1-sol: { input: 2, cached_input: 0.1, output: 10 }
`)

    expect(parsed).toEqual({
      _tag: 'Err',
      error: [
        { path: '$.payback.rates_checked_on', message: 'Rates need the date someone checked them.' },
      ],
    })
  })
})

describe('review presets and risk triangles', () => {
  it('defaults repository reviewPolicy to balanced when no preset or triangle is configured', () => {
    const parsed = parseConfigText(configText)

    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return
    expect(parsed.value.reviewPolicy).toBeUndefined()
    expect(parsed.value.presets).toBeUndefined()
    expect(parsed.value.repositories[0]?.reviewPolicy).toEqual(BUILTIN_REVIEW_POLICIES.balanced)
  })

  it('resolves built-in presets and inherits reviewPolicy.mergeRisk for contained auto_merge when limits are omitted', () => {
    const strict = parseConfigText(configText.replace(
      'issue_work: true',
      `issue_work: true
    preset: strict
    auto_merge:
      pull_requests: contained`,
    ))
    expect(strict._tag).toBe('Ok')
    if (strict._tag !== 'Ok')
      return
    expect(strict.value.repositories[0]?.reviewPolicy).toEqual(BUILTIN_REVIEW_POLICIES.strict)
    expect(strict.value.repositories[0]?.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: true,
      minimumConfidence: 95,
      policy: {
        containedPaths: [],
        maximumChangedFiles: 6,
        maximumChangedLines: 150,
        requireTestChange: true,
        sensitivePaths: [...BUILTIN_SENSITIVE_PATHS],
      },
    })

    // Explicit auto_merge limits override inherited preset limits while omitted fields still inherit.
    const partialOverride = parseConfigText(configText.replace(
      'issue_work: true',
      `issue_work: true
    preset: rapid
    auto_merge:
      pull_requests: contained
      minimum_confidence: 88
      merge_risk:
        max_changed_files: 10`,
    ))
    expect(partialOverride._tag).toBe('Ok')
    if (partialOverride._tag !== 'Ok')
      return
    expect(partialOverride.value.repositories[0]?.reviewPolicy.preset).toBe('rapid')
    expect(partialOverride.value.repositories[0]?.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: true,
      minimumConfidence: 88,
      policy: {
        containedPaths: [],
        maximumChangedFiles: 10,
        maximumChangedLines: 600,
        requireTestChange: false,
        sensitivePaths: [...BUILTIN_SENSITIVE_PATHS],
      },
    })
  })

  it('resolves a repository triangle and inherits its resolved preset mergeRisk', () => {
    const parsed = parseConfigText(configText.replace(
      'issue_work: true',
      `issue_work: true
    triangle:
      speed: 10
      must_work: 80
      budget: 10
    auto_merge:
      pull_requests: contained`,
    ))

    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return
    const repo = parsed.value.repositories[0]!
    expect(repo.reviewPolicy.preset).toBe('strict')
    expect(repo.reviewPolicy.multiAgentPool).toBe(true)
    expect(repo.reviewPolicy.reviewers).toEqual(['correctness', 'security', 'regression'])
    expect(repo.reviewPolicy.triangle).toEqual({ speed: 10, mustWork: 80, budget: 10 })
    expect(repo.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: true,
      minimumConfidence: 95,
      policy: expect.objectContaining({
        maximumChangedFiles: 6,
        maximumChangedLines: 150,
        requireTestChange: true,
      }),
    })
  })

  it('parses top-level presets map and resolves custom named presets with extends and overrides', () => {
    const parsed = parseConfigText(`presets:
  saas-d1:
    extends: balanced
    triangle: { speed: 40, must_work: 50, budget: 10 }
    reviewers: [correctness, security]
    sensitive_paths_add: ["**/server/db/**"]
    contained_paths: ["docs/**"]
    labels:
      ready: ready-to-implement
    verify_after_merge:
      mode: deploy-and-smoke
${configText.replace('issue_work: true', `issue_work: true
    preset: saas-d1
    auto_merge:
      pull_requests: contained`)}`)

    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return
    expect(parsed.value.presets?.['saas-d1']).toBeDefined()
    const repo = parsed.value.repositories[0]!
    expect(repo.reviewPolicy.preset).toBe('balanced')
    expect(repo.reviewPolicy.name).toBe('saas-d1')
    expect(repo.reviewPolicy.multiAgentPool).toBe(true)
    expect(repo.reviewPolicy.reviewers).toEqual(['correctness', 'security'])
    expect(repo.reviewPolicy.labels.ready).toBe('ready-to-implement')
    expect(repo.reviewPolicy.mergeRisk.sensitivePaths).toContain('**/server/db/**')
    expect(repo.reviewPolicy.mergeRisk.sensitivePaths).toContain('**/migrations/**')
    expect(repo.autoMerge).toEqual({
      _tag: 'Contained',
      labelOverridesRisk: true,
      minimumConfidence: 90,
      policy: expect.objectContaining({
        containedPaths: ['docs/**'],
        maximumChangedFiles: 12,
        maximumChangedLines: 300,
        requireTestChange: true,
      }),
    })
  })

  it('inherits top-level preset default and lets a repository triangle override it', () => {
    const inherited = parseConfigText(`preset: frugal\n${configText}`)
    expect(inherited._tag).toBe('Ok')
    if (inherited._tag === 'Ok') {
      expect(inherited.value.reviewPolicy?.preset).toBe('frugal')
      expect(inherited.value.repositories[0]?.reviewPolicy.preset).toBe('frugal')
    }

    const overridden = parseConfigText(`preset: frugal\n${configText.replace('issue_work: true', 'issue_work: true\n    triangle: { speed: 15, must_work: 70, budget: 15 }')}`)
    expect(overridden._tag).toBe('Ok')
    if (overridden._tag === 'Ok')
      expect(overridden.value.repositories[0]?.reviewPolicy.preset).toBe('strict')
  })

  it('rejects unknown presets, unsafe preset names, and invalid triangles', () => {
    const unknown = parseConfigText(configText.replace('issue_work: true', 'issue_work: true\n    preset: nonexistent'))
    expect(unknown._tag === 'Err' && unknown.error).toContainEqual({
      path: '$.repositories[0].preset',
      message: 'Unknown preset: nonexistent.',
    })

    const prototypeKey = parseConfigText(`presets:\n  constructor:\n    extends: balanced\n${configText}`)
    expect(prototypeKey._tag === 'Err' && prototypeKey.error.map(issue => issue.path)).toContain('$.presets.constructor')

    const zeroTriangle = parseConfigText(configText.replace('issue_work: true', 'issue_work: true\n    triangle: { speed: 0, must_work: 0, budget: 0 }'))
    expect(zeroTriangle._tag === 'Err' && zeroTriangle.error.map(issue => issue.path)).toContain('$.repositories[0].triangle')

    const negativeWeight = parseConfigText(configText.replace('issue_work: true', 'issue_work: true\n    triangle: { speed: -5, must_work: 60, budget: 45 }'))
    expect(negativeWeight._tag === 'Err' && negativeWeight.error.map(issue => issue.path)).toContain('$.repositories[0].triangle.speed')

    const invalidRole = parseConfigText(`presets:\n  bad:\n    reviewers: [unknown-role]\n${configText}`)
    expect(invalidRole._tag === 'Err' && invalidRole.error.map(issue => issue.path)).toContain('$.presets.bad.reviewers')
  })
})
