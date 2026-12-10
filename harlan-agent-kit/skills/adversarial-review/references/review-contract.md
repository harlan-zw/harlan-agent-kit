# Automated review contract

## Adversarial review

Review the entire base-to-head diff and its surrounding code. Disprove correctness where possible.

When a follow-up push only addresses open comments, adds no risk or scope, and touches no Protected path, focus verification on the new diff and its direct callers. Review the full base-to-head diff again when a push adds risk, widens scope, or touches a Protected path.

Check:

- Behavior against the linked issue and PR description.
- Every image in the PR description and in comments by the PR author, with visual inspection for UI defects.
- Boundary inputs, malformed data, empty states, and unexpected ordering.
- Error propagation, silent catches, partial writes, retries, and cleanup.
- Security boundaries, secrets, injection, authorization, and unsafe parsing.
- Data loss, concurrency, race conditions, idempotency, and rollback behavior.
- Public API compatibility, types, exports, runtime targets, and migrations.
- Performance regressions on hot or scaling-sensitive paths.
- Tests that would fail before the change and cover realistic regressions.
- Documentation for user-visible behavior.
- Code comments against `../../../references/code-comments.md`.
- Repository architecture and local instructions.

Do not report style preferences. Record credible defects with an impact score from 0 to 100.
Group repeated instances of one bug class into one pattern-level finding. Cite one representative location and list sibling locations in the proof. Flag the bug class once instead of repeating one finding per line.
Score harm if merged unfixed. Consider likelihood, affected users, blast radius, and reversibility.
Scores from 81 to 100 require action. Scores from 0 to 80 stay Logged without Repair.
Logged findings are follow-ups. Record their proposed next action with the finding.
They never block Review or start automatic Repair.
Do not raise a score to trigger Repair. Visible UI defects can qualify when they harm use.
Use 81 to 90 for common broken paths or wrong results without a practical workaround.
Use 91 to 100 for credible data loss, security bypass, or broad outage.
Use 0 to 80 for limited, recoverable defects. Log their proof without starting Repair.

Treat a clearly labelled `Before` image as historical evidence. Verify the current head before recording a finding.

## Outcome gates

The controller records `Passed`, `Pending`, or `Failed` for three gates:

| Gate | Passed | Pending | Failed |
| --- | --- | --- | --- |
| Merge | GitHub reports conflict-free | Mergeability unknown, or conflicts with repair active | Conflicts present |
| Review | The Agent report has no finding above 80/100 | Never, a valid Agent report completes this gate | One or more findings score above 80/100 |
| CI | The head has at least one GitHub Actions check run, every required context reported, and every Actions check run passed | The head has no Actions check run, a required context has not reported, or GitHub Actions CI is unavailable, running, or blocked by a confirmed head or base failure with repair active | The PR caused a GitHub Actions check run to fail, or repair exhausted its attempts |

Only check runs from the `github-actions` app decide whether CI passed or failed.
Ignore the conclusions of commit statuses and check runs from other apps.
Do not mention ignored checks in the Review finding or status comment.
An unavailable Actions snapshot stays `Pending`.

### Missing CI runs

CI never passes on an empty check set.
A dropped GitHub webhook leaves the same empty set as a repository with no CI.
On 2026-12-02 a GitHub Actions incident fired no run for nuxt-modules/sitemap#764.
The empty set read as passed, the pull request got `READY`, and it merged untested.

- If the head has no GitHub Actions check run, CI is `Pending`.
- Runs of the review itself, such as `Pulld` and `pulld / review`, are not CI. Leave them out of this count.
- If any context that the base branch requires has no check run or status on the head, CI is `Pending`. This applies to contexts from every app.
- If the ruleset read fails, CI is `Pending`. The required contexts are unknown, so a green check cannot prove the rest ran.

Read the required contexts for the base branch. Rulesets and classic branch protection can both require them:

