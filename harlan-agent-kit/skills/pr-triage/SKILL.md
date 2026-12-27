---
name: pr-triage
description: "Rank open pull requests in Harlan-owned repositories using existing Pulldemon results, CI and remaining decisions."
license: MIT
---

# PR Triage

Turn the owned PR backlog into a ranked merge queue. Never merge.

Pulldemon handles merge decisions. Follow [the label rules](../../references/auto-merge.md).

## Worktree isolation

Discovery stays read only and may use the primary checkout.
Before Repair, read and follow the [worktree isolation contract](../../references/worktree-isolation.md).
Keep mutation in a task-owned `wt` worktree with a live claim. Keep the primary checkout read only.

## Load contracts

Read [Step 6 of pr](../pr/SKILL.md#step-6-wait-for-ci-and-pulld-review) for review evidence and repair ownership.

## Discover

Run `scripts/discover-prs.sh` from this skill directory.

It returns every human-authored open PR in the allowed base repositories. Exclude GitHub Apps and bot accounts unless the user requests `--include-bots`.

Skip automated authors before dispatch, review attempts, or comments. Do not post a skip status.

For an author outside configured `writable_pr_authors`, wait for exact-Revision Review Approval in `harlan-github-agent`. Do not create a status comment before Approval. Require separate fix Approval after open findings and before edits.

If discovery reaches GitHub's 1,000 result cap, stop before mutations and report incomplete discovery.

## Process the backlog

Process one PR at a time. Parallelize read-only GitHub queries when useful.

Use the existing Pulldemon review and current CI for each pull request.
Check the head and base again before ranking. Keep missing or conflicting evidence unresolved.
Link the review, any active repair and the next action. A pushed fix needs a fresh review.
Never launch a reviewer, repair, publication or merge during triage.

## Return the merge queue

Predict attention for this handoff. Lead with the consequential merge decision or blocker, with its required dependencies.
Keep routine proof brief and link detailed evidence. Preserve the complete queue and every safety reason.

List pull requests that need only a merge decision first.
Then group the rest by who can act next. Include skipped pull requests and the exact reason.
For each entry, give the pull request link, reviewed revision, Pulldemon verdict, CI and next action.
