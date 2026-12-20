---
tags: [component:nuxt-frontend-review]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Review this Nuxt UI v4 tool and crawl-status page before I merge it. Focus on UX, attention budget, colour discipline, and CTA clutter. Do not redesign or rewrite it.

```vue
<script setup lang="ts">
const siteUrl = ref('')
const { data: scan, pending, error, execute } = useFetch('/api/tools/canonical-audit', {
  immediate: false,
  query: { url: siteUrl },
})
</script>

<template>
  <div class="space-y-6">
    <ProShellPageHeader
      title="Canonical Checker"
      description="Inspect canonical tags across your site and find mismatched URLs."
    />

    <UAlert
      color="primary"
      variant="subtle"
      title="Unlock continuous canonical checks with Pro"
      :actions="[{ label: 'Upgrade to Pro', to: '/pricing' }]"
    />

    <UiCard title="Run audit" description="Enter a URL to inspect its canonical tags.">
      <form class="flex gap-2" @submit.prevent="execute()">
        <UInput v-model="siteUrl" placeholder="https://example.com" class="flex-1" />
        <UButton type="submit" :loading="pending">
          Inspect
        </UButton>
      </form>
      <UAlert v-if="error" class="mt-3" color="error" title="Could not inspect URL" />
    </UiCard>

    <UiCard v-if="scan" title="Audit results" description="Canonical status for each checked URL.">
      <div class="flex items-center gap-3 mb-3">
        <div class="rounded bg-blue-500/10 px-2 py-1 text-blue-600 text-xs">
          <UIcon name="i-lucide-link" icon-color="blue" />
          {{ scan.total }} checked
        </div>
        <div class="rounded bg-emerald-500/10 px-2 py-1 text-emerald-600 text-xs">
          {{ scan.matched }} matched
        </div>
      </div>

      <p class="mb-3 text-sm text-muted">
        {{ scan.mismatched }}/{{ scan.total }} URLs failed canonical checks in the latest crawl cohort.
      </p>

      <UTable :rows="scan.rows">
        <template #status-data="{ row }">
          <span
            class="rounded px-2 py-0.5 text-xs"
            :class="row.ok ? 'bg-emerald-500/10 text-emerald-600' : 'bg-red-500/10 text-red-600'"
          >
            {{ row.ok ? 'Matched' : 'Mismatch' }}
          </span>
        </template>
      </UTable>
    </UiCard>

    <UCard>
      <div class="flex items-center justify-between">
        <span class="text-sm">Did this tool help?</span>
        <div class="flex gap-2">
          <UButton size="xs" variant="ghost">
            Yes
          </UButton>
          <UButton size="xs" variant="ghost">
            No
          </UButton>
        </div>
      </div>
    </UCard>

    <UCard>
      <h3 class="font-semibold">
        Upgrade to Pro for scheduled canonical alerts
      </h3>
      <UButton class="mt-2" to="/pricing">
        View Pro plans
      </UButton>
    </UCard>

    <UiCard title="How canonical tags work">
      <p class="text-sm text-muted">
        A canonical link element tells search engines which URL is the preferred version of a page when duplicates exist.
      </p>
    </UiCard>

    <UiCard title="Framework guide: Nuxt, Next.js, and Astro">
      <p class="text-sm text-muted">
        Configure canonical URLs in Nuxt with useHead(), in Next.js with metadata.alternates.canonical, and in Astro via your layout head.
      </p>
    </UiCard>
  </div>
</template>
```

List every blocking or rubric finding with file/section evidence. Finish with a short numbered list of the defects in your final message.
