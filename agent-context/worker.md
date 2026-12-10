# Worker instructions

## Tools

- Use `pnpm` (`pnpm exec` or `pnpm dlx`, never `npx`).
- For wide cross-file AST refactors, use the `ripast` Skill when helpful.
- For Cloudflare without `wrangler.*`, prefer `cf` over Wrangler and check `cf --help` instead of guessing.
- Keep scratch output out of tracked files; put one-off scripts in gitignored `scripts/scratchpad/`.

{{> shared.md}}
