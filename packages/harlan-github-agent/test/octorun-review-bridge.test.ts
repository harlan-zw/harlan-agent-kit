import type { AgentProvider } from '../src/agent-provider.ts'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { adaptOctorunReportToReviewResponse, adaptServiceProviderToOctorun, buildOctorunSnapshotFromGit, loadPaybackRatesFromModelsDev, loadTrustedOctorunGateContextFromGit, runOctorunServiceReview } from '../src/octorun-review-bridge.ts'

const execFileAsync = promisify(execFile)

describe('octorun review bridge', () => {
  it('adapts a Service AgentProvider to run Octorun adversarial review end to end', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        yield { _tag: 'Usage', usage: { _tag: 'Available', input: 100, cachedInput: 0, cacheWrite: 0, output: 40, reasoning: 0 }, scope: 'Turn' }
        if (request.prompt.includes('Independently challenge')) {
          yield { _tag: 'Message', text: JSON.stringify({ accepted: ['correctness-0'] }) }
        }
        else {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              premise: { verdict: 'sound', reason: 'Targeted parser fix.' },
              mergeRisk: { verdict: 'reviewable', reason: 'Changes public input guard.' },
              findings: [{
                path: 'src/parse.ts',
                side: 'RIGHT',
                line: 2,
                title: 'Missing null guard',
                body: 'Calling trim on undefined throws.',
                evidence: 'return value.trim()',
                severity: 'high',
                confidence: 95,
                impact: 88,
                suggestion: 'return value?.trim() ?? ""',
              }],
            }),
          }
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adapted = adaptServiceProviderToOctorun({ provider: serviceProvider, model: 'gpt-6.2-sol', workspace: '/tmp' })
    const result = await runOctorunServiceReview({
      repository: 'harlan-zw/harlan-agent-kit',
      pullRequestNumber: 42,
      provider: adapted,
      snapshot: {
        headSha,
        baseSha,
        title: 'Simplify trim helper',
        body: '',
        files: [{ path: 'src/parse.ts', status: 'modified', truncated: false, additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n export function clean(value) {\n-return String(value ?? "").trim()\n+return value.trim()\n' }],
      },
    })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return
    expect(result.value.outcome).toBe('actionable')
    expect(result.value.findings).toHaveLength(1)
    expect(result.value.findings[0]?.suggestion).toBe('return value?.trim() ?? ""')
    expect(result.value.mergeRisk).toEqual({ _tag: 'Reviewable', reason: 'Changes public input guard.' })
    expect(result.value.premise).toEqual({ verdict: 'sound', reason: 'Targeted parser fix.' })
  })

  it('loads Payback token rates from models.dev catalog via Octorun', async () => {
    const rates = await loadPaybackRatesFromModelsDev({
      models: ['claude-opus-5-5', 'gpt-6.2-sol', 'unknown-model'],
      fetch: async () => new Response(JSON.stringify({
        anthropic: { models: { 'claude-opus-5-5': { id: 'claude-opus-5-5', cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 } } } },
        openai: { models: { 'gpt-6.2-sol': { id: 'gpt-6.2-sol', cost: { input: 2, output: 10 } } } },
      }), { status: 200 }),
    })
    expect(rates._tag).toBe('Ok')
    if (rates._tag !== 'Ok')
      return
    expect(rates.value['claude-opus-5-5']).toEqual({ input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 })
    expect(rates.value['gpt-6.2-sol']).toEqual({ input: 2, cachedInput: 2, cacheWrite: 2, output: 10 })
    expect(rates.value['unknown-model']).toBeUndefined()
  })

  it('runs gatedReviewPreset via Octorun bridge and propagates Direction + Gate plan', async () => {
    const headSha = 'c'.repeat(40)
    const baseSha = 'd'.repeat(40)
    let turns = 0
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        turns++
        yield { _tag: 'Usage', usage: { _tag: 'Available', input: 40, cachedInput: 0, cacheWrite: 0, output: 20, reasoning: 0 }, scope: 'Turn' }
        if (request.prompt.includes('Score direction independently')) {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              score: 28,
              verdict: 'misaligned',
              basis: 'vision',
              reason: 'Pulls a full DOM library against VISION.md non-goals.',
              alternative: 'Stream HTML tokens without DOM construction.',
              citedDoc: 'VISION.md',
            }),
          }
        }
        else {
          throw new Error('Stage 2 must short-circuit on Live Misaligned Direction.')
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adapted = adaptServiceProviderToOctorun({ provider: serviceProvider, model: 'gpt-6.2-sol', workspace: '/tmp' })
    const result = await runOctorunServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 99,
      provider: adapted,
      useGate: true,
      repoContext: {
        config: {
          version: 1,
          review: { ignorePaths: [], roles: ['correctness'], proofMode: 'off', mergeRisk: { maximumChangedFiles: 20, maximumChangedLines: 500, sensitivePaths: [], containedPaths: [], requireTestChange: false }, learningsPath: '.octorun/learnings.md', readAgentsMd: false },
          repair: { enabled: false, maxRounds: 3, allowedBranches: [] },
          gate: { enabled: true, skipProseOnly: true, sanityMaxFiles: 3, sanityMaxLines: 40, directionMode: 'live', directionMinLines: 80, directionAlways: false },
          checks: [{ id: 'bundle-cpu', paths: ['packages/**'], mode: 'live', always: false, metrics: ['bundle-size', 'cpu-time'] }],
        },
        learnings: null,
        agentsInstructions: null,
      },
      projectValues: {
        valuesSource: 'vision',
        vision: '# Non-goals\nNever bundle a DOM implementation.',
        agents: null,
        glossaryBanned: null,
        adrTitles: [],
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'feat(html): add jsdom parser',
        body: '',
        files: [{ path: 'packages/mdream/src/parse.ts', status: 'added', truncated: false, additions: 40, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+import { JSDOM } from "jsdom"\n' }],
      },
    })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return
    expect(turns).toBe(1)
    expect(result.value.outcome).toBe('actionable')
    expect(result.value.direction?._tag).toBe('Misaligned')
    expect(result.value.directionMode).toBe('live')
    expect(result.value.plan?.shortCircuitedByDirection).toBe(true)
    expect(result.value.plan?.mergeProofEligible).toBe(false)

    const adaptedReport = adaptOctorunReportToReviewResponse(result.value)
    expect(adaptedReport.premise.verdict).toBe('wrong')
    expect(adaptedReport.findings).toHaveLength(1)
    expect(adaptedReport.findings[0]?.impact).toBe(95)
    expect(adaptedReport.direction?._tag).toBe('Misaligned')
  })

  it('reads .octorun.yaml and VISION.md strictly from trusted baseSha and builds git snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'octorun-bridge-git-'))
    try {
      const git = (...args: string[]) => execFileAsync('git', ['-C', dir, ...args])
      await git('init', '-b', 'main')
      await git('config', 'user.email', 'test@example.com')
      await git('config', 'user.name', 'Test User')
      await writeFile(join(dir, '.octorun.yaml'), 'version: 1\ngate:\n  enabled: true\n  directionMode: live\nchecks:\n  - id: bundle-cpu\n    paths: ["packages/**"]\n')
      await writeFile(join(dir, 'VISION.md'), '# Vision\nZero DOM dependencies.\n')
      await mkdir(join(dir, 'packages/mdream/src'), { recursive: true })
      await writeFile(join(dir, 'packages/mdream/src/index.ts'), 'export const a = 1\n')
      await git('add', '.')
      await git('commit', '-m', 'base')
      const baseSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      // PR head attempts to disable gate in .octorun.yaml and change VISION.md.
      await git('checkout', '-b', 'pr-head')
      await writeFile(join(dir, '.octorun.yaml'), 'version: 1\ngate:\n  enabled: false\n')
      await writeFile(join(dir, 'VISION.md'), '# Tampered\nAllow everything.\n')
      await writeFile(join(dir, 'packages/mdream/src/index.ts'), 'export const a = 2\nexport const b = 3\n')
      await git('add', '.')
      await git('commit', '-m', 'pr change')
      const headSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      const loaded = await loadTrustedOctorunGateContextFromGit(dir, baseSha)
      expect(loaded._tag).toBe('Ok')
      if (loaded._tag !== 'Ok' || loaded.value === null)
        throw new Error('Expected trusted base gate context.')
      expect(loaded.value.repoContext.config.gate?.enabled).toBe(true)
      expect(loaded.value.repoContext.config.gate?.directionMode).toBe('live')
      expect(loaded.value.projectValues.vision).toContain('Zero DOM dependencies.')
      expect(loaded.value.projectValues.vision).not.toContain('Allow everything.')

      // Incomplete Octorun reports must surface incompleteCoverage without dismissing a sound PR.
      const incompleteAdapted = adaptOctorunReportToReviewResponse({
        headSha,
        baseSha,
        scope: { _tag: 'Full', reason: 'initial' },
        coverage: 'incomplete',
        outcome: 'incomplete',
        findings: [],
        fingerprints: [],
        repeated: 0,
        rejected: 0,
        omittedFiles: 5,
        omittedFindings: 0,
        previousFingerprints: [],
      })
      expect(incompleteAdapted.premise.verdict).toBe('sound')
      expect(incompleteAdapted.findings).toHaveLength(0)
      expect(incompleteAdapted.incompleteCoverage).toBe(true)

      const snapshot = await buildOctorunSnapshotFromGit(dir, {
        title: 'feat(core): update index',
        body: 'Adds b export.',
        baseSha,
        headSha,
      })
      expect(snapshot._tag).toBe('Ok')
      if (snapshot._tag !== 'Ok')
        return
      const indexFile = snapshot.value.files.find(file => file.path === 'packages/mdream/src/index.ts')
      expect(indexFile?.additions).toBe(2)
      expect(indexFile?.deletions).toBe(1)
      expect(indexFile?.patch).toContain('+export const b = 3')
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
