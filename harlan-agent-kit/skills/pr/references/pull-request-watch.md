# Pull request watching

Use the Service Control API for tracked pull requests. Watch GitHub Actions separately for CI.

On `github.com`, use `gh event listen` to follow CI and pull request events.

```bash
gh event listen \
  --resource https://github.com/OWNER/REPO/pull/NUMBER \
  --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1,com.github.pull_request.merge_conflict.v1 \
  --timeout 15m
```

`gh event listen` prints CloudEvent JSON lines to stdout and status messages to stderr, and exits with status `8` on timeout. Pass `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO` for verified private repositories; on public repositories the `gh` shim verifies repository visibility through `agent-gh` before attaching. Earlier events are not replayed and events can be delivered more than once, so start the listener first and read current checks (`agent-gh run list --commit HEAD_SHA` for public repositories) once after attach and again after each event. Fall back to `agent-gh run watch --interval 60 --compact` (or `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh run watch --interval 60 --compact` on private repositories) only for non-PR workflow runs or when Event Streams is unavailable.

## Wait for review

```bash
harlan-github-agent control watch-pr --repository OWNER/REPOSITORY --number NUMBER --until review --timeout-seconds 600
```

Only this mode asks the Service to read Pulldemon’s result from GitHub.
It checks once per minute while waiting and starts over on a changed revision.
`Ready` covers review only. Check CI, approvals and merge authority separately.
For `ActionRequired`, open the linked evidence and follow [Step 6](../SKILL.md#step-6-wait-for-ci-and-pulld-review).
A timeout leaves review unresolved. Never start a replacement reviewer.

## Connect

Use the Service configuration file and dashboard credentials. Never print the password; the CLI reads its password file. On the Service host, use the loopback URL:

```bash
harlan-github-agent control watch-pr \
  --repository OWNER/REPOSITORY --number NUMBER \
  --config /home/harlan/.config/harlan-github-agent/config.yml \
  --url http://127.0.0.1:3210
```

From another host, use the configured Service URL behind dashboard protection. If the host lacks the executable, run from the Harlan Agent Kit checkout:

```bash
pnpm --filter harlan-github-agent dev control watch-pr \
  --repository OWNER/REPOSITORY --number NUMBER \
  --config /home/harlan/.config/harlan-github-agent/config.yml \
  --url http://127.0.0.1:3210
```

The command writes state changes to stderr and one terminal JSON result to stdout. It follows later pushes and returns the merge commit when GitHub supplies it. A saved closure requires an exact GitHub confirmation before returning `Merged` or `Closed`.

## Register Completion after manual merge

At the ready handoff for a pull request where `harlan-github-agent` tracks the repository with `take_ownership` enabled, use the same Control CLI connection:

```bash
harlan-github-agent control register-completion \
  --repository OWNER/REPOSITORY --number NUMBER
```

`Registered` means the Service checks delivery after merge. Use this handoff message:

> The Service will check delivery after you merge into the default branch. See the result under Take Ownership on the Board.

The Service follows later pushes and verifies the exact merge commit. `NotEnabled` means the repository has no applicable Take Ownership policy.

Skip this command when `harlan-github-agent` does not track the repository or when `take_ownership.enabled: false`. If the Service returns a transient HTTP 502, retry once. If the retry still returns HTTP 502, note the error and hand back without blocking.

## Wait for merge

An empty CI run list for the head is not a pass. Follow [missing CI runs](../../adversarial-review/references/review-contract.md#missing-ci-runs) first.

If the daemon is offline or the review lane is paused, follow [Offline review](../SKILL.md#offline-review).
An offline handoff cannot start an automatic merge watch. Recheck the latest run before waiting.
After CI and `pulld / review` pass, resolve the merge path under [Auto merge](../../../references/auto-merge.md).

- If the current head qualifies for automatic merge, keep a foreground watch through merge and Completion.
- If only Harlan's merge decision remains, hand the pull request back and end the turn.
- If Harlan requests an active wait for merge, use a foreground merge watch.

Run the watch command in the foreground and await its tool result while the Agent turn stays active. Never start a background watch or promise an automatic chat wake-up.

The default stops at `Merged`, `Closed`, or `ActionRequired`. Pass `--until merged` only when Harlan wants to wait through actionable findings. Pass `--timeout-seconds` when a time bound is required.

- On `Merged`: run Take Ownership Completion for the returned pull request and merge commit. Verify delivery stages before cleanup.
- On `ActionRequired`: inspect the returned reason and follow existing repair authority.
- On `Closed`: report the outcome and preserve unintegrated work.

## Recover

After a handoff, read remote state when Harlan reports a merge or requests follow-up. Confirm the merge commit before Completion. If the head changed while still open, restart Step 6 of the `pr` Skill. Acquire the worktree claim before mutation.

If the Service restarts or drops the connection, the watch reconnects for up to 3 minutes and resumes from stored state. If it still fails, run the command again. Established watches read only local state.

If the Control CLI is unavailable, use `gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.state.changed.v1 --timeout 15m` on `github.com`, or report the error and inspect GitHub directly on demand. Do not replace the watch with a polling loop of `gh pr view` calls.
