# Review threads

Leave no review comment silent. Give every unresolved review thread and every top-level review comment one response: Fixed, Answered, or Follow-up. Write every reply to the [comment voice](../../../references/comment-voice.md#thread-replies) contract.

Run this sweep after every push to the pull request, and again before calling the pull request ready or handing it back.

## Work only what matters

The sweep prevents silent comments. It does not require implementing every suggestion.

- Fix a finding only when Pulld marks it blocking or when you can prove the defect with a failing command, test, or reproduction.
- Close low-value bot threads outside Pulld (style, wording, nitpicks) with one Follow-up reply, then resolve the thread.
- Never change code or push a commit for a low-value thread.
- Each fix commit counts toward Step 6's limit of three review-driven pushes.

## Who may post

- On a repository Harlan owns or maintains, post the self-identified Agent replies below and resolve allowed threads. No approval is needed.
- On any other repository, draft each reply in the session and show Harlan the exact text. Do not post or resolve.

## 1. List every item

`agent-gh` cannot read thread resolution state (`pr view --json` omits review threads, REST review comments lack `isResolved`, and `agent-gh` refuses raw GraphQL). The `github-read-routing` Hook allows `gh api graphql` only with `-X POST`. Use Harlan's `gh` credentials only for the pull request you deliver; use `agent-gh` for every other public read.

```bash
query='query($owner: String!, $repo: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id isResolved isOutdated path line
        root: comments(first: 1) { nodes { fullDatabaseId url author { login } body } }
        latest: comments(last: 100) { totalCount nodes { fullDatabaseId author { login } body } } } } } } }'
gh api graphql -X POST --paginate -f query="$query" -f owner=OWNER -f repo=REPO -F number=NUMBER \
  --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | .root.nodes[0] as $root
    | {thread: .id, comment: $root.fullDatabaseId, author: $root.author.login, comments: .latest.totalCount,
       pulld: ($root.body | test("<!--\\s*(pulld:|review-finding:)")),
       replies: [.latest.nodes[] | select(.fullDatabaseId != $root.fullDatabaseId)
         | {author: .author.login, first: (.body | split("\n")[0] | .[0:120])}],
       outdated: .isOutdated, path, line, url: $root.url, first: ($root.body | .[0:300])}'
```

`replies` holds the last 100 replies, and `comments` counts all comments in the thread. Read the full body of each item before choosing a response. An outdated thread still needs a response because the comment may still apply after code moved.

An Agent reply comes from the login printed by `gh api user --jq .login` and starts with `🤖 Harlan Agent Kit Agent:`. Count a reply as the thread's response only when both match. If the last reply is an Agent reply and the thread is still open, resolve it again only when this session saw its resolve command fail; otherwise a reviewer reopened it, so read it again and respond.

List top-level reviews and comments. For a verified private repository, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh` instead of `agent-gh`.

```bash
agent-gh api repos/OWNER/REPO/pulls/NUMBER/reviews --paginate \
  --jq '.[] | select(.body != "") | {author: .user.login, state, commit: .commit_id, url: .html_url, first: (.body | .[0:200])}'
agent-gh api repos/OWNER/REPO/issues/NUMBER/comments --paginate \
  --jq '.[] | {author: .user.login, url: .html_url, first: (.body | .[0:200])}'
```

Skip the pull request author's own comments, the Pulld overview comment (`<!-- pulld:overview:pr-<N> -->`), and non-actionable status bots (such as preview or bundle size reports). Answer a top-level review body from another reviewer once, even if posted on an older head (CodeRabbit puts outside-diff notes and nitpicks in its review body).

## 2. Pulld finding threads

Pulld owns the inline finding threads it opens and tracks them across pushes.

- **Blocking findings:** reproduce and fix them in this task's worktree, push a new commit, and let the next `pulld / review` run verify the fix.
- **False positives or non-applicable findings:** reply with concrete evidence and ask Harlan whether to override or rerun `@pulld review`.
- **Collapsed `<details>` follow-ups in the overview comment:** leave them untouched unless the user asks to address them.
- **Resolution rule:** do not auto-resolve Pulld finding threads or any legacy `<!-- review-finding: ... -->` thread during an automatic sweep. Let the next `pulld / review` pass clear verified findings.

## 3. Every other item

| Response | When | Reply | Resolve |
| --- | --- | --- | --- |
| Fixed | Blocking finding, or a defect you can prove | `🤖 Harlan Agent Kit Agent: fixed in [abc1234](https://github.com/OWNER/REPO/commit/FULL_SHA): CHANGE.` Name what changed in one clause. | Yes |
| Answered | Comment is wrong or does not apply | `🤖 Harlan Agent Kit Agent: EVIDENCE. Not changed.` Lead with proof in one or two sentences. | Bot thread only |
| Follow-up | Everything else | Say where the work went: `🤖 Harlan Agent Kit Agent: tracked in #NUMBER.` or `🤖 Harlan Agent Kit Agent: not changed in this pull request: REASON.` Never post a bare "optional follow-up, not changed". | Bot thread only |

Push the fixing commit before linking it. Use the short SHA as link text and the full SHA in the URL. Leave human reviewer threads open after Answered or Follow-up so the reviewer decides whether the answer is enough.

If a bot already marked its comment addressed and resolved the thread (for example, CodeRabbit's "✅ Addressed in commit"), do not reply again. Post at most one reply per thread.

Reuse the thread IDs and comment IDs fetched in section 1. Before replying or resolving, save the full root comment (including `body` and `user.type`) to a scratch file. For a verified private repository, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh` instead of `agent-gh`.

Set `PR_SKILL_DIR` to the absolute directory of the installed `pr` Skill. The [automatic resolution check](../scripts/can-resolve-thread.ts) reads that REST JSON and the response classification. It refuses empty bodies, unknown response classifications, and protected finding markers. Answered and Follow-up require `user.type` equal to `Bot`; never infer bot identity from a login.

Post the reply before checking resolution permission, because human Answered and Follow-up threads still need their reply. A nonzero exit from `can-resolve-thread.ts` leaves the thread open; never bypass it after a read failure.

Set `RESPONSE` to `Fixed`, `Answered`, or `Follow-up`, and `REPLY` to the matching table reply:

```bash
ROOT_COMMENT=~/scratch/review-thread-COMMENT_ID.json
agent-gh api repos/OWNER/REPO/pulls/comments/COMMENT_ID > "$ROOT_COMMENT" && \
gh api -X POST repos/OWNER/REPO/pulls/NUMBER/comments/COMMENT_ID/replies \
  -f body="$REPLY" && \
pnpm exec node --experimental-strip-types "$PR_SKILL_DIR/scripts/can-resolve-thread.ts" "$RESPONSE" < "$ROOT_COMMENT" && \
gh api graphql -X POST \
  -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }' \
  -f id=THREAD_ID --jq .data.resolveReviewThread.thread.isResolved
```

Preserve `COMMENT_ID` (`fullDatabaseId`) as a full decimal string; never convert it to a 32-bit integer or JavaScript number. `THREAD_ID` is the `PRRT_` ID from section 1. The resolve mutation prints `true` on success.

If a read, reply, or resolve fails, leave the thread open and report the error. A denied resolution check is expected for human Answered and Follow-up threads; do not post another reply. Never retry a failed command with different credentials or tools.

Answer top-level review items in one comment linking each item:

```bash
gh pr comment NUMBER --repo OWNER/REPO --body '🤖 Harlan Agent Kit Agent: ...'
```

## 4. Check the result

Confirm from the section 1 snapshot and command results that every remaining unresolved thread is one of these:

- a Pulld finding thread awaiting the next `pulld / review` verification or maintainer decision
- a thread whose resolve call failed and that the hand-back reports
- a human reviewer's thread waiting on that reviewer
- on a repository Harlan does not maintain, a thread whose drafted reply waits for Harlan

Re-run section 1 only if a reply or resolve failed, or if new review activity arrived during a long session.

Every top-level item from another reviewer must have an Agent answer or a draft. Put exact draft text in the hand-back and report counts: Fixed, Answered, Follow-up, waiting, and drafted.
