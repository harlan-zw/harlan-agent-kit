import type { PullRequestCommand } from './repository-policy.ts'
import { relativeTime } from './text.ts'

/** The login the GitHub App posts as. */
export const AGENT_ACTOR_LOGIN = 'harlan-github-agent[bot]'

/** Marks an issue filed as an automated follow-up. */
export const FOLLOW_UP_ISSUE_LABEL = 'harlan-agent-follow-up'

/** Whether one label list names an automated follow-up issue. */
export function hasFollowUpIssueLabel(labels: readonly string[]): boolean {
  return labels.some(label => label.toLowerCase() === FOLLOW_UP_ISSUE_LABEL)
}

const AGENT_LINK = '[Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit)'
const POLICY_URL = 'https://harlanzw.com/blog/ai-in-open-source'
const POLICY_LINK = `[AI policy](${POLICY_URL})`

/**
 * Who holds the work, as one dot at the start of the Status line.
 *
 * Orange means one thing only: Harlan or the author must act.
 */
export type StatusDot = 'work' | 'ready' | 'act' | 'done'

const dots: Record<StatusDot, string> = {
  work: '⚪',
  ready: '🟢',
  act: '🟠',
  done: '🟣',
}

/**
 * The first visible line of every comment: a dot, the outcome in bold, and one fact only this comment knows.
 */
export function statusLine(dot: StatusDot, outcome: string, detail?: string): string {
  return `${dots[dot]} **${outcome}**${detail === undefined || detail === ''
    ? ''
    : ` · ${detail}`}`
}

export interface AutomatedDisclosure {
  /** What this comment is, as one noun. */
  kind: 'review' | 'repair' | 'status' | 'triage' | 'release' | 'issue'
  /**
   * When this state settled. Only a settled state passes it, and only a stored
   * time, so a re-render of an unchanged state writes an unchanged body.
   */
  at?: string
  /** Says a person still decides the merge. */
  merge?: boolean
  /** The comment commands this pull request accepts. */
  commands?: readonly PullRequestCommand[]
  /** What the comment is not. Defaults to "not Harlan's". */
  disclaimer?: string
}

const commandSpans: Record<PullRequestCommand, string> = {
  Rerun: '`@harlan-agent rerun`',
  Stop: '`@harlan-agent stop`',
  Change: '`@harlan-agent <change>`',
}

/** The last line of every automated comment: the disclosure, then any commands. */
export function automatedDisclosure(input: AutomatedDisclosure): string {
  const commands = (['Rerun', 'Stop', 'Change'] as const).filter(command => input.commands?.includes(command)).map(command => commandSpans[command])
  return `<sub>${[
    ...(input.at === undefined
      ? []
      : [
          relativeTime(input.at),
        ]),
    `${AGENT_LINK} automated ${input.kind}, ${input.disclaimer ?? 'not Harlan\'s'}${input.merge === true
      ? '; a person merges'
      : ''}`,
    POLICY_LINK,
    ...commands,
  ].join(' · ')}</sub>`
}
