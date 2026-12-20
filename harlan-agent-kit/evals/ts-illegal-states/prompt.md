---
tags: [component:ts-design-patterns]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Is this type any good?

`fetchRows` resolves to `null` for an unknown site. An empty array means the site has no rows.
Network errors reject the promise. Show how your proposed type handles all three outcomes.

```ts
interface SyncResult {
  ok: boolean
  rows?: number
  error?: string
  retryable?: boolean
}

async function sync(siteId: string): Promise<SyncResult> {
  const res = await fetchRows(siteId).catch(() => null)
  if (!res)
    return { ok: false, error: 'failed' }
  return { ok: true, rows: res.length }
}
```
