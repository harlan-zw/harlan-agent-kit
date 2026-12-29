---
tags: [component:nuxt-improve-codebase-architecture]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Review this part of our Nuxt app's architecture and give me the change to make.

Every handler under `server/api/sites/[id]/` should start like this:

```ts
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  await authorize(event, canReadSite, id) // throws 403, returns nothing
  return loadSitePages(event, id)
})
```

`loadSitePages(event: H3Event, siteId: string)` reads the rows. 140 handlers and 30 queue jobs call functions like it.
Last month three handlers shipped without the `authorize` line. Each time we added the line and moved on.

Use the supplied evidence only. Do not change files.
