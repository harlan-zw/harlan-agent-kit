# Nuxt 5 prerelease rollout

Move one or more sites to a Nuxt 5 prerelease with Nitro 3. Fix what the prerelease exposes in our modules.
This workflow comes from the Nuxt 5.0.0-alpha.0 and Nitro 3.0.261211-rc rollout across 11 sites on 2026-12-16.
Every rule in [SKILL.md](../SKILL.md) still applies.

## Order

| Step | Do | Done when |
| --- | --- | --- |
| 1 | Read the release notes and inventory the sites. | Each site has a row in the inventory. |
| 2 | Ask the scope question once, if the inventory finds edge cases. | The site list is fixed. |
| 3 | Create one `wt` worktree per site. | Each path comes from `wt list --format=json`. |
| 4 | Audit server imports on Nuxt 4 before upgrading. Read every `NUXT_B` code after upgrading. | Each code has a cause and an owner. |
| 5 | Fix our modules upstream. Patch third-party packages in the site. | Each patch links its upstream fix. |
| 6 | Run the gates and the runtime checks. | Every check below passes. |
| 7 | Open one pull request per site. | Each body names its patches. |
| 8 | Release the module fixes, then remove the site patches. | `pnpm why` shows only fixed versions. |
| 9 | Merge in batches and check each deployment. | Production checks pass for each batch. |

## 1. Inventory

Use the requested prerelease tag. Read its notes with `agent-gh release view "$tag" -R nuxt/nuxt`.
Start from `~/sites/SITES.md`. Drop duplicate checkouts and existing worktrees.
For each site, record these in `~/scratch/<rollout>/inventory.md`:

- the installed versions, including transitive dependencies: `pnpm why nuxt`, `pnpm why nitro` and `pnpm why nitropack`
- the deploy target and the deploy workflow
- the current pnpm patches: `rg -n -A20 "patchedDependencies" pnpm-workspace.yaml package.json`
- our modules, including scoped and transitive packages: inspect `pnpm list --depth Infinity` against the site's configured modules

Several sites can already run Nitro 3 on Nuxt 4. Then the upgrade changes both the host and the Nitro release.

## 2. Scope question

Ask only when the inventory finds repositories that `SITES.md` excludes, or package examples and fixtures.
Recommend the standalone sites, with a confidence score. Ask once, before any edit.

## 3. Worktree per site

In each site: `wt switch --create chore/nuxt5-<prerelease> --base main`.
Read the absolute path from `wt list --format=json`. Run every later command in that path.
Keep long logs in `~/scratch/<rollout>/<site>.<step>`.

## 4. Upgrade

