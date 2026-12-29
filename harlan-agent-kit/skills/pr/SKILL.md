---
name: pr
description: "Create or update a pull request from current work. Use automatically after finishing verified changes on an owned repository, when work should be branched, committed, pushed, submitted, shipped, or landed, and whenever a pull request title or description is written or revised."
license: MIT
---

## When to invoke

For a draft only, follow [Step 3](#step-3-build-pull-request-content) without publishing.
Before returning any body, check the template and copy the exact AI disclosure from Step 3.
Omit test counts and results. For a layout change, include a real screenshot or state what blocked capture.

For delivery, start here before branching, committing or pushing, even for one-line fixes and Markdown.
For existing work, verify branch ownership in Step 0 before resuming.
Every change needs a pull request. Never push directly to `origin/main`.
Markdown-only changes may skip code jobs after `changes` passes. Step 6 still applies.

## Gotchas

- **Never amend published commits.** CI and reviewers lose context. Fix forward with new commits.
- **Never `--force` push during a pull request.** Force pushing rewrites shared history. Use regular `git push` after new commits.
- **Never `--no-verify`.** If hooks fail, fix the underlying issue.
- **A newer base alone needs no commit.** Merge the base only when GitHub reports conflicts or branch protection requires an updated head, then rerun CI and Pulld review on the new head.
- **`gh pr merge` refuses a pull request that has a child.** Use `gh stack merge`. See [references/stacked-prs.md](references/stacked-prs.md) for stack merge and conflict repair.
- **Never move unknown changes.** Primary checkout changes may belong to another task. Copy only changes this task owns.
- **Avoid inline body quotes with `gh pr create` and `gh pr edit`.** Always pass the body via HEREDOC (`<<'EOF'`) or `--body-file`.
- **CI flakes vs real failures:** if the same check fails twice with different errors, treat it as flaky. Retry the failed CI job on the same head at most once.
- **Answer every review comment, work only what matters.** Run the [review threads](references/review-threads.md) sweep after each push. Fix blocking findings or defects you can prove. Reply once and resolve only allowed threads. Leave human Answered and Follow-up threads open.
- **Public text follows [comment voice](../../references/comment-voice.md).** Every comment and thread reply follows that full contract. The pull request description follows only its Never publish rule; `pull-request-summary` owns the rest.
- **Clean up the worktree after merge.** Run `wt remove` in Step 7 so orphaned worktrees do not accumulate.

## Step 0: Own a branch

```bash
git status --short
git branch --show-current
```

Before any edit, follow [worktree isolation](../../references/worktree-isolation.md). Keep the primary checkout clean and read-only on `main`. Mutate only in this task's `wt` worktree with a live claim.

Base independent work on `origin/main`, or stacked work on its parent ref. Read the absolute worktree `path` from `wt list --format=json` and use it for every later command.

If this task's changes already sit in the primary checkout, leave that checkout untouched. List every verified task-owned path. Export `git diff --cached --binary -- PATHS` and `git diff --binary -- PATHS` separately, apply the cached patch with `git apply --index`, apply the unstaged patch, and copy owned untracked files individually. Compare each source path with its destination before continuing. Never reset, clean, stash, or overwrite the primary checkout.

Never share a mutation worktree between tasks. Never use `wt switch --clobber`.

## Step 1: Detect state

Run in parallel:

```bash
git log main..HEAD --oneline
git diff main...HEAD --stat
gh issue list --state open --limit 20 --json number,title
gh pr list --state open --limit 20 --json number,title,headRefName,baseRefName
gh pr view --json number,title,body,url 2>&1
```

Determine the next step:

- No commits ahead of `main` and no uncommitted changes: tell the user and stop.
- Pull request exists: sync title and body, skip to Step 4.
- No pull request: continue to Step 2.

### Stacked work

Inspect open pull requests. If this change requires one of their diffs to build, pass, or make sense, it is stacked work. Base the branch on that pull request in Step 0 and target it in Step 5.

Related but independent work targets `origin/main`, even when it touches the same files. Read [references/stacked-prs.md](references/stacked-prs.md) for `gh stack` commands, banned commands, and repair steps.

## Step 2: Find related issues

Match open issue titles against the branch name and commit messages using keyword overlap. Include any issue number passed in `$ARGUMENTS`.

## Step 3: Build pull request content

Use [Conventional Commits](references/conventional-commits.md) for both the commit subject and PR title.
Use `type(scope): imperative description` under 70 characters with no trailing period. Name the affected area when clear.

**Effective template:** Check `.github/PULL_REQUEST_TEMPLATE.md`, `.github/pull_request_template.md`, and `docs/PULL_REQUEST_TEMPLATE.md`. If none exists locally, read `files.pull_request_template` from `repos/OWNER/REPO/community/profile`, fetch the returned `url`, fill that template, and append the AI disclosure. Use this fallback only when no template exists:

```markdown
### ❓ Type of change

- [ ] 📖 Documentation
- [ ] 🐞 Bug fix
- [ ] 👌 Enhancement
- [ ] ✨ New feature
- [ ] 🧹 Chore
- [ ] ⚠️ Breaking change

### 📚 Description

<!-- Explain why and what changed. -->

> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).
```

For a linked issue, prepend `### 🔗 Linked issue` with `Resolves #123` or `Related to #123` using its actual number.
Copy the AI disclosure exactly. Add `### ⚠️ Breaking Changes` and `### 📝 Migration` only when operators need them.

### Description rules

Load the installed Brundlefly `pull-request-summary` Skill before writing or revising the body. Use `~/.agents/skills/pull-request-summary/SKILL.md` in Codex, or the configured Skills directory in Claude or OpenCode. If missing, run `pnpm sync:skills` from Harlan Agent Kit. Stop publication if it cannot load; never substitute another rubric.

Supply the intended base, complete net diff, user intent, effective template, and current body on updates. Enforce these local rules:

- Preserve the effective template's required comments and sections.
- Omit all testing, verification and QA details, even when the prompt lists them. See [Verification comments](#verification-comments).
- Include measured benchmarks only. Never estimate a figure.
- Append the exact AI disclosure and preserve it on every rewrite. Refuse publication if missing or changed.
- Preserve author notes, attachments, and reviewer decisions outside the requested edit.
- When implementation made unprompted decisions affecting behavior, UX, or public API, list at most 5 with the main alternative considered. Skip mechanical changes.
- Include only artifacts selected in [Artifacts](#artifacts).

Re-read the remote body before an update and reconcile concurrent edits. For long user-facing or complex descriptions, polish with Brundlefly `im-part-human`, then recheck template and disclosure rules. Skip `im-part-human` on small or routine pull requests.

### Artifacts

Read [references/artifacts.md](references/artifacts.md). Attach only what the reviewer must see that the diff and description cannot show:

- Service Workers never publish. Follow the [Controller contract](../harlan-github-agent/references/controller-contract.md#safety-boundary) for every write, including attachments.
- Keep a single useful screenshot, short output or small table inline after the why and before the disclosure.
- Prefer GitHub's Artifacts tab for a walkthrough, a detailed comparison or a report that needs its own view.
- For visible changes, check whether the real app can run at the head.
  Before the disclosure, include a screenshot or name the observed blocker in the rendered description.
  For example, “Missing app dependencies prevented a screenshot.” Never use a diagram to replace a screenshot.
  Reserve [PR Lens](../pr-lens/SKILL.md) for hidden flow across boundaries.
  For a retry or handoff across modules, consult PR Lens before drafting. If the diff shows every branch, explain that in one line.
  If rendering fails, report why and omit the diagram.
- Skip routine proof. Never duplicate an artifact in a comment.

Keep the decision and any unresolved risk clear in the description even when readers cannot see the preview.

## Step 4: Verify

Keep intermediate commits local. For delegated work on one pull request, only the coordinator pushes.
Collect the agreed changes and resolve known failures before verifying the combined diff.

Run `check` before pushing (lint, typecheck, tests). Add `pnpm build` when the package publishes a build. Fix all failures first.

### Decide if it needs a review

Pulld has a daily limit. Each review that you save leaves room for a riskier change.
Make both choices before you open the pull request. They apply only where Pulld runs.

**Skip small, proven work.** Put this line in the description, above the AI disclosure:

```text
[skip review] Reason in a few words.
```

Skip only when every point holds:

- **Small:** at most 50 changed lines. Do not count tests or generated files.
- **Proven:** nothing that runs changed, or a test failed before the change and passes now.
- **Low stakes:** it changes no authentication, permissions, payments, secrets, SQL, stored data, migrations, public API, scheduled jobs, dependencies, CI, agent instructions or product claims.
- **Clear:** you have no doubt, and made no choice for Harlan to judge.

If one point fails or is unclear, let Pulld review the change. Small is not proof: small changes often hide defects.

- Never combine the line with `harlan-agent-auto-merge`. Only a review can start that merge.
- Keep the line when you rewrite the description. If the scope grows, remove it before you push.

**Stay a draft until you are done.** Pulld does not review drafts.
If you expect another push, or one request opens three or more pull requests, create each one with `--draft`.
Finish the work and pass CI. Then run `gh pr ready NUMBER` once. In a batch, start with the riskiest change.
Never hand back finished work as a draft.

## Step 5: Push and create or update

Push the verified commits together. Every intermediate push can cancel an active review and spend another review job.
For title or body changes alone, update the pull request in place and keep the current head.

```bash
git push -u origin HEAD
```

Save the Step 3 body in a temporary file.
For an existing pull request, run `gh pr edit NUMBER --title "TITLE" --body-file "$BODY_FILE"`.
Otherwise run `gh pr create --title "TITLE" --body-file "$BODY_FILE"`, with `--draft` when [Step 4](#decide-if-it-needs-a-review) says so.

For stacked work, pass `--base PARENT_BRANCH` to `gh pr create`, link with `gh stack link`, and open the description with `Stacked on #PARENT_PR.` Add `--attach PATH` for each local image referenced in the body.

Record the pull request URL. GitHub Actions (`pull_request` events) triggers **Pulld** automatically on every push to a ready pull request, using `.pulld.yaml` when present. Do not add a manual review-request label.

For a standalone PR with write authority, [publish the selected report](references/artifacts.md#publish-a-report) now. Repeat only with fresh evidence.

Run the [review threads](references/review-threads.md) sweep after each push so comments from other reviewers never wait silently.

### Auto-merge

Add `harlan-agent-auto-merge` only for changes needing no human judgement (dependency bumps, lockfile refreshes, formatting, generated files, or non-instruction Markdown). Never add it for source behavior, public API, configuration, CI workflows, authentication, payments, data handling, user-visible copy, or agent instruction Markdown (`SKILL.md`, `agent-context/`, `CLAUDE.md`, `AGENTS.md`, `GLOSSARY.md`, `REVIEW.md`, `.github` templates). When unsure, leave it off.

Read [auto-merge.md](../../references/auto-merge.md) for protected paths, merge risk, and exact conditions. Pulld and GitHub auto-merge complete the merge once `pulld / review` and required checks pass. Harlan repositories keep `autoMergeLabel: harlan-agent-auto-merge` in root `.pulld.yaml` per [pulld-defaults.md](../../references/pulld-defaults.md). Remove the label with `gh pr edit NUMBER --remove-label harlan-agent-auto-merge` if scope grows beyond safe changes.

### Verification comments

If a report already covers the evidence, skip the comment. Keep material gaps visible.

Keep routine checks (passing tests, fixtures, parser checks) in the session. Post a short, self-identified Agent comment only when concrete evidence or a gap materially affects the merge decision (for example, a migration rehearsal or real screenshot). Update that comment when evidence changes. On repositories Harlan does not maintain, draft the comment for the user instead. Follow [references/media.md](references/media.md) for verification media.

## Step 6: Wait for CI and Pulld review

[Record a local handoff](../pr-triage/references/review-queue.md#record-a-handoff) before returning a review decision or blocker.

Use Pulld for the **current head SHA**. Never reuse CI or review evidence from an older head.

1. Read the current head SHA and pull request URL: `gh pr view NUMBER --json headRefOid,url`.
2. Wait for GitHub Actions checks and `pulld / review` on `HEAD_SHA`:
   - On `github.com`, prefer `gh event listen` instead of polling (for verified private repositories, prefix with `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO`; for public repositories, the `gh` shim verifies public visibility via `agent-gh` first):
     ```bash
     gh event listen \
       --resource https://github.com/OWNER/REPO/pull/NUMBER \
       --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1,com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1,com.github.pull_request.merge_conflict.v1 \
       --timeout 15m
     ```
   - Earlier events are not replayed and each check suite sends its own event. Start `gh event listen` first, then read current runs (`gh run list --commit HEAD_SHA --limit 100`) and `gh pr checks` once after it prints the attach message, and re-read them after each event (or on exit status `8` timeout) until every required check and `pulld / review` completes.
   - Fall back to `run watch` only when `gh event listen` is unavailable (older `gh`, account not enabled for Event Streams, subscription limit reached, or non-`github.com` host):
     - Public repositories: `agent-gh run watch RUN_ID --repo OWNER/REPO --exit-status --interval 60 --compact`.
     - Verified private repositories: `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh run watch RUN_ID --repo OWNER/REPO --exit-status --interval 60 --compact`.
     - Never use GitHub's default 3-second polling interval or `gh pr checks --watch`. Keep one observer per run ID and record repository, head SHA, and run IDs in the session scratchpad.
   - For Markdown-only pull requests where code jobs skip beside `changes`, count skipped checks as passed.
   - Missing CI or required checks leave CI pending. Pulld alone cannot satisfy CI.
     Follow [missing CI runs](../adversarial-review/references/review-contract.md#missing-ci-runs) before restarting checks.
3. Read the Pulldemon decision for the current head, base commit and base branch.
   - For tracked repositories, use the [Service review watch](references/pull-request-watch.md#wait-for-review).
   - Otherwise use `resolvePullRequestReview` from `pulldemon` with the configured publisher and every page of issue comments.
     Require a completed `pulld / review` check from that publisher on this head. Pass it as `checkRun`.
   - Only a complete `ready` verdict with a successful check satisfies review. Verify CI and approvals separately.
   - For `review` or `delicate`, ask for maintainer review. For `dismiss`, stop for a decision on the change.
   - For `blocked`, inspect Pulldemon’s repair first. Keep the finding open until fresh evidence covers the new revision.
   - For a review that you [chose to skip](#decide-if-it-needs-a-review), or a documentation skip, do not wait for a verdict.
     Confirm that the Pulldemon comment names this skip and this head. CI must still pass, and an earlier blocker stays open.
     If Pulldemon refused the skip, wait for its review.
   - If the reader or evidence is missing, partial, conflicting, stale or skipped for another reason, link the run and report the gap.
     Never infer approval from labels, visible text, a green check alone or another agent’s assessment.
   - For a confirmed outage, use [Offline review](#offline-review). Leave collapsed follow-ups alone unless requested.
   - If the daily review budget is exhausted, link the deferred run. Never push or retry to bypass the limit.
   - Never request another review or repair through a comment unless the user asks.
4. Run the [review threads](references/review-threads.md) sweep for the current head to cover every unresolved inline thread and top-level review comment.
5. Handle CI failures and any repair that needs help.
   - Fix CI failures from `gh run view RUN_ID --log-failed`. After three failed repairs for one CI cause, ask the user.
   - Pulldemon owns review repairs. Never start a competing fix while a repair is queued, running or awaiting review.
   - For a blocked verdict, read `decision.repair`. If absent, the outcome is unknown. If `pushed`, follow the new commit.
   - If repair is disabled, ineligible or stopped, report why. Preserve the existing [mutation limits](../adversarial-review/references/mutation-authority.md).
   - For authorized manual fixes, reproduce each defect first. Collect known fixes for this revision in one new commit.
     Run focused checks and push once. If the remote head changed, reassess the fixes before pushing.
   - For a false positive or non-applicable finding, post one self-identified Agent comment with concrete evidence (or draft it on unowned repos) and ask the user whether to override or rerun `@pulld review`.
   - Count review-driven repair pushes by this Agent across the entire pull request (every reviewer counts). Stop after three pushes and report remaining blocking findings to the user.
   - After any push, restart Step 6 from step 1 for the new head SHA.

If a repository does not run Pulld (no `.github/workflows/pulld*.yml` and no `pulld / review` check run), verify CI and available reviewers, and report that Pulld review was unavailable.

### Offline review

Use this path only when the trusted run for this head confirms an offline daemon or paused review lane.
Keep Pulld offline. Do not post commands, request a rerun or wait for a daemon.
Busy, pending, failed, missing or stale results do not qualify. A neutral check alone proves nothing.
An existing verdict, blocking finding, requested change or required review still applies.

After CI and the thread sweep, inspect the complete diff and [use Pulldemon to assess confidence](references/offline-review.md).
Record the base, head, verdict, reason, risk, confidence, policy minimum and supporting evidence.

- **Stop handoff** for `Reject`, `Blocked`, `Pending` or `Unproven`. Report the reason. Confidence cannot override the verdict.
  If proof is missing or confidence is low, get independent review before reassessing. Keep unresolved blockers open.
- **Skip a separate review** only for `Fast` or `Review` with `Contained` risk and confidence at or above the policy minimum.
  Require a trusted author, direct proof and no protected paths, sensitive changes or remaining doubts.
- **Get independent review** for `Delicate`, low or unknown confidence, risk above `Contained`, or any failed skip condition.
  Respect any requirement for human review.
  Use a fresh read-only reviewer for this exact revision. Follow [adversarial review](../adversarial-review/SKILL.md).
  If review cannot run, report pending. Never review your own work as the independent reviewer.

Recheck the head and base before handoff. Repeat the decision if either changed.
When independent review is required, verify it covered both commits. A matching head alone cannot prove that.
If the reviewed base is unknown or changed, keep handoff pending until the reviewer checks the new diff.
If Pulld reports a verdict for this revision, use it.
Report that Pulld was offline and explain the decision. Never present a skip as approval or publish a Ready status for it.
This choice grants no merge authority. Keep [merge requirements](../adversarial-review/references/mutation-authority.md#merge-authority) and automatic merge rules unchanged.

### Hand back the ready pull request

Require passing current-head CI, including valid Markdown skips, and no silent or blocking threads.
Require a passing Pulld verdict, a completed offline decision or a confirmed skip. Distinguish a handoff for human review from permission to merge.
For a skip, say that nobody reviewed the change, and why. A skip is not approval and grants no merge authority.

Check [auto-merge.md](../../references/auto-merge.md). If the current head qualifies for automatic merge, keep a foreground wait until merge (on `github.com`, start `gh event listen --resource https://github.com/OWNER/REPO/pull/NUMBER --event com.github.pull_request.state.changed.v1 --timeout 15m` first and read current merge state once after it attaches and again after each event, or use [pull request watching](references/pull-request-watch.md) when `harlan-github-agent` tracks the repo), then apply [take-ownership](../take-ownership/SKILL.md) in Completion mode for the merge commit.

If only Harlan's merge decision remains:

- When `harlan-github-agent` tracks the repository with `take_ownership` enabled, register [Completion after manual merge](references/pull-request-watch.md#register-completion-after-manual-merge). Skip registration when untracked or when `take_ownership.enabled: false`. On a transient HTTP 502, retry once; if it persists, note the error and hand back without blocking.
- Save repository, pull request number, URL, head SHA, branch, and absolute worktree path in the session scratchpad.
- List open threads waiting on human reviewers or drafts waiting on Harlan, plus Follow-up threads resolved.
- Release this task's live worktree claim while idle, report readiness with the pull request link, and end the turn. Never start a background watch.

When Harlan reports a merge or requests follow-up, read remote state first. Confirm the merge commit before running [take-ownership](../take-ownership/SKILL.md) in Completion mode. If still open and the head changed, restart Step 6.

## Step 7: Cleanup

After merge (or when the user says "finish"), remove the worktree:

```bash
wt remove BRANCH_NAME
```

`wt remove` removes the worktree and deletes the local branch only when integrated. Never use `--force` or `--force-delete`.

## Related Skills

- `../adversarial-review/SKILL.md` owns standalone adversarial reviews.
- `../take-ownership/SKILL.md` wraps this workflow through delivery and smoke verification.
