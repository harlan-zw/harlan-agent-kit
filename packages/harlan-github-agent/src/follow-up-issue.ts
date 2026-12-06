import type { LoggedReviewFinding } from './logged-finding-pickup.ts'
import type { GitHubAccount } from './types.ts'
import { githubAccountBody } from './github-account.ts'
import { isPublishedForm } from './public-text.ts'
import { automatedDisclosure, commitLink, findingLocation, findingNextAction, fitFollowUpRows, fitNotes, followUpBudget } from './review-comment.ts'
import { cleanLine, cleanText } from './text.ts'

/**
 * Marks every issue a follow-up tick files.
 *
 * The label permits discovery of App-authored issues.
 * A matching publication receipt and unchanged content permit work without Approval.
 */
export const FOLLOW_UP_ISSUE_LABEL = 'harlan-agent-follow-up'

/** Whether one label list names an issue a follow-up tick filed. */
export function hasFollowUpIssueLabel(labels: readonly string[]): boolean {
  return labels.some(label => label.toLowerCase() === FOLLOW_UP_ISSUE_LABEL)
}

/**
 * The hidden marker that finds one finding's issue again.
 *
 * It names the pull request and the finding fingerprint, as the Journal
 * deduplicates them, so a retry after a lost reply finds this pull request's
 * issue. A fingerprint comes from the finding's identity, which another pull
 * request can report too, and that pull request files its own issue.
 */
export function followUpFindingMarker(pullRequestNumber: number, fingerprint: string): string {
  return `<!-- follow-up-finding: ${pullRequestNumber} ${fingerprint} -->`
}

/** The hidden marker for the one issue a Merged comment files for its pull request and head. */
export function mergedFollowUpsMarker(pullRequestNumber: number, headSha: string): string {
  return `<!-- merged-follow-ups: ${pullRequestNumber} ${headSha} -->`
}

export interface FollowUpIssue {
  title: string
  body: string
  marker: string
}

/**
 * Whether GitHub's title and body are one staged follow-up issue as the publish boundary sent it.
 *
 * The boundary removes each line that names a private detail, under the deny
 * list it held at the time. So the check compares through `isPublishedForm`,
 * which holds under any list, and never by equality.
 */
export function isPublishedFollowUp(published: { title: string, body: string | null }, staged: { title: string, body: string }, account?: GitHubAccount): boolean {
  return published.body !== null
    && isPublishedForm(`${published.title}\n${published.body}`, `${staged.title.replaceAll(/[\r\n]/g, ' ')}\n${githubAccountBody(staged.body, account)}`)
}

// GitHub refuses a title longer than 256 characters.
const maximumTitleLength = 256

function title(text: string): string {
  return cleanLine(text).replace(/\.$/, '').slice(0, maximumTitleLength)
}

/**
 * The issue one follow-up tick files.
 *
 * Issue triage reads this body without the Review's context, so it carries
 * the proof, the fix, the code at the reviewed head, and the pull request.
 */
export function followUpIssue(input: { repository: string, pullRequestNumber: number, headSha: string, finding: LoggedReviewFinding }): FollowUpIssue {
  const { finding } = input
  const location = findingLocation(input.repository, input.headSha, finding)
  const action = findingNextAction(finding.nextAction ?? '')
  const marker = followUpFindingMarker(input.pullRequestNumber, finding.details.fingerprint)
  return {
    title: title(finding.summary),
    marker,
    body: [
      `The Review of #${input.pullRequestNumber} found this follow-up${location === ''
        ? ''
        : ` in ${location}`} at ${commitLink(input.repository, input.headSha)}. Impact \`${finding.impact}/100\`.`,
      '',
      cleanText(finding.details.proof),
      ...(action === ''
        ? []
        : ['', `**Fix:** ${action}`]),
      '',
      marker,
      '',
      automatedDisclosure({ kind: 'issue' }),
    ].join('\n'),
  }
}

/** The one issue the Merged control files for every unfixed follow-up. */
export function mergedFollowUpsIssue(input: { repository: string, pullRequestNumber: number, headSha: string, findings: readonly LoggedReviewFinding[] }): FollowUpIssue {
  const marker = mergedFollowUpsMarker(input.pullRequestNumber, input.headSha)
  const above = [`#${input.pullRequestNumber} merged with these follow-ups not fixed. None blocked merge.`, '']
  const below = [
    '',
    `The Review read ${commitLink(input.repository, input.headSha)}.`,
    '',
    marker,
    '',
    automatedDisclosure({ kind: 'issue' }),
  ]
  // Issue triage reads this without the threads, so each row keeps its proof and fix.
  const fitted = fitFollowUpRows(input.repository, input.headSha, input.findings, followUpBudget([
    ...above,
    ...below,
  ]), 'Issue')
  return {
    title: `Follow-ups from #${input.pullRequestNumber}`,
    marker,
    body: [
      ...above,
      ...fitted.rows.flatMap(({ lines }) => lines),
      ...(fitted.unlisted + fitted.proofsLeftOut === 0
        ? []
        : [
            '',
            ...fitNotes(fitted).filter(line => line !== ''),
          ]),
      ...below,
    ].join('\n'),
  }
}
