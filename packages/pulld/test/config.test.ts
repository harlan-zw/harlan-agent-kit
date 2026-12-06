import type { WorkflowDefinition } from 'pulld'
import { describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { buildKitPulldConfig, parseKitServiceConfig } from '../src/config.ts'

function service(overrides: Record<string, unknown> = {}) {
  return {
    github: {
      app_id: 123,
      private_key_path: '/private/app.pem',
      allowed_owners: ['harlan-zw'],
    },
    storage: { path: '/state/legacy/state.sqlite' },
    repositories: [
      {
        github: 'harlan-zw/harlan-agent-kit',
        checkout: '/repos/harlan-agent-kit',
        enabled: true,
        ownership: 'owned',
        writable_pr_authors: ['maintainer'],
      },
    ],
    ...overrides,
  }
}

function workflow(id: string): WorkflowDefinition {
  return {
    version: 1,
    id,
    name: id,
    on: [
      {
        event: 'pull_request',
        actions: ['opened', 'synchronize'],
      },
    ],
    tasks: [
      { id: 'task', uses: 'example.task', with: {} },
    ],
    concurrency: { mode: 'replace', group: 'target' },
    limits: {
      maxAttempts: 2,
      timeoutMs: 300_000,
      maxTokens: 100_000,
      maxCostUsd: null,
      maxDurationMs: 900_000,
    },
  }
}

function options() {
  const settings = parseKitServiceConfig(stringify(service()))
  if (settings._tag === 'Err')
    throw new Error(settings.error.message)
  return {
    settings: settings.value,
    repository: { id: 123, fullName: 'harlan-zw/harlan-agent-kit', installationId: 456 },
    stateDir: '/state/pulld-kit',
    provider: {
      _tag: 'Claude' as const,
      command: 'claude',
      model: 'claude-opus-5-5',
      timeoutMs: 120_000,
      maxInputBytes: 200_000,
      maxResponseBytes: 2_097_152,
    },
    presets: {
      summary: workflow('change-summary'),
      review: workflow('adversarial-review'),
    },
  }
}

describe('parseKitServiceConfig', () => {
  it('accepts an exact repository allow-list entry without authorizing sibling repositories', () => {
    const configured = service({
      github: {
        app_id: 123,
        private_key_path: '/private/app.pem',
        allowed_owners: [' Harlan-Zw/Harlan-Agent-Kit '],
      },
    })
    expect(parseKitServiceConfig(stringify(configured))).toMatchObject({ _tag: 'Ok' })
    configured.github.allowed_owners = ['harlan-zw/another-repository']
    expect(parseKitServiceConfig(stringify(configured))).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
  })

  it.each([
    ['harlan-zw', 'invalid/path/extra'],
    ['harlan-zw', 'HARLAN-ZW'],
    ['harlan-zw', ''],
  ])('rejects invalid Service allow-list entries %j', (...allowed_owners) => {
    expect(parseKitServiceConfig(stringify(service({
      github: { app_id: 123, private_key_path: '/private/app.pem', allowed_owners },
    })))).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
  })

  it('reads one eligible mapping from the existing Service configuration', () => {
    const parsed = parseKitServiceConfig(stringify(service({
      unrelated: { token: 'do-not-propagate' },
    })))
    expect(parsed).toEqual({
      _tag: 'Ok',
      value: {
        github: { appId: 123, privateKeyPath: '/private/app.pem' },
        repository: {
          fullName: 'harlan-zw/harlan-agent-kit',
          checkout: '/repos/harlan-agent-kit',
          trustedAuthors: ['maintainer'],
        },
        storagePath: '/state/legacy/state.sqlite',
      },
    })
  })

  it.each([
    [
      'missing owner authority',
      {
        github: {
          app_id: 123,
          private_key_path: '/private/app.pem',
          allowed_owners: ['somebody-else'],
        },
      },
    ],
    [
      'missing mapping',
      { repositories: [] },
    ],
    [
      'disabled repository',
      {
        repositories: [
          {
            ...service().repositories[0],
            enabled: false,
          },
        ],
      },
    ],
    [
      'external repository',
      {
        repositories: [
          {
            ...service().repositories[0],
            ownership: 'external',
          },
        ],
      },
    ],
    [
      'dedicated account',
      {
        repositories: [
          {
            ...service().repositories[0],
            github_account: { login: 'somebody' },
          },
        ],
      },
    ],
    [
      'user authentication',
      {
        repositories: [
          {
            ...service().repositories[0],
            authentication: 'user',
          },
        ],
      },
    ],
    [
      'duplicate mapping',
      {
        repositories: [
          ...service().repositories,
          ...service().repositories,
        ],
      },
    ],
    [
      'missing trusted authors',
      {
        repositories: [
          {
            ...service().repositories[0],
            writable_pr_authors: undefined,
          },
        ],
      },
    ],
    [
      'invalid trusted authors',
      {
        repositories: [
          {
            ...service().repositories[0],
            writable_pr_authors: ['maintainer', ''],
          },
        ],
      },
    ],
    [
      'relative private key',
      {
        github: {
          app_id: 123,
          private_key_path: 'app.pem',
          allowed_owners: ['harlan-zw'],
        },
      },
    ],
    [
      'invalid App identity',
      {
        github: {
          app_id: 0,
          private_key_path: '/private/app.pem',
          allowed_owners: ['harlan-zw'],
        },
      },
    ],
    [
      'relative storage',
      {
        storage: { path: 'state.sqlite' },
      },
    ],
  ])('rejects %s without copying secret values into errors', (_label, override) => {
    const parsed = parseKitServiceConfig(stringify(service({ ...override, secret: 'do-not-propagate' })))
    expect(parsed).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
    expect(JSON.stringify(parsed)).not.toContain('do-not-propagate')
  })

  it.each([
    ['duplicate keys', 'github: 1\ngithub: 2'],
    ['invalid YAML', 'github: ['],
    ['YAML aliases', 'github: &authority {}\nrepositories: *authority'],
    [
      'oversized input',
      ' '.repeat(1_048_577),
    ],
  ])('rejects %s', (_label, input) => {
    expect(parseKitServiceConfig(input)).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
  })
})

describe('buildKitPulldConfig', () => {
  it('requires explicit selection for the change summary and the review', () => {
    const input = options()
    const built = buildKitPulldConfig(input)
    if (built._tag === 'Err')
      throw new Error(built.error.message)
    const source = built.value.repositories[0]!.workflowSource
    if (source._tag !== 'Inline')
      throw new Error('Expected inline workflows')
    expect(source.definitions.map(workflow => [workflow.id, workflow.on])).toEqual([
      ['change-summary', []],
      ['adversarial-review', []],
    ])
    expect(input.presets.summary.on).toEqual([
      {
        event: 'pull_request',
        actions: ['opened', 'synchronize'],
      },
    ])
    expect(input.presets.review.on).toEqual([
      {
        event: 'pull_request',
        actions: ['opened', 'synchronize'],
      },
    ])
    expect(built.value.repositories.map(repository => repository.fullName)).toEqual(['harlan-zw/harlan-agent-kit'])
    expect(built.value.github.privateKeyEnv).toBe('PULLD_KIT_GITHUB_PRIVATE_KEY')
  })

  it('wires checkout and node-permission proof mode when worktree review is enabled', () => {
    const built = buildKitPulldConfig({
      ...options(),
      enableWorktreeReview: true,
    })
    if (built._tag === 'Err')
      throw new Error(built.error.message)
    expect(built.value.repositories[0]?.checkout).toBe('/repos/harlan-agent-kit')
    expect(built.value.repositories[0]?.execution).toEqual({ proofMode: 'node-permission', allowWrite: false, maxRepairRounds: 3 })
    expect(built.value.repositories[0]?.policy.capabilities).toContain('process:execute')
  })

  it.each([
    '/state/legacy',
    '/state/legacy/new',
    '/state',
    '/',
    '/repos/harlan-agent-kit',
    '/repos',
  ])('rejects overlapping state directory %s', (stateDir) => {
    expect(buildKitPulldConfig({
      ...options(),
      stateDir,
    })).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
  })

  it.each([
    { id: 123, fullName: 'harlan-zw/another-repo', installationId: 456 },
    { id: 0, fullName: 'harlan-zw/harlan-agent-kit', installationId: 456 },
    { id: 123, fullName: 'harlan-zw/harlan-agent-kit', installationId: Number.NaN },
  ])('rejects an unbound GitHub identity', (repository) => {
    expect(buildKitPulldConfig({
      ...options(),
      repository,
    })).toMatchObject({
      _tag: 'Err',
      error: { _tag: 'Configuration' },
    })
  })
})