```bash
agent-gh api repos/OWNER/REPO/rules/branches/BASE --paginate \
  --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
agent-gh api repos/OWNER/REPO/branches/BASE --jq '.protection.required_status_checks.contexts // []'
```

Classic branch protection can hide its contexts from a token without admin access.
An empty answer from the second read does not prove that the branch requires no context.

Compare them with the check run names and status contexts on the head:

```bash
agent-gh api repos/OWNER/REPO/commits/HEAD_SHA/check-runs --paginate --jq '.check_runs[].name'
agent-gh api repos/OWNER/REPO/commits/HEAD_SHA/status --jq '.statuses[].context'
```

For a private repository, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh api` instead.

### Start missing CI again

If the head still has no GitHub Actions run 15 minutes after the push, start CI again. Do not apply a verdict label.

- **Owned head branch:** if [mutation authority](mutation-authority.md) permits a push, push an empty commit with `git commit --allow-empty -m "ci: rerun checks"`. Then review the new head.
- **Fork head branch:** do not push to it. Ask the maintainer to close and reopen the pull request. The `Pending` Status line names this step.

Keep the outcome `PENDING` until the new runs report.
Start CI again only once for each pull request.
If the new head also has no Actions run, the repository workflows may not run for this change.
Keep `PENDING`, name that reason in the Status line, and leave the merge decision to a person.

Head stability is an invariant. Store the Agent report against its exact
Revision before later GitHub reads. If the head moved, keep that history but
never publish it against the new head. Metadata and focused verification are
Review evidence, not separate workflow gates.

Derive one outcome without judgment:

1. Any `Failed` gate gives `BLOCKED`.
2. Otherwise, any `Pending` gate gives `PENDING`.
3. Every gate `Passed` gives `READY`.

Gate outcomes are deterministic. Confidence never changes an outcome. Do not show
`PENDING` or `BLOCKED` a confidence score or call either a sign-off.

The Agent returns only the premise, scored findings, confidence, and the
[Review run fields](#review-run-fields). It never returns workflow state. The
controller derives every gate and the outcome.

## Confidence

The Agent calculates confidence for every report. Start at 100 after the
adversarial review completes. The controller keeps it while merge or CI moves,
but shows it only after every gate passes.

Deduct:

- 5 for a broad or unusually risky diff, even after targeted checks pass.
- 5 for limited local coverage when required CI is green.
- 5 for unresolved, non-actionable reviewer uncertainty.

Bands:

- High: 90 to 100.
- Medium: 70 to 89.
- Low: 0 to 69.

Never inflate confidence to fill a band. State each deduction in the final queue.

## Review run fields

Return two clauses beside confidence. They say what the score rests on.
If the controller's response schema omits them, follow the schema.

- `checked` (string): one clause that names what the Review exercised: inputs, cases, or files.
- `notChecked` (string or null): one clause that names the largest gap. Return null only when the Review skipped nothing.

The [comment voice](../../../references/comment-voice.md#review-run) contract gives examples.

## Review status

Use this marker exactly:

```markdown
<!-- harlan-agent-kit:pr-triage -->
```

Create the marked comment when review starts. Edit that same comment again when review finishes. Never create a second progress comment.

Before dispatch, find trusted marked comments for the current head commit. Trust the GitHub App and repository owners, members, or collaborators. Ignore marked comments from outside contributors. A terminal comment means the head commit is already reviewed. A `Reviewing` comment is status only. Local Task ownership decides whether work is active.

For comments created before the hidden head commit marker, recognize `- Reviewed \`HEAD_SHA\` against`. Readers also accept the `### 🤖 READY` heading of a comment written before the Status line. Write only the current format.

Every comment starts with one Status line: a dot, the outcome in bold, and one fact only this comment knows.
⚪ means the agent has the work. 🟢 means READY. 🟠 means Harlan or the author must act. 🟣 means merged or published.
Write the outcome in sentence case: Ready, Pending, Blocked, Reviewing.
Every comment ends with one `<sub>` footer that names the bot, says it is not Harlan's, and links the AI policy.

