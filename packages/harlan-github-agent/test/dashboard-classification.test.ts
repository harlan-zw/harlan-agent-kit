import { afterEach, describe, expect, it } from 'vitest'
import { openJournalStore } from '../src/store.ts'
import { issueItem, pullRequestItem, repositoryMapping } from './fixtures.ts'

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
})

function createStore() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

describe('classification on the dashboard snapshot', () => {
  it('defaults pull request triage counts to zero and omits pull request triage on issues', () => {
    const store = createStore()
    store.syncRepositories([
      repositoryMapping(),
    ], '2026-09-17T00:00:00.000Z')
    const subject = pullRequestItem({ mergeState: 'clean' })
    const inserted = store.recordObservation({
      externalId: 'classification-pr',
      observedAt: '2026-09-18T00:00:00.000Z',
      source: 'poll',
      subject,
    })
    if (inserted._tag !== 'Inserted')
      throw new Error('Expected one inserted Revision.')
    const issue = store.recordObservation({
      externalId: 'classification-issue',
      observedAt: '2026-09-18T00:00:00.000Z',
      source: 'poll',
      subject: issueItem(),
      issueTriage: {
        _tag: 'AgentTriage',
        reason: 'Needs repository inspection.',
      },
    })
    if (issue._tag !== 'Inserted')
      throw new Error('Expected one inserted issue Revision.')

    const snapshot = store.getDashboardSnapshot('2026-09-18T12:00:00.000Z')
    const pullRequest = snapshot.items.find(item => item.kind === 'pull_request')
    const issueSummary = snapshot.items.find(item => item.kind === 'issue')

    expect(snapshot.triageDecisions).toEqual({ reviewRequired: 0, reviewSkipped: 0, couldNotDecide: 0 })
    expect(snapshot.triageSkips).toEqual([])
    expect(pullRequest?.kind === 'pull_request' && pullRequest.triage).toBeUndefined()
    expect(issueSummary?.kind === 'issue' && 'triage' in issueSummary).toBe(false)
  })
})
