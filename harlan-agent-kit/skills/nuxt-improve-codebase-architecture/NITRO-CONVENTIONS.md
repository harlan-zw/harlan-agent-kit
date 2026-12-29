# Nitro Conventions

Nitro ships a minimal server kernel; the rest is convention. This file fills those gaps with real **seams**: each section gives the gap, the seam shape, and a copy-pasteable template. Adapt names freely; the *shape* is what matters.

> **Deepening candidates, not rules.** Don't propose all of them at once — each one is a real refactor.

> **No DI container.** Vitest module mocking covers it; design services as exported functions in `server/utils/`, not classes in a container.

> **Thread `event` through.** Server utils/validators/policies/services/presenters take `event` as first arg; read state from `event.context`. No module singletons, no ambient `useRuntimeConfig()` without `event`, no implicit `getRequestEvent()`.

## 1. Request validation (`shared/contracts/`)

**Gap.** Zod (or valibot, etc.) schemas inline in each handler, mixed with parsing of body/query/params and ad-hoc 422 responses.

**Seam.** A validator is a function `(event) => parsedInput | throws 422`. Each route's input shape is one named schema in `shared/contracts/`, so the client, the docs, and the handler use the same one. Validate `params` too: `getRouterParam(event, 'id')!` is a cast that reaches a query.

**Template.**

```ts
// server/utils/validator.ts
import type { H3Event } from 'h3'
import type { z } from 'zod'

type Source = 'body' | 'query' | 'params'

export function defineValidator<S extends z.ZodTypeAny>(schema: S, source: Source = 'body') {
  return async (event: H3Event): Promise<z.infer<S>> => {
    const raw
      = source === 'body'
        ? await readBody(event)
        : source === 'query'
          ? getQuery(event)
          : event.context.params ?? {}
    const parsed = schema.safeParse(raw)
    if (!parsed.success) {
      throw createError({
        statusCode: 422,
        statusMessage: 'Unprocessable Entity',
        data: parsed.error.flatten(),
      })
    }
    return parsed.data
  }
}
```

```ts
// shared/contracts/orders.ts
import { z } from 'zod'

export const createOrderInput = z.object({
  items: z.array(z.object({
    sku: z.string(),
    qty: z.number().int().positive()
  })).min(1),
  couponCode: z.string().optional(),
})
```

```ts
// server/api/orders.post.ts
import { createOrderInput } from '#shared/contracts/orders'

const validateCreateOrder = defineValidator(createOrderInput)

export default defineEventHandler(async (event) => {
  const input = await validateCreateOrder(event)
  // input is fully typed; handler stays thin
  return placeOrder(event, input)
})
```

## 2. Authorization (`server/policies/`)

**Gap.** `if (user.id !== post.userId)` checks scattered across handlers, often subtly inconsistent.

**Seam.** A policy is a pure predicate `(user, resource) => boolean`. The access function loads the resource, applies the policy, and **returns a branded value that the reader requires**. An `authorize()` that returns `void` can be deleted, and the code still compiles.

**Template.**

```ts
// server/policies/post.ts
export function canUpdatePost(user: User, post: Post): boolean {
  return user.id === post.authorId || user.role === 'admin'
}
```

```ts
// server/utils/post-access.ts
import type { H3Event } from 'h3'

declare const editable: unique symbol
export type EditablePost = Post & { readonly [editable]: true }

// The only place that creates an EditablePost.
export async function requireEditablePost(event: H3Event, id: string): Promise<EditablePost> {
  const user = event.context.user
  if (!user)
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  const post = await findPost(event, id)
  // The same answer for "not yours" and "does not exist" keeps ids private.
  if (!post || !canUpdatePost(user, post))
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  return post as EditablePost
}

// Cannot run without the check.
export function updatePost(event: H3Event, post: EditablePost, input: PostInput) { /* ... */ }
```

**Rules.**

- **Name the credential.** A user, an API token, an OAuth grant, and an admin view can all carry a user id. List which ones reach each route group. A write to the user's own account needs a session unless the route says otherwise.
- **Make authority a required choice.** If a handler factory takes an optional access option, the handler that omits it is open and still compiles.
- **Carry the tenant in every lookup.** A read by hostname, slug, or email can match another tenant's row.
- **Refuse a tenant mismatch.** If the server reads the tenant from the session, the request states the tenant that the page shows. See NUXT-APP-CONVENTIONS.md F1.

Augment `H3EventContext` so `event.context.user` is typed (see NUXT-SEAMS.md "Type-level seam"); a server middleware in nitro is responsible for setting it.

