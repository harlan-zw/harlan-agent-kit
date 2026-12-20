# Verification and release order

## Keep existing tests

Keep original test files and assertions. Make only changes required by migrated APIs or dependency upgrades.
Preserve pre-migration CI configuration, including its LTS selector, actions, jobs, events, matrices, and required services.
Change workflows only to fix verified migration blockers. Remove jobs for explicitly dropped support contracts.
Do not add workflow matrices, replace LTS with a pinned Node version, or redesign reusable workflows.
For new workflows only, ignore Markdown unless a job consumes it.

Use the existing Nuxt 4.6 suite and one linked Nuxt 5 fixture.
Install Nuxt 5 through an exact npm alias: `nuxt: npm:nuxt-nightly@<5x-version>`.
Commit ordinary frozen lockfiles for the root and fixture.
Invoke the fixture from the existing non-watch test command.
Keep app and server type checks and meaningful runtime assertions.

If linked imports resolve the root framework, add Vite dedupe for Nuxt, Vue, and Vue Router.
If generated types scan unrelated packages, set the fixture's `workspaceDir` to `import.meta.dirname`.
If development fixtures reject linked runtime files, allow the module directory through `vite.server.fs.allow`.
For nightly module compatibility, allow the exact nightly only within the fixture.

Use immutable full-SHA `pkg.pr.new` overrides for unpublished producer majors.
Preserve intended package version declarations. Remove preview overrides when registry versions become available.
If original tests use stable sibling modules, scope their transitive overrides to their supported dependency versions.
Keep the migrated module on its intended producer previews. Avoid introducing test-only publication cycles.
Do not add cross-repository source checkouts, coordinated bootstrap workspaces, or custom lane runners.
If pnpm rejects preview URL subdependencies, use temporary `blockExoticSubdeps: false` in affected workspaces.
Keep trust policy and exact approved exceptions. Restore the URL restriction after removing previews.

Update all direct dependencies, catalogs, optional dependencies, and examples when the user requests the dependency sweep.
Keep TypeScript unchanged for this rollout. Use `>=` minimums for `moduleDependencies`, preserving supported integration floors.

## Targeted Nuxt checks

The compatibility flag and packed consumers are targeted evidence, rather than additional required workflow lanes.
Use them when a changed contract requires that proof. Avoid multiplying every test across all configurations.

| Lane | Dependency | What it proves |
| --- | --- | --- |
| Minimum supported Nuxt | Exact `nuxt@4.6.0` | New APIs work on the declared floor, using Nitro 2 |
| Future defaults | Exact `nuxt@4.6.0`, `future.compatibilityVersion: 5` | Future routing, head, types, and bundler defaults |
| Actual Nuxt 5 | Exact Nuxt 5 nightly or release | Nitro 3, h3 2, and changes the compatibility flag cannot enable |

Discover the Nuxt 5 nightly through `pnpm view nuxt-nightly dist-tags --json`.
Resolve `5x` to an exact version and commit it with the fixture lockfile.
Do not assume `nuxt-nightly@latest` is Nuxt 5.
Record the actual Nuxt, Nitro, h3, Vue, and router versions in test evidence.
Refresh pins before a release rather than silently floating a required check.
Check the nightly's own Node engine before assigning it to a Node lane.

