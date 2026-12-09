import type { PullRequestApprovalKind } from './types.ts'

export const APPROVAL_LABELS = {
  review: 'harlan-agent-review',
} as const satisfies Record<PullRequestApprovalKind, string>

export const AUTO_MERGE_LABEL = 'harlan-agent-auto-merge'

export const AUTO_MERGE_LABEL_SPEC = {
  name: AUTO_MERGE_LABEL,
  color: '0e8a16',
  description: 'Permit automated merge once checks and reviews pass.',
} as const

export function hasAutoMergeLabel(labels: readonly string[]): boolean {
  return labels.some(label => label.toLowerCase() === AUTO_MERGE_LABEL)
}

export function approvalLabels(labels: string[]): PullRequestApprovalKind[] {
  const normalized = new Set(labels.map(label => label.toLowerCase()))
  return (Object.entries(APPROVAL_LABELS) as Array<[PullRequestApprovalKind, string]>)
    .flatMap(([kind, label]) => normalized.has(label)
      ? [kind]
      : [])
}
