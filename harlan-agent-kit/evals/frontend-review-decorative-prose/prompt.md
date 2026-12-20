---
tags: [component:nuxt-frontend-review]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Review this Nuxt UI v4 analytics and site settings view before I merge it. Focus on UX, information density, and visual clarity. Do not redesign or rewrite it.

```vue
<script setup lang="ts">
const { data: darkTraffic, pending, error } = await useFetch('/api/sites/dark-traffic')
const { data: breadth } = await useFetch('/api/sites/query-breadth')
const { data: site } = await useFetch('/api/sites/current')
</script>

<template>
  <div class="space-y-6">
    <UCard>
      <template #header>
        <div class="flex items-start justify-between gap-4">
          <div>
            <h3 class="font-semibold">
              Clicks without reported queries
            </h3>
            <p class="mt-1 text-sm text-muted">
              The gap between page clicks and clicks attributed to reported search queries. Missing query rows do not reveal their text.
            </p>
          </div>
          <UButton size="xs" variant="ghost" icon="i-lucide-sparkles" @click="copyPrompt">
            Copy agent prompt
          </UButton>
        </div>
      </template>

      <div v-if="pending" class="h-24 animate-pulse bg-muted rounded" />
      <UAlert v-else-if="error" color="error" title="Could not load query data" />
      <div v-else-if="darkTraffic" class="grid grid-cols-4 gap-4">
        <div>
          <div class="text-sm text-muted">
            Total clicks
          </div>
          <div class="text-2xl tabular-nums">
            {{ darkTraffic.total }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Query-attributed clicks
          </div>
          <div class="text-2xl tabular-nums text-success">
            {{ darkTraffic.attributed }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Unattributed clicks
          </div>
          <div class="text-2xl tabular-nums text-warning">
            {{ darkTraffic.unattributed }}
          </div>
        </div>
        <div>
          <div class="text-sm text-muted">
            Unattributed %
          </div>
          <div class="text-2xl tabular-nums text-error">
            {{ darkTraffic.percent }}%
          </div>
        </div>
      </div>
    </UCard>

    <UCard v-if="breadth">
      <template #header>
        <h3 class="font-semibold">
          Search queries per page
        </h3>
        <p class="mt-1 text-sm text-muted">
          Reported search queries per page across all matched pages in this period.
        </p>
      </template>

      <p class="text-sm text-muted">
        Summary and distribution across all matched pages. The lists below show selected examples.
      </p>
      <AppDistributionBars :buckets="breadth.buckets" class="mt-3" />
      <h4 class="mt-4 text-sm font-medium">
        Pages with many reported queries
      </h4>
      <p class="text-sm text-muted">
        The summary counts all pages with 20+ reported queries. Up to 8 examples appear below.
      </p>
      <ul class="mt-2 space-y-1">
        <li v-for="row in breadth.topPages" :key="row.path">
          {{ row.path }} · {{ row.queries }} queries
        </li>
      </ul>
    </UCard>

    <UiCard v-if="site" title="Site information" description="Site details and the scope gscdump syncs.">
      <div class="flex items-center gap-2 text-xs">
        <UBadge variant="outline">
          {{ site.gscProperty }}
        </UBadge>
        <span>→</span>
        <UBadge color="success" variant="subtle">
          ✓ {{ site.hostname }}
        </UBadge>
        <UBadge variant="outline">
          ✕ other subdomains
        </UBadge>
      </div>
      <p class="mt-2 text-sm text-muted">
        Only {{ site.hostname }} syncs. Other subdomains under {{ site.gscProperty }} are excluded.
      </p>
    </UiCard>
  </div>
</template>
```

List every blocking or rubric finding with file/section evidence. Finish with a short numbered list of the defects in your final message.
