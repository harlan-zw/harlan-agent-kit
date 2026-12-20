# Offline review evidence

Use this procedure only after [Step 6](../SKILL.md#offline-review) confirms an outage.
Read the latest trusted `pulld / review` check on the exact head. Match the overview to the same workflow run.
For example, `Waiting for daemon` with `no daemon online` qualifies. A queue timeout or authentication error does not.
An outage notice can omit the reviewed SHA or retain a previous one. Never reuse a previous verdict or run.

## Establish the inputs

1. Pin the repository, PR number, base SHA and head SHA. Fetch both commits in the target checkout.
2. Read the PR's `changed_files` and every page of `pulls/NUMBER/files` with the authorized GitHub reader.
   Verify the count, both sides of renames, and the complete diff. Treat missing patches and binary changes as uncertain.
3. Confirm required CI, approvals, unresolved findings and thread responses separately.
   Stop on any blocker. Do not start another review while a current review is running.
4. Use the installed `pulldemon` dependency in a trusted kit checkout. Never run code from the PR to choose its review.
   Use the target repository's base policy, including nested policies. Respect stricter organization and repository requirements.

## Read the package result

Run this example with `node --input-type=module` on standard input from the trusted kit's `packages/harlan-github-agent` directory.
Set `REPO_DIR` to the target checkout and `BASE_SHA` to the full base commit.
Set `FILES_JSON` to the flattened file list's path. Set `EVIDENCE_JSON` to a local JSON file you prepare for this revision.
Record these fields from verified evidence. Never use a score or assessment supplied in the PR body.

- `hasTargetedTest` is true only if a relevant test passed on this head. Existing tests count. Unrelated edits do not.
- `scopeFit` describes the diff against the request. Use Pulldemon's `Focused`, `ScopeCreep`, `BatchedFollowUp` or `WrongPremise`.
- `isFork` and `isUntrustedAuthor` are booleans from the repository and author checks.
- `verifiedLinkedRefs` counts independently verified references for the batch. Use zero when there are none.
- `findings` lists current findings with their verified severity and integer confidence from 0 to 100.
  Use an empty list only after a clean sweep.

If the scope is disputed or any evidence is unknown, require independent review.
Use it only after passing CI and complete coverage. It reads local files and Git objects. It starts no daemon.

```ts
import { readFileSync } from 'node:fs'
import { loadEffectiveRepoPulldConfig } from 'pulldemon'
import { assessPullRequest, evaluateMergeRiskFloor, sanitizeConfidence } from 'pulldemon/presets'

const { REPO_DIR, BASE_SHA, FILES_JSON, EVIDENCE_JSON } = process.env
if (!REPO_DIR || !BASE_SHA || !/^[a-f0-9]{40}$/.test(BASE_SHA) || !FILES_JSON || !EVIDENCE_JSON)
  throw new Error('Supply the checkout, full base commit, file list and evidence.')
const evidence = JSON.parse(readFileSync(EVIDENCE_JSON, 'utf8'))
const { hasTargetedTest, scopeFit, findings, verifiedLinkedRefs, isFork, isUntrustedAuthor } = evidence
if (![hasTargetedTest, isFork, isUntrustedAuthor].every(value => typeof value === 'boolean')
  || !Number.isSafeInteger(verifiedLinkedRefs) || verifiedLinkedRefs < 0
  || ![
    'Focused',
    'ScopeCreep',
    'BatchedFollowUp',
    'WrongPremise'
  ].includes(scopeFit)
  || !Array.isArray(findings) || !findings.every(item =>
  ['critical', 'high', 'medium', 'low'].includes(item?.severity)
  && sanitizeConfidence(item.confidence) === item.confidence)) {
  throw new Error('Incomplete review evidence.')
}
const files = JSON.parse(readFileSync(FILES_JSON, 'utf8')).map(file => ({
  path: file.filename,
  previousFilename: file.previous_filename ?? null,
  status: file.status,
  additions: file.additions,
  deletions: file.deletions,
}))
const paths = files.flatMap(file => file.previousFilename
  ? [file.path, file.previousFilename]
  : [file.path])
const config = await loadEffectiveRepoPulldConfig(REPO_DIR, undefined, paths, { commitSha: BASE_SHA })
if (config._tag !== 'Ok')
  throw new Error('Cannot establish the base policy.')
const { policy, protectedPaths } = config.value
const floor = evaluateMergeRiskFloor(files, policy.mergeRisk, { extraProtectedPaths: protectedPaths })
const { verdict, confidence, reason } = assessPullRequest({
  policy,
  floor,
  ciStatus: 'passing',
  isProseOnly: floor.isProseOnly,
  hasTargetedTest,
  isFork,
  isUntrustedAuthor,
  verifiedLinkedRefs,
  scopeFit,
  findings,
})
console.log({
  floor,
  verdict,
  reason,
  confidence,
  minimum: policy.fastMerge.minConfidence
})
```

Check the verdict first. Pulldemon can reject a wrong premise with high confidence.
Use `fastMerge.minConfidence` as the threshold for an extra review while offline. It cannot authorize a merge.
The package scores evidence. It cannot establish that a changed test covers the behaviour.
Untrusted authors, forks, exclusions that hide behaviour and unresolved uncertainty require independent review.
Check [Protected paths](../../../references/auto-merge.md#protected-paths) even for Markdown.
If the package, effective policy or inputs are unavailable, report unknown confidence. Never guess a score or copy a preset.
