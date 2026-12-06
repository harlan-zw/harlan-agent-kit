# Bootstrap `@harlan-zw/nuxt-lab`

Run this once per Nuxt repository to add the dev-only `/_lab` workbench.

`@harlan-zw/nuxt-lab` disables itself when `nuxt.options.dev` is `false`, so production builds ship zero lab code.

## 1. Install the module

```bash
pnpm add -D @harlan-zw/nuxt-lab
```

If the package is not yet published to npm, link the local workspace checkout temporarily or add it via `harlan-nuxt` release first.

## 2. Register in `nuxt.config.ts`

Add `'@harlan-zw/nuxt-lab'` to `modules`:

```ts
export default defineNuxtConfig({
  modules: [
    '@harlan-zw/nuxt-lab',
  ],
})
```

Defaults:

- `dir`: `'app/lab'` (keeps Tailwind v4, Nuxt UI, and auto-imports working)
- `routePrefix`: `'/_lab'`
- `enabled`: `nuxt.options.dev`
- `layout`: `'nuxt-lab'` (set `nuxtLab: { layout: false }` if the app's `app.vue` hides chrome when `route.meta.layout === false`)

When the repo disables implicit auto-imports (`imports: { autoImport: false }`), import `defineLab`, `defineLabVariant`, and `useLabState` explicitly from `#imports`.

## 3. Ignore `app/lab/` in git

Lab runs are a pure dev affordance and must never be committed. Add `app/lab/` to `.gitignore`:

```gitignore
# Local dev lab runs
app/lab/
```

`@harlan-zw/nuxt-lab` also writes `app/lab/.gitignore` (`*`) automatically in dev as a second safety net so `git status` stays clean.

Because Tailwind CSS v4 skips gitignored folders by default, `@harlan-zw/nuxt-lab` injects `@source` directives for its runtime UI and `app/lab` into `@nuxt/ui`'s `ui.css` template automatically. If the app uses Tailwind CSS v4 without `@nuxt/ui`, add `@source '../lab';` to its Tailwind entry CSS so classes used only in lab variants still emit.

## 4. Verify the workbench

Start the dev server and open `/_lab` (or curl `/_lab/__meta`). You should see the empty workbench instructions or any discovered experiments.
