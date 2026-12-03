import type { AgentProvider } from '../src/agent-provider.ts'
import { describe, expect, it } from 'vitest'
import { adaptServiceProviderToOctorun, loadPaybackRatesFromModelsDev, runOctorunServiceReview } from '../src/octorun-review-bridge.ts'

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
})
