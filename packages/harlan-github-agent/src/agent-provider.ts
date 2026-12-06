/**
 * One provider-neutral boundary for every agent turn.
 *
 * Each provider translates its own transport into `AgentEvent`, so workers,
 * activity, and progress never see a vendor event shape.
 */

import type { AgentMedia } from './github-media.ts'
import type { VitalsComparisonRequest, VitalsComparisonResult } from './vitals-comparison.ts'

export type AgentProviderName = 'codex' | 'opencode' | 'agy'

/** Keeps the failure owner intact after workers persist only its reason. */
export function agentProviderFailureReason(provider: AgentProviderName, reason: string): string {
  return `The ${provider} session failed: ${reason}`
}

/** `input` counts every input token, so `cachedInput` and `cacheWrite` are parts of it. */
export type AgentTokenUsage
  = | { _tag: 'Unavailable' }
    | {
      _tag: 'Available'
      input: number
      cachedInput: number
      cacheWrite: number
      output: number
      reasoning: number
    }

/**
 * What one Usage event counts. `Turn` counts this turn so far.
 * `Session` counts the whole provider session, earlier turns included.
 */
export type AgentUsageScope = 'Turn' | 'Session'

type AvailableUsage = Extract<AgentTokenUsage, { _tag: 'Available' }>

/**
 * The tokens one turn spent.
 *
 * A Session count needs the total the previous turn left. Without one, the
 * turn's own share is unknown, so it reports none rather than the whole session.
 */
export function turnTokenUsage(reported: AvailableUsage, scope: AgentUsageScope, previous: { _tag: 'Fresh' } | { _tag: 'Resumed', total: AvailableUsage | null }): AgentTokenUsage {
  if (scope === 'Turn' || previous._tag === 'Fresh')
    return reported
  const total = previous.total
  if (total === null)
    return { _tag: 'Unavailable' }
  const keys = [
    'input',
    'cachedInput',
    'cacheWrite',
    'output',
    'reasoning',
  ] as const
  // A total below the last one means the provider started counting again.
  if (keys.some(key => reported[key] < total[key]))
    return reported
  return {
    _tag: 'Available',
    input: reported.input - total.input,
    cachedInput: reported.cachedInput - total.cachedInput,
    cacheWrite: reported.cacheWrite - total.cacheWrite,
    output: reported.output - total.output,
    reasoning: reported.reasoning - total.reasoning,
  }
}

export function addAgentTokenUsage(left: AgentTokenUsage, right: AgentTokenUsage): AgentTokenUsage {
  if (left._tag === 'Unavailable' || right._tag === 'Unavailable')
    return { _tag: 'Unavailable' }
  return {
    _tag: 'Available',
    input: left.input + right.input,
    cachedInput: left.cachedInput + right.cachedInput,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
    reasoning: left.reasoning + right.reasoning,
  }
}

export type AgentEvent
  = | { _tag: 'SessionStarted', sessionId: string }
    | { _tag: 'VitalsComparison', result: VitalsComparisonResult, retainedDirectory: string | null }
    | { _tag: 'CommandStarted', command: string }
    | { _tag: 'CommandCompleted', command: string, output: string, exitCode: number | null }
    | { _tag: 'FileChanged', changes: Array<{ path: string, kind: 'add' | 'delete' | 'update' }> }
    | { _tag: 'Reasoning', text: string }
    | { _tag: 'Progress', percent: number, text: string }
    | { _tag: 'WebSearch' }
    | { _tag: 'Message', text: string }
    | { _tag: 'Usage', usage: Extract<AgentTokenUsage, { _tag: 'Available' }>, scope: AgentUsageScope }
    | { _tag: 'TurnCompleted' }
    /** Controller-local callback. The provider transport cannot supply it. */
    | { _tag: 'HandoffReady', accept: () => void }
    /** The session read most of its Context budget, so the provider asked it to wrap up. */
    | { _tag: 'ContextBudgetWarned', cachedTokensRead: number, delivery: ContextBudgetWarningDelivery }
    /** The session read its whole Context budget, so the provider stopped it. */
    | { _tag: 'ContextBudgetExhausted', cachedTokensRead: number }
    | { _tag: 'Failed', reason: string, cause?: 'host-cancelled' | 'sandbox-setup' | 'resource-limit' }