Set `future.compatibilityVersion` at the top level of the Nuxt configuration.
An `experimental.future` object does not enable that lane.
The future flag does not upgrade Nitro on Nuxt 4.
Source: [versioned Nuxt upgrade guide](https://github.com/nuxt/nuxt/blob/v4.6.0/docs/1.getting-started/18.upgrade.md#testing-nuxt-5).

Check the Node 22.22.3 support floor locally when migration behavior depends on it. Keep the existing CI Node selector.
Run server-only unit tests in Node, rather than a browser emulator.
Node 22's prefix-only `node:sqlite` can fail Vite resolution in browser environments.
Use a supported Node version for the exact Nuxt 5 nightly.
If claiming Windows tooling support, run filesystem and resolution cases there.
Exercise Cloudflare or other supported edge targets where server code changes.
Build packed consumers and serve them through local workerd. Assert real HTTP output and forwarded request context.
Check the local Wrangler version supports the fixture's compatibility date before diagnosing module failures.
Keep local Worker evidence separate from remote production and database adapter evidence.
Use the repository's workflow for production deployment.
Require an explicit opt-in for tests that deploy remotely.
An authenticated CLI alone must not enable a deployment test.

## Packed consumers

When published package boundaries change, build and pack the producer for a targeted consumer check.
Run packing after checks that rebuild the same package finish.
Concurrent prepack hooks can delete artifacts that another check is loading.
Use isolated fixtures outside the workspace dependency graph.
Install only the tarballs and documented consumer dependencies.
Avoid `link:` fixtures as the only proof of published exports and dependencies.
Remove inherited fixture lockfiles before creating isolated consumers with different dependency specifications.
A stale `link:` resolution can survive a changed `file:` specification and bypass the packed artifact.
Audit every runtime import against published dependencies, including optional feature paths.
Workspace development dependencies can conceal missing runtime declarations.
For bundled modules, test the meta module alone without direct submodule dependencies or explicit registration.
Resolve pinned nightly metadata through the meta package's dependency context when necessary.
Distinguish disabled features from absent packages. Required dependencies remain installed when their features are disabled.
For targeted packed checks, exercise development SSR and server requests on the affected Nuxt versions.
Production bundling can conceal development externalization and unresolved runtime aliases.
Check Vite transpilation for app runtime code that imports Nuxt virtual aliases.
Check Nitro 2 inline coverage for the full reachable runtime graph, including shared files outside server directories.
Exercise development-only hooks and disabled-module mocks through their public aliases.
Use immutable tarball paths. Record checksums and verify the delivered artifact contains the final source changes.
For pnpm 11 and 12 packing, use `--config.ignore-scripts=true`. Require a successful pack before hashing or copying artifacts.
A reused tarball path can preserve stale package-manager cache entries.
Put temporary tarball overrides in `pnpm-workspace.yaml` with pnpm 12.
Do not assume `package.json#pnpm.overrides` changes the resolved graph.
Use package previews for cross-repository dependencies. Keep local tarballs scoped to targeted artifact checks.
Copy the repository's pinned `packageManager` into isolated fixtures too.
A different pnpm major can enforce a different dependency trust decision.
If resolution hangs, reproduce it with a minimal pinned consumer before changing dependencies.
Nuxt 5 nightly resolution stalled on pnpm 11.2 and completed on 11.22 during the Harlan Nuxt migration.
Pin the affected lane to a verified package manager version that fixes resolution.
Check every lane before changing the repository's package manager pin.
Keep the same supply-chain policy.
Copy the repository's existing trust age policy and approved build scripts into isolated fixtures.
Keep exact approved trust exceptions. Never disable the policy to make tests pass.
Frozen local tarballs can trigger registry trust checks before their new versions exist on npm.
Exclude only exact local package versions inside that isolated consumer. Keep registry dependencies under the existing policy.
Update local tarball version and peer metadata in fixture locks when release versions change.

Fresh Nuxt 4.6 resolution can flag cssnano's change from staged publishing to a trusted publisher.
Keep the package manager pin. Check provenance, source revision, and tarball integrity before adding exact reviewed exceptions.
Include nested dependencies when verifying a coordinated upstream release. Avoid repeated exceptions based only on each new error.
Source: [cssnano 9.2.2 provenance](https://registry.npmjs.org/-/npm/v1/attestations/cssnano@9.2.2).

## Consumer verification

Update existing Nuxt and Unhead overrides alongside catalogs. Old overrides can hide required exports or incompatible declaration graphs.
Check resolved peer versions, including optional integrations. A compatible catalog range can retain an older incompatible lock entry.
Preserve stricter consumer engine ranges. A producer's lower Node floor does not prove the consumer supports that runtime.
Deduplicate Vue across peer dependencies when rendering fails with a null component instance. Verify SSR after resolving the graph.
Port version-bound patches only when the defect persists. Remove patches whose behavior is already fixed upstream.
Move patches for owned modules into their producer before removing the consumer patch.
Verify persisted queue choices through recovery, storage, and the actual publisher boundary.
Refresh framework test doubles for native addon factories and module-owned runtime aliases. Preserve existing request and cache assertions.
Import template-only constants explicitly when Nuxt no longer discovers them.
Use native Nuxt fetch types at app boundaries. Mixed app and server globals can select Nitro's legacy route matcher.
If that matcher recurses, bind client `$fetch` through `#imports` before adding response casts or experimental compiler settings.
Verify runtime interceptors after binding native `$fetch`. A generated import can capture the client before a plugin replaces it.
Exercise `.raw` and `.create` through the same runtime boundary. Type correctness alone does not prove plugin auth behavior.
Exercise native `useFetch` too. Its generated fetch import can retain the earlier client.
Check concurrent SSR requests for cookie isolation. Keep per-request clients outside global replacement.
Response hooks can receive streamed bodies without a header map. Read head metadata before streaming and set headers on the event.
Verify normal HTML, error responses, and linked stylesheet requests in the built Worker.
If Rolldown emits missing SSR stylesheet chunks, test `features.inlineStyles: false` against that exact consumer graph.
Keep stylesheet loading and HTTP asset checks in the workaround evidence.
Apply exact age exceptions to local archives after publication too. Their registry timestamps can trigger fixture lock verification.
Build each deployment preset from clean output. A prior preset's Markdown can corrupt the next preset's prerender inputs.
Declare binaries used by deployment workflows directly. SDK upgrades can remove transitive CLI packages without breaking application builds.
Before removing optional native packages, verify provider selection on the Node floor and production adapter.
Isolate synthetic Git fixtures from host signing settings. Keep normal commit hooks and signing policies unchanged.

Check declaration resolution and the app, server, shared, and Node TypeScript contexts after preparation.
Nuxt fetch route schemas can traverse server handlers from the shared project. Register virtual module declarations for that context.
For small virtual declarations, use `addTypeTemplate(..., { nuxt: true, nitro: true, shared: true })` when all projects import them.
For large runtime declarations, check Vue `globalTypeFiles` before choosing template flags or project references.
Compile generated projects after template generation. Keep the Nuxt instance's type hooks active when refreshing declarations.
If plugin types recurse through client barrels, test a typed Vue injection key with `vueApp.runWithContext`.
Keep one service access path. Verify missing-provider errors and transport failures without changing auth behavior.
Check ESM package roots through Node 22 `require(ESM)` and Nuxt's Jiti configuration loader.
An import-only exports map can fail those loaders. Add a compatible `default` ESM entry when needed.

Publish `^4.6.0 || ^5.0.0-0` in module metadata and the Nuxt peer.
`^5.0.0` rejects Nuxt 5 prereleases. Kit then skips the module with `NUXT_B8013`, and the build still passes.
With the `-0` range, the Nuxt 5 fixture needs no metadata override.
For the actual-nightly fixture, read each imported module's public `getMeta()` before installation.
Include transitive Nuxt modules, such as shared lifecycle modules, in that check.
Assert actual module behavior. A correct Nitro version can still accompany a disabled module.

All declared support lanes must invoke non-watch test commands through required workflow jobs.
Trace reusable workflows to their actual test command and runtime.
A script named `test:nuxt5` proves nothing if the required command never calls it.
Assert behavior rather than files, symbol existence, or exact key counts.

| Module | Meaningful output |
| --- | --- |
| Site Config | Config isolation across requests, proxy origin, base URL, and i18n |
| Robots | robots.txt, route rules, header and meta directives |
| Sitemap | XML, exclusions, i18n, external and local sources, generate, and caching |
| Schema.org | Valid JSON-LD in SSR and after client navigation |
| SEO Utils | Canonical and metadata, redirects, assets, route groups, and layers |
| OG Image | Image bytes, dimensions, caching, fonts, renderer, and edge output |
| Link Checker | Inspection, crawling, prerender reporting, and DevTools integration |
| Skew Protection | Old and new asset requests, client recovery, headers, and supported adapters |
| AI Ready | Markdown negotiation, llms.txt, sitemap, indexing, and supported database providers |
| Meta module | All modules together, user overrides, disabled modules, and cross-module hooks |

Tests can share fixtures where they exercise the same contract.
Cover optional integrations in targeted lanes rather than multiplying every combination.
Use a failing test first for defects discovered during migration.
Construct a real `Request` when testing a portable body handler.
Legacy `_body` or Node event mocks do not exercise the portable parsing boundary.
Align Vite versions across producers and Nuxt test fixtures before investigating generated type errors.
Different Vite and PostCSS graphs can produce incompatible plugin types.

## Coordinated release

Determine dependency order from manifests and imports.
Prepare shared runtime packages and Site Config before their consumers.
Handle cycles explicitly, including type-only relationships and optional peers.
Audit development installs separately from the published runtime graph. Workspace catalogs can create development-only cycles.
Filtered pnpm installs can still resolve every project through a shared workspace lockfile.
If consumer majors are unpublished, use immutable package previews with ordinary frozen lockfiles.
Preserve supply-chain policy and full consumer CI. Publish only the foundation package allowlist through its release workflow.
Never let a recursive workspace release bump or publish a meta package whose version must stay unchanged.
Prepare DevTools artifacts and their versioned protocol alongside core packages.
Release the meta module after compatible module versions exist in the registry.

Update runtime peers, Kit dependencies, engines, catalogs, locks, examples, and compatibility claims consistently.
Remove obsolete tests and documentation for Nuxt 3 and Unhead 2 where support was dropped.
Keep unrelated renderer and database compatibility unless the release contract explicitly changes it.
Use exact prereleases for cross-repository integration if stable producers are not published yet.
Recheck package graphs and tarballs after the final dependency versions resolve.

A merged fix is not available to consumers. Read the release workflow trigger first: most release on a version tag, not on merge.
When the user authorizes a release, tag the merge commit that holds the tested files.
A green publish workflow does not prove the package is installable. The registry can return 404 for several minutes after it.
Before a consumer drops its patch, check the exact tarball:

```sh
archive_dir=$(mktemp -d)
npm pack "$package@$version" --ignore-scripts --prefer-online --cache "$archive_dir/cache" --pack-destination "$archive_dir"
```

Set `package` and `version` to the registry name and exact release before running the commands.
The empty cache requires a fresh download. Inspect the packed files for the fix.
If the download fails or the fix is absent, keep the patch.

Report registry versions and CI evidence from queries, not a permanent prose status file.
Do not claim end-to-end migration from lint or unit tests alone.
