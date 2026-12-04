# Vision

Harlan Agent Kit is Harlan's personal plugin, hook set, and local GitHub maintenance service for Nuxt and TypeScript repositories.

Optimize for one bottleneck: Harlan's review time.
Every Agent must prove its work with tests, typechecks, or live verification before a pull request asks for attention.
Keep read-only Review separate from Repair so no Agent marks its own work.
Keep Skills, hooks, and controller state deterministic, auditable, and safe to recover after restarts.

## What belongs

- Personal Skills and lightweight bash hooks that enforce Harlan's workflow across Claude Code, Codex, and OpenCode.
- Reliable GitHub observation, Review runs, Repair rounds, Issue triage, and Routines in `packages/harlan-github-agent`.
- Guardrails that prevent silent data loss, credential leaks, force-pushes, or unverified auto-merges.
- Clear dashboard views and Control API routes backed by durable SQLite Journal records.

## What to reject

- Generic multi-tenant SaaS features, user onboarding flows, or enterprise RBAC.
- Allowing a Review Agent to edit code, push commits, or self-approve its own pull request.
- Auto-merging changes to Skills, hooks, `AGENTS.md`, `VISION.md`, `GLOSSARY.md`, or workflow definitions.
- Silent error swallowing, unbounded SQLite queries, or hidden state outside the Journal.
- Heavy runtime dependencies or framework layers that slow CLI startup, hooks, or tests.