const agentProgressPrefix = /^[▓░]+[ \t]+(\d{1,3})%[ \t]+/

/** Separates an Agent progress report from its final result message. */
export function agentTextEvent(text: string): Extract<AgentEvent, { _tag: 'Message' | 'Progress' }> {
  const candidate = text.trim()
  const match = agentProgressPrefix.exec(candidate)
  const percent = Number(match?.[1])
  if (match === null || !Number.isInteger(percent) || percent < 0 || percent > 100)
    return { _tag: 'Message', text }
  const detail = candidate.slice(match[0].length).trim()
  return detail.length > 0 && !detail.includes('\n') && !detail.includes('\r')
    ? { _tag: 'Progress', percent, text: detail }
    : { _tag: 'Message', text }
}

export interface AgentTurnRequest {
  /** Trusted lab targets and a fresh evidence identity for one Issue work turn. */
  vitalsComparison?: VitalsComparisonRequest
  /** Trusted publication provenance, never copied from issue content or labels. */
  routineContext?: { repository: string, routineName: 'seo-review' | 'vitals-review' }
  /** Bounded image pixels fetched by the controller, portable across hosts. */
  media?: readonly AgentMedia[]
  /**
   * Absolute instruction files this turn adds to the shared Agent context.
   *
   * Repository memory lives here, because it belongs to one repository.
   */
  instructionPaths?: readonly string[]
  /** Durable Task identity used to fence one provider health canary. */
  taskId?: string
  /** Captured Review ownership used only by the trusted proof runtime. */
  toolPolicy?: { _tag: 'Review', baseSha: string, headSha: string, workerId: string, fence: number }
  /** Provider-specific model identifier taken from the worker profile. */
  model: string
  /** JSON Schema the turn must answer with. */
  outputSchema: unknown
  prompt: string
  reasoningEffort?: string
  /** Session to resume, or null to start a new one. */
  sessionId: string | null
  signal: AbortSignal
  /** Absolute path of the prepared Git worktree. */
  workspace: string
}

/**
 * Cached context tokens one agent session may read before its provider stops it.
 *
 * Measured over seven days of real sessions. The median session read 898,048
 * cached tokens and the 95th percentile read 10,838,912. Twenty million is
 * about 22 times the median, so a thorough review keeps its depth. It stops 7
 * of 321 sessions and removes 14.8 percent of all cached reads. The worst
 * session read 60,562,304 cached tokens for one pull request review.
 *
 * Cached context reads were 97 percent of all token volume, so this budget
 * bounds the bill.
 */
export const DEFAULT_CACHED_CONTEXT_BUDGET = 20_000_000

/** Tighter cached context budget for Antigravity to pace subscription usage. */
export const DEFAULT_AGY_CACHED_CONTEXT_BUDGET = 6_000_000

/**
 * Share of the Context budget a session reads before it is asked to wrap up.
 *
 * Two Repair sessions on one pull request were stopped at the budget, the
 * second one while it ran its last typecheck. Both lost all their work. The
 * last quarter leaves the session room to keep what passes and answer.
 */
export const CONTEXT_BUDGET_WARNING_SHARE = 0.75

/** Whether the wrap-up message reached the session. */
export type ContextBudgetWarningDelivery
  = | { _tag: 'Sent' }
    | { _tag: 'Failed', reason: string }

/** Where one session stands against its Context budget. It only moves forward. */
export type ContextBudgetPhase
  = | { _tag: 'Normal' }
    | { _tag: 'Warned' }
    | { _tag: 'Exhausted' }

/** What the provider must do after one model step. */
export type ContextBudgetAction
  = | { _tag: 'Continue' }
    | { _tag: 'Warn' }
    | { _tag: 'Stop' }

