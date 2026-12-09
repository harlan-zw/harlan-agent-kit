---
name: pr
description: "Create or update a pull request from current work. Use automatically after finishing verified changes on an owned repository, when work should be branched, committed, pushed, submitted, shipped, or landed, and whenever a pull request title or description is written or revised."
license: MIT
---

Create or update a pull request for the current branch. Idempotent -- safe to run at any stage.

## No direct pushes

Every change opens a pull request. Markdown is no exception: a Skill or instruction file changes agent behaviour in every repository, and a README change still earns a review. Never push to `origin/main` directly.

A Markdown-only pull request runs no CI where workflows filter Markdown at the event. Where a `changes` job skips the other jobs, it reports one passed `changes` check and skipped checks. A skipped check counts as passed. In both shapes the review is the whole gate, so treat the review outcome as the check.

## When to invoke

Invoke on intent, not on phrasing. If the next command you are about to run is `git switch -c`, `git commit`, `git push`, or `gh pr create`, stop: this skill owns that sequence. Run it instead of the raw commands.

None of these are reasons to skip it:

- **The user never said "PR".** Once a fix is written and verified, "fix", "ship it", "land this", or a bare "yes" all mean land it. The trigger list in the description is examples, not a required wording.
- **The change is small.** A one-line fix or a docs edit still needs the repo's template, the AI disclosure, a body with no verification section, and green CI. Size changes none of that.
- **Invoking costs a turn.** Rewriting a hand-made PR body costs more, and a PR pushed without Step 4 can fail CI in front of a reviewer.
- **You already ran the git commands.** Then a PR exists and is probably wrong. Re-enter here anyway -- Step 1 detects the existing PR and Step 5 syncs it in place.

Running the git and `gh` commands by hand is the failure mode this skill exists to prevent.

## Gotchas

- **Never amend published commits** -- CI and reviewers lose context. Always fix-forward with new commits.
- **Never `--force` push** during a PR -- rewrites shared history. Use `git push` (regular) after new commits.
- **A newer base alone needs no pull request commit.** If strict branch protection requires an updated head, use the repository's normal update path.
  Restart CI and Review for the resulting head. Otherwise merge the base only when GitHub reports merge conflicts.
- **Never `--no-verify`** -- if hooks fail, fix the underlying issue.
- **`gh pr merge` refuses a pull request that has a child** -- GitHub asks for the stack merge. Use `gh stack merge`, and expect a child to turn CONFLICTING when its parent squash merges alone. Repair steps in [references/stacked-prs.md](references/stacked-prs.md).
- **Never move unknown changes** -- primary checkout changes may belong to another task. Copy only changes this task owns.
- **`gh pr create` fails silently with bad body** -- always use HEREDOC for the body, never inline quotes.
- **CI flakes vs real failures** -- if the same check fails twice with different errors, it's flaky. If same error, it's real. Don't retry flakes more than once.
- **CodeRabbit reviews can be noisy** -- fix security and correctness findings you can show. Style suggestions and nitpicks get one Follow-up reply. Resolve only bot threads outside the Service.
- **Answer every review comment, work only what matters** -- the [review threads](references/review-threads.md) sweep gives each one Fixed, Answered, or Follow-up.
  Change code only for a finding above 80/100 or a defect you can show. Give everything else one Follow-up reply.
  Resolve Answered and Follow-up threads only when the reviewer is a bot outside the Service.
  Leave human Answered and Follow-up threads open for the reviewer. Keep every Service finding thread open during automatic sweeps.
  Never resolve a Service finding thread above 80/100 yourself. The Service resolves it when a later Review clears it.
  Never resolve a Logged thread whose Repair was selected. Resolving it cancels that Repair.
- **Public words follow the [comment voice](../../references/comment-voice.md) contract.** Every comment this Skill posts follows all of it, including thread replies and verification comments.
  The description follows only its Never publish rule: no paths from your own run, raw tool errors, or tokens. `pull-request-summary` still owns the description rubric.
- **Worktree cleanup** -- if you forget `wt remove`, orphaned worktrees accumulate. Clean up after merge.

