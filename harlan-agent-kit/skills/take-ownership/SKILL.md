---
name: take-ownership
description: "Own current work through delivery and smoke verification, finish loose ends, reconcile records, and clean task-owned Git state. Use to resume delivery, follow up after merge or deploy, check what remains, close off, wrap up, or finish up."
argument-hint: "[work item, pull request, or branch] | close [target]"
license: MIT
---

# Take Ownership

Stay responsible for one current work item until its intended result is `VERIFIED`, `BLOCKED`, or `CANCELLED`.

A commit, green CI, or merge remains intermediate when later delivery stages apply.

## Select mode

Resolve one current work item from the conversation and `$ARGUMENTS`.

| Request | Mode | Next step |
| --- | --- | --- |
| Own, resume, land, or follow current work through delivery | Delivery | Start ownership below. |
| What remains, follow-up, close off, wrap up, or finish up | Completion | Read [completion](references/completion.md). |
| `close` followed by a work item, pull request, or branch | Completion | Read [completion](references/completion.md) for that target. |
| Work has delivered and needs records or cleanup | Completion | Read [completion](references/completion.md). |

Completion mode resolves remaining work before cleanup.
For related gaps, opportunities, or improvements, use [i-dont-know-just-keep-working](../i-dont-know-just-keep-working/SKILL.md).
For a bare "what's next", check required completion work before proposing expansion.
If delivery remains required, follow the Delivery sections below, then return to the same completion ledger.
Preserve the target, evidence, and original authority when changing modes.
Do not restart target selection or create another watcher.

## Authority

Completion requests authorize safe cleanup of task-owned integrated Git state.
They grant no merge, issue mutation, publication, or unrelated delivery authority.
Skill selection, mode selection, and generated default prompts never grant merge authority.
Use the mutation authority contract for every merge decision.

## Use existing contracts

Read these completely when they apply:

1. `../pr/SKILL.md` for pull request creation, updates, CI, and review feedback.
2. `../pr/references/pull-request-watch.md` for the current Pulldemon review.
3. `../adversarial-review/references/mutation-authority.md` for mutation and merge authority.
4. `../unit-tests/SKILL.md` before repairing behavior or validation.
5. `../../references/worktree-isolation.md` before local mutation or cleanup.

Follow repository instructions and delivery configuration. Use `agent-browser` for browser smoke tests.

Before browser work, read [browser](../browser/SKILL.md).
Verify the intended Chrome profile and the target site's signed-in identity.

Delegate detailed permissions, review gates, worktree isolation, and publication to those contracts.
Use [completion](references/completion.md) for the closure ledger and cleanup proof.

Use the Service review watch for tracked pull requests. Verify CI and deploy workflows through GitHub Actions.
When `harlan-github-agent` tracks the repository with `take_ownership` enabled, you may register completion or watch merge state with [pull request watching](../pr/references/pull-request-watch.md).
Do not require `harlan-github-agent` registration when `take_ownership` is disabled or the repository is untracked.
When the watch returns `Merged`, continue Completion for that exact target without waiting for Harlan to repeat the merge.

## Start ownership

Inspect local Git state and remote state. Select one exact target:

- `LocalWork`: current uncommitted or unpushed work.
- `PullRequest`: one open pull request and its exact head commit.
- `Revision`: one pushed commit without an open pull request.

Determine the intended result and applicable CI, merge, deployment, release, and smoke stages.

A Markdown-only pull request runs no CI unless a workflow event uses `paths` to include that Markdown.
After its merge, verify the merge commit on `origin/main` instead of a green check.
Before merge, a head with no CI run is still `PENDING`. See [missing CI runs](../adversarial-review/references/review-contract.md#missing-ci-runs).

Ask only when multiple targets remain plausible or the intended result materially changes the work.

Keep the exact commit and delivery targets attached to ownership.

Record the user's exact action authority for the resolved target.


## Complete and review

Complete local work with the relevant domain Skills and `check` verification.

Use `pr` to open or update the pull request, verify CI and review, and address blocking findings.
If Pulld is offline, follow [Offline review](../pr/SKILL.md#offline-review) before handoff. Preserve the merge authority contract.
Leave collapsed Pulld follow-ups untouched unless the user requests them.

Recheck CI and the review decision whenever the head, base commit or base branch changes.
Never reuse CI or review evidence from an older commit.

Do not report `VERIFIED` before all applicable delivery and smoke stages complete.

## Land and follow

When authority permits, land the exact ready head through the repository's normal merge path.

If the current head qualifies for automatic merge, follow the PR Skill's foreground watch through merge and Completion.
If only Harlan's merge decision remains, follow the PR Skill's ready pull request handoff and end the turn.
Retain the exact target and delivery evidence. Resume when Harlan reports a merge or requests follow-up.
If Harlan requests an active wait for that decision, use a foreground merge watch.

Follow the exact commit through every applicable delivery stage. Do not infer delivery success from unrelated green checks.

If newer work supersedes the target, explicitly adopt its commit or cancel ownership with evidence.

## Repair and recover

For review findings, [check Pulldemon’s repair](../pr/SKILL.md#step-6-wait-for-ci-and-pulld-review) before editing.
Prove a failure belongs to the owned change before editing.

Add a failing test first for behavior or validation regressions. Apply the smallest useful repair and verify it.

Use `chore: <specific problem>` for CI or delivery pipeline repairs. Use `fix:` for deployed product behavior.

Use the task branch for pre-merge repair. After merge, open a focused repair pull request from the current remote default branch.
Never push directly to the default branch.

If production remains unsafe, choose the safest viable recovery: repair, rollback, or block with evidence.

Keep trying while meaningful progress remains. Block after three failed repairs for the same cause.

## Smoke and close

Verify the result against a meaningful target and assertion.

For browser targets, check health, changed behavior, console errors, and one relevant critical path.

If smoke finds a regression, return to repair.

Update the existing marked comment or durable record. Preserve delivery and smoke evidence.

After smoke, follow [completion](references/completion.md) to finish loose ends, reconcile records, and clean task-owned state.
Close only as `VERIFIED`, `BLOCKED`, or `CANCELLED`.

Continue while authorized CI, automatic merge, deployment, release, or smoke work can progress.
If only Harlan's merge decision remains, use the PR Skill's handoff instead of keeping the turn active.