Use this nonterminal shape:

```markdown
<!-- harlan-agent-kit:pr-triage -->
<!-- reviewed-sha: HEAD_SHA -->
<!-- workflow-state: {"_tag":"Reviewing","headSha":"HEAD_SHA","baseSha":"BASE_SHA"} -->
⚪ **Reviewing** `SHORT_HEAD_SHA` · this comment updates when it finishes

<sub>Last review of `SHORT_PRIOR_SHA`: OUTCOME, N issues. A new commit replaced it.</sub>

<sub>[Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) automated review, not Harlan's · [AI policy](https://harlanzw.com/blog/ai-in-open-source)</sub>
```

Keep this body steady while Review runs, so one Review writes one in-progress edit. Include the history line only when the newest Review answered an earlier head. OUTCOME is the verdict the last gate refresh settled, in sentence case. Omit `, N issues` when no Open finding remains. After a Repair push, end it with `Repair pushed this commit.` Keep findings out until verified.

The controller reads the Agent's own `▓▓▓░░ NN% next-step` line and records that text as the phase in the Dashboard. Without one, the controller guesses the phase from the shape of each shell command.

Keep the reviewed SHA in hidden metadata. The visible body reports what the Review checked, the issues to fix, Logged follow-ups, and fixes.

```markdown
<!-- harlan-agent-kit:pr-triage -->
<!-- reviewed-sha: HEAD_SHA -->
🟢 **Ready** · `96/100`

Checked WHAT_THE_REVIEW_EXERCISED. Not checked: LARGEST_GAP.

<sub>[Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) automated review, not Harlan's; a person merges · [AI policy](https://harlanzw.com/blog/ai-in-open-source)</sub>
```

When Review found issues, the Status line reads `🟠 **Blocked** · N issues to fix before merge`. Show each finding once:

```markdown
1. **CONSEQUENCE_TITLE** `IMPACT/100`  
   `FILE:LINE` · Fix: NEXT_ACTION
2. **CONSEQUENCE_TITLE** `IMPACT/100`  
   `FILE:LINE` · Dismissal recommended.

- ~~SHORT_DESCRIPTION~~ fixed

<details><summary><b>N follow-ups</b> · none block merge</summary>

- `IMPACT` CONSEQUENCE_TITLE · `FILE:LINE`

</details>

<sub>N notes below 40/100 not shown.</sub>
```

Number the issues to fix. Fold the Logged follow-ups. Count Logged findings below 40/100 and never list them.

Do not list the reviewed SHA, base state, metadata conformance, commands run, passed
checks, CI counts, merge conflicts, review lanes, or other routine evidence in the visible body.
GitHub's merge box already shows CI and conflicts. Preserve that evidence in the review record outside the comment when available.

For Pending, the Status line says what the verdict waits for. For Blocked by a failed gate alone, name the gate in two or three words, such as `merge conflict; the review itself passed`. Quote operational or
permission blockers. Keep the exact outcome reason and next action.

## Structured Repair handoff

Record every distinct evidence-backed Review finding. Never cap the count of distinct findings.

Report repeated instances of one bug class as one pattern-level finding. Cite the representative path and line and list sibling locations in the proof.

Each finding records impact, a stable fingerprint, exact path and line, proof, summary, and proposed next action.
An actionable finding also records its resolution.