## Data Storage

Track PR history for reference across sessions:

```bash
# After creating/updating a PR, log it
echo "$(date -I) $(git branch --show-current) PR_URL" >> "${CLAUDE_PLUGIN_DATA}/pr-history.log"
```

Read previous PRs when context is useful (e.g., finding related PRs, avoiding duplicate work).

## Step 0: Own a Branch

```bash
git status --short
git branch --show-current
```

Before any edit, follow the [worktree isolation contract](../../references/worktree-isolation.md). It provides the atomic live-agent claim used below.

Keep the primary checkout read only. Mutate only in this task's `wt` worktree with a live claim.
Use `origin/main` for independent work, or the intended parent ref for stacked work.
Read the absolute worktree `path` from `wt list --format=json` and use it for every later command.
The shared contract owns creation, acquisition, renewal, and cleanup.

If this task's changes already exist in the primary checkout, leave that checkout untouched. List every verified task-owned path. Export `git diff --cached --binary -- PATHS` and `git diff --binary -- PATHS` separately. Apply the cached patch with `git apply --index`, then apply the unstaged patch. Copy owned untracked files individually. Compare every owned source path with its destination before continuing. Never reset, clean, stash, or overwrite the source checkout.

Never share a mutation worktree between tasks. Never use `wt switch --clobber` to resolve a path collision.

## Step 1: Detect State

Run IN PARALLEL:

```
Bash: git log main..HEAD --oneline
Bash: git diff main...HEAD --stat
Bash: gh issue list --state open --limit 20 --json number,title
Bash: gh pr list --state open --limit 20 --json number,title,headRefName,baseRefName
Bash: gh pr view --json number,title,body,url 2>&1
```

Determine what exists:
- **No commits ahead of main** and **no uncommitted changes** -> nothing to do, tell user
- **PR exists** -> we're syncing title/body, skip to Step 4
- **No PR** -> creating fresh, continue to Step 2

### Stacked work

Read the open pull requests. If this change does not build, pass, or make sense without one of their diffs, it is stacked work: base the branch on that pull request in Step 0 and target it in Step 5.

Related but independent work is not stacked work. It targets `origin/main`, even when it touches the same files or closes a sibling issue. Independent pull requests merge in parallel; a stack merges in order and every child waits for its parent.

[references/stacked-prs.md](references/stacked-prs.md) has the `gh stack` commands, the ones this skill bans, and the merge and repair steps.

## Step 2: Find Related Issues

From the last 20 open issues, match titles against the branch name and commit messages. Use keyword overlap -- no need to be exact. If `$ARGUMENTS` contains an issue number, include that directly.

## Step 3: Build PR Content

See [references/conventional-commits.md](references/conventional-commits.md) for commit format rules.

**Title:** Conventional commit format -- `feat:`, `fix:`, `docs:`, `chore:`, etc. Under 70 chars. Use scopes where
appropriate (e.g., `feat(auth):`, `fix(ui):`).

**Use the repo's effective template if it has one.** Check `.github/PULL_REQUEST_TEMPLATE.md`, `.github/pull_request_template.md`, and `docs/PULL_REQUEST_TEMPLATE.md`. If none exists locally, read `files.pull_request_template` from `repos/OWNER/REPO/community/profile`. This resolves inherited templates from the owner's `.github` repository. Fetch the returned `url`, fill that template, and add only the required AI disclosure. Only use this fallback when the community profile has no template:

```markdown
### 🔗 Linked issue

Resolves #NUMBER
<!-- or "Related to #NUMBER" if not a full fix -->

### ❓ Type of change

- [ ] 📖 Documentation
- [ ] 🐞 Bug fix
- [ ] 👌 Enhancement
- [ ] ✨ New feature
- [ ] 🧹 Chore
- [ ] ⚠️ Breaking change

### 📚 Description

<!-- why this is needed, then 1 to 2 sentences on what changed -->

> 🤖 AI disclosure: [Harlan Agent Kit](https://github.com/harlan-zw/harlan-agent-kit) modified this description. [My AI open-source policy](https://harlanzw.com/blog/ai-in-open-source).
```

