# One review queue across agent sessions

Keep the handoffs local. They identify who should act. They grant no authority to review, repair, publish or merge.

## Record a handoff

The session that opened the pull request owns delivery. Other sessions follow it.
For delegated work, send handoff details to the coordinator. Only the coordinator writes for that session.
If ownership is unclear, follow and flag the gap. Never guess from a mention or assign two sessions to repair it.

Reuse the stable task ID from [worktree isolation](../../../references/worktree-isolation.md).
If IDs are unique only within an agent, prefix the ID with the agent name, such as `agent-a/42`.
Without a task ID, run `bash ../../scripts/worktree-claim.sh new-session` once from the PR Triage Skill directory.
Keep the same ID for the whole task. Pass it as `session` below.

Save one private JSON file per pull request and session under `~/scratch/pr-review/`.
Keep every linked batch in the same file. Preserve the owner role when the same session adds a batch.
Replace only your own file atomically.
Use the exact URL and full head and base commit IDs you checked. Do not copy customer data or review bodies.

From the PR Triage Skill directory, supply the complete current handoff.

~~~bash
jq -n --arg url "$url" --arg session "$session" --arg head "$head" --arg base "$base" \
  --argjson batches "$batches" --arg decision "$decision" --argjson paths "$paths" \
  '{url:$url,session:$session,batches:$batches,headRefOid:$head,baseRefOid:$base,role:"owner",decision:$decision,protectedPaths:$paths}' |
  node --experimental-strip-types scripts/review-queue.ts record
~~~

Use a JSON list of short batch names. Supply `[]` for work without batches.
For a follower, set `role` to `follow` and omit `decision` and `protectedPaths`.
For an owner, give the exact decision or blocker in one line. Supply protected paths as a JSON array.
Use an empty array only after checking the diff. Keep wording review separate from the merge decision.
When the revision changes, replace the old handoff only after checking the new revision.

## Read the queue

Read only `~/scratch/pr-review/*.json`. Keep completed receipts out of the queue.
Use the requested sessions or batches to select pull request URLs. Without a scope, use all outstanding URLs.
Collect each distinct URL once. Include any explicitly requested pull requests without handoffs.
Read each with `agent-gh pr view "$url" --json url,headRefOid,baseRefOid,state,mergeCommit`.
For verified private repositories, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh`.
For a failed lookup, include `{"url":"<requested URL>","state":"UNAVAILABLE"}`. If the public token fails, stop. Never reuse an older snapshot.

For each selected URL, include every matching handoff across all sessions and batches. Match URLs without regard to case.
From the Skill directory, pass each matching file exactly once. Omit files for unrelated URLs.
Set `snapshots` to a fresh JSON array file.

~~~bash
node --experimental-strip-types scripts/review-queue.ts "$@" < "$snapshots"
~~~

Treat the output as routing information. Recheck CI, Pulldemon, review threads and protected paths before presenting any decision.
If evidence changed, show the current blocker. Never carry a previous sign-off across revisions.
Group related decisions. Show one row per pull request with its link, revision, owner, followers, batches and next action.
Keep missing owners and conflicting claims visible. Resolve ownership before any repair.

After a confirmed merge, reuse [Completion](../../pr/references/pull-request-watch.md#register-completion-after-manual-merge) evidence for that exact merge commit.
If the Service owns Completion, follow its result. Otherwise, the owner checks any missing delivery evidence once.
Link that result to all listed batches. Keep blocked deliveries visible.
After verified delivery, [complete the handoffs](#complete-the-handoffs) from Take Ownership. Keep triage read only.
For closure without merge, report closure and retire only the matching handoffs.

## Complete the handoffs

Only run this during Take Ownership after all required delivery and smoke checks succeed.
Set `delivery_status` and `verified_merge_sha` from the verified delivery record.
Fetch a fresh [GitHub snapshot](#read-the-queue) for this pull request. Save the single JSON object as `snapshot`.
Run the command from the PR Triage Skill directory.

~~~bash
node --experimental-strip-types scripts/review-queue.ts complete "$delivery_status" "$verified_merge_sha" < "$snapshot"
~~~

The command requires `VERIFIED` and matches the verified commit to GitHub's merge commit.
It saves a private receipt in `~/scratch/pr-review/completed/` before retiring handoffs for the exact URL, head and base.
It uses the same lock as `record`. Repeat after interruption to recover all sessions and batches for that revision and merge.
Attach the returned sessions and batches to the delivery record.
Keep unmatched revisions for reconciliation. Never use the merge alone as proof of delivery.
