# Model-Bump Ablation Evals

Run an ablation pass after a model upgrade to find Hooks and Skill sections that the new model no longer needs.

## Workflow

1. Plan a small targeted run for one Hook or Skill.

   ```bash
   pnpm eval:ablation --plan --component pr-lens --model claude-opus-5-6
   ```

   This command scans `harlan-agent-kit/evals/`, picks the cheapest matching cases (default: up to 4 cases), and prints matching baseline, candidate, and comparison commands with identical case filters, scaffold settings, and tool grants.

   The CLI accepts one glob or tag, not a list of cases. If no filter fits exactly, the plan lists the extra cases it runs.

   The planner matches an exact component name, a name prefix followed by a hyphen, or an exact tag.
   For shared or ambiguous names, set `tags: [component:pr, component:pr-lens]` in `case.yaml` or `prompt.md` frontmatter.
   Component tags override name matching. Only list components the case directly exercises.

2. Run the printed baseline command before making edits.

   ```bash
   claude plugin eval ./harlan-agent-kit --ablation none --no-publish --model claude-opus-5-6 --runs 1 --scaffold --allow-tools Bash Edit Write --tag component:pr-lens --json harlan-agent-kit/evals/results/ablation-pr-lens-baseline.json
   ```

3. Temporarily remove or trim the target Hook or Skill section in your Worktree.

4. Run the printed candidate command using the same case filter, scaffold mode, and tool grants.

   ```bash
   claude plugin eval ./harlan-agent-kit --ablation none --no-publish --model claude-opus-5-6 --runs 1 --scaffold --allow-tools Bash Edit Write --tag component:pr-lens --json harlan-agent-kit/evals/results/ablation-pr-lens-candidate.json
   ```

5. Run the printed comparison command.

   ```bash
   pnpm eval:ablation --baseline harlan-agent-kit/evals/results/ablation-pr-lens-baseline.json --candidate harlan-agent-kit/evals/results/ablation-pr-lens-candidate.json --component pr-lens
   ```

   Pass `--json` for machine-readable output. Pass `--min-delta <number>` to change the score threshold (default `0.05`).

6. Act on the verdict.

| Verdict | Meaning | Action |
| --- | --- | --- |
| `REMOVE` | No case regressed by `min-delta`, mean score held, and pass rate held. | Delete the Hook or Skill section. |
| `KEEP` | At least one case regressed by `min-delta`, mean score dropped, or pass rate dropped. | Keep the Hook or Skill section. |
| `MIXED` | At least one case improved and at least one regressed by `min-delta`. | Split or trim the section manually, then retest. |
| `INCONCLUSIVE` | At least one run failed, so the scores prove nothing. | Read the case errors, fix the cause, and run both evals again. |

## Cost and accuracy notes

- Generate both baseline and candidate commands from the same `--plan` output so tool grants, scaffold mode, and case filters match exactly.
- Keep targeted ablation runs to 2 to 4 cases with `--runs 1`, then confirm borderline `REMOVE` verdicts with `--runs 3`.
- Always pass `--no-publish` so temporary ablation reports stay local.
- Cases that grant `Bash` need a sandbox on the machine. On Linux, install `bubblewrap` and `socat` first.
- On the first run in a fresh checkout, accept the interactive trust prompt or pass `--trust-plugin` for non-interactive runs.
- Check the `Warnings` block before acting on a `REMOVE` verdict. If either run hit a cost ceiling or skipped paid graders, rerun those cases with a higher budget first.
- Compare only runs that used the same model. `pnpm eval:ablation` warns when `suite.modelOverride` differs between files.
