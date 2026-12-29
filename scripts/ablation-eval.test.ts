import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildAblationPlan,
  compareAblation,
  discoverEvalCases,
  formatPlanReport,
  parseCliArgs,
  parseEvalResult,
  parseEvalResultText,
} from './ablation-eval.ts'

const script = fileURLToPath(new URL('./ablation-eval.ts', import.meta.url))
const realEvalsDir = fileURLToPath(new URL('../harlan-agent-kit/evals', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'ablation-eval-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

interface CaseFixtureInput {
  name: string
  score: number
  passRate: number
  costUsd?: number
  judgeCostUsd?: number
  skippedPaidGraders?: boolean
  error?: string | null
}

function makeEvalPayload(
  cases: readonly CaseFixtureInput[],
  overrides: {
    modelOverride?: string
    costUsd?: number
    partial?: boolean
    partialReason?: string
  } = {},
) {
  const totalCostUsd = overrides.costUsd ?? cases.reduce((sum, item) => sum + (item.costUsd ?? 0.1) + (item.judgeCostUsd ?? 0.001), 0)
  return {
    schemaVersion: 1,
    claudeVersion: '2.1.332',
    startedAt: '2026-12-10T00:00:00.000Z',
    durationSeconds: 30,
    costUsd: totalCostUsd,
    partial: overrides.partial ?? false,
    ...(overrides.partialReason
      ? { partialReason: overrides.partialReason }
      : {}),
    suite: {
      root: '/repo/harlan-agent-kit',
      ablation: 'none',
      modelOverride: overrides.modelOverride ?? 'claude-opus-5-5',
      judgeModel: 'haiku',
      threshold: 1,
      concurrency: 4,
    },
    cases: cases.map(item => ({
      name: item.name,
      dir: `evals/${item.name}`,
      source: 'prose',
      arms: {
        with: [
          {
            score: item.score,
            passed: item.passRate >= 1,
            turns: 2,
            costUsd: item.costUsd ?? 0.1,
            judgeCostUsd: item.judgeCostUsd ?? 0.001,
            durationSeconds: 10,
            error: item.error ?? null,
            skippedPaidGraders: item.skippedPaidGraders ?? false,
          },
        ],
      },
      aggregates: {
        score: item.score,
        passRate: item.passRate,
      },
    })),
  }
}

function mustParse(payload: unknown) {
  const result = parseEvalResult(payload)
  if (result._tag !== 'Ok')
    throw new Error(`Expected Ok, got Err(${result.error.code}): ${result.error.message}`)
  return result.value
}

describe('parseEvalResult', () => {
  it('parses a claude plugin eval v1 payload including case cost and flags', () => {
    const payload = makeEvalPayload([
      {
        name: 'pr-body-no-testing-section',
        score: 1,
        passRate: 1,
        costUsd: 0.16,
        judgeCostUsd: 0.002,
      },
      {
        name: 'plan-ceo-clear-scope',
        score: 0,
        passRate: 0,
        costUsd: 0.27,
        judgeCostUsd: 0,
        skippedPaidGraders: true,
        error: 'timeout',
      },
    ], {
      partial: true,
      partialReason: 'cost_ceiling',
      costUsd: 0.432,
    })

    const parsed = parseEvalResult(payload)
    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return

    expect(parsed.value.model).toBe('claude-opus-5-5')
    expect(parsed.value.partial).toBe(true)
    expect(parsed.value.partialReason).toBe('cost_ceiling')
    expect(parsed.value.totalCostUsd).toBeCloseTo(0.432, 6)
    expect(parsed.value.cases[0]!.costUsd).toBeCloseTo(0.162, 6)
    expect(parsed.value.cases[1]!.skippedPaidGraders).toBe(true)
    expect(parsed.value.cases[1]!.errors).toEqual(['timeout'])
  })

  it('derives score and passRate from arms.with when aggregates is absent', () => {
    const parsed = parseEvalResult({
      schemaVersion: 1,
      cases: [
        {
          name: 'unit-tests-tautological',
          arms: {
            with: [
              {
                score: 1,
                passed: true,
                costUsd: 0.1,
                judgeCostUsd: 0.001,
              },
              {
                score: 0.5,
                passed: false,
                costUsd: 0.12,
                judgeCostUsd: 0.001,
              },
            ],
          },
        },
      ],
    })

    expect(parsed._tag).toBe('Ok')
    if (parsed._tag !== 'Ok')
      return

    expect(parsed.value.cases[0]!.score).toBeCloseTo(0.75, 6)
    expect(parsed.value.cases[0]!.passRate).toBeCloseTo(0.5, 6)
    expect(parsed.value.cases[0]!.costUsd).toBeCloseTo(0.222, 6)
    expect(parsed.value.cases[0]!.runs).toBe(2)
  })

  it.each([
    ['invalid JSON text', 'invalid-json', '{not valid'],
    ['non-object JSON', 'invalid-eval-file', '[]'],
    [
      'unsupported schema version',
      'unsupported-schema',
      JSON.stringify({
        schemaVersion: 2,
        cases: [
          {
            name: 'a',
            aggregates: { score: 1, passRate: 1 },
          },
        ],
      }),
    ],
    [
      'empty cases array',
      'invalid-eval-file',
      JSON.stringify({ schemaVersion: 1, cases: [] }),
    ],
    [
      'duplicate case names',
      'invalid-eval-file',
      JSON.stringify({
        schemaVersion: 1,
        cases: [
          {
            name: 'dup',
            aggregates: { score: 1, passRate: 1 },
          },
          {
            name: 'dup',
            aggregates: { score: 0, passRate: 0 },
          },
        ],
      }),
    ],
    [
      'case missing score and arms',
      'invalid-eval-file',
      JSON.stringify({
        schemaVersion: 1,
        cases: [
          { name: 'broken' },
        ],
      }),
    ],
  ])('rejects %s with %s', (_label, expectedCode, text) => {
    const parsed = parseEvalResultText(text)
    expect(parsed._tag).toBe('Err')
    if (parsed._tag === 'Err')
      expect(parsed.error.code).toBe(expectedCode)
  })
})

describe('compareAblation', () => {
  it('returns REMOVE when candidate stays within minDelta and pass rate holds', () => {
    const baseline = mustParse(makeEvalPayload([
      {
        name: 'case-a',
        score: 1,
        passRate: 1,
        costUsd: 0.2,
        judgeCostUsd: 0.002,
      },
      {
        name: 'case-b',
        score: 0.9,
        passRate: 1,
        costUsd: 0.18,
        judgeCostUsd: 0.002,
      },
    ]))
    const candidate = mustParse(makeEvalPayload([
      {
        name: 'case-a',
        score: 1,
        passRate: 1,
        costUsd: 0.15,
        judgeCostUsd: 0.002,
      },
      {
        name: 'case-b',
        score: 0.87,
        passRate: 1,
        costUsd: 0.14,
        judgeCostUsd: 0.002,
      },
    ]))

    const result = compareAblation(baseline, candidate, { component: 'redundant-hook', minDelta: 0.05 })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return

    expect(result.value.verdict).toBe('REMOVE')
    expect(result.value.meanScoreDelta).toBeCloseTo(-0.015, 6)
    expect(result.value.passRateDelta).toBe(0)
    expect(result.value.sharedCostDeltaUsd).toBeCloseTo(-0.09, 6)
    expect(result.value.regressedCases).toEqual([])
  })

  it('returns KEEP when a case regresses at the exact minDelta boundary', () => {
    const baseline = mustParse(makeEvalPayload([
      { name: 'case-a', score: 0.35, passRate: 0 },
      { name: 'case-b', score: 1, passRate: 1 },
    ]))
    const candidate = mustParse(makeEvalPayload([
      { name: 'case-a', score: 0.3, passRate: 0 },
      { name: 'case-b', score: 1, passRate: 1 },
    ]))

    const result = compareAblation(baseline, candidate, { minDelta: 0.05 })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return

    expect(result.value.verdict).toBe('KEEP')
    expect(result.value.regressedCases).toEqual(['case-a'])
  })

  it('returns KEEP when pass rate drops even if score delta is below minDelta', () => {
    const baseline = mustParse(makeEvalPayload([
      { name: 'case-a', score: 1, passRate: 1 },
      { name: 'case-b', score: 1, passRate: 1 },
    ]))
    const candidate = mustParse(makeEvalPayload([
      { name: 'case-a', score: 0.97, passRate: 0 },
      { name: 'case-b', score: 1, passRate: 1 },
    ]))

    const result = compareAblation(baseline, candidate, { minDelta: 0.05 })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return

    expect(result.value.verdict).toBe('KEEP')
    expect(result.value.passRateDelta).toBeCloseTo(-0.5, 6)
  })

  it('returns MIXED when one case improves and another regresses by at least minDelta', () => {
    const baseline = mustParse(makeEvalPayload([
      { name: 'case-a', score: 0.5, passRate: 0 },
      { name: 'case-b', score: 1, passRate: 1 },
    ]))
    const candidate = mustParse(makeEvalPayload([
      { name: 'case-a', score: 1, passRate: 1 },
      { name: 'case-b', score: 0.5, passRate: 0 },
    ]))

    const result = compareAblation(baseline, candidate, { minDelta: 0.05 })
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return

    expect(result.value.verdict).toBe('MIXED')
    expect(result.value.improvedCases).toEqual(['case-a'])
    expect(result.value.regressedCases).toEqual(['case-b'])
  })

  it('compares only shared cases and flags partial runs, skipped graders, and model mismatch', () => {
    const baseline = mustParse(makeEvalPayload([
      {
        name: 'case-a',
        score: 0.5,
        passRate: 0,
        costUsd: 0.2,
        skippedPaidGraders: true,
      },
      {
        name: 'baseline-only',
        score: 1,
        passRate: 1,
        costUsd: 0.5,
      },
    ], {
      modelOverride: 'claude-opus-4-6',
      partial: true,
      partialReason: 'cost_ceiling',
      costUsd: 0.702,
    }))
    const candidate = mustParse(makeEvalPayload([
      {
        name: 'case-a',
        score: 1,
        passRate: 1,
        costUsd: 0.15,
      },
      {
        name: 'candidate-only',
        score: 1,
        passRate: 1,
        costUsd: 0.3,
      },
    ], {
      modelOverride: 'claude-opus-5-5',
      costUsd: 0.452,
    }))

    const result = compareAblation(baseline, candidate)
    expect(result._tag).toBe('Ok')
    if (result._tag !== 'Ok')
      return

    expect(result.value.verdict).toBe('REMOVE')
    expect(result.value.sharedCaseCount).toBe(1)
    expect(result.value.baselineOnlyCases).toEqual(['baseline-only'])
    expect(result.value.candidateOnlyCases).toEqual(['candidate-only'])
    expect(result.value.sharedCostDeltaUsd).toBeCloseTo(-0.05, 6)
    expect(result.value.totalCostDeltaUsd).toBeCloseTo(-0.25, 6)
    expect(result.value.warnings).toEqual([
      'Baseline run was partial (cost_ceiling).',
      'Baseline skipped paid graders on: case-a.',
      'Models differ: baseline used claude-opus-4-6, candidate used claude-opus-5-5.',
    ])
  })

  it.each(['baseline', 'candidate'])('withholds a verdict when a %s run failed', (failedRun) => {
    const passed = mustParse(makeEvalPayload([
      { name: 'case-a', score: 1, passRate: 1 },
    ]))
    const failed = mustParse(makeEvalPayload([
      {
        name: 'case-a',
        score: 1,
        passRate: 1,
        error: 'exit 1: the sandbox is not installed',
      },
    ]))
    const result = failedRun === 'baseline'
      ? compareAblation(failed, passed)
      : compareAblation(passed, failed)

    expect(result).toMatchObject({
      _tag: 'Ok',
      value: {
        verdict: 'INCONCLUSIVE',
        reason: expect.stringContaining('case-a'),
      },
    })
  })

  it('rejects disjoint case sets and out-of-range minDelta', () => {
    const a = mustParse(makeEvalPayload([
      { name: 'alpha', score: 1, passRate: 1 },
    ]))
    const b = mustParse(makeEvalPayload([
      { name: 'beta', score: 1, passRate: 1 },
    ]))

    const disjoint = compareAblation(a, b)
    expect(disjoint._tag).toBe('Err')
    if (disjoint._tag === 'Err')
      expect(disjoint.error.code).toBe('no-shared-cases')

    const badDelta = compareAblation(a, a, { minDelta: 1.5 })
    expect(badDelta._tag).toBe('Err')
    if (badDelta._tag === 'Err')
      expect(badDelta.error.code).toBe('invalid-min-delta')
  })
})

describe('discoverEvalCases and buildAblationPlan', () => {
  it('discovers case.yaml and prompt.md cases, skips results, and picks cheapest targeted cases', () => {
    const evalsDir = join(work, 'evals-fixture')
    mkdirSync(join(evalsDir, 'results', '2026-12-10'), { recursive: true })
    writeFileSync(join(evalsDir, 'results', '2026-12-10', 'aggregate-result.json'), '{}')

    mkdirSync(join(evalsDir, 'pr-fast', 'graders'), { recursive: true })
    writeFileSync(join(evalsDir, 'pr-fast', 'prompt.md'), '---\nmax_turns: 8\n---\nDraft a pull request description.\n')
    writeFileSync(join(evalsDir, 'pr-fast', 'graders', 'criteria.md'), '---\ntype: llm\n---\nApplies the pr skill.\n')

    mkdirSync(join(evalsDir, 'pr-scaffold', 'graders'), { recursive: true })
    writeFileSync(join(evalsDir, 'pr-scaffold', 'case.yaml'), [
      'schema_version: "1.0"',
      'name: pr-scaffold',
      'description: Scaffolded PR check for pr-lens.',
      'context:',
      '  scaffold_script: ./scaffold.sh',
      'execution:',
      '  max_turns: 20',
      '  prompt: Write the PR body.',
    ].join('\n'))
    writeFileSync(join(evalsDir, 'pr-scaffold', 'graders', 'criteria.md'), '---\ntype: llm\n---\nCheck pr-lens output.\n')

    mkdirSync(join(evalsDir, 'unit-tests-one', 'graders'), { recursive: true })
    writeFileSync(join(evalsDir, 'unit-tests-one', 'prompt.md'), '---\nmax_turns: 6\n---\nReview this test.\n')
    writeFileSync(join(evalsDir, 'unit-tests-one', 'graders', 'criteria.md'), '---\ntype: llm\n---\nUse unit-tests.\n')

    const discovered = discoverEvalCases(evalsDir)
    expect(discovered._tag).toBe('Ok')
    if (discovered._tag !== 'Ok')
      return

    expect(discovered.value.map(item => [item.name, item.source, item.hasScaffold])).toEqual([
      ['pr-fast', 'prompt.md', false],
      ['pr-scaffold', 'case.yaml', true],
      ['unit-tests-one', 'prompt.md', false],
    ])

    const prPlan = buildAblationPlan(discovered.value, {
      component: 'pr',
      model: 'claude-opus-5-5',
      runs: 1,
      maxCases: 2,
      evalDir: evalsDir,
    })
    expect(prPlan._tag).toBe('Ok')
    if (prPlan._tag !== 'Ok')
      return

    expect(prPlan.value.selectedCases.map(item => item.name)).toEqual(['pr-fast', 'pr-scaffold'])
    expect(prPlan.value.caseFilter).toBe('--case \'pr-*\'')
    expect(prPlan.value.needsScaffold).toBe(true)
    // A bare name resolves to the installed plugin, which hides Worktree edits.
    expect(prPlan.value.command).toContain('claude plugin eval ./harlan-agent-kit ')
    expect(prPlan.value.baselineCommand).toContain('claude plugin eval ./harlan-agent-kit ')
    expect(prPlan.value.command).toContain('--no-publish')
    expect(prPlan.value.command).toContain('--model claude-opus-5-5')
    expect(prPlan.value.command).toContain('--scaffold')
    expect(prPlan.value.command).toContain('--case \'pr-*\'')

    const unitPlan = buildAblationPlan(discovered.value, {
      component: 'unit-tests',
      evalDir: evalsDir,
    })
    expect(unitPlan._tag).toBe('Ok')
    if (unitPlan._tag !== 'Ok')
      return

    expect(unitPlan.value.caseFilter).toBe('--case \'unit-tests-one\'')
    expect(unitPlan.value.needsScaffold).toBe(false)
    expect(unitPlan.value.command).not.toContain('--scaffold')
  })

  it.each<[component: string, ...scenarios: string[]]>([
    ['ci-review', 'ci-review-baseline-failure'],
    [
      'seo-review',
      'seo-review-first-crawl-running',
      'seo-review-linked-no-activity',
      'seo-review-missing-scan',
    ],
    [
      'vitals-review',
      'vitals-review-field-state-not-sent',
      'vitals-review-incomparable-samples',
      'vitals-review-linked-few-visits',
    ],
    ['improve-ts-pkg-architecture', 'improve-ts-pkg-architecture-public-subpath'],
    [
      'nuxt-improve-codebase-architecture',
      'nuxt-improve-codebase-architecture-request-state',
      'nuxt-architecture-forgotten-check',
    ],
    ['pkg-conform', 'pkg-conform-published-entry'],
    ['sentry-checkin', 'sentry-checkin-ambiguous-project'],
    ['harlan-github-agent', 'harlan-github-agent-interrupted-watch'],
    ['hogwild', 'hogwild-account-choice'],
    ['overserve', 'overserve-missing-runbook'],
    ['content-refresh', 'content-refresh-unverified-claim'],
    ['daily-checkin', 'daily-checkin-stale-archive'],
  ])('selects the relevant scenarios for %s', (component, ...scenarios) => {
    const cases = discoverEvalCases(realEvalsDir)
    if (cases._tag === 'Err')
      throw new Error(cases.error.message)
    expect(buildAblationPlan(cases.value, { component })).toMatchObject({
      _tag: 'Ok',
      value: {
        selectedCases: scenarios.map(name => ({ name })),
      },
    })
  })

  it.each([
    ['nuxt-frontend-design', '--case \'frontend-design-*\'', []],
    ['nuxt-frontend-review', '--case \'frontend-review-*\'', []],
    ['adversarial-review', '--case \'review-changed-head\'', []],
    ['pr-lens', '--tag component:pr-lens', []],
    [
      'pr',
      '--case \'pr-*\'',
      ['pr-lens-multi-module', 'pr-lens-no-diagram-for-typo'],
    ],
  ])('picks the narrowest supported filter for %s', (component, caseFilter, extraCases) => {
    const cases = discoverEvalCases(realEvalsDir)
    if (cases._tag === 'Err')
      throw new Error(cases.error.message)
    const plan = buildAblationPlan(cases.value, { component, maxCases: 20 })
    if (plan._tag === 'Err')
      throw new Error(plan.error.message)
    expect(plan.value.caseFilter).toBe(caseFilter)
    expect(plan.value.command).toContain(` ${caseFilter} `)
    // The CLI treats braces as plain text, so a brace list matches no cases.
    expect(plan.value.command).not.toContain('{')
    expect(plan.value.extraCases.map(entry => entry.name).sort()).toEqual(extraCases)
  })

  it('grants the tools and scaffold that extra cases need', () => {
    const cases = discoverEvalCases(realEvalsDir)
    if (cases._tag === 'Err')
      throw new Error(cases.error.message)
    const plan = buildAblationPlan(cases.value, { component: 'pr', maxCases: 2 })
    if (plan._tag === 'Err')
      throw new Error(plan.error.message)
    expect(plan.value.extraCases.some(entry => entry.hasScaffold)).toBe(true)
    expect(plan.value.command).toContain('--scaffold')
    expect(formatPlanReport(plan.value)).toContain(`Filter also runs ${plan.value.extraCases.length} other case(s)`)
  })

  it('targets real repository eval cases for skills and caps at maxCases', () => {
    const discovered = discoverEvalCases(realEvalsDir)
    expect(discovered._tag).toBe('Ok')
    if (discovered._tag !== 'Ok')
      return

    const unitPlan = buildAblationPlan(discovered.value, { component: 'unit-tests' })
    expect(unitPlan._tag).toBe('Ok')
    if (unitPlan._tag === 'Ok') {
      expect(unitPlan.value.selectedCases.map(item => item.name)).toEqual([
        'unit-tests-tautological',
        'unit-tests-behaviour-changed',
      ])
      expect(unitPlan.value.caseFilter).toBe('--case \'unit-tests-*\'')
    }

    const prLensPlan = buildAblationPlan(discovered.value, { component: 'pr-lens' })
    expect(prLensPlan._tag).toBe('Ok')
    if (prLensPlan._tag === 'Ok') {
      expect(prLensPlan.value.selectedCases.map(item => item.name)).toEqual([
        'pr-lens-no-diagram-for-typo',
        'pr-lens-multi-module',
        'pr-artifacts-ui-change',
      ])
      expect(prLensPlan.value.allowedTools).toEqual(['Bash', 'Edit', 'Write'])
      expect(prLensPlan.value.command).toContain('--allow-tools Bash Edit Write')
      expect(prLensPlan.value.baselineCommand).toBe(
        prLensPlan.value.command.replace(prLensPlan.value.outputPath, prLensPlan.value.baselineOutputPath),
      )
      expect(prLensPlan.value.compareCommand).toContain('--baseline ')
      expect(prLensPlan.value.compareCommand).toContain('--candidate ')
    }

    const planCeoPlan = buildAblationPlan(discovered.value, { component: 'plan-ceo' })
    expect(planCeoPlan._tag).toBe('Ok')
    if (planCeoPlan._tag === 'Ok') {
      expect(planCeoPlan.value.allowedTools).toEqual([])
      expect(planCeoPlan.value.command).not.toContain('--allow-tools')
    }

    const prPlan = buildAblationPlan(discovered.value, { component: 'pr', maxCases: 4 })
    expect(prPlan._tag).toBe('Ok')
    if (prPlan._tag === 'Ok') {
      expect(prPlan.value.selectedCases).toHaveLength(4)
      expect(prPlan.value.selectedCases[0]!.hasScaffold).toBe(false)
    }

    const missing = buildAblationPlan(discovered.value, { component: 'nonexistent-skill-xyz' })
    expect(missing._tag).toBe('Err')
    if (missing._tag === 'Err')
      expect(missing.error.code).toBe('no-matching-cases')
  })

  it('reports missing eval directory', () => {
    const result = discoverEvalCases(join(work, 'does-not-exist'))
    expect(result._tag).toBe('Err')
    if (result._tag === 'Err')
      expect(result.error.code).toBe('invalid-eval-dir')
  })

  it('rejects unsafe case names that could break shell quoting or glob filters', () => {
    const unsafeDir = join(work, 'evals-unsafe')
    mkdirSync(join(unsafeDir, 'bad-case'), { recursive: true })
    writeFileSync(join(unsafeDir, 'bad-case', 'case.yaml'), [
      'schema_version: "1.0"',
      'name: "pr-\'$(id)\'"',
      'execution:',
      '  max_turns: 8',
      '  prompt: Test.',
    ].join('\n'))

    const discovered = discoverEvalCases(unsafeDir)
    expect(discovered._tag).toBe('Err')
    if (discovered._tag === 'Err')
      expect(discovered.error.code).toBe('invalid-case-name')

    const directPlan = buildAblationPlan([
      {
        name: 'pr-a,b',
        dir: '/tmp/pr-a,b',
        source: 'prompt.md',
        description: '',
        maxTurns: 8,
        hasScaffold: false,
        llmGraderCount: 1,
        allowedTools: [],
        tags: [],
      },
    ], { component: 'pr' })
    expect(directPlan._tag).toBe('Err')
    if (directPlan._tag === 'Err')
      expect(directPlan.error.code).toBe('invalid-case-name')
  })

  it('shell-quotes dynamic command arguments containing spaces or quotes', () => {
    const plan = buildAblationPlan([
      {
        name: 'unit-tests-one',
        dir: '/tmp/unit-tests-one',
        source: 'prompt.md',
        description: '',
        maxTurns: 8,
        hasScaffold: false,
        llmGraderCount: 1,
        allowedTools: ['Bash(git:*)', 'Read'],
        tags: [],
      },
    ], {
      component: 'unit-tests',
      model: 'claude\'opus 5.5',
      pluginTarget: 'my plugin/dir',
      outputPath: '/tmp/my dir/out\'1.json',
    })

    expect(plan._tag).toBe('Ok')
    if (plan._tag !== 'Ok')
      return

    expect(plan.value.command).toContain(`'my plugin/dir'`)
    expect(plan.value.command).toContain(`--model 'claude'\\''opus 5.5'`)
    expect(plan.value.command).toContain(`--allow-tools 'Bash(git:*)'`)
    expect(plan.value.command).toContain(`--json '/tmp/my dir/out'\\''1.json'`)
  })
})

describe('ablation-eval CLI', () => {
  function run(args: string[]): { status: number | null, stdout: string, stderr: string } {
    const result = spawnSync(process.execPath, [
      '--experimental-strip-types',
      '--no-warnings',
      script,
      ...args,
    ], {
      encoding: 'utf8',
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }

  it('prints comparison JSON and plain text from saved eval files', () => {
    const basePath = join(work, 'baseline.json')
    const candPath = join(work, 'candidate.json')
    writeFileSync(basePath, JSON.stringify(makeEvalPayload([
      {
        name: 'pr-no-fire-on-question',
        score: 1,
        passRate: 1,
        costUsd: 0.1,
      },
    ])))
    writeFileSync(candPath, JSON.stringify(makeEvalPayload([
      {
        name: 'pr-no-fire-on-question',
        score: 0.5,
        passRate: 0,
        costUsd: 0.08,
      },
    ])))

    const jsonRun = run([
      '--baseline',
      basePath,
      '--candidate',
      candPath,
      '--component',
      'pr-skill',
      '--json',
    ])
    expect(jsonRun.status).toBe(0)
    expect(jsonRun.stderr).toBe('')
    const parsed = JSON.parse(jsonRun.stdout) as { verdict: string, component: string, sharedCostDeltaUsd: number }
    expect(parsed.verdict).toBe('KEEP')
    expect(parsed.component).toBe('pr-skill')
    expect(parsed.sharedCostDeltaUsd).toBeCloseTo(-0.02, 6)

    const textRun = run([
      '--baseline',
      basePath,
      '--candidate',
      candPath,
      '--component',
      'pr-skill',
    ])
    expect(textRun.status).toBe(0)
    expect(textRun.stdout).toContain('Verdict: KEEP (pr-skill)')
    expect(textRun.stdout).toContain('pr-no-fire-on-question')
  })

  it('supports ablation-plan and --plan modes', () => {
    const planRun = run([
      'ablation-plan',
      '--component',
      'pr-lens',
      '--eval-dir',
      realEvalsDir,
      '--json',
    ])
    expect(planRun.status).toBe(0)
    const parsed = JSON.parse(planRun.stdout) as { selectedCases: Array<{ name: string }>, command: string }
    expect(parsed.selectedCases.map(item => item.name)).toContain('pr-lens-no-diagram-for-typo')
    expect(parsed.command).toContain('claude plugin eval ./harlan-agent-kit')
    expect(parsed.command).toContain('--no-publish')
  })

  it('exits 1 for missing files and 64 for bad CLI usage', () => {
    const missingRun = run([
      '--baseline',
      join(work, 'missing.json'),
      '--candidate',
      join(work, 'also-missing.json'),
    ])
    expect(missingRun.status).toBe(1)
    expect(missingRun.stderr).toContain('file not found')

    const usageRun = run(['--unknown'])
    expect(usageRun.status).toBe(64)
    expect(usageRun.stderr).toContain('Usage:')

    const conflictArgs = parseCliArgs(['--plan', '--baseline', 'a.json'])
    expect(conflictArgs._tag).toBe('Err')
  })
})
