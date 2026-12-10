# Model-Bump Ablation Evals

Run an ablation pass after a model upgrade to find Hooks and Skill sections that the new model no longer needs.

## Workflow

1. Save a baseline JSON run on the target model.

   ```bash
   claude plugin eval harlan-agent-kit --ablation none --no-publish --scaffold --allow-tools Bash Edit Write --model claude-opus-5-5 --runs 1 --json harlan-agent-kit/evals/results/baseline.json
   ```

2. Plan a small targeted run for one Hook or Skill.

   ```bash
   pnpm eval:ablation --plan --component pr-lens --model claude-opus-5-5
   ```

   This command scans `harlan-agent-kit/evals/` and picks the cheapest matching cases (default: up to 4 cases, lowest turns and grader cost first).

3. Temporarily remove or trim the target Hook or Skill section in your Worktree.

4. Run the printed `claude plugin eval --no-publish` command to save the candidate JSON.

   ```bash
   claude plugin eval harlan-agent-kit --ablation none --no-publish --model claude-opus-5-5 --runs 1 --scaffold --allow-tools Bash Edit Write --case '{pr-artifacts-ui-change,pr-lens-multi-module,pr-lens-no-diagram-for-typo}' --json harlan-agent-kit/evals/results/ablation-pr-lens-candidate.json
   ```

5. Compare the baseline and candidate files.

   ```bash
   pnpm eval:ablation --baseline harlan-agent-kit/evals/results/baseline.json --candidate harlan-agent-kit/evals/results/ablation-pr-lens-candidate.json --component pr-lens
   ```

   Pass `--json` for machine-readable output. Pass `--min-delta <number>` to change the score threshold (default `0.05`).

6. Act on the verdict.

| Verdict | Meaning | Action |
| --- | --- | --- |
| `REMOVE` | No case regressed by `min-delta`, mean score held, and pass rate held. | Delete the Hook or Skill section. |
| `KEEP` | At least one case regressed by `min-delta`, mean score dropped, or pass rate dropped. | Keep the Hook or Skill section. |
| `MIXED` | At least one case improved and at least one regressed by `min-delta`. | Split or trim the section manually, then retest. |

## Cost and accuracy notes

- Keep targeted ablation runs to 2 to 4 cases with `--runs 1` before confirming borderline `REMOVE` verdicts with `--runs 3`.
- Always pass `--no-publish` so temporary ablation reports stay local.
- On the first run in a fresh checkout, accept the interactive trust prompt or pass `--trust-plugin` for non-interactive runs.
- Check the `Warnings` block before acting on a `REMOVE` verdict. If either run hit a cost ceiling or skipped paid graders, rerun those cases with a higher budget first.
- Compare only runs that used the same model. `pnpm eval:ablation` warns when `suite.modelOverride` differs between files.