Before changing versions, [audit server imports](server-imports.md#run-it) with the full Nuxt 4 auto-import list.
Resolve unmapped helpers and require a clean dry run. Nuxt 5 drops h3 and Nitro helpers from that list.
A clean run after upgrading can miss unresolved names.

- Pin the requested prerelease exactly. For example, run `pnpm add --save-exact nuxt@5.0.0-alpha.0`.
- Pin the Nitro release that Nuxt expects. `NUXT_B1023` names it. Port any custom Nitro patch to that release.
- If a peer range rejects the prerelease, allow that exact version in `peerDependencyRules.allowedVersions`. Never a wildcard.
- Run `pnpm exec nuxt prepare > prepare.log 2>&1`, then `rg -n "NUXT_[BE][0-9]+" prepare.log`.
- Look up each code in [warning codes](#warning-codes). Assign an owner: the site, our module, or a third party.

`NUXT_B8013` disables a module and the build still passes. Clear it first, because a disabled module hides its own warnings.

## 5. Upstream or local

Check before you fix. A recent fix can be merged and still be unreleased.

1. Find the source of the warning in `node_modules/<package>/dist`.
2. Search the upstream repository for a merged or open fix: `agent-gh pr list -R <owner/repo> --state all --search "<code or symptom>"`.
3. Compare the published tarball with the merged diff.

| Owner | Fix status | Do |
| --- | --- | --- |
| Our module | No fix | Open an upstream pull request with a failing test first. Load the `nuxt-module-migration` Skill. |
| Our module | Merged, not released | Backport the exact merged diff as a site patch until the release. |
| Third party | Any | Patch in the site: `pnpm patch <pkg>@<version>`, then `pnpm patch-commit <dir>`. Link the upstream issue. |
| The site | Any | Fix it in the site pull request. |

[Nuxt 5 diagnostics](../../nuxt-module-migration/references/nuxt-5-diagnostics.md) lists the module causes and fixes.

## 6. Verify the runtime

A green build missed every failure in this table. Run the build, then each check that fits the site.

| Check | Command | Pass | Failure seen |
| --- | --- | --- | --- |
| Worker startup | `pnpm exec wrangler check startup --outfile ~/scratch/<rollout>/<site>.cpuprofile`, then `pnpm exec wrangler deploy --dry-run` | exit 0 | `Maximum call stack size exceeded` |
| Cached query strings | Request each cached route with its query, such as `curl -s "localhost:$PORT/api/x?slug=a"` | the handler reads the query | HTTP 400, slug missing |
| WebSockets | the upgrade request below | `HTTP/1.1 101`, then the first message | handshake refused |
| Prerender | the build log | no `NUXT_B1024` | `database is locked` |
| Deploy target build | the same build command as CI, per preset | exit 0 | Vercel rejects a route |
| Root test typecheck | the repository's test typecheck, if separate from `nuxt typecheck` | exit 0 | `TS2345` on an `H3Event` cast |

Then run the [runtime smoke](verification.md#runtime-smoke) and search the server log.

### Worker startup

A layer aliased `nitro/runtime-config` to `nitropack/runtime`. The Nuxt 5 compatibility wrapper imports the native reader, so `useRuntimeConfig` called itself.
Find old Nitro aliases: `rg -n "nitro/runtime-config|nitropack/runtime" nuxt.config.ts layers`. Remove them.
Check consumers of published layers too. They carry the alias until the layer releases.

### Cached query strings

On Nitro 3, a cached handler receives no query parameters by default, and the query does not vary the key.
Nuxt 4 kept the query through a compatibility default. Nuxt 5 does not apply it.

- Detect: `rg -n "cache:|swr:|isr:|defineCachedHandler|defineCachedEventHandler" nuxt.config.ts server`. For each match, check whether the handler reads the query.
- Fix: list the keys, such as `cache: { maxAge: 600, allowQuery: ['slug'] }`. Use `allowQuery: true` only when every key matters.
- On the same Worker and path, request slugs A, B, then A before the cache expires.
  Check that each response contains the requested slug. One successful request cannot prove the keys differ.

### WebSockets

```sh
curl -si --http1.1 -m 5 "http://localhost:$PORT/<ws-path>" \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  -H "Origin: https://<site-host>"
```

An HTTPS redirect answers first unless the request looks like the production origin.
Skew Protection 2.1.0 forced polling on `cloudflare-module`. Check that the client opens a socket, not a poll.

### Prerender locks

`NUXT_B1024` with `database is locked` is intermittent. A clean build can pass once and fail on the next run.
Run the prerender build twice. The fix belongs in the module that opens the database.

## 7. Pull request per site

Use the `pr` Skill. The body names the Nuxt and Nitro versions, each patch with its upstream link, and each runtime check with its result.
Expect automated review to truncate large lockfile diffs. Name that limit in the pull request.

## 8. Release, then remove patches

Track every release in `~/scratch/<rollout>/releases.md`. Keep one row per package:

| Package | Fix | Target version | Sites with a patch |
| --- | --- | --- | --- |
| `<package>` | `<owner/repo>#<pull request>` | `<version>` | `<site>`, `<site>` |

Do not write status into the file. Query it: `npm view`, `agent-gh pr view`, and `agent-gh run list`.

1. Release in dependency order. Start with the packages that most sites patch.
2. Read the release trigger in `.github/workflows/`. A merge does not publish. Most workflows publish on a version tag.
3. Check the tarball before you remove a patch. Follow the registry check in [module verification](../../nuxt-module-migration/references/verification.md#coordinated-release).
4. In each site, upgrade the package and delete its `patchedDependencies` entry and patch file in one commit.
5. Run `pnpm why <package>`. Every resolved version must include the fix. A transitive copy can stay on the old version.
6. Rerun the gates and the runtime checks. Keep patches that fix unrelated defects.

## 9. Merge in batches

Merge only with the user's approval. Load the `take-ownership` Skill.

1. Merge first the site with no patches and green CI.
2. Read the merge commit from the merged PR. Find the deployment for that commit in the site's workflow.
   For public repositories, use `agent-gh run list -R OWNER/REPO --workflow FILE --commit MERGE_SHA --json databaseId,headSha,status,conclusion`.
3. Verify the run targets production. Follow it with `agent-gh run watch RUN_ID -R OWNER/REPO --exit-status --interval 60 --compact`.
   If the matching deployment is missing or failed, stop the batch. A newer run may deploy a different commit.
4. Verify the deployed revision, home page, cached route, API route and WebSocket path before merging the next batch.

## Warning codes

| Code | Cause | Owner and fix |
| --- | --- | --- |
| `NUXT_B8013` | The module's Nuxt range rejects the prerelease, such as `^5.0.0`. Kit skips the module. | Module: `^4.6.0 \|\| ^5.0.0-0`. |
| `NUXT_B8028` | A Nitro virtual template calls `useNuxt()` after setup. Nuxt removes the fallback before 5.0.0. | Module: pass the `nuxt` instance in. |
| `NUXT_B9001` | A Nitro 2 option that Nitro 3 ignores, such as `externals`. | Owner of the key: remove it on Nitro 3. |
| `NUXT_B9003` | Nuxt applies Nitro 2 compatibility to server imports. | Check each symbol. Use `nuxt/server` for portable helpers. Keep [builder-specific imports](../../nuxt-module-migration/references/nuxt-apis.md#nitro-specific-behavior) for Nitro APIs. |
| `NUXT_B9005`, `NUXT_B9009` | Site server code uses Nitro 2 or h3 v1 APIs. | Check each [server import](server-imports.md). Keep Nitro helpers on the matching Nitro API. Use `event.req` in portable handlers. |
| `NUXT_B4034` | A `*` shares a route rule segment, such as `/**.md`. | Producer of the rule. |
| `NUXT_B4035` | A route rule has a percent-encoded reserved character. | Producer of the rule. |
| `NUXT_B1023` | The installed Nitro does not match Nuxt's range. | Site: pin the expected Nitro. Port Nitro patches. |
| `NUXT_B1024` | Routes failed to prerender. Read the errors above it. | Depends on the error. |
| `NUXT_B5023`, `NUXT_B8023` | Config or a module in `node_modules` loads through Jiti as TypeScript. | Package: ship JavaScript entry points. |
| `NUXT_B5030` | An experimental option that Nuxt 5 removed, such as `inlineErrorRendering`. | Site: remove it and any fallback that relied on it. |
| `NUXT_B7026` | A redirect rule sets `statusCode`. | Site: rename it to `status` on Nuxt 5. |

Nitro 3 also warns about `storage`, `devStorage`, `rollup:before`, and the `cloudflare_durable` preset.
The fixes are in [Nuxt 5 diagnostics](../../nuxt-module-migration/references/nuxt-5-diagnostics.md#nitro-3-deprecations).

## Other breaks seen

- Custom build hooks that read Vite output early, or that search hook names, break on the integrated Vite build. Read client assets from the bundle.
- Generated imports moved from `.js` to `.mjs`. Update test aliases and mocks.
- A package without a Worker export condition fails the Worker bundle. Patch the export map to its Web Crypto build.
- Overlapping route patterns can disable H3's fast route compiler. Compare compiled output before you change cache rules.
