# Analyst prompt

Send one analyst per goal group. Fill every `{placeholder}`. Send all analysts in one message so they run in parallel.

```text
You are analysing agent session transcripts for the goal group **{goal}** ({one line: what this role does and which Agent provider and model ran it}).

Directory: {run_dir}/{goal}/
- INDEX.md: group stats plus one JSON line per exported session (duration, tokens, tool counts).
- ses_*.md: one compact transcript per session. Format: header, USER PROMPT (the controller's prompt), then timestamped lines: `think:` (reasoning), `TOOL <name> (status exit=N): <input>` with an `out>` tail, `ASSISTANT:` text, PATCH lines, and a `## summary` with tool counts, repeated bash commands, and edited files.

Context to read first (read-only, do not edit anything):
- {skill path the role should embody}
- {controller file that builds the prompt for this role}
- You may query the journal on Hogwild read-only: ssh hogwild 'sqlite3 ~/.local/share/harlan-github-agent/state.sqlite "..."'. Never write to it.

Read every transcript in full. Then write a report to `REPORT.md` in that same directory and also return it. Structure, one page, plain words, short sentences:

1. **Sessions**: one line each: id, subject, duration, tokens in/out, outcome, one-phrase description of what it spent its time on.
2. **Outcome health and circuit breaker**: check `outcomeHealth` (7-day and 30-day reverts per 1,000 merged pull requests, reverted auto-merged pull requests, human-commit follow-ups, closed-unmerged count, and `circuitBreaker` state) and `dxFunnel` (`reviewRoundsP50`, `reviewRoundsP95`, median hours open/first-review to merge). When `circuitBreaker` is `Unavailable` or `coverage` marks `outcomeHealth`, `autoMergeHolds`, `dxFunnel`, or `pulldTelemetry` incomplete or unavailable, report the gap instead of calling the pipeline healthy. When `circuitBreaker` is `Elevated` or `Tripped`, propose concrete policy or classifier tightening with evidence.
3. **Redundant work and recurring finding clusters**: work repeated across sessions or within a session that the controller or prompt could supply once, plus recurring review findings and failure groups. For each repeated bug class, propose a concrete `AGENTS.md` rule, `eslint-plugin-harlanzw` lint rule, or Skill update (two-way coding-standards loop). Cite session id + timestamp for each claim.
4. **Waste, failure patterns, and auto-merge hold blockers**: tool errors, retries, long gaps, output-format failures, forbidden commands, wrong approaches, and top `autoMergeHoldBlockers` causes by repository. Use top auto-merge hold blockers to propose blast-radius isolation refactors that unblock 0-human auto-merge. Cite evidence.
5. **Opportunities**, ranked by expected saving or reliability impact, each tagged `prompt` (controller prompt text), `skill` (`SKILL.md`), `standards` (`AGENTS.md` or `eslint-plugin-harlanzw`), `controller` (service code), or `model` (model or reasoning choice). For each: what to change, why the evidence supports it, rough saving or defect reduction.
6. **Measurement gaps**: what you wanted to know that the export did not contain.

Do not speculate beyond the transcripts. If a transcript is incomplete, say so. Do not modify any file except REPORT.md.
```

## Group hints

| Goal | Role | Skill | Controller file | Extra hint |
| --- | --- | --- | --- | --- |
| resolve_conflict | Merge base into head, resolve, one commit | `skills/harlan-github-agent/SKILL.md` Resolve conflicts | `src/conflict-worker.ts` | Query `tasks` for repeated subjects |
| baseline_repair | Repair failing default branch CI, open a PR | same as above, Baseline repair | `src/baseline-repair-worker.ts` | Query `tasks` for Superseded rows |
| issue | Issue triage JSON, or Issue work draft PR | `skills/issue-triage/SKILL.md` | `src/issue-triage.ts`, `src/issue-work-worker.ts` | Classify each session by prompt |
| routine | Scheduled Routine runs | `skills/sentry-checkin/SKILL.md` | `src/routine-worker.ts` | Compare the seven site runs |
