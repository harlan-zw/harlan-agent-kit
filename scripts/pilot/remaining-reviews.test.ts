import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- Run the fixture without installing workspace dependencies.
import { it } from 'node:test'
import { remainingReviews } from './remaining-reviews.ts'

it('a new day starts with the full review budget', () => {
  assert.equal(remainingReviews(200, 0), 200)
})

it('the last review can still run', () => {
  assert.equal(remainingReviews(200, 199), 1)
})

it('an exhausted or reduced budget leaves zero reviews', () => {
  assert.equal(remainingReviews(200, 200), 0)
  assert.equal(remainingReviews(200, 200, 3), 0)
  assert.equal(remainingReviews(200, 240), 0)
})

it('reserves capacity for queued reviews without double counting them', () => {
  assert.equal(remainingReviews(200, 190, 3), 7)
  assert.equal(remainingReviews(200, 191, 2), 7)
  assert.equal(remainingReviews(200, 190, 12), 0)
})

it('keeps the final slot available until a review reserves it', () => {
  assert.equal(remainingReviews(200, 198, 1), 1)
  assert.equal(remainingReviews(200, 198, 2), 0)
})
