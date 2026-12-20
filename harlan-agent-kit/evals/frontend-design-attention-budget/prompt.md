---
tags: [component:nuxt-frontend-design]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Polish these two Nuxt UI v4 dashboard cards from our Search Console app. Users complain the screen feels noisy and text-heavy, and they want to scan the data at a glance without reading paragraphs.

Keep the same underlying facts and data, including the non-obvious GSC caveat that missing query rows do not reveal their text, and the funnel's 420-URL drop between Crawled and Indexed.

```vue
<template>
  <div class="space-y-6">
    <UCard>
      <template #header>
        <h3 class="font-semibold">
          Clicks without reported queries
        </h3>
        <p class="mt-1 text-sm text-muted">
          The gap between page clicks and clicks attributed to reported search queries. Missing query rows do not reveal their text.
        </p>
      </template>
      <div class="grid grid-cols-4 gap-4">
        <div>
          <div class="text-sm text-muted">
            Total clicks
          </div>
          <div class="text-2xl tabular-nums">
            {{ stats.total }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Query-attributed clicks
          </div>
          <div class="text-2xl tabular-nums text-success">
            {{ stats.attributed }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Unattributed clicks
          </div>
          <div class="text-2xl tabular-nums text-warning">
            {{ stats.unattributed }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Unattributed %
          </div>
          <div class="text-2xl tabular-nums text-error">
            {{ stats.percent }}%
          </div>
        </div>
      </div>
    </UCard>

    <UiCard title="Indexing funnel" description="Recorded Search Console URL Inspection counts across your sitemap.">
      <AppIndexingFunnel :steps="funnelSteps" />
      <p class="mt-2 text-sm text-muted">
        The largest count difference is 420 URLs between crawled and indexed signals. These counts do not establish when or why indexing changed.
      </p>
    </UiCard>
  </div>
</template>
```

Give me the polished template and briefly explain each cut or move.
