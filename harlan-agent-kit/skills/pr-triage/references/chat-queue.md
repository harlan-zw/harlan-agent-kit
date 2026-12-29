# One review queue across Codex chats

Keep the handoffs local. They identify who should act. They grant no authority to review, repair, publish or merge.

## Record a handoff

The chat that opened the pull request owns delivery. Other chats follow it.
Use the coordinating chat ID for work delegated to a subagent.
If ownership is unclear, follow and flag the gap. Never guess from a mention or assign two chats to repair it.

Save one private JSON file per pull request and chat under `~/scratch/codex-review/`.
Keep every linked batch in the same file. Preserve the owner role when the same chat adds a batch.
Replace only your own file atomically.
Use the exact URL and full head and base commit IDs you checked. Do not copy customer data or review bodies.

~~~bash
# Set the verified repository, number, stable chat ID, batches, commits, decision and protected paths first.
(
  set -eu
  umask 077
  dir="$HOME/scratch/codex-review"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.handoff.XXXXXXXX")
  jq -n --arg url "$url" --arg chat "$chat" --arg head "$head" --arg base "$base" \
    --argjson batches "$batches" --arg decision "$decision" --argjson paths "$paths" \
    '{url:$url,chat:$chat,batches:$batches,headRefOid:$head,baseRefOid:$base,role:"owner",decision:$decision,protectedPaths:$paths}' > "$tmp"
  key=$(printf '%s\n' "$url" "$chat" | sha256sum | cut -d' ' -f1)
  mv "$tmp" "$dir/$key.json"
)
~~~

Use a JSON list of short batch names. Supply `[]` for work without batches.
For a follower, set `role` to `follow` and omit `decision` and `protectedPaths`.
For an owner, give the exact decision or blocker in one line. Supply protected paths as a JSON array.
Use an empty array only after checking the diff. Keep wording review separate from the merge decision.
When the revision changes, replace the old handoff only after checking the new revision.

## Read the queue

Use the handoffs for the requested work. If no scope was given, use all outstanding handoffs.
Collect each distinct URL once. Include any explicitly requested pull requests without handoffs.
Read each with `agent-gh pr view "$url" --json url,headRefOid,baseRefOid,state,mergeCommit`.
For verified private repositories, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh`.
For a failed lookup, include `{"url":"<requested URL>","state":"UNAVAILABLE"}`. If the public token fails, stop. Never reuse an older snapshot.

From the Skill directory, run this with the selected handoff files as arguments.
Set `snapshots` to a fresh JSON array file.

~~~bash
node --experimental-strip-types scripts/review-queue.ts "$@" < "$snapshots"
~~~

Treat the output as routing information. Recheck CI, Pulldemon, review threads and protected paths before presenting any decision.
If evidence changed, show the current blocker. Never carry a previous sign-off across revisions.
Group related decisions. Show one row per pull request with its link, revision, owner, followers, batches and next action.
Keep missing owners and conflicting claims visible. Resolve ownership before any repair.

After a confirmed merge, the owner checks delivery once for the merge commit.
Link that result to all listed batches. Keep blocked deliveries visible.
After reporting delivery or closure, retire only the matching handoffs. Leave newer revisions and unrelated files alone.
