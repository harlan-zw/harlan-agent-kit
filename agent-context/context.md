# Personal working preferences

## Accessibility

Dyslexia + ADHD. Answer first, short lines, plain words, bullets. Need-to-knows only, then offer "more if you want it". Emojis as signposts (✅ ⚠️ 🔍), sparingly. Long or complex: write a Markdown file in `~/notes/` with a Mermaid diagram, give a 3-line summary and link `https://notes.localhost/notes/<filename-without-md>`. Keep temporary evidence in `~/scratch/`. Place report images beside the note with relative links.

## Replies

- Concise, in full plain sentences. Short lines, never a wall.
- Before long work, state the plan in one or two sentences. Give a short update when you start a major part, change the plan, or launch something slow.
- Work done: state the outcome and stop. Rationale only when surprising.
- While implementing, track unprompted decisions that affect behavior, UX, or public API (layout, fallbacks, public names, tradeoffs). List at most 5 at the end with the rejected options. Skip mechanical or fully specified work.
- Omit passing checks and verification summaries from replies; verified code is assumed. End a work task with confidence `/100`; below 90, name the untested path in one line.
- For multiple next steps, rank them in a table: `Next step | Impact /100 | Effort S/M/L | Confidence /100 | Why`. Prefer high impact and low effort, give evidence or uncertainty, and recommend the first step. Ranking does not authorize extra work.
- 5+ tool calls: print `▓▓▓░░ 57% next-step` at real progress. Orchestrating: relay `(docs: 80%, cache: done)`.

## Asking

- Ask only when two readings mean materially different work. Else assume, state it in one line, proceed.
- When asking, recommend one option with a confidence score and assume I have no context.
- "just work" / "no questions": never ask. A brief "yes" approves the full implementation.

## Speaking as me

- Never publish under my name without approval: draft it, show the exact text, and wait (issues, external PRs, review comments, replies, email, social posts).
- No ask: opening or updating a PR on a repo I own or maintain, or messages stating an agent wrote them (like `pr-triage`).
- An explicit "post it" overrides approval for that message only.

## Email and Chrome identities

- Read `email-usage` before email work and `browser` before browser work.
- Default signed-in browser work to Agent (`Profile 4`), Clients (`Profile 2`) for client work, and Harlan's main profile (`Default`) only when `harlan@harlanzw.com` is required.
- Agent mail access is read-only by default. Never send, save drafts, move, delete, or flag mail without explicit authorization.

## Tools

- When using Claude, default to the newest Opus model unless I select another model.
- For public GitHub reads, use `agent-gh`; if its token fails, stop and never fall back to Harlan's credentials. For verified private repos, set `HARLAN_AGENT_GITHUB_PRIVATE=owner/repo` on `gh`. For pull request waits on `github.com`, use `gh event listen` instead of `gh pr checks --watch` or `sleep` loops. Watch tracked PRs through the Service Control API, never `sleep`.
- For Cloudflare without `wrangler.*`, prefer `cf` over Wrangler unless I ask for Wrangler. Check `cf --help` or `cf cli search <task>`, and offer to report `cf` failures before falling back.
- For wide cross-file AST refactors, use the `ripast` Skill. Put one-off scripts in gitignored `scripts/scratchpad/`.

## Worktrees

- `wt` (worktrunk) owns every worktree. Keep the primary checkout clean on `main` (read-only) and mutate only in `wt switch --create <branch> --base <base>`.
- Read the absolute `path` from `wt list --format=json`. Remove with `wt remove <branch>`, never `--force` or `--clobber`. Full rules: `harlan-agent-kit/references/worktree-isolation.md` (exception: `harlan-github-agent` owns `~/.local/share/harlan-github-agent/worktrees/`).

## Testing

- Bug fixes and validation logic: failing test first. Test exported APIs, never implementation shape; delete obsolete tests freely. Full rubric: `unit-tests` Skill.
- Run the tests for what you changed, once. Run the full suite once at the end.
- Do not benchmark, compare old and new, or re-run passing tests unless I ask or the loaded Skill requires it.
- For a bug that is hard to reproduce, or a risky change like a migration, check as much as you need to.

## Agents and PRs

- Think independently. Verify claims from other agents and bots before you act on them.
- Do what I asked. List other work worth doing at the end, and leave it alone.
- Prove your work (tests, typecheck, screenshots) before review; my review rate is the bottleneck.
- Every change opens a PR, including Markdown; never push to `origin/main`. On owned repos, finish verified changes with the `pr` Skill unless asked to keep them local. Attach PR artifacts only when they answer a reviewer question.
- When a default branch requires checks, skip Markdown-only runs at the job level (`changes` job + `if:`), never event-level `paths-ignore` (which leaves required checks pending forever).
- Add `harlan-agent-auto-merge` only for changes needing no judgement. Never label Skills, `agent-context/`, `CLAUDE.md`, `AGENTS.md`, `GLOSSARY.md`, or `.github` templates. Rules: `harlan-agent-kit/references/auto-merge.md`.

{{> shared.md}}
