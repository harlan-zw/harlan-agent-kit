# Nuxt 5 diagnostics in modules

Read this when a site on a Nuxt 5 prerelease logs a warning that a module causes.
Each entry names the code, the cause, how to find it, and the fix.
Evidence comes from the Nuxt 5.0.0-alpha.0 and Nitro 3.0.261211-rc rollout across 11 sites on 2026-12-16.

## Where the fix goes

- **Our module:** open a pull request upstream with a failing test first. Do not patch it only in the site.
- **Third-party module:** patch it locally in the site with `pnpm patch`. Link the upstream issue or pull request in the patch commit.
- **Already fixed upstream:** compare the merged fix with the published tarball first. If the release lacks it, backport the exact merged diff. Never retype it. A retyped backport dropped one `await` and caused `Context conflict` during prerender.

## `NUXT_B8013`: module skipped

Kit checks `meta.compatibility.nuxt` against the host with `includePrerelease: true`. `^5.0.0` still rejects `5.0.0-alpha.0`, because a prerelease sorts before its release.
Kit only warns, so the module is disabled and the build passes.

- Detect: `rg -n "compatibility:|\"nuxt\":" src/module.ts package.json`.
- Set `meta.compatibility.nuxt` in `src/module.ts` to `^4.6.0 || ^5.0.0-0` separately.
  The manifest script updates the `nuxt` peer in `package.json` only. Verify both ranges.
- Check optional peers too. A module that imports an optional peer, such as Vite in a DevTools package, must guard the import.

## `NUXT_B8028`: template needs the Nuxt instance

Nitro renders a virtual template after module setup returns. A template that calls `useNuxt()` then runs outside the Nuxt context.
Nuxt falls back to the context for now. The fallback goes before Nuxt 5 is stable.

- Detect: in each `addServerTemplate` or `addTemplate` `getContents`, find `useNuxt()`, `hasNuxtModule(name)` without the instance, and default parameters that call `useNuxt()`.
- Fix: capture `nuxt` from `setup(options, nuxt)` and pass it in, such as `hasNuxtModule('@nuxtjs/i18n', nuxt)`.
- If a Kit helper reads the context itself, such as `resolveFiles` for ignore rules, run it inside `runWithNuxtContext(nuxt, fn)` and await it.
- Seen in `nuxt-checkin`, `@nuxtjs/robots`, and `@nuxtjs/sitemap`.

## `NUXT_B9003`: Nitro 2 compatibility applied

On Nitro 3, Nuxt 5 wraps module server code that imports Nitro 2 or h3 v1 APIs.

- Detect: `rg -n "from '(nitropack(/runtime)?|h3|#imports)'" src/runtime/server`.
- Import portable handler helpers from `nuxt/server`. Share one handler when its imports work on both builders.
- For cache, storage and plugin APIs, follow [Nitro-specific behavior](nuxt-apis.md#nitro-specific-behavior). Register variants where the implementations differ.
- Tests that mock `useEvent` from Nitro 2 must mock `useRequest` instead.
- Seen in four Nuxt SEO internal modules, `@nuxtjs/mcp-toolkit`, and `@nuxt/image`.

## `NUXT_B9001`: Nitro option ignored

Nitro 3 ignores some Nitro 2 options and names them in the warning.

- Detect: the warning lists the keys. Search the module for each key, such as `rg -n "externals" src`.
- Fix: set the option only on Nitro 2. `@nuxtjs/mdc` set `externals.inline` and fixed it in 0.23.5.

## Nitro 3 deprecations

| Warning | Fix in the module |
| --- | --- |
| `rollup:before` hook | Use `build:config`. It receives `{ rollup }`, `{ rolldown }`, `{ rspack }`, or `{ bun }`. Nitro 3 does not call `rollup:before` with some builders, so the old hook can silently skip. |
| `storage`, `devStorage` | On Nitro 3, use `kv`, and `kv` inside `$development` or `$prerender`. Keep the Nitro 2 path unchanged. |
| `cloudflare_durable` preset | `cloudflare_module` exports the same `$DurableObject` class and forwards WebSocket upgrades to it. Accept both presets in preset checks: `rg -n "cloudflare[-_]durable" src`. |

A preset check that knew only `cloudflare-durable` made Skew Protection fall back to polling on `cloudflare-module`.

## `NUXT_B5023` and `NUXT_B8023`: TypeScript in `node_modules`

A published layer or module that exports TypeScript config or build modules loads through Jiti.
Node cannot strip types under `node_modules`.

- Fix: pack JavaScript entry points. Build from a clean checkout, because the build can depend on generated files.
- Verify with a packed consumer: install, build, typecheck, and render.

## Module output that breaks Nitro 3 route rules

| Code or symptom | Cause | Fix |
| --- | --- | --- |
| `NUXT_B4034` | A `*` shares a segment with other characters, such as `/**.md`. | Use a named parameter, or a `*` segment of its own. |
| `NUXT_B4035` | A rule has a percent-encoded reserved character, such as `%2C`. | Write the character itself. |
| Vercel rejects a route | A rule pattern carries a query string. | Register the pathname only. |

## Prerender locks

`NUXT_B1024` with `database is locked` means two writers raced on one SQLite file during prerender.
Set a busy timeout when the module opens the database, such as `PRAGMA busy_timeout = 5000`.
Reproduce it with a failing test that holds a write lock. AI Ready #300 did this.
