# Enforcement

A refactor fixes today's callers. Enforcement stops the next one. Every candidate names the level that will hold it.

## The ladder

Take the first level that can express the rule.

| Level | Use when | What fails |
| --- | --- | --- |
| 1. **Type** | The wrong call can be made impossible to write | Typecheck |
| 2. **Derived value** | Two places must agree on one fact | Nothing. One place is left |
| 3. **Shared package** | A second site owns the same seam. See [DEEPENING.md](DEEPENING.md#seams-across-repositories) | Typecheck in each site |
| 4. **Generic lint rule** | Syntax shows the fault and the rule names no path of this repository | Lint |
| 5. **Repo-local lint seam** | The rule names this repository's layers or paths | Lint |
| 6. **CI script** | The fact spans files, config, or generated output | A named CI job |

A comment, an ADR, and a test of source text hold nothing. A parity test between two implementations is weaker than deleting one of them.

## Types that close a category

- **Proof as a value.** A check that returns `void` or `boolean` can be forgotten, and the code still compiles. Return the value that the next step requires, and let only the check create it.

  ```ts
  declare const authorized: unique symbol
  type AuthorizedSiteId = string & { readonly [authorized]: 'site' }

  // The only place that creates one.
  async function requireSiteAccess(event: H3Event, siteId: string): Promise<AuthorizedSiteId> { /* ... */ }

  function loadPages(db: Db, siteId: AuthorizedSiteId) { /* ... */ }
  ```

  The same shape covers spend authority, crawl admission, a lease token, and a parsed public URL. A brand with an exported `asSiteId(value)` cast proves nothing.
  Put the limits of the check inside the proof. A limit that travels in the request context is shared by every parallel call, and a reader can forget it.
- **Required choice.** An optional field with a harmful default will be forgotten. Make it required and name the default: `lane: 'fleet'`, `caller: 'session'`, `owner: 'none'`. An optional security, spend, or concurrency argument fails open. When some answers are not decided yet, allow an explicit `Undecided` and let the count only fall.
- **Closed vocabulary.** One definition per id, `satisfies Record<Id, Definition>`, with every fact about the id as a required field. Derive each subset from the field with a mapped type. A hand-written `Set` of ids beside the table drifts. If a package owns the ids, import its union and key the map by it.
- **Third answer.** A remote read is found, empty, or failed. `Promise<boolean>` and `[]` cannot say "failed". Return a tagged result.
- **Closed options.** A generic options bag can accept a misspelt key. Reject unknown keys in the type, or the gate is off with no message.
- **Parse at the edge.** A request, a queue message, a provider response, and a stored JSON column are `unknown` until one reader parses them. `as T`, `$type<T>()`, `z.custom<T>()`, and `db.all<T>()` are claims, not parses.

## Lint seams

- **Resolve, then decide.** `no-restricted-imports` compares text. A relative path, `import()`, or a second alias passes. For layer imports, use `harlanzw/nuxt-layer-boundaries`, which resolves every spelling and reads the graph from `package.json`.
- **List what is public.** A list of private paths misses the next directory.
- **One rule id per seam.** Flat config replaces options for a repeated rule id. It never merges them.
- **Freeze, do not exempt.** Put existing violations in `eslint-suppressions.json`, so the count can only fall. A private baseline of hashes hides the reason and never shrinks.

Check `eslint-plugin-harlanzw` before you write a rule. It already covers layer imports, D1 bind limits, empty fallbacks after a failed read, unchecked `z.custom`, and queries in route middleware. A new rule that names no local path belongs there.

## Prove that it bites

A guard that never fired is a comment. Before you rely on one, old or new:

1. Write one violation in the spelling that callers use. Watch the guard fail. Then write the cheapest text that satisfies the rule: a `_caughtError` that nobody reads passes a rule that only asks for a parameter.
2. Name the CI job that fails. If PR CI lints only changed files, a dead rule stays green. If the job runs after the deploy, it is a monitor.
   Count the runs of the event that starts the job. A step for `merge_group` never runs in a repository without a merge queue. List the paths that skip a required job, because a skipped check counts as passed.
3. Keep the violation as a canary that CI sends through the resolved config.
4. Repeat after a framework option changes. A ban on globals dies when auto-imports go off.
5. Check that each `files` glob matches a file, that the lint cache key holds the rule code, and that the typecheck reads the folder of a type canary.

When an ADR, comment, or check says that something is enforced, find the mechanism and break it once.

## Prove a claim about the framework

Prove it in the built output, not in the source of one package. A framework can replace a module of its own dependency at build time. One audit read the config reader of Nitro and reported a signup switch that ignores `false`. The Nuxt build swaps in another reader, and the switch worked.
