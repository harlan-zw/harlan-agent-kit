// Count the reviews still available today. A reduced limit cannot leave a negative balance.
export function remainingReviews(limit: number, used: number): number {
  return Math.max(0, limit - used)
}