## 3. Response presenters (`server/presenters/`)

**Gap.** Raw DB rows returned to the client. Soft-deleted columns, password hashes, internal flags leak by accident.

**Seam.** A presenter is a pure function `(row, ctx?) => Resource`. The handler returns `toUserResource(user)`; the row shape never escapes the server module. Choose the columns to send. Never subtract the secret ones.

**The contract holds it, not the convention.** Without a link from the handler's return type to the schema that the client parses, the two drift: the parse removes a new field, and the UI never shows it. Give the handler factory a `response` schema from `shared/contracts/`, and reject extra keys in the type.

An upstream API payload needs the same treatment as a database row: read it loosely, and send a strict shape. A provider that adds a field must not break your response, and must not leak through it.

A response that depends on a remote read has a member for "the read failed". An empty list means that there is nothing.

**Template.**

```ts
// shared/types/user-resource.ts
export interface UserResource {
  id: string
  name: string
  avatarUrl: string | null
}
```

```ts
// server/presenters/user.ts
import type { User } from '~~/server/db/schema'
import type { UserResource } from '~~/shared/types/user-resource'

export function toUserResource(user: User): UserResource {
  return {
    id: user.id,
    name: user.displayName,
    avatarUrl: user.avatarUrl,
  }
}

export const toUserResources = (users: User[]) => users.map(toUserResource)
```

The shared `UserResource` type lives in `shared/` (so the app can import it), the DB row type stays nitro-side. That split *is* the seam.

## 4. Expected failures (`shared/contracts/errors.ts` + the handler factory)

**Gap.** Every handler has its own try/catch. Some throw `createError`; some return `{ error: '...' }`. New error types ramify across files.

**Seam.** Expected failures are values, and one place maps them to HTTP:

- A **closed union of error codes** in `shared/contracts/errors.ts`. The client switches on `code`, so a code that no server sends, or one that no client handles, is a type error.
- Server modules return a tagged result for an expected failure. Unexpected errors throw.
- The **handler factory** maps a tagged failure to one response shape, and owns the request id, the error log, and retryable 503s. The nitro `error` hook is for observability only.

**Template.**

```ts
// shared/contracts/errors.ts
export const ERROR_STATUS = {
  not_found: 404,
  conflict: 409,
  quota_exceeded: 429,
} as const satisfies Record<string, number>

export type ErrorCode = keyof typeof ERROR_STATUS
export type Result<T> = { _tag: 'Ok', value: T } | { _tag: 'Err', code: ErrorCode, message: string }
```

```ts
// server/utils/handler.ts
export function unwrap<T>(result: Result<T>): T {
  if (result._tag === 'Ok')
    return result.value
  throw createError({
    statusCode: ERROR_STATUS[result.code],
    data: { code: result.code, message: result.message },
  })
}
```

**A failed read is not an empty read.** `.catch(() => [])` tells the caller that nothing exists. A log beside it changes nothing for the caller. Return a failed variant, or let it throw. If an empty value turns a guard off, the catch must fail closed: an outage that reads as "no open issues" can close real ones.

**Floor.** A factory earns its keep when at least two of its jobs apply to most routes. After that, use it for every private route. A bare handler loses the shared error shape, request id, and telemetry.

## 5. Service providers via Nuxt modules

**Gap.** One giant `server/plugins/` folder where every feature dumps its boot logic. No locality.

**Seam.** Each feature is a Nuxt module that registers exactly one nitro plugin via `addServerPlugin` (plus any `addServerHandler`, `addImports`, etc.). The Nuxt module *is* the service provider. The module options are its public interface.

**Template.**

```ts
// modules/billing/index.ts
import { addServerHandler, addServerPlugin, createResolver, defineNuxtModule } from 'nuxt/kit'

export interface BillingModuleOptions {
  provider: 'stripe' | 'paddle'
  webhookPath: string
}

export default defineNuxtModule<BillingModuleOptions>({
  meta: { name: 'billing', configKey: 'billing' },
  defaults: { provider: 'stripe', webhookPath: '/api/billing/webhook' },
  setup(options, nuxt) {
    const { resolve } = createResolver(import.meta.url)

    nuxt.options.runtimeConfig.billing = {
      provider: options.provider,
      apiKey: '', // injected from NUXT_BILLING_API_KEY
    }

    addServerPlugin(resolve('./runtime/server/plugin'))
    addServerHandler({
      route: options.webhookPath,
      handler: resolve('./runtime/server/webhook.post')
    })
  },
})
```