/**
 * Advances one session's budget phase after a model step.
 *
 * The session gets one warning at the warning share, and a stop past the whole
 * budget. A session that jumps past both in one step is stopped without a
 * warning, because it has no step left to answer in.
 */
export function advanceContextBudget(
  phase: ContextBudgetPhase,
  cachedTokensRead: number,
  budget: number,
): { phase: ContextBudgetPhase, action: ContextBudgetAction } {
  if (phase._tag === 'Exhausted') {
    return {
      phase,
      action: { _tag: 'Continue' },
    }
  }
  if (cachedTokensRead > budget) {
    return {
      phase: { _tag: 'Exhausted' },
      action: { _tag: 'Stop' },
    }
  }
  if (phase._tag === 'Normal' && cachedTokensRead >= budget * CONTEXT_BUDGET_WARNING_SHARE) {
    return {
      phase: { _tag: 'Warned' },
      action: { _tag: 'Warn' },
    }
  }
  return {
    phase,
    action: { _tag: 'Continue' },
  }
}

/** The message a session receives when it reaches the warning share. */
export function contextBudgetWrapUpPrompt(cachedTokensRead: number, budget: number): string {
  const millions = (tokens: number) => (tokens / 1_000_000).toFixed(1)
  return `Controller notice: this session read ${millions(cachedTokensRead)} million of its ${millions(budget)} million cached context token budget.
At the budget, the controller stops the session, and all work without a result is lost.
Do not start new work. Do not explore further.
Preserve unresolved regression tests and their failure evidence.
Do not delete or weaken an assertion to make a check pass.
If required checks failed or remain incomplete, return blocked or partial. Do not report implementation complete.
Revert an unsafe implementation change only when needed. Keep the regression evidence and explain the remaining failure.
Commit only if your instructions tell you to commit.
Return your final result now, in the required format.
In the summary, name the work you finished and the work that is left.
If the result has a blocked or partial outcome, use it for work you could not finish.`
}

export interface AgentProvider {
  name: AgentProviderName
  runTurn: (request: AgentTurnRequest) => AsyncIterable<AgentEvent>
}

/**
 * Providers without a native output schema get the contract in the prompt.
 * The schema is data the controller wrote, so it is safe to inline.
 */
export function jsonOutputInstruction(schema: unknown): string {
  return `Return one JSON object as your final message. Return no prose, no explanation, and no Markdown code fence.
The object must match this JSON Schema exactly:
${JSON.stringify(schema)}`
}

/**
 * Extracts one JSON container while preserving its type for the role parser.
 * Falls back to the raw text so the caller reports one parse failure.
 */
export function extractJsonObject(text: string): string {
  const trimmed = text.trim()
  const fence = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(trimmed)
  const body = fence?.[1] ?? trimmed
  try {
    JSON.parse(body)
    // A valid array or scalar is still the complete answer. Do not extract its nested object.
    return body
  }
  catch {
    // Wrapped answers need one unambiguous container below.
  }
  let candidate: string | undefined
  let start = -1
  const closers: string[] = []
  let quoted = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const character = text[index]
    if (quoted) {
      if (escaped)
        escaped = false
      else if (character === '\\')
        escaped = true
      else if (character === '"')
        quoted = false
      continue
    }
    if (character === '"') {
      quoted = true
      continue
    }
    if (character === '{' || character === '[') {
      if (start === -1)
        start = index
      closers.push(character === '{'
        ? '}'
        : ']')
      continue
    }
    if (character !== '}' && character !== ']')
      continue
    if (start === -1)
      return text
    if (closers.pop() !== character)
      return text
    if (closers.length !== 0)
      continue
    const container = text.slice(start, index + 1)
    start = -1
    try {
      JSON.parse(container)
      // More than one JSON container is ambiguous. Never select the convenient answer.
      if (candidate !== undefined)
        return text
      candidate = container
    }
    catch {
      // Balanced braces in prose are not JSON. Keep scanning for the final object.
    }
  }
  return start === -1 && !quoted
    ? candidate ?? text
    : text
}