Reproduce that block character for character, including every emoji. Do not restyle it per repo.

Add `### ⚠️ Breaking Changes` and `### 📝 Migration` only when the change actually breaks or needs an operator step. Migration text is for the person running it: the command, the ordering constraint, and what it cannot recover.

### Description gate

Load the installed Brundlefly `pull-request-summary` Skill before writing or revising the body.
Use `~/.agents/skills/pull-request-summary/SKILL.md` in Codex.
Use the configured Claude Skills directory or OpenCode's configured Skill paths in those providers.
If it is missing, run `pnpm sync:skills` from Harlan Agent Kit, then load it.
Stop publication if the Skill cannot load. Do not substitute a second description rubric.

Supply the intended base, complete net diff, user intent, effective template, and current body when updating.
Add these local description requirements:

- Use the effective template and preserve its required comments and sections.
- Omit verification, testing, and QA sections or mentions. Apply the [verification comment rule](#verification-comments).
- Add Breaking Changes and Migration sections only when the operator needs them.
- Include relevant measured benchmarks. Never invent or estimate a figure.
- Append the exact AI disclosure from Step 3. Preserve it on every rewrite.
  Refuse publication if the disclosure is missing or changed.
- Preserve author notes, attachments, and reviewer decisions outside the requested edit.
- Include only the artifacts the [Artifacts](#artifacts) step chooses. Most pull requests carry none.

Use the returned body only after its description checks pass.
Resolve required-input gaps before publishing dependent text.
This Skill retains title rules, branches, commits, publication, CI, and Review.
Re-read the remote body before an update. Reconcile concurrent edits before replacing it.

### Artifacts

Before writing the description, decide what the reviewer needs to see. Read [artifacts](references/artifacts.md).
Ask what the reviewer must see that the diff and the description do not show. Choose from that answer, never from file or module counts.

- A visible result gets screenshots of the real app at the head, never a PR Lens diagram. Never invent UI to get a capture.
- Data or control that crosses modules, services, or stores, with no visible result, may get one PR Lens view. Author it with the [pr-lens skill](../pr-lens/SKILL.md).
- Everything else gets nothing.
- If the real app cannot show the change, skip the screenshot. Say so in one line and attach nothing.

Artifacts that show the result go in the description, after the why and before the AI disclosure. Never in a trailing comment.

For a long user-facing or complex pull request description, load the installed Brundlefly `im-part-human` Skill to polish the prose.
Preserve the Description gate, template, and disclosure, then recheck those rules after prose edits.
Skip `im-part-human` on small or routine pull requests.

## Step 4: Verify

Run `check` before pushing (lint, typecheck, tests). Add `pnpm build` when the package publishes a build. Fix any failures before proceeding.

## Step 5: Push & Create or Update

```bash
# Push if remote is behind
git push -u origin HEAD
```

**If PR exists** -> update it:
```bash
HARLAN_AGENT_PR_SKILL=1 gh pr edit NUMBER --title "TITLE" --body "$(cat <<'EOF'
BODY
EOF
)"
```

**If no PR** -> create it:
```bash
HARLAN_AGENT_PR_SKILL=1 gh pr create --title "TITLE" --body "$(cat <<'EOF'
BODY
EOF
)"
```

For stacked work, add `--base PARENT_BRANCH` to `gh pr create`, then link it with `gh stack link` as the reference says: it only appends to the top of a stack. Open the description with `Stacked on #PARENT_PR.` Read [references/stacked-prs.md](references/stacked-prs.md) before either command.

Add `--attach PATH` for each local image the body references: a screenshot, or a PR Lens view such as `.pr-lens/<view>-dark-<hash>.svg`. GitHub CLI rewrites the Markdown path to the uploaded asset.

Record the pull request URL. Continue to Step 6 after creation or update.
After each push, run the [review threads](references/review-threads.md) sweep without waiting for the Service. Other reviewers can comment before Review ends, and an untracked repository has no Service Review.
Log the URL to `${CLAUDE_PLUGIN_DATA}/pr-history.log`.

First check whether Pulld manages the repository.
A repository uses Pulld when `.github/workflows/pulld*.yml` exists.
A `<!-- pulld:overview:pr-<N> -->` comment or `pulld / review` check run also confirms Pulld.
When Pulld manages the repository, do not add `harlan-agent-review`.
GitHub Actions `pull_request` events trigger Pulld automatically.

For an Agent-submitted pull request in a repository tracked by `harlan-github-agent`, decide whether it needs `harlan-agent-review`.
Read the Selection mode from `harlan-github-agent control status` (`.state.selectionMode`).
In `auto` mode the Service reviews every pull request that changes a non-prose path, so add no label.
Prose paths are `.md`, `.mdx`, `.txt`, `LICENSE*`, `CHANGELOG*`, and `docs/`. `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, and files under `.github/`, `.claude/`, `.codex*/`, or `agent-context/` are not prose.
A Skill's `references/` Markdown is prose, so a change to it alone needs the label.
Add the label only when the mode is `manual`, or when every changed path is prose and classification could skip Review.
If the control CLI fails, add the label. A missing Review costs more than two label events.
Each label add and its consume write two events to the pull request's Activity panel.
With or without the label, read the matching Service Item with its authenticated `/api/items/pull-request-status?repository=OWNER%2FREPO&number=NUMBER` endpoint.
If it returns `dismissed: true`, leave the request label unset and report the Dismissal to Harlan.
A Dismissal survives new head commits.
If this step just created the pull request, a 404 can mean the Service has not observed it yet.
Add the Review request label, then wait for exact Item status before any fallback Review.
For an existing pull request, retry a 404 after the next Service observation.
Report a continuing 404 as missing Service state. For other responses, require `dismissed: false` before adding the label.
If the label is absent, create it with `gh label create harlan-agent-review --color 8250df --description "Requests automated Review and repair"`.
Then add it to the pull request:

```bash
HARLAN_AGENT_PR_SKILL=1 gh pr edit NUMBER --add-label harlan-agent-review
```

Record the UTC time of this Review request for the current head SHA in the session scratchpad, with or without the label.
Reset that time after every later push that changes the head.
Do not add the label to an outside contributor's pull request. Never treat the label as a Review outcome.

### Let the agent merge it

`harlan-github-agent` reviews every pull request it tracks. Add `harlan-agent-auto-merge` when the change holds no judgement, and the service merges it after a `READY` review:

- comments or wording inside non-Markdown files, with no behaviour change
- Markdown that nothing executes: a README, docs, or a blog post
- dependency bump or lockfile refresh
- formatting, lint autofix, or generated file refresh
- changelog or version bump

Never add the label to a change a reviewer must judge: source behaviour, public API, configuration, CI workflow, authentication, authorization, payments, data handling, or user-visible copy. Markdown an agent reads as instructions counts as source behaviour: Skills, `agent-context/`, `CLAUDE.md`, `AGENTS.md`, `GLOSSARY.md`, and `.github` templates. When unsure, leave it off. A missing label costs one human merge. A wrong label ships an unreviewed change.

Read [references/auto-merge.md](../../references/auto-merge.md) for the exact conditions. A repository whose service block sets `auto_merge.pull_requests: every` needs no label; the service merges every trusted pull request there after a `READY` review at that repository's minimum confidence.

```bash
gh label create harlan-agent-auto-merge --color 0e8a16 --description "Lets harlan-github-agent merge this after a READY review" 2>/dev/null || true
gh pr edit NUMBER --add-label harlan-agent-auto-merge
```

Pass `--label harlan-agent-auto-merge` to `gh pr create` instead when the label already exists. Remove it with `gh pr edit NUMBER --remove-label harlan-agent-auto-merge` when the pull request grows past the change it was added for.

### Verification comments

Keep routine verification in the session. This includes fixture runs, documentation examples, parser checks, and passing tests.
Post only evidence or concerns that give a reviewer a concrete reason to change the merge decision.
The information must add to what the PR and CI already show.
If the effect on that decision is unclear, keep the evidence in the session.

A migration rehearsal against restored data can show whether a backfill is safe.
A manual authorization check or real screenshot can resolve a material concern.
For a concern, name the observation or gap in verification.
Explain why it matters and what the reviewer needs to decide.

On a repository the user owns or maintains, put the evidence in one short, self-identified Agent comment.
Update that comment if its evidence changes. On another repository, show the draft to the user.

### Screenshots and video

Images in the description follow [artifacts](references/artifacts.md). Evidence in a verification comment follows [media](references/media.md).

## Step 6: Wait for CI and Review

When Pulld manages the repository, follow [Pulld review](#pulld-review) instead of the Service comment flow.
For a tracked pull request, use [pull request watching](references/pull-request-watch.md) for repeated waiting.
The Control CLI subscribes to Service events. Do not create a GitHub polling loop.

Keep ownership after submitting or updating the pull request. Complete this step for the **current head SHA**.
Green CI alone does not finish an Agent-submitted pull request tracked by `harlan-github-agent`.
If the Service controller publishes the pull request from an implementation Agent's result, that Agent returns first.
The controller owns Review, Repair, and this wait; waiting inside its implementation Task would stop Review from starting.

1. Read the current head SHA with `gh pr view NUMBER --json headRefOid --jq .headRefOid`.
2. Wait for GitHub Actions check runs. Use `gh run list --commit HEAD_SHA --limit 100` to find this head's runs.
   Keep one observer for each repository and run ID. Reuse its foreground shell session after tool yields.
   For public repositories, use `agent-gh run watch RUN_ID --repo OWNER/REPO --exit-status --interval 60 --compact` for each pending run.
   Then confirm every applicable run passed.
   For verified private repositories, scope each `gh run watch` with `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO`.
   Pass `--interval 60 --compact` there too. Never use GitHub's default three-second interval.
   Write the repository, head SHA, run IDs, and observer sessions to the task receipt.
   If interrupted, read each saved run once, then resume only unfinished runs. Do not restart completed stages.
   Do not use `gh pr checks --watch` while Review is queued; the service's own check run can keep it waiting.
   A Markdown-only pull request may have no check runs, or only skipped ones beside `changes`. Confirm that its workflows exclude the changed paths. Count a skipped check as passed.
3. Read the trusted `harlan-github-agent` marked comment and matching Review outcome label.
   Read issue comments with `gh api repos/OWNER/REPO/issues/NUMBER/comments --paginate`.
   Match `<!-- harlan-agent-kit:pr-triage -->` and `<!-- reviewed-sha: HEAD_SHA -->`.
   Trust only the GitHub App or a repository owner, member, or collaborator, as the [review contract](../adversarial-review/references/review-contract.md) requires.
   A `Reviewing`, `Queued`, or `Repair` Status line means Review has not finished. Comments written before the Status line say `REVIEWING` or `QUEUED`. Older pull requests may still carry `harlan-agent-review-required`, which means the same.
   `harlan-agent-review-skipped` does not satisfy an Agent-submitted pull request. Confirm the Review request was recorded and wait for Review.
   The service may consume the request label before it posts the outcome.
   If Review is Queued, or no current-head Task appears, check capacity and elapsed time before waiting again.
   Respect a trusted paused, stopped, or cancelled Review. Do not start another review for that head.
4. Read every finding in the terminal comment. Then run the [review threads](references/review-threads.md) sweep for the current head.
   It lists every unresolved review thread and every top-level review comment. The REST comment list cannot show which threads are resolved.
   Report Service finding threads for the disposition and Task ownership checks below. The sweep grants no Repair authority.
   Give each other item one response: Fixed, Answered, or Follow-up. After a fix, reply on its thread with the fixing commit, then resolve it.
5. Read each scored finding from `/api/reviews?repository=OWNER%2FREPO&pull_request=NUMBER`.
   Leave findings at 80/100 or below Logged. Never change code for them.
   Keep every Service finding thread open during automatic sweeps, as [review threads](references/review-threads.md) describes.
   Link unchecked or unknown Repair controls in the hand-back so Harlan can select or explicitly dismiss them.
   A selected Repair stays with the Service. List selected Repairs and fixes awaiting Service verification in the hand-back.
   Keep authorized Repair work moving until fixed or blocked by an exact boundary.
   If the resolution is `Dismissal`, report the BLOCKED outcome and ask Harlan to decide whether to Dismiss the pull request.
   Do not repair or request another Review for a Dismissal finding.
   Act on findings with resolution `Repair`. If the service owns a current-head Repair Task, let it finish before editing.
   This includes `Queued`, `Running`, and `Publishing` Tasks. If its Queue is saturated, hand off to that durable Task.
   Otherwise reproduce the finding, fix it in this task's worktree, run focused checks, commit, and push.
   The next Service Review resolves the finding's thread when the finding clears. Confirm that it did.
   If a finding is false positive or not applicable, post one self-identified Agent comment naming the finding, its classification, and concrete evidence.
   That comment cannot change the service outcome. Ask Harlan to decide whether to dismiss or rerun the Review.
   Do not change the marked comment or Review outcome label yourself. A `BLOCKED` outcome remains blocked until the service publishes a new outcome.
6. After a push by the submitting Agent, check the targeted Service Item endpoint for Dismissal again.
   If dismissed, report it and stop. Otherwise record a new Review request time for the new head.
   Add `harlan-agent-review` for the new head only under the Step 5 conditions. The Service consumes it per head. Then restart at step 1.
   A Service Repair commit keeps its own Approval; do not add the label for that commit.
   Never reuse CI or Review evidence from the old head SHA.
   Report success only when current-head CI passes or is correctly absent, the current-head Service Review is `READY` or a stopped Service Review has a completed subagent assessment, and the review threads sweep finds no silent item.
   If a finding remains `BLOCKED` after an evidence-backed false positive or not applicable comment, report that outcome and the comment link.

Count review-driven repair pushes by this submitting Agent across the entire pull request.
A fix for any reviewer's thread counts, not only Service findings.
After three, stop Agent-authored refinements and report remaining findings above 80/100 to Harlan.
Do not reset the count because a new head commit starts a new Review. CI repair attempts keep their separate limit below.
At that limit, do not start another fallback subagent Review.
If an active Service Review Task owns the current head, hand off to that Task.
If its Review is stopped, report the stopped Review and outstanding human decision. Never wait for a cancelled Task.

### Pulld review

When Pulld manages the repository, do not use the Service watch CLI or Service comment markers.
Detect Pulld from `.github/workflows/pulld*.yml`, a `<!-- pulld:overview:pr-<N> -->` comment, or a `pulld / review` check run.

1. Read the current head SHA as in step 1 above.
2. Watch the `Pulld` workflow run and `pulld / review` check run with `agent-gh run watch`.
   For private repositories, scope `gh run watch` with `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO`.
3. Read issue comments for `<!-- pulld:overview:pr-<N> -->` with `<!-- pulld:reviewed-sha:<HEAD_SHA> -->`.
   Trust only comments authored by `harlan-github-agent[bot]`, `im-brundlefly`, or `github-actions[bot]`.
4. Read the verdict line:
   - Treat `🟢 Ready` or `⚪ Delicate` with 0 blocking findings as Review passed.
   - Treat `🟠 Blocked` as findings requiring repair.
   - Leave collapsed `<details>` follow-ups untouched unless the user requests them.
5. Run the [review threads](references/review-threads.md) sweep for the current head.
6. After a repair push, restart from step 1 for the new head SHA.

Report success only when current-head CI passes or is absent, Pulld Review passes, and no review thread is silent.

### Review queue capacity

If Review is queued or its current-head Task is missing, read and follow [Review queue capacity](references/review-queue.md).
That Reference owns the capacity snapshot, fallback thresholds, exact-head stop, and independent subagent assessment.
Never delegate fallback Review before its stop and authority checks pass.
A stopped exact-head Review stays stopped. Report the independent assessment separately from Service `READY`.

Fix CI failures from the failing check logs (`gh run view RUN_ID --log-failed`).
Use new commits, never amend published commits. After three failed repairs for one cause, ask the user for guidance.
If the service cannot publish Review, report the exact blocker and keep the pull request open.
For a repository the service does not track, use CI and the available reviewers; state that automated Review was unavailable.

Reply to other reviewers only as [review threads](references/review-threads.md) allows.
On a repository Harlan owns or maintains, post its self-identified Agent replies without approval.
On any other repository, draft each reply and show the exact text to Harlan. Do not post or resolve.

### Hand back the ready pull request

An active Service implementation Task returns to its controller instead of waiting here.
After current-head CI and Review pass, resolve the merge path using the [Auto merge contract](../../references/auto-merge.md).
Check enabled policy, labels, and the current-head Merge risk verdict against that contract.
If the current head qualifies for automatic merge, use [pull request watching](references/pull-request-watch.md) in the foreground.
Keep the turn active until merge, actionable work, closure, or Dismissal.
On `Merged`, apply `../take-ownership/SKILL.md` in Completion mode for the returned target and merge commit.
Verify required delivery and smoke stages before cleanup.
On `ActionRequired`, follow existing repair authority, then reassess the current head and merge path.
If automatic merge cannot progress, report the exact blocker. Preserve the target and unintegrated work.

After current-head CI and Review pass, check whether only Harlan's merge decision remains.
If so, hand the pull request back.
Register [Completion after manual merge](references/pull-request-watch.md#register-completion-after-manual-merge) before ending the turn when `harlan-github-agent` tracks the repository.
Skip `harlan-github-agent control register-completion` when `harlan-github-agent` does not track the repository.
Also skip it when `pr_review: false` or `take_ownership.enabled: false`.
If `harlan-github-agent` returns a transient HTTP 502, retry once.
If the retry still returns HTTP 502 on a Pulld repository, note the error and hand back without blocking.
Record the repository, number, URL, head SHA, branch, and absolute worktree path in the session scratchpad.
Retain current-head CI and Review evidence, remaining findings, and required delivery stages with that target.
List each review thread that stays open, with its link. These are Service findings above 80/100 that wait for verification, human threads that wait for their reviewer, and drafts that wait for Harlan.
List the Follow-up threads you closed.
Report readiness and the pull request link, then end the turn.
Preserve unintegrated work. Release this task's live worktree claim while no mutation is active.
The Service runs registered Completion checks. The submitting Agent still owns any later repair or cleanup.
Do not start a background watch or promise an automatic chat wake-up.

If Harlan requests an active merge wait, use [pull request watching](references/pull-request-watch.md) in the foreground.
Keep that turn active while the watch runs. Stop the watch if Harlan ends the wait.

When Harlan reports a merge or requests follow-up, resume the recorded target and read its current remote state.
Confirm the merge commit before applying `../take-ownership/SKILL.md` in Completion mode for this exact pull request.
Verify required delivery, reconcile records, clean task-owned Git state, and report remaining work.
If it remains open, compare the current head with the recorded head before reusing evidence.
If the head changed, restart Step 6. Acquire the worktree claim before any mutation.
If actionable work remains, use the existing repair and publication rules.
If it is closed or dismissed, report that outcome and preserve unintegrated work.

## Step 7: Cleanup (after merge or user says "finish")

If the PR was created from a worktree (Step 0), clean up:

```bash
wt remove BRANCH_NAME
```

`wt remove` removes the worktree. It deletes the local branch only when the branch is integrated. Never use `--force` or `--force-delete` to bypass this check.

## Related review skill

This skill owns PR creation, metadata, CI monitoring, and review feedback repair.

`../adversarial-review/SKILL.md` exclusively owns the automated adversarial review outcome and marked bot status. Do not create or update that status here.

`../take-ownership/SKILL.md` wraps this workflow when one agent owns the current work through delivery verification.
