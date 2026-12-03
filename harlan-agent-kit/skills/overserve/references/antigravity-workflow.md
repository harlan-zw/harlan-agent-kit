# Antigravity Agent Orchestration

Separate **objective collection** (deterministic scripts) from **subjective judgment** (Antigravity agents).
Scripts gather fast, repeatable facts. Antigravity agents interpret the screenshots, infer the customer's mental model, judge real SEO and UX impact, and synthesize fleet-wide product opportunities.

## Objective vs subjective split

| Layer | Owner | What it does |
| --- | --- | --- |
| Scaffolding & route manifests | `scripts/init-run.ts` | Creates scratch layout, manifest, dossier template, scorecard |
| Mechanical site scan | `scripts/crawl-site.ts` | Fetches robots, sitemaps, headers, JSON-LD, stratified samples, probes |
| Persona inference | Antigravity agent (Stage 1) | Infers role, SEO skill, business model, mental model, and "worth paying for" bar from raw logs |
| Impersonated UX & visual walkthrough | Antigravity subagent A (`invoke_subagent`) | Walks real screens in character, inspects captured screenshots visually, judges trust, clarity, framing, and missed opportunities |
| Deep live-site & content audit | Antigravity subagent B (`invoke_subagent` + `browser` for JS-rendered sites) | Reads actual pages beyond raw rules, judges template value, search intent, cannibalization, and top 3 real business wins |
| Fleet-wide product synthesis | Coordinator agent (or `run_workflow` fan-in) | Decides defect vs gap vs vision fence, spots cross-user patterns, ranks high-leverage product improvements, drafts human outreach |

## Single-user execution (`invoke_subagent`)

For one customer, launch both blind subagents in parallel in the same turn:

1. **Subagent A (`self`):** Pass `dossier.md`, `run-manifest.json`, and `references/roleplay-prompt.md`. Uses Harlan's signed-in Chrome (`browser` Skill) for impersonation, captures screenshots, inspects every screenshot visually, and writes `roleplay/REPORT.md`.
2. **Subagent B (`self`):** Pass only the live site URL(s) and `references/crawl-prompt.md`. Runs `crawl-site.ts`, opens JS-rendered pages visually when needed (Antigravity `browser` subagent or headless `dev-browser`), performs subjective content/SEO judgment, and writes `crawl/REPORT.md`.
3. **Coordinator:** Waits for reactive wakeup from both subagents, verifies major claims against code or HTTP, reconciles findings, and ranks product fixes.

## Cohort execution (`run_workflow`)

When auditing 3 to 5 active users in one batch (such as a `gscdump.com` onboarding cohort):

1. Read the `run-workflow` Skill before writing the workflow script.
2. Run **Phase 1 (`parallel`)**: For each customer, run `init-run.ts`, read-only inventory, and a Persona Inference agent -> `dossier.md`.
3. Run **Phase 2 (`parallel` for crawls, sequential for shared Chrome impersonation)**:
   - Fan out all **Subagent B (Independent Live-Site Crawl + Deep Analysis)** agents in parallel. They share no browser session.
   - Run **Subagent A (Impersonated Walkthrough)** agents **one at a time** on a given product origin because impersonation cookies (`nuxt-seo-impersonate` or `gscdump` `adminView`) are origin-scoped per Chrome profile.
4. Run **Phase 3 (Cohort Synthesis agent)**: Feed all per-user `roleplay/REPORT.md`, `crawl/REPORT.md`, and `dossier.md` files into one synthesis agent. Rank **fleet-wide patterns** (issues hitting 2+ users) above single-user quirks, map each to the owning repo (`nuxtseo.com`, `gscdump.com`, `requestindexing.com`), and output a single cohort brief in `~/notes/`.

## Why keep subjective judgment inside agents

- Deterministic scripts cannot tell whether a dashboard feels trustworthy to a beginner, whether a Work Prompt is vague, whether 107k profile pages are worth indexing, or whether a chart answers the user's real goal.
- Separating mechanical scripts from blind subjective agents keeps every run cheap, repeatable, and brutally honest about what feels off.
