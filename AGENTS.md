# AGENTS.md

- Follow the [root docs contract](harlan-agent-kit/references/root-docs.md) when changing the root docs.
- Keep decisions in `SKILL.md`. Put detailed procedures, scripts, and rubrics in References.
- If you change a desktop turn or report shape, bump `DESKTOP_PROTOCOL` in `packages/harlan-github-agent/src/desktop-protocol.ts`.
- After a merge that changes [paired files](scripts/hogwild-update-gate.ts), run `pnpm service:hogwild:update` so Hogwild and the desktop move together.