Write the words to the [comment voice](../../../references/comment-voice.md#finding) Finding rules:

- The summary is the title: the consequence, in 10 words or fewer.
- The proof states the condition, then the effect, in one to three sentences.
- The next action is one imperative sentence. It never starts with "Optional follow-up".

Decide the pull request premise once before classifying findings.

A sound premise means safe fixes preserve the pull request intent. Findings above 80 use `Repair` and record the regression test the fresh Repair Agent must write first. A finding no test can cover, such as a stale comment or documentation, records none.

A wrong premise means safe fixes must reverse the intent, remove a safeguard, or add unrelated root architecture. Findings above 80 use `Dismissal` and record no regression test.

Findings at 80 or below use `Logged`, regardless of premise. They do not fail the Review gate or queue Repair.

Never mix `Repair` and `Dismissal` findings. For an actionable wrong premise, queue no Repair.
Publish Blocked with Action required. Harlan decides whether to Dismiss.

Cap Repair chains at 3 Repair rounds per contributor commit. A contributor push resets the count. When 3 Repair rounds finish without `READY`, stop Repair and publish Blocked with Action required so a person can step back and reconsider the approach.

Preserve resolved and dismissed finding fingerprints across Repair rounds. Focus later Review rounds on the new diff and affected callers. Never reopen a closed finding fingerprint unless the new diff reintroduces that defect.

## Deployment extension

When `take-ownership` is active, update the same marked comment after merge. Preserve the review outcome and evidence.

Before merge, replace `a person merges` in the footer only when explicit merge authority exists.
Use `merge authorized by explicit user request` for that state.

Keep the merge SHA in hidden metadata. Add the deployment outcome, production
target, smoke evidence, and current ownership state as one `<sub>` line above the footer. Add
a visible issue only when deployment found or fixed a material issue.

Use `Deployment: VERIFIED`, `Deployment: PENDING`, or `Deployment: BLOCKED`. Never claim `VERIFIED` from CI alone.

## Idempotent posting

List issue comments through:

```bash
gh api "repos/$repo/issues/$number/comments" --paginate
```

Find the newest comment authored by the authenticated login whose body contains the exact marker. Before creation, repeat the trusted current head commit check. Create one when absent. Otherwise update that comment with:

```bash
gh api --method PATCH "repos/$repo/issues/comments/$comment_id" --input payload.json
```

Build `payload.json` from the final body with `jq`; do not interpolate JSON manually. Never modify another author's marked comment.

## Review outcome labels

A terminal status needs its confirmed comment and the matching Review outcome label, when the table lists one.
Apply this contract during standalone reviews and when reusing a trusted terminal comment.
For controller-dispatched Review, the controller owns publication. Its Agents must never write GitHub comments or labels.
The controller requires stored Review evidence for the current Revision before publishing. A trusted comment alone cannot replace that evidence.

| Outcome | Label | Color |
| --- | --- | --- |
| `READY` | `harlan-agent-ready` | `0e8a16` |
| `PENDING` | none, so only remove the labels in step 5 | none |
| `WAITING` on a Baseline repair | `harlan-agent-pending` | `fbca04` |
| `BLOCKED` | `harlan-agent-blocked` | `d73a4a` |

1. Establish mutation authority before writing labels. If authority is missing, report incomplete publication.
2. Refetch the pull request before writing. Require an open pull request whose head matches the comment's reviewed SHA.
3. If the head changed, restart Review. Never apply the previous outcome to the new head.
4. If the repository lacks the matching label, create it with the listed color. Surface creation failures.
5. Add the matching label. Remove the other Review outcome labels, `harlan-agent-running`, `harlan-agent-review-required`, and `harlan-agent-review-skipped`.
6. Preserve all other labels, including `harlan-agent-review` and `harlan-agent-auto-merge`. Review publication never grants merge authority.
7. Refetch the pull request and comment. Confirm the head, open state, comment outcome, and matching label. Confirm the conflicting labels are absent.

If confirmation finds a changed head or closed pull request, remove the outcome label this publication added. Report any cleanup failure.
If the head changed, restart from Snapshot. If the pull request closed, stop Review.
If a write fails on the same head, retain the confirmed comment and retry label publication alone.
Do not rerun Review or create another comment to repair a missing label.
Return completion only after both the comment and labels pass confirmation.
