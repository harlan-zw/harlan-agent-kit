---
name: pr-triage
description: "Rank open pull requests in Harlan-owned repositories using existing Pulldemon results, CI and remaining decisions. Group review decisions across agent sessions."
license: MIT
---

# PR Triage

Rank the owned PR backlog. Keep triage read only and follow [the label rules](../../references/auto-merge.md).

## Load contracts

Read [Step 6 of pr](../pr/SKILL.md#step-6-wait-for-ci-and-pulld-review) for review evidence and repair ownership.

## Review queue across sessions

When asked to group decisions across sessions, [read the review queue](references/review-queue.md#read-the-queue).
Return the requested pull requests and skip backlog discovery.

## Discover

Run `scripts/discover-prs.sh` from this skill directory.

It returns every human-authored open PR in the allowed base repositories. Exclude GitHub Apps and bot accounts unless the user requests `--include-bots`.

For outside authors, flag missing review or repair approval. Triage cannot grant approval.

If discovery reaches GitHub's 1,000 result cap, report incomplete discovery.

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
