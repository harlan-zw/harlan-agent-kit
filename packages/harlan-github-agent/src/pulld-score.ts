import type { IssueScore, PullRequestAssessment } from 'pulldemon/presets'
import type { GitHubItem } from './types.ts'
import { DatabaseSync } from 'node:sqlite'
import { sanitizeConfidence, sanitizeValue } from 'pulldemon/presets'
import { checkJournalPath } from './journal-path.ts'

type Axes = 'value' | 'worth' | 'ease' | 'confidence' | 'visionFit' | 'reason'
export type DashboardAssessment = Pick<PullRequestAssessment, Axes | 'verdict' | 'scopeFit'>
export type DashboardIssueScore = Pick<IssueScore, Axes | 'shortLabel'>

function record(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || !input || Array.isArray(input))
    throw new Error('Expected a Pulldemon result.')
  return input as Record<string, unknown>
}

function choice<const T extends string | number>(input: unknown, values: T[]): T {
  const match = values.find(value => value === input)
  if (match === undefined)
    throw new Error('Invalid Pulldemon score field.')
  return match
}

function axes(score: Record<string, unknown>): Pick<IssueScore, Axes> {
  // Reject a lossy import instead of displaying a repaired score as the original.
  if (typeof score.value !== 'number' || sanitizeValue(score.value) !== score.value
    || typeof score.confidence !== 'number' || sanitizeConfidence(score.confidence) !== score.confidence) {
    throw new Error('Invalid Pulldemon value or confidence.')
  }
  if (typeof score.reason !== 'string' || !score.reason.trim() || score.reason.length > 2000)
    throw new Error('Invalid Pulldemon reason.')
  return {
    value: score.value,
    confidence: score.confidence,
    worth: choice(score.worth, [0, 1, 2, 3, 4, 5]),
    ease: choice(score.ease, [0, 1, 2, 3, 4, 5]),
    visionFit: choice(score.visionFit, ['Aligned', 'Reconsider', 'Misaligned']),
    reason: score.reason,
  }
}

function project(item: GitHubItem, result: Record<string, unknown>): DashboardAssessment | DashboardIssueScore {
  if (item.state !== 'open' || typeof result.repository !== 'string' || result.repository.toLowerCase() !== item.repository.toLowerCase())
    throw new Error('Expected an open item in the same repository.')
  if (item.kind === 'issue') {
    if (result.issueNumber !== item.number || !/^[a-f0-9]{64}$/.test(item.contentDigest) || result.contentDigest !== item.contentDigest)
      throw new Error('The issue changed or does not match the result.')
    const score = record(result.issueScore)
    return {
      ...axes(score),
      shortLabel: choice(score.shortLabel, [
        'Ready',
        'Spec',
        'Needs info',
        'Reject',
        'Discussion',
      ]),
    }
  }
  if ((result.status !== 'reviewed' && result.status !== 'assessed') || result.prNumber !== item.number
    || result.baseRef !== item.baseRef || result.baseSha !== item.baseSha || result.headSha !== item.headSha
    || !item.baseRef || !/^[a-f0-9]{40}$/.test(item.baseSha) || !/^[a-f0-9]{40}$/.test(item.headSha)) {
    throw new Error('The pull request changed or does not match the review.')
  }
  if (result.status === 'assessed'
    && (result.title !== item.title || typeof result.body !== 'string' || result.body !== item.body)) {
    throw new Error('The pull request title or description does not match the offline assessment.')
  }
  const score = record(result.assessment)
  return {
    ...axes(score),
    verdict: choice(score.verdict, [
      'Fast',
      'Review',
      'Delicate',
      'Pending',
      'Unproven',
      'Blocked',
      'Reject',
    ]),
    scopeFit: choice(score.scopeFit, [
      'Focused',
      'BatchedFollowUp',
      'ScopeCreep',
      'WrongPremise',
    ]),
  }
}

/** Only the running controller may migrate the Journal. A local import must leave all workflow state alone. */
export function importPulldScore(path: string, revisionId: string, result: unknown): boolean {
  checkJournalPath(path, 'existing')
  const database = new DatabaseSync(path)
  try {
    database.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
    const row = database.prepare(`
      SELECT revisions.payload FROM revisions
      JOIN subjects ON subjects.id = revisions.subject_id AND subjects.current_revision_id = revisions.id
      WHERE revisions.id = ?
    `).get(revisionId)
    if (typeof row?.payload !== 'string')
      throw new TypeError('The Revision is missing or no longer current.')
    const item = JSON.parse(row.payload) as GitHubItem
    const report = record(result)
    const score = project(item, report)
    // Offline evidence can fill a gap but cannot replace a full review.
    const offline = item.kind === 'pull_request' && report.status === 'assessed'
    const write = database.prepare(`
      INSERT INTO pulld_scores (revision_id, score) VALUES (?, ?)
      ON CONFLICT (revision_id) DO UPDATE SET score = excluded.score WHERE ? = 0
    `).run(revisionId, JSON.stringify(score), Number(offline))
    database.exec('COMMIT')
    return write.changes === 1
  }
  finally {
    database.close()
  }
}
