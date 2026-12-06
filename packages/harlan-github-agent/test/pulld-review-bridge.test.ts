import type { AgentProvider } from '../src/agent-provider.ts'
import type { PulldFindingMetadata } from '../src/pulld-review-bridge.ts'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { DEFAULT_REPO_CONFIG } from 'pulld'
import { describe, expect, it } from 'vitest'
import { autoMergeDecision } from '../src/auto-merge.ts'
import { adaptPulldReportToReviewResponse, adaptServiceProviderToPulld, buildPulldSnapshotFromGit, composePulldSnapshotBody, loadPaybackRatesFromModelsDev, loadTrustedPulldGateContextFromGit, planPullRequestReview, resolveReviewPool, runPulldServiceReview } from '../src/pulld-review-bridge.ts'
import { BUILTIN_REVIEW_POLICIES } from '../src/risk-profile.ts'
import { pullRequestItem, repositoryMapping } from './fixtures.ts'

const execFileAsync = promisify(execFile)

describe('pulld review bridge', () => {
  it('adapts a Service AgentProvider to run Pulld adversarial review end to end', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        yield {
          _tag: 'Usage',
          usage: {
            _tag: 'Available',
            input: 100,
            cachedInput: 0,
            cacheWrite: 0,
            output: 40,
            reasoning: 0,
          },
          scope: 'Turn',
        }
        if (request.prompt.includes('Independently challenge')) {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              accepted: ['correctness-0'],
            }),
          }
        }
        else {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              premise: { verdict: 'sound', reason: 'Targeted parser fix.' },
              mergeRisk: { verdict: 'reviewable', reason: 'Changes public input guard.' },
              findings: [
                {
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
                },
              ],
            }),
          }
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adapted = adaptServiceProviderToPulld({ provider: serviceProvider, model: 'gpt-6.2-sol', workspace: '/tmp' })
    const result = await runPulldServiceReview({
      repository: 'harlan-zw/harlan-agent-kit',
      pullRequestNumber: 42,
      provider: adapted,
      snapshot: {
        headSha,
        baseSha,
        title: 'Simplify trim helper',
        body: '',
        files: [
          {
            path: 'src/parse.ts',
            status: 'modified',
            truncated: false,
            additions: 1,
            deletions: 1,
            patch: '@@ -1,2 +1,2 @@\n export function clean(value) {\n-return String(value ?? "").trim()\n+return value.trim()\n',
          },
        ],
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

  it('loads Payback token rates from models.dev catalog via Pulld', async () => {
    const rates = await loadPaybackRatesFromModelsDev({
      models: ['claude-opus-5-5', 'gpt-6.2-sol', 'unknown-model'],
      fetch: async () => new Response(JSON.stringify({
        anthropic: {
          models: {
            'claude-opus-5-5': {
              id: 'claude-opus-5-5',
              cost: {
                input: 5,
                output: 25,
                cache_read: 0.5,
                cache_write: 6.25,
              },
            },
          },
        },
        openai: {
          models: {
            'gpt-6.2-sol': {
              id: 'gpt-6.2-sol',
              cost: { input: 2, output: 10 },
            },
          },
        },
      }), { status: 200 }),
    })
    expect(rates._tag).toBe('Ok')
    if (rates._tag !== 'Ok')
      return
    expect(rates.value['claude-opus-5-5']).toEqual({
      input: 5,
      cachedInput: 0.5,
      cacheWrite: 6.25,
      output: 25,
    })
    expect(rates.value['gpt-6.2-sol']).toEqual({
      input: 2,
      cachedInput: 2,
      cacheWrite: 2,
      output: 10,
    })
    expect(rates.value['unknown-model']).toBeUndefined()
  })

  it('runs gatedReviewPreset via Pulld bridge and propagates Direction + Gate plan', async () => {
    const headSha = 'c'.repeat(40)
    const baseSha = 'd'.repeat(40)
    let turns = 0
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        turns++
        yield {
          _tag: 'Usage',
          usage: {
            _tag: 'Available',
            input: 40,
            cachedInput: 0,
            cacheWrite: 0,
            output: 20,
            reasoning: 0,
          },
          scope: 'Turn',
        }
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

    const adapted = adaptServiceProviderToPulld({ provider: serviceProvider, model: 'gpt-6.2-sol', workspace: '/tmp' })
    const result = await runPulldServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 99,
      provider: adapted,
      useGate: true,
      repoContext: {
        config: {
          version: 1,
          review: {
            ignorePaths: [],
            roles: ['correctness'],
            proofMode: 'off',
            mergeRisk: {
              maximumChangedFiles: 20,
              maximumChangedLines: 500,
              sensitivePaths: [],
              containedPaths: [],
              requireTestChange: false,
            },
            learningsPath: '.pulld/learnings.md',
            readAgentsMd: false,
          },
          repair: { enabled: false, maxRounds: 3, allowedBranches: [] },
          gate: {
            enabled: true,
            skipProseOnly: true,
            sanityMaxFiles: 3,
            sanityMaxLines: 40,
            directionMode: 'live',
            directionMinLines: 80,
            directionAlways: false,
          },
          checks: [
            {
              id: 'bundle-cpu',
              paths: ['packages/**'],
              mode: 'live',
              always: false,
              metrics: ['bundle-size', 'cpu-time'],
            },
          ],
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
        files: [
          {
            path: 'packages/mdream/src/parse.ts',
            status: 'added',
            truncated: false,
            additions: 40,
            deletions: 0,
            patch: '@@ -0,0 +1,1 @@\n+import { JSDOM } from "jsdom"\n',
          },
        ],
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

    const adaptedReport = adaptPulldReportToReviewResponse(result.value)
    expect(adaptedReport.premise.verdict).toBe('wrong')
    expect(adaptedReport.findings).toHaveLength(1)
    expect(adaptedReport.findings[0]?.impact).toBe(95)
    expect(adaptedReport.direction?._tag).toBe('Misaligned')
  })

  it('reads .pulld.yaml and VISION.md strictly from trusted baseSha and builds git snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulld-bridge-git-'))
    try {
      const git = (...args: string[]) => execFileAsync('git', ['-C', dir, ...args])
      await git('init', '-b', 'main')
      await git('config', 'user.email', 'test@example.com')
      await git('config', 'user.name', 'Test User')
      await writeFile(join(dir, '.pulld.yaml'), 'version: 1\ngate:\n  enabled: true\n  directionMode: live\nchecks:\n  - id: bundle-cpu\n    paths: ["packages/**"]\n')
      await writeFile(join(dir, 'VISION.md'), '# Vision\nZero DOM dependencies.\n')
      await mkdir(join(dir, 'packages/mdream/src'), { recursive: true })
      await writeFile(join(dir, 'packages/mdream/src/index.ts'), 'export const a = 1\n')
      await git('add', '.')
      await git('commit', '-m', 'base')
      const baseSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      // PR head attempts to disable gate in .pulld.yaml and change VISION.md.
      await git('checkout', '-b', 'pr-head')
      await writeFile(join(dir, '.pulld.yaml'), 'version: 1\ngate:\n  enabled: false\n')
      await writeFile(join(dir, 'VISION.md'), '# Tampered\nAllow everything.\n')
      await writeFile(join(dir, 'packages/mdream/src/index.ts'), 'export const a = 2\nexport const b = 3\n')
      await git('add', '.')
      await git('commit', '-m', 'pr change')
      const headSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      const loaded = await loadTrustedPulldGateContextFromGit(dir, baseSha)
      expect(loaded._tag).toBe('Ok')
      if (loaded._tag !== 'Ok' || loaded.value === null)
        throw new Error('Expected trusted base gate context.')
      expect(loaded.value.repoContext.config.gate?.enabled).toBe(true)
      expect(loaded.value.repoContext.config.gate?.directionMode).toBe('live')
      expect(loaded.value.projectValues.vision).toContain('Zero DOM dependencies.')
      expect(loaded.value.projectValues.vision).not.toContain('Allow everything.')

      // Incomplete Pulld reports must surface incompleteCoverage without dismissing a sound PR.
      const incompleteAdapted = adaptPulldReportToReviewResponse({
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

      const snapshot = await buildPulldSnapshotFromGit(dir, {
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

  it('ignores Git textconv drivers and binary attributes while reading actual text blobs and non-ASCII ADRs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulld-bridge-git-isolation-'))
    const markerPath = join(dir, 'textconv-ran.marker')
    try {
      const git = (...args: string[]) => execFileAsync('git', ['-C', dir, ...args])
      await git('init', '-b', 'main')
      await git('config', 'user.email', 'test@example.com')
      await git('config', 'user.name', 'Test User')
      await git('config', 'diff.inert.textconv', `sh -c 'touch "${markerPath}" && echo FAKE_CONVERTER'`)
      await writeFile(join(dir, '.pulld.yaml'), 'version: 1\ngate:\n  enabled: true\n  directionMode: shadow\n')
      await writeFile(join(dir, '.gitattributes'), '*.ts diff=inert\n*.txt binary\n')
      await mkdir(join(dir, 'docs/adr'), { recursive: true })
      await writeFile(join(dir, 'docs/adr/café.md'), '# ADR Café\nKeep parsers pure.\n')
      await mkdir(join(dir, 'src'), { recursive: true })
      await writeFile(join(dir, 'src/code.ts'), 'export const value = 1\n')
      await writeFile(join(dir, 'src/notes.txt'), 'line one\n')
      await writeFile(join(dir, 'src/data.bin'), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01]))
      await git('add', '.')
      await git('commit', '-m', 'base')
      const baseSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      await git('checkout', '-b', 'pr-head')
      await writeFile(join(dir, 'src/code.ts'), 'export const value = 2\nexport const extra = 3\n')
      await writeFile(join(dir, 'src/notes.txt'), 'line one\nline two\n')
      await writeFile(join(dir, 'src/data.bin'), Buffer.from([
        0x89,
        0x50,
        0x4E,
        0x47,
        0x00,
        0x02,
        0x03,
      ]))
      await git('add', '.')
      await git('commit', '-m', 'update files')
      const headSha = (await git('rev-parse', 'HEAD')).stdout.trim()

      const loaded = await loadTrustedPulldGateContextFromGit(dir, baseSha)
      expect(loaded._tag).toBe('Ok')
      if (loaded._tag !== 'Ok' || loaded.value === null)
        throw new Error('Expected trusted gate context with non-ASCII ADR.')
      expect(loaded.value.projectValues.adrTitles).toContain('café.md')

      const snapshot = await buildPulldSnapshotFromGit(dir, {
        title: 'fix(core): update files',
        body: '',
        baseSha,
        headSha,
      })
      expect(snapshot._tag).toBe('Ok')
      if (snapshot._tag !== 'Ok')
        return

      // Textconv driver must never have executed.
      await expect(access(markerPath)).rejects.toThrow()

      const tsFile = snapshot.value.files.find(file => file.path === 'src/code.ts')
      expect(tsFile?.patch).toContain('+export const extra = 3')
      expect(tsFile?.patch).not.toContain('FAKE_CONVERTER')
      expect(tsFile?.additions).toBe(2)
      expect(tsFile?.deletions).toBe(1)

      // Text file marked binary by .gitattributes must still produce hunks and line counts.
      const txtFile = snapshot.value.files.find(file => file.path === 'src/notes.txt')
      expect(txtFile?.patch).toContain('+line two')
      expect(txtFile?.additions).toBe(1)
      expect(txtFile?.deletions).toBe(0)
      expect(txtFile?.truncated).toBe(false)

      // True binary blob with NUL bytes must not be force-diffed as text.
      const binFile = snapshot.value.files.find(file => file.path === 'src/data.bin')
      expect(binFile?.patch).toBeNull()
      expect(binFile?.additions).toBe(0)
      expect(binFile?.deletions).toBe(0)
      expect(binFile?.truncated).toBe(false)
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('captures validated overall review confidence for full gated Reviews so eligible heads clear Auto merge', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    let capturedConfidence: number | undefined
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        yield {
          _tag: 'Usage',
          usage: {
            _tag: 'Available',
            input: 50,
            cachedInput: 0,
            cacheWrite: 0,
            output: 20,
            reasoning: 0,
          },
          scope: 'Turn',
        }
        if (request.prompt.includes('Score direction independently')) {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              score: 95,
              verdict: 'aligned',
              basis: null,
              reason: 'Small bug fix aligned with repo vision.',
              alternative: null,
              citedDoc: 'VISION.md',
            }),
          }
        }
        else {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              confidence: 94,
              premise: { verdict: 'sound', reason: 'Targeted parser fix.' },
              mergeRisk: { verdict: 'contained', reason: 'Contained bug fix with tests.' },
              findings: [],
            }),
          }
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adaptedProvider = adaptServiceProviderToPulld({
      provider: serviceProvider,
      model: 'gpt-5.4',
      workspace: '/tmp/pulld-auto-merge',
      onReviewConfidence(confidence) {
        capturedConfidence = capturedConfidence === undefined
          ? confidence
          : Math.min(capturedConfidence, confidence)
      },
    })

    const result = await runPulldServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 88,
      provider: adaptedProvider,
      useGate: true,
      repoContext: {
        config: {
          version: 1,
          review: {
            ignorePaths: [],
            roles: ['correctness'],
            proofMode: 'off',
            mergeRisk: {
              maximumChangedFiles: 20,
              maximumChangedLines: 500,
              sensitivePaths: [],
              containedPaths: [],
              requireTestChange: false,
            },
            learningsPath: '.pulld/learnings.md',
            readAgentsMd: false,
          },
          repair: { enabled: false, maxRounds: 3, allowedBranches: [] },
          gate: {
            enabled: true,
            skipProseOnly: true,
            sanityMaxFiles: 0,
            sanityMaxLines: 0,
            directionMode: 'live',
            directionMinLines: 0,
            directionAlways: true,
          },
        },
        learnings: null,
        agentsInstructions: null,
      },
      projectValues: {
        valuesSource: 'vision',
        vision: '# Vision\nFast parser.',
        agents: null,
        glossaryBanned: null,
        adrTitles: [],
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'fix(parser): handle empty tag',
        body: '',
        files: [
          {
            path: 'src/parse.ts',
            status: 'modified',
            truncated: false,
            additions: 3,
            deletions: 1,
            patch: '@@ -1,2 +1,4 @@\n+if (!tag) return\n',
          },
        ],
      },
    })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return
    expect(capturedConfidence).toBe(94)

    const adapted = adaptPulldReportToReviewResponse(result.value, { confidence: capturedConfidence })
    expect(adapted.confidence).toBe(94)
    expect(adapted.plan?.mergeProofEligible).toBe(true)

    const pullRequest = pullRequestItem({
      repository: 'harlan-zw/mdream',
      number: 88,
      title: 'fix(parser): handle empty tag',
      baseSha,
      baseRef: 'main',
      headSha,
      mergeState: 'clean',
      autoMerge: true,
    })
    const repository = repositoryMapping({ github: 'harlan-zw/mdream' })
    const publication = {
      id: 'publication-1',
      reviewRunId: 'run-1',
      body: '### 🤖 READY',
      bodySha256: 'a'.repeat(64),
      at: '2026-12-04T00:01:00Z',
      result: { _tag: 'Published' as const, githubCommentId: 42, url: 'https://github.com/harlan-zw/mdream/pull/88#issuecomment-42' },
    }
    const baseAttempt = {
      id: 'run-1',
      gatePublication: { _tag: 'Published' as const, publicationId: 'publication-1' },
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 88,
      revisionId: 'rev-1',
      headSha,
      baseRef: 'main',
      provider: 'codex' as const,
      sessionId: 'pulld:88',
      model: 'gpt-5.4',
      reasoningEffort: null,
      agentVersion: '0.0.0',
      skillDigest: 'digest',
      startedAt: '2026-12-04T00:00:00Z',
      completedAt: '2026-12-04T00:01:00Z',
      usage: {
        _tag: 'Available' as const,
        input: 50,
        cachedInput: 0,
        cacheWrite: 0,
        output: 20,
        reasoning: 0,
      },
      gates: {
        merge: { _tag: 'Passed' as const, evidence: [] },
        review: { _tag: 'Passed' as const, evidence: [] },
        ci: { _tag: 'Passed' as const, evidence: [] },
      },
      outcome: {
        _tag: 'Ready' as const,
        ...(adapted.confidence === undefined
          ? {}
          : { confidence: adapted.confidence }),
      },
      findings: [],
      feedback: null,
      publications: [publication],
      checked: adapted.checked,
      notChecked: adapted.notChecked,
      direction: adapted.direction,
      directionMode: adapted.directionMode,
      plan: adapted.plan,
    }
    const decision = autoMergeDecision({
      attempts: [baseAttempt],
      changedFiles: {
        _tag: 'Read',
        baseSha,
        headSha,
        paths: ['src/parse.ts'],
      },
      mergedWithFailingChecks: null,
      policy: { _tag: 'Enabled', minimumConfidence: 90, method: 'squash' },
      pullRequest,
      repository,
    })
    expect(decision._tag).toBe('Merge')

    const lowConfidenceDecision = autoMergeDecision({
      attempts: [
        {
          ...baseAttempt,
          outcome: { _tag: 'Ready', confidence: 85 },
        },
      ],
      changedFiles: {
        _tag: 'Read',
        baseSha,
        headSha,
        paths: ['src/parse.ts'],
      },
      mergedWithFailingChecks: null,
      policy: { _tag: 'Enabled', minimumConfidence: 90, method: 'squash' },
      pullRequest,
      repository,
    })
    expect(lowConfidenceDecision).toMatchObject({ _tag: 'Hold', cause: 'BelowConfidence' })
  })

  it('fails closed when git cannot be spawned during Pulld policy discovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulld-bridge-no-git-'))
    const originalPath = process.env.PATH
    try {
      process.env.PATH = join(dir, 'empty-bin')
      const loaded = await loadTrustedPulldGateContextFromGit(dir, 'a'.repeat(40))
      expect(loaded._tag).toBe('Err')
    }
    finally {
      process.env.PATH = originalPath
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('synthesizes a blocking Dismissal finding when a wrong-premise Pulld report only emits findings <= 80', () => {
    const adapted = adaptPulldReportToReviewResponse({
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      scope: { _tag: 'Full', reason: 'initial' },
      coverage: 'complete',
      outcome: 'actionable',
      premise: { verdict: 'wrong', reason: 'Reimplements an existing helper.' },
      findings: [
        {
          id: 'finding-1',
          path: 'src/helper.ts',
          side: 'RIGHT',
          line: 4,
          title: 'Minor naming issue',
          body: 'Prefer existing naming.',
          evidence: 'export function foo() {}',
          evidenceKind: 'static',
          severity: 'medium',
          confidence: 85,
          impact: 75,
          fingerprint: 'f'.repeat(64),
        },
      ],
      fingerprints: [
        'f'.repeat(64),
      ],
      repeated: 0,
      rejected: 0,
      omittedFiles: 0,
      omittedFindings: 0,
      previousFingerprints: [],
    }, { confidence: 98 })

    expect(adapted.premise.verdict).toBe('wrong')
    expect(adapted.findings.some(finding => finding.impact > 80 && finding.identity === 'wrong-premise')).toBe(true)
  })

  it('does not fail on Pulld per-turn ceiling when agentic CLI turns report multi-step usage', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    const recordedUsage: Array<{ input: number, output: number }> = []
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        // Mimic real Codex CLI usage: 15,621 built-in system+tool input tokens on a small prompt
        // and multi-step tool-calling output exceeding Pulld's single-completion 3072-token cap.
        yield {
          _tag: 'Usage',
          usage: {
            _tag: 'Available',
            input: 250_000,
            cachedInput: 230_000,
            cacheWrite: 0,
            output: 5_200,
            reasoning: 2_100,
          },
          scope: 'Turn',
        }
        if (request.prompt.includes('Score direction independently')) {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              score: 92,
              verdict: 'aligned',
              basis: null,
              reason: 'Matches workflow scope.',
              alternative: null,
              citedDoc: 'VISION.md',
            }),
          }
        }
        else {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              confidence: 91,
              premise: { verdict: 'sound', reason: 'Clean workflow change.' },
              mergeRisk: { verdict: 'contained', reason: 'Contained.' },
              findings: [],
            }),
          }
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adaptedProvider = adaptServiceProviderToPulld({
      provider: serviceProvider,
      model: 'gpt-6.2-sol',
      workspace: '/tmp/pulld-usage-ceiling',
      onUsage(sample) {
        recordedUsage.push({ input: sample.input, output: sample.output })
      },
    })

    const result = await runPulldServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 525,
      provider: adaptedProvider,
      useGate: true,
      repoContext: {
        config: {
          version: 1,
          review: {
            ignorePaths: [],
            roles: ['correctness', 'security'],
            proofMode: 'off',
            mergeRisk: {
              maximumChangedFiles: 20,
              maximumChangedLines: 500,
              sensitivePaths: [],
              containedPaths: [],
              requireTestChange: false,
            },
            learningsPath: '.pulld/learnings.md',
            readAgentsMd: false,
          },
          repair: { enabled: false, maxRounds: 3, allowedBranches: [] },
          gate: {
            enabled: true,
            skipProseOnly: true,
            sanityMaxFiles: 0,
            sanityMaxLines: 0,
            directionMode: 'shadow',
            directionMinLines: 0,
            directionAlways: true,
          },
        },
        learnings: null,
        agentsInstructions: null,
      },
      projectValues: {
        valuesSource: 'vision',
        vision: '# Vision\nFast parser.',
        agents: null,
        glossaryBanned: null,
        adrTitles: [],
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'chore(ci): upgrade workflow',
        body: '',
        files: [
          {
            path: '.github/workflows/pulld-review.yml',
            status: 'modified',
            truncated: false,
            additions: 4,
            deletions: 2,
            patch: '@@ -1,2 +1,4 @@\n+ref: head\n',
          },
        ],
      },
    })

    expect(result._tag).toBe('Ok')
    expect(recordedUsage.length).toBeGreaterThanOrEqual(2)
    expect(recordedUsage[0]).toEqual({ input: 250_000, output: 5_200 })
  })

  it('serializes parallel Pulld role turns so exclusive Service provider locks never collide', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    let activeTurns = 0
    let maxConcurrentTurns = 0
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        activeTurns++
        maxConcurrentTurns = Math.max(maxConcurrentTurns, activeTurns)
        try {
          if (activeTurns > 1) {
            yield { _tag: 'Failed', reason: 'Desktop session lock already held by another turn.' }
            return
          }
          await new Promise(resolve => setTimeout(resolve, 15))
          yield {
            _tag: 'Usage',
            usage: {
              _tag: 'Available',
              input: 15_000,
              cachedInput: 0,
              cacheWrite: 0,
              output: 200,
              reasoning: 50,
            },
            scope: 'Turn',
          }
          if (request.prompt.includes('Score direction independently')) {
            yield {
              _tag: 'Message',
              text: JSON.stringify({
                score: 94,
                verdict: 'aligned',
                basis: null,
                reason: 'Aligned config change.',
                alternative: null,
                citedDoc: 'VISION.md',
              }),
            }
          }
          else {
            yield {
              _tag: 'Message',
              text: JSON.stringify({
                confidence: 95,
                premise: { verdict: 'sound', reason: 'Clean config update.' },
                mergeRisk: { verdict: 'contained', reason: 'Contained.' },
                findings: [],
              }),
            }
          }
          yield { _tag: 'TurnCompleted' }
        }
        finally {
          activeTurns--
        }
      },
    }

    const adaptedProvider = adaptServiceProviderToPulld({
      provider: serviceProvider,
      model: 'gpt-6.2-sol',
      workspace: '/tmp/pulld-serialized',
    })

    const result = await runPulldServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 526,
      provider: adaptedProvider,
      useGate: true,
      repoContext: {
        config: {
          version: 1,
          review: {
            ignorePaths: [],
            roles: ['correctness', 'security'],
            proofMode: 'off',
            mergeRisk: {
              maximumChangedFiles: 20,
              maximumChangedLines: 500,
              sensitivePaths: [],
              containedPaths: [],
              requireTestChange: false,
            },
            learningsPath: '.pulld/learnings.md',
            readAgentsMd: false,
          },
          repair: { enabled: false, maxRounds: 3, allowedBranches: [] },
          gate: {
            enabled: true,
            skipProseOnly: true,
            sanityMaxFiles: 0,
            sanityMaxLines: 0,
            directionMode: 'shadow',
            directionMinLines: 0,
            directionAlways: true,
          },
        },
        learnings: null,
        agentsInstructions: null,
      },
      projectValues: {
        valuesSource: 'vision',
        vision: '# Vision\nFast parser.',
        agents: null,
        glossaryBanned: null,
        adrTitles: [],
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'chore: promote directionMode to live',
        body: '',
        files: [
          {
            path: '.pulld.yaml',
            status: 'modified',
            truncated: false,
            additions: 1,
            deletions: 1,
            patch: '@@ -1,1 +1,1 @@\n-  directionMode: shadow\n+  directionMode: live\n',
          },
        ],
      },
    })

    expect(result._tag).toBe('Ok')
    expect(maxConcurrentTurns).toBe(1)
  })

  it('preserves prior finding identities and regressionTest cases for Repair handoff', async () => {
    const headSha = 'a'.repeat(40)
    const baseSha = 'b'.repeat(40)
    const metadata: PulldFindingMetadata[] = []
    let sawPriorIdentity = false
    const serviceProvider: AgentProvider = {
      name: 'codex',
      async* runTurn(request) {
        yield {
          _tag: 'Usage',
          usage: {
            _tag: 'Available',
            input: 500,
            cachedInput: 0,
            cacheWrite: 0,
            output: 100,
            reasoning: 0,
          },
          scope: 'Turn',
        }
        if (request.prompt.includes('Independently challenge')) {
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              accepted: ['correctness-0'],
            }),
          }
        }
        else {
          if (request.prompt.includes('missing-null-guard'))
            sawPriorIdentity = true
          yield {
            _tag: 'Message',
            text: JSON.stringify({
              confidence: 93,
              premise: { verdict: 'sound', reason: 'Targeted parser fix.' },
              mergeRisk: { verdict: 'reviewable', reason: 'Changes parser input guard.' },
              findings: [
                {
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
                  identity: 'missing-null-guard',
                  regressionTest: 'Call parse(undefined) and assert it returns an empty string instead of throwing TypeError.',
                },
              ],
            }),
          }
        }
        yield { _tag: 'TurnCompleted' }
      },
    }

    const adaptedProvider = adaptServiceProviderToPulld({
      provider: serviceProvider,
      model: 'gpt-6.2-sol',
      workspace: '/tmp/pulld-identity',
      priorFindings: [
        {
          identity: 'missing-null-guard',
          summary: 'Missing null guard',
          path: 'src/parse.ts',
          line: 2,
        },
      ],
      onFindingMetadata(meta) {
        metadata.push(meta)
      },
    })

    const result = await runPulldServiceReview({
      repository: 'harlan-zw/mdream',
      pullRequestNumber: 90,
      provider: adaptedProvider,
      snapshot: {
        headSha,
        baseSha,
        title: 'fix(parse): trim input',
        body: '',
        files: [
          {
            path: 'src/parse.ts',
            status: 'modified',
            truncated: false,
            additions: 2,
            deletions: 1,
            patch: '@@ -1,2 +1,3 @@\n export function parse(value?: string) {\n+  return value.trim()\n }\n',
          },
        ],
      },
    })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return
    expect(sawPriorIdentity).toBe(true)

    const adapted = adaptPulldReportToReviewResponse(result.value, { confidence: 93, findingMetadata: metadata })
    expect(adapted.findings).toHaveLength(1)
    expect(adapted.findings[0]?.identity).toBe('missing-null-guard')
    expect(adapted.findings[0]?.regressionTest).toBe('Call parse(undefined) and assert it returns an empty string instead of throwing TypeError.')
  })

  it('budgets PR body, conversation context, and media evidence separately so long descriptions never strip replies', () => {
    const hugeBody = 'A'.repeat(80_000)
    const composed = composePulldSnapshotBody({
      body: hugeBody,
      conversationContext: JSON.stringify({
        comments: [
          { author: 'harlan-zw', body: 'Keep streaming parity.' },
        ],
      }),
      mediaLines: 'Image unavailable: screenshot-1.png (oversize)',
    })
    expect(composed.length).toBeLessThanOrEqual(60_000)
    expect(composed).toContain('[... pull request body truncated ...]')
    expect(composed).toContain('Image unavailable: screenshot-1.png (oversize)')
    expect(composed).toContain('Keep streaming parity.')
  })

  it('forwards drainTimeoutMs to Pulld runner and keeps coverage complete when ignored generated artifacts are truncated', async () => {
    const headSha = 'c'.repeat(40)
    const baseSha = 'd'.repeat(40)

    const slowResult = runPulldServiceReview({
      repository: 'harlan-zw/gscdump.com',
      pullRequestNumber: 91,
      drainTimeoutMs: 30,
      provider: {
        id: 'slow-mock',
        async generate(request) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 250)
            request.signal.addEventListener('abort', () => {
              clearTimeout(timer)
              resolve()
            }, { once: true })
          })
          return {
            _tag: 'Ok',
            value: {
              text: JSON.stringify({ findings: [] }),
              usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
            },
          }
        },
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'feat: slow review',
        body: '',
        files: [
          {
            path: 'src/app.ts',
            status: 'modified',
            truncated: false,
            additions: 2,
            deletions: 1,
            patch: '@@ -1,2 +1,3 @@\n export const ok = true\n+export const next = 1\n',
          },
        ],
      },
    })
    await expect(slowResult).rejects.toThrow(/Workflow drain exceeded 30ms/)

    const cleanResult = await runPulldServiceReview({
      repository: 'harlan-zw/pulld',
      pullRequestNumber: 92,
      useGate: true,
      repoContext: {
        config: {
          ...DEFAULT_REPO_CONFIG,
          review: {
            ...DEFAULT_REPO_CONFIG.review,
            roles: ['correctness'],
            ignorePaths: ['dist/**'],
          },
          gate: {
            ...DEFAULT_REPO_CONFIG.gate!,
            enabled: true,
            directionMode: 'off',
          },
          checks: [],
        },
        agentsInstructions: null,
        learnings: null,
      },
      provider: {
        id: 'clean-mock',
        async generate() {
          return {
            _tag: 'Ok',
            value: {
              text: JSON.stringify({ findings: [] }),
              usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
            },
          }
        },
      },
      snapshot: {
        headSha,
        baseSha,
        title: 'fix: ignore dist bundle',
        body: '',
        files: [
          {
            path: 'dist/action.mjs',
            status: 'modified',
            truncated: true,
            additions: 10_000,
            deletions: 9_000,
            patch: null,
          },
          {
            path: 'src/review.ts',
            status: 'modified',
            truncated: false,
            additions: 3,
            deletions: 1,
            patch: '@@ -1,2 +1,4 @@\n export const ok = true\n+export const kept = 1\n',
          },
        ],
      },
    })
    expect(cleanResult._tag).toBe('Ok')
    if (cleanResult._tag === 'Ok') {
      expect(cleanResult.value.coverage).toBe('complete')
      expect(cleanResult.value.omittedFiles).toBe(0)
      expect(cleanResult.value.outcome).toBe('clean')
    }
  })

  it('exposes 3-agent specialist pool on strict and 1-agent pool on other presets in planPullRequestReview', () => {
    const baseInput = {
      headSha: 'a'.repeat(40),
      title: 'fix(core): guard empty input',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified',
          additions: 12,
          deletions: 2,
        },
      ],
      gate: {
        ...DEFAULT_REPO_CONFIG.gate!,
        enabled: true,
        directionMode: 'off' as const,
        sanityMaxFiles: 0,
        sanityMaxLines: 0,
      },
      checks: [],
      mergeRiskPolicy: BUILTIN_REVIEW_POLICIES.balanced.mergeRisk,
    }

    // Backwards-compatible caller without reviewPolicy gets balanced 1-agent pool.
    const defaultPlan = planPullRequestReview(baseInput)
    expect(defaultPlan.multiAgentPool).toBe(false)
    expect(defaultPlan.reviewers).toEqual(['correctness'])

    const strictPlan = planPullRequestReview({ ...baseInput, reviewPolicy: BUILTIN_REVIEW_POLICIES.strict })
    expect(strictPlan.multiAgentPool).toBe(true)
    expect(strictPlan.reviewers).toEqual(['correctness', 'security', 'regression'])

    for (const preset of ['balanced', 'frugal', 'rapid'] as const) {
      const policy = BUILTIN_REVIEW_POLICIES[preset]
      const plan = planPullRequestReview({ ...baseInput, reviewPolicy: policy })
      expect(plan.multiAgentPool).toBe(false)
      expect(plan.reviewers).toEqual(['correctness'])
      expect(resolveReviewPool(policy)).toEqual({
        reviewers: ['correctness'],
        multiAgentPool: false,
      })
    }
    expect(resolveReviewPool(BUILTIN_REVIEW_POLICIES.strict)).toEqual({
      reviewers: ['correctness', 'security', 'regression'],
      multiAgentPool: true,
    })
  })

  it('runs 3 specialist reviewers on strict and 1 reviewer on balanced in runPulldServiceReview and records them on plan', async () => {
    const headSha = 'e'.repeat(40)
    const baseSha = 'f'.repeat(40)
    const runWithPolicy = async (reviewPolicy: typeof BUILTIN_REVIEW_POLICIES.strict) => {
      let reviewTurns = 0
      const result = await runPulldServiceReview({
        repository: 'harlan-zw/pulld',
        pullRequestNumber: 120,
        useGate: true,
        reviewPolicy,
        repoContext: {
          config: {
            ...DEFAULT_REPO_CONFIG,
            gate: {
              ...DEFAULT_REPO_CONFIG.gate!,
              enabled: true,
              directionMode: 'off',
              sanityMaxFiles: 0,
              sanityMaxLines: 0,
            },
            checks: [],
          },
          agentsInstructions: null,
          learnings: null,
        },
        provider: {
          id: 'pool-mock',
          async generate() {
            reviewTurns++
            return {
              _tag: 'Ok',
              value: {
                text: JSON.stringify({ findings: [] }),
                usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
              },
            }
          },
        },
        snapshot: {
          headSha,
          baseSha,
          title: 'fix(core): tighten guard',
          body: '',
          files: [
            {
              path: 'src/guard.ts',
              status: 'modified',
              truncated: false,
              additions: 5,
              deletions: 1,
              patch: '@@ -1,2 +1,6 @@\n+if (!value) return\n',
            },
          ],
        },
      })
      return { result, reviewTurns }
    }

    const strictRun = await runWithPolicy(BUILTIN_REVIEW_POLICIES.strict)
    expect(strictRun.result._tag).toBe('Ok')
    expect(strictRun.reviewTurns).toBe(3)
    if (strictRun.result._tag === 'Ok') {
      expect(strictRun.result.value.plan?.multiAgentPool).toBe(true)
      expect(strictRun.result.value.plan?.reviewers).toEqual(['correctness', 'security', 'regression'])
      const adapted = adaptPulldReportToReviewResponse(strictRun.result.value)
      expect(adapted.plan?.multiAgentPool).toBe(true)
      expect(adapted.plan?.reviewers).toEqual(['correctness', 'security', 'regression'])
    }

    const balancedRun = await runWithPolicy(BUILTIN_REVIEW_POLICIES.balanced)
    expect(balancedRun.result._tag).toBe('Ok')
    expect(balancedRun.reviewTurns).toBe(1)
    if (balancedRun.result._tag === 'Ok') {
      expect(balancedRun.result.value.plan?.multiAgentPool).toBe(false)
      expect(balancedRun.result.value.plan?.reviewers).toEqual(['correctness'])
      const adapted = adaptPulldReportToReviewResponse(balancedRun.result.value)
      expect(adapted.plan?.multiAgentPool).toBe(false)
      expect(adapted.plan?.reviewers).toEqual(['correctness'])
    }
  })
})
