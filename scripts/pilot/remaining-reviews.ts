// Only count queued reviews that have not started and are absent from today's usage.
export function remainingReviews(limit: number, used: number, reserved = 0): number {
  return Math.max(0, limit - used - reserved)
}