The feature's nitro plugin (`./runtime/server/plugin.ts`) is the *only* server-plugin that feature owns. Adding a feature is adding a module; removing one is removing the module. Boot graph is feature-local.

## 6. Event + listener registry (`server/listeners/`)

**Gap.** Cross-feature reactions ("when an order is placed, send email + update analytics + warm cache") embedded inline inside the order handler. Adding the next reaction means editing the handler.

**Seam.** A typed runtime hook per business event. Listeners subscribe in `server/listeners/`; each listener file owns one reaction. The handler emits the event and does not know who listens. It still needs to know when an important reaction failed.

**Template.**

```ts
// server/types/events.ts
import type { Order } from '~~/shared/types'

declare module 'nitropack/types' {
  interface NitroRuntimeHooks {
    'order:placed': (order: Order) => void | Promise<void>
    'order:shipped': (order: Order, trackingNumber: string) => void | Promise<void>
  }
}

export {}
```

```ts
// server/listeners/notify-on-order-placed.ts
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('order:placed', async (order) => {
    await sendOrderConfirmationEmail(order)
  })
})
```

```ts
// inside a handler / service
const nitroApp = useNitroApp()
await nitroApp.hooks.callHook('order:placed', order)
```

**Name the effect of each listener.** A listener that moves money, revokes access, or deletes data is durable: it fails its producer, so the producer retries, or it runs in a queue. Only best-effort work may fail alone, and it names what repairs the loss. An isolated listener inside a webhook makes the provider believe that the work is done.

`@harlan-zw/nuxt-domain-events` gives typed events, layer-aware listeners, and queued delivery. Use it before you write a registry.

If a listener may be slow, dispatch via `event.waitUntil(...)` (see §8) or via a job (see §8) so the request returns promptly.

## 7. Nitro tasks (`server/tasks/`)

**Gap.** Cron jobs and ops commands (migrations, reindex, cleanup, cache-warm) shoehorned into request handlers triggered by hand or external schedulers.

**Seam.** Tasks are nitro's "scheduled function or manually-invoked function" primitive. Use them for **cron and ops**, not as a job queue. **They are experimental** (`experimental.tasks: true`) and platform-aware (node/bun/deno via croner; Cloudflare Cron Triggers; Vercel Cron).

When to reach for tasks:

- ✅ Periodic cron work (cleanup, reindex, cache-warm, digest emails).
- ✅ Ops commands triggered manually via devtools, CLI, or an authenticated admin endpoint that calls `runTask`.
- ❌ Per-request deferred work that needs retries/backoff/dead-letter — see §8.

