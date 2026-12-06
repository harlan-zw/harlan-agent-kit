# Pull request watching

Use the existing Service as the observer. Keep one submitting Agent responsible for the target.
The CLI streams stored state over an authenticated connection. It does not poll GitHub.
Use that stream for Review, Repair, and merge waiting. Reuse one subscription for the pull request.
Webhooks trigger the Service's existing repository reconciliation. Recovery polling covers missed deliveries.

## Connect

Use the Service's configuration file and dashboard credentials.
Never print the password. The CLI reads its password file.
On the Service host, use the loopback URL:

```bash
harlan-github-agent control watch-pr \
  --repository OWNER/REPOSITORY --number NUMBER \
  --config /home/harlan/.config/harlan-github-agent/config.yml \
  --url http://127.0.0.1:3210
```

From another host, use the configured Service URL.
Keep the authenticated watch route behind dashboard protection.
It does not use the public webhook route.

If the host lacks the executable, run the repository's CLI from the Harlan Agent Kit checkout:

```bash
pnpm --filter harlan-github-agent dev control watch-pr \
  --repository OWNER/REPOSITORY --number NUMBER \
  --config /home/harlan/.config/harlan-github-agent/config.yml \
  --url http://127.0.0.1:3210
```

The command writes changed states to stderr and one terminal JSON result to stdout.
It follows the pull request through later pushes and repairs. Read the returned head before acting.
The result includes current-head Tasks and the merge commit when GitHub supplies it.
While a Task is queued, events include the Dashboard's `agentStart` state.
`RestartRequested`, `Paused`, `WritesDisabled`, `ReserveReached`, and `CapacityUnavailable` explain Service start holds.
The stream reports `Available` when the hold clears, even if the Task stays queued.
Task eligibility and Agent slots still control when that Task starts.
A saved closure needs an exact GitHub confirmation before the command returns `Merged` or `Closed`.

## Wait for Review

For repeated Review waiting, add `--until review`:

```bash
harlan-github-agent control watch-pr \
  --repository OWNER/REPOSITORY --number NUMBER \
  --until review --timeout-seconds 1200 \
  --config /home/harlan/.config/harlan-github-agent/config.yml \
  --url http://127.0.0.1:3210
```

`Ready` requires current Revision evidence and a published Service Review outcome.
A skipped Review does not satisfy this mode.
After readiness, read terminal findings and complete the PR Skill's remaining checks once.
If the Review wait reaches its limit, apply [Review queue capacity](review-queue.md).
Never treat a timeout or connection error as an empty Queue or successful Review.

## Register Completion after manual merge

At the ready handoff for a Service-tracked pull request, use the same Control CLI connection:

```bash
harlan-github-agent control register-completion \
  --repository OWNER/REPOSITORY --number NUMBER
```

`Registered` means the Service keeps this request after the chat ends.
Use this handoff message.

> The Service will check delivery after you merge into the default branch. See the result under Take Ownership on the Board.

The Service follows later pushes to the pull request and checks the exact merge commit.
`NotEnabled` means the repository has no applicable Take Ownership policy.
Skip this command when `harlan-github-agent` does not track the repository.
Also skip it when `pr_review: false` or `take_ownership.enabled: false`.
If the Service returns a transient HTTP 502, retry once.
If the retry still returns HTTP 502 on a Pulld repository, note the error without blocking handoff.
If registration fails, report the reason and retain the existing handoff details.

## Wait for merge

After readiness, resolve the merge path under the PR Skill's [Auto merge contract](../../../references/auto-merge.md).
If the current head qualifies for automatic merge, keep a foreground watch through merge and Completion.
If only Harlan's merge decision remains, hand the pull request back and end the turn.
If Harlan requests an active wait for that decision, use a foreground merge watch.
Retain the exact target and delivery evidence for the next turn.
Use the Completion registration above for delivery checks after handoff.
Never start a background watch or promise an automatic chat wake-up.

The default stops at merge, closure, Dismissal, or actionable work without an active Service Task.
It keeps waiting while Service Review, Repair, or Publication owns the work.
`--until merged` waits through actionable findings. Use it only when Harlan wants that wait.
`--timeout-seconds` bounds the wait when required. Otherwise it has no time limit.

Run the command in the foreground and await its tool result.
While it runs, keep the original Agent turn active. Resume yielded shell sessions using the shell tool.
This watch cannot wake a chat whose turn already ended.

On `Merged`, use Take Ownership Completion for the returned pull request and merge commit.
Confirm applicable delivery stages before cleanup. Propose additional work without starting it.
On `ActionRequired`, inspect the returned reason and Tasks. Follow the existing repair authority.
On `Closed` or `Dismissed`, report the outcome. Do not delete unintegrated work.

## Recover

After a handoff, read the recorded target's current remote state when Harlan reports a merge or requests follow-up.
Confirm the merge commit before Completion. If the head changed, repeat the PR Skill's current-head checks.
Acquire the task's worktree claim before mutation. Preserve unintegrated work until integration is confirmed.

If the Service restarts or the connection drops, the watch reconnects by itself for up to 3 minutes.
Each reconnect writes one `reconnect` line to stderr and resumes from stored state.
If the watch then fails, run the same command again.
The initial event reads the Journal, so a merge during disconnection still returns immediately.
A pull request absent from the Journal receives one bootstrap reconciliation.
A pull request already closed before observation receives one exact GitHub read.
Established watches read only local state. More watchers do not create more GitHub observers.

If the command is unavailable, report the Service version or connection error.
Use the repository's existing Review process. Do not replace the watch with repeated `gh pr view` calls.
After the Service becomes available, resume the same target.
