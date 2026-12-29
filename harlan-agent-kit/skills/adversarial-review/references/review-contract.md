# Review evidence

## Adversarial review

Review the entire base-to-head diff and its surrounding code. Disprove correctness where possible.

When a follow-up push only addresses open comments, adds no risk or scope, and touches no Protected path, focus verification on the new diff and its direct callers. Review the full base-to-head diff again when a push adds risk, widens scope, or touches a Protected path.

Check:

- Behavior against the linked issue and PR description.
- Every image in the PR description and in comments by the PR author, with visual inspection for UI defects.
- Boundary inputs, malformed data, empty states, and unexpected ordering.
- Error propagation, silent catches, partial writes, retries, and cleanup.
- Security boundaries, secrets, injection, authorization, and unsafe parsing.
- Data loss, concurrency, race conditions, idempotency, and rollback behavior.
- Public API compatibility, types, exports, runtime targets, and migrations.
- Performance regressions on hot or scaling-sensitive paths.
- Tests that would fail before the change and cover realistic regressions.
- Documentation for user-visible behavior.
- Code comments against `../../../references/code-comments.md`.
- Repository architecture and local instructions.

Do not report style preferences. Record credible defects with an impact score from 0 to 100.
Group repeated instances of one bug class into one pattern-level finding. Cite one representative location and list sibling locations in the proof. Flag the bug class once instead of repeating one finding per line.
Score harm if merged unfixed. Consider likelihood, affected users, blast radius, and reversibility.
Scores help the reader prioritize findings. They never authorize repair or change Pulldemon’s decision.
Use 81 to 90 for common broken paths or wrong results without a practical workaround.
Use 91 to 100 for credible data loss, security bypass, or broad outage.
Use 0 to 80 for limited, recoverable defects. Log their proof without starting Repair.

Treat a clearly labelled `Before` image as historical evidence. Verify the current head before recording a finding.

### Missing CI runs

CI never passes on an empty check set.
A dropped GitHub webhook leaves the same empty set as a repository with no CI.
On 2026-12-02 a GitHub Actions incident fired no run for nuxt-modules/sitemap#764.
The empty set read as passed, the pull request got `READY`, and it merged untested.

- If the head has no GitHub Actions check run, CI is `Pending`.
- Runs of the review itself, such as `Pulld` and `pulld / review`, are not CI. Leave them out of this count.
- If any context that the base branch requires has no check run or status on the head, CI is `Pending`. This applies to contexts from every app.
- If the ruleset read fails, CI is `Pending`. The required contexts are unknown, so a green check cannot prove the rest ran.

Read the required contexts for the base branch. Rulesets and classic branch protection can both require them:

```bash
agent-gh api repos/OWNER/REPO/rules/branches/BASE --paginate \
  --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
agent-gh api repos/OWNER/REPO/branches/BASE --jq '.protection.required_status_checks.contexts // []'
```

Classic branch protection can hide its contexts from a token without admin access.
An empty answer from the second read does not prove that the branch requires no context.

Compare them with the check run names and status contexts on the head:

```bash
agent-gh api repos/OWNER/REPO/commits/HEAD_SHA/check-runs --paginate --jq '.check_runs[].name'
agent-gh api repos/OWNER/REPO/commits/HEAD_SHA/status --jq '.statuses[].context'
```

For a private repository, use `HARLAN_AGENT_GITHUB_PRIVATE=OWNER/REPO gh api` instead.

### Start missing CI again

Only the [pr Skill](../../pr/SKILL.md) may use this procedure during delivery. Private review only reports missing CI.

If the head still has no GitHub Actions run 15 minutes after the push, start CI again. Do not apply a verdict label.

- **Owned head branch:** if [mutation authority](mutation-authority.md) permits a push, push an empty commit with `git commit --allow-empty -m "ci: rerun checks"`. Then review the new head.
- **Fork head branch:** do not push to it. Ask the maintainer to close and reopen the pull request. The `Pending` Status line names this step.

Keep the outcome `PENDING` until the new runs report.
Start CI again only once for each pull request.
If the new head also has no Actions run, the repository workflows may not run for this change.
Report the gap and leave the merge decision to a person.