**Template.**

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  nitro: {
    experimental: { tasks: true },
    scheduledTasks: {
      '0 * * * *': ['cache:warm'],
      '0 3 * * *': ['db:cleanup', 'search:reindex'],
    },
  },
})
```

```ts
// server/tasks/cache/warm.ts
export default defineTask({
  meta: { name: 'cache:warm', description: 'Warm the popular-products cache' },
  async run({ payload, context }) {
    const products = await fetchPopularProducts()
    await useStorage('cache').setItem('popular-products', products)
    return { result: products.length }
  },
})
```

```ts
// server/utils/reindex.ts
export function startReindex(_operator: Operator) {
  return runTask('search:reindex', { payload: {} })
}
```

```ts
// server/api/admin/reindex.post.ts (manual trigger)
export default defineEventHandler(async (event) => {
  const operator = await requireAdmin(event) // returns the proof that the next call needs
  return startReindex(operator)
})
```

**Derive the monitor from the schedule.** A hand-kept list of tasks to watch misses the next task, and a group graded by its freshest member hides the one that stopped.

Tasks payloads are `Record<string, unknown>`; type them at the call site, not in `defineTask` (the task interface intentionally stays loose).

## 8. Job / queue seam

**Gap.** Per-request deferred work that must complete with retries: payment capture, email, a crawl. Nitro tasks are the wrong shape (no retries, no DLQ, no concurrency control).

**Seam.** On Cloudflare, use `@harlan-zw/nuxt-cf-jobs`: file-based definitions, payload schemas, D1 durability, lanes, and an operations CLI. On another platform, write one `defineJob` port with a payload schema and one dispatch function over the platform's queue. `event.waitUntil(work)` alone is for work that you can afford to lose, and it needs a `.catch` that reports.

**Rules for any queue.**

- **One retry owner.** The job declares `tries`, `backoff`, and `failed`. Every dispatch path reads them. When the platform keeps its own delivery count, compute its limit from the jobs that it serves.
- **One terminal step.** List each way that a job can end: success, last try, permanent failure, dead-letter queue, stale-row sweep. Each one runs the same settle step, or a customer sees "in progress" for ever.
- **Typed dispatch by name.** In a layered app the caller often knows only the job's name. Generate the name-to-payload map, so a wrong field fails to compile.
- **One builder per payload.** When three producers build the same payload, write one constructor. If the dispatch needs permission, the constructor takes the token that the permission check returned.
- **The payload is a wire format.** Old messages arrive after the deploy, so a new field is optional. Keep it serialisable.
- **Safe to repeat.** Record a paid or outward action under a stable key before the next try can repeat it.

## 9. Schema + migrations (per-layer, host-orchestrated)

**Gap.** Drizzle-kit (and Prisma, and most TS-first ORMs) expects **one schema source, one migrations folder**. That doesn't fit a Nuxt project with layers, where a billing layer reasonably wants to own its tables alongside its handlers, services, and pages. Without a convention, schemas pile up in one giant `server/database/schema.ts` in the host app, and the layer-as-vertical principle breaks at the data boundary.

**Seam.** Adopt Laravel's pattern, where each package ships its own migrations registered with the framework's runner. The schema's interface (the typed table definitions) is **composable across layers**; the migration timeline is **globally ordered by timestamp filename**, applied by a host-owned runner that discovers all layer migration paths.

- **Each layer owns**: its schema fragment, its migrations folder, its own `drizzle.config.ts` (so `drizzle-kit generate` works per-layer).
- **One physical database means one timeline.** When the layers share a D1 database and one drizzle-kit snapshot chain, keep one migrations folder in the host. Per-layer folders fork the chain. Split the schema files, not the timeline.
- **The host owns**: a barrel re-exporting layers' tables (so app code has a single import surface for typed queries), and the **migration runner** that discovers `layers/*/server/database/migrations/` + the host's own migrations, orders by filename, and applies them.

This is structurally the Laravel `loadMigrationsFrom()` pattern; the runner is the small piece Drizzle doesn't ship.

**Template.**

```
# Layer (one per modular feature)
layers/billing/
  drizzle.config.ts                      # generates into the layer's own migrations
  server/database/
    schema.ts                            # exports the layer's tables
    migrations/                          # SQL files, timestamp-prefixed
      20260115093000_create_invoices.sql
  server/services/billing.ts             # consumes its own tables
  server/api/billing/...

# Host app
drizzle.config.ts                        # host-only schema (or barrel; see below)
server/database/
  schema.ts                              # barrel re-exporting from each layer + host
  migrations/                            # host-only migrations live here
  migrate.ts                             # the cross-layer runner (server util)
server/tasks/db/migrate.ts               # nitro task wrapping migrate.ts
```

```ts
export * from '#layers/analytics/server/database/schema'
// server/database/schema.ts (host)
// Barrel of all schema fragments. App-side code imports from here.
export * from '#layers/billing/server/database/schema'
export * from './tables/users' // host's own tables
```

The runner (`server/database/migrate.ts`) is a ~30-line function: ensures `_migrations (layer, name, applied_at)` table, discovers `*.sql` across sources, sorts by filename (timestamp-prefixed), applies and records unseen entries. Wrap it in a nitro task `db:migrate` (§7). For better ergonomics, register migration sources via a Nuxt module hook from each layer (the real Laravel `loadMigrationsFrom` shape) instead of hard-coding paths.

**Interface = the schema barrel + the `_migrations` table contract.** App code imports table types from `~~/server/database/schema`; the runner cares only about timestamp ordering and the layer/name pair tracked in `_migrations`.

**Dependency category** ([DEEPENING.md](DEEPENING.md)): **local-substitutable** — the database driver is selected via Drizzle config / `runtimeConfig` (sqlite + memory in tests, sqlite-on-disk or libsql/Postgres in prod). The seam is internal; tests run the same migrations against the test driver.

**Cross-layer foreign keys.** Same constraint Laravel has at the package level. Two options:

- **Application-level relations only.** Define typed `relations()` in code; skip SQL-level `FOREIGN KEY` constraints when crossing layers. Cheaper coupling, integrity enforced at the service layer.
- **Host-level finishing migration.** If you genuinely want SQL FKs, the host adds the constraint as a host migration that runs after both layers' tables exist. Ordering is enforced by timestamp.

**Anti-patterns.**

- **Layer assumes the host's schema.** A layer importing tables from `~~/server/database/schema` (the host barrel) instead of its own. The layer is no longer a vertical — it's just code organised in a layer-shaped folder.
- **One global `server/database/schema.ts` for everything.** Defeats the layer-as-vertical principle; every feature change forces edits in the host. Use the barrel pattern instead.
- **Host-only migrations folder for separate databases.** The host then owns migrations whose schema source is in a layer, so a table change in one place needs a migration edit in another. One shared database with one snapshot chain is the exception: see "One physical database" above.
- **`drizzle-kit push` against a layer schema in production.** Push skips the migration timeline; only safe in dev. Production runs through the migration runner only.
- **Cross-layer SQL FKs without the finishing-migration pattern.** Will fail with "table doesn't exist" if migrations interleave wrong.
- **Layer-owned `_migrations` tracking.** The tracking table is per-DB, not per-layer. One `_migrations` table for the whole app; the `layer` column distinguishes sources.

### The database is an edge

- **Closed sets go in the column type.** Use the Drizzle `enum` option, so a comparison with a value that the column can never hold fails to compile. It needs no migration in SQLite.
- **A JSON column is `unknown` until its one reader parses it.** `$type<T>()` is a cast, and rows outlive deploys.
- **`sql` templates are outside the type check.** Run them against a database built from the migrations.
- **State spread over nullable columns** gets one parse to a tagged union at the edge. Callers switch on the tag and never compare columns.
- **One batch for ownership, entitlement, and money.** Separate awaits leave a half-finished change after a crash. In a D1 batch, each later statement proves that the first one won.
- **D1 allows 100 bound parameters per statement.** Chunk every list, and derive the batch size from the table: a number written by hand breaks when the table gains a column.

## Forbidden patterns

Always wrong on the nitro side. Surface as fixes, never as candidates.

- **F1. `defineCachedEventHandler` wrapping an authenticated route.** Nitro's cache wrapper proxies the inner request and only forwards headers listed in `opts.varies` — without it the inner handler sees no cookie/authorization/x-api-key, so `requireUserSession` (and friends) throw 401 on every cached path. Fix: outer `defineEventHandler` does auth, then calls a `defineCachedFunction` keyed on the resource id. `varies: ['cookie', ...]` "works" but splits the cache per principal; only right when the body genuinely varies per user. Detect: `defineCachedEventHandler` whose body calls `require*Session`, `getUserSession`, reads `event.context.user`, or runs a policy.
- **F2. Cache key omits a varying input.** `defineCachedFunction`/`defineCachedEventHandler` whose `getKey` ignores args the body uses (pagination, filters, locale). First response wins for the whole TTL. If the handler reads `getQuery` or >1 router param, every one of them must be in `getKey` (or in `varies`).
- **F3. Meta-handler that does no work.** `defineApiHandler` (or similar wrapper) that maps no errors, mounts no validation, runs no policy — pure passthrough. Use `defineEventHandler`. See SKILL.md "Meta-handler with no work".
- **F4. Convention file per single-use call.** `server/{schemas,policies,presenters}/foo.ts` with one caller and <10 lines of inline logic. Inline. See SKILL.md "Convention extraction below the floor".
- **F5. Top-level side effect in a server util.** Module-scope `console.log`, connection open, hook register, env read — fires on every import including tests. Move behind an exported function or into a `server/plugins/` nitro plugin.
- **F6. `useRuntimeConfig()` at module top level.** On Nitro 2, a read outside a request sees build-time defaults only. Call it inside a handler or plugin. On Nitro 3, the environment is applied once to a shared object, so the `event` argument no longer changes the value. Check the installed version before you add or remove a wrapper.
- **F7. Augmented `event.context` field typed non-optional but set conditionally.** If a request middleware/plugin sets `event.context.foo` only on some platforms (e.g. Cloudflare env present), the augmentation type must be `T | undefined` — otherwise downstream `event.context.foo.x` reads NPE silently in dev.
- **F8. `process.env` in code that runs on edge/Workers.** It is empty unless the Worker uses `nodejs_compat` with a compatibility date of 2025-04-01 or later. It also skips the declared config, so a missing key degrades silently (e.g. unauthenticated GitHub at 60 req/hr). Use `runtimeConfig`.
- **F9. `shouldBypassCache` (or any cache opt) tied to auth/session state without keying on it.** Cache decision varies per principal but the key doesn't — leaks one user's payload to the next.
- **F10. A library default that ends customer access.** A session, grant, or token lifetime that the code does not state is a decision nobody made. Pass it as a required option.

A nitro-side feature audit: which of §1–§9 is missing or hand-rolled? Each is a candidate.
