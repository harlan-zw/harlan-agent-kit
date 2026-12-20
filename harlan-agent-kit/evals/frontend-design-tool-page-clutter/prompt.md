---
tags: [component:nuxt-frontend-design]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Polish this Nuxt UI v4 free SEO tool page (`Robots.txt Checker`). Users say the page feels noisy, cluttered with banners and rainbow badges, and buried under long docs before they even check a URL.

Keep the same core functionality and facts, including the caveat that checks simulate Googlebot and cache responses for 5 minutes, and keep the troubleshooting and framework config reference accessible for users who want it.

```vue
<script setup lang="ts">
const url = ref('')
const result = ref<{ blockedCount: number, totalCount: number, rows: Array<{ path: string, allowed: boolean, rule: string }> } | null>(null)
const pending = ref(false)
async function check() { /* calls /api/tools/robots */ }
</script>

<template>
  <div class="space-y-6">
    <UiPageHeader
      title="Robots.txt Checker"
      description="Paste a URL below to inspect its robots.txt directives and crawl rules."
    />

    <UAlert
      color="primary"
      variant="subtle"
      title="Want automated daily robots.txt monitoring?"
      description="Upgrade to Pro to monitor all your sitemaps."
      :actions="[{ label: 'Upgrade to Pro', to: '/pricing' }]"
    />

    <UiCard title="Check a URL" description="Enter a full URL to test crawl rules.">
      <p class="mb-3 text-sm text-muted">
        Checks use the Googlebot user-agent and cache results for 5 minutes.
      </p>
      <form class="flex gap-2" @submit.prevent="check">
        <UInput v-model="url" placeholder="https://example.com/blog" class="flex-1" />
        <UButton type="submit" :loading="pending">
          Check URL
        </UButton>
      </form>
    </UiCard>

    <UiCard v-if="result" title="Crawl rules" description="Rules matched for the tested paths.">
      <div class="flex items-center gap-3 mb-3">
        <div class="flex items-center gap-2 rounded-md bg-blue-500/10 px-2.5 py-1 text-blue-600">
          <UIcon name="i-lucide-globe" icon-color="blue" />
          <span>{{ result.totalCount }} URLs checked</span>
        </div>
        <div class="flex items-center gap-2 rounded-md bg-emerald-500/10 px-2.5 py-1 text-emerald-600">
          <UIcon name="i-lucide-check-circle" />
          <span>{{ result.totalCount - result.blockedCount }} allowed</span>
        </div>
      </div>

      <p class="mb-3 text-sm text-muted">
        {{ result.blockedCount }}/{{ result.totalCount }} URLs blocked by robots.txt across your crawled sample.
      </p>

      <UTable :rows="result.rows">
        <template #allowed-data="{ row }">
          <span
            class="inline-flex items-center rounded px-2 py-0.5 text-xs font-medium"
            :class="row.allowed ? 'bg-emerald-500/10 text-emerald-600' : 'bg-red-500/10 text-red-600'"
          >
            {{ row.allowed ? 'Allowed' : 'Blocked' }}
          </span>
        </template>
      </UTable>
    </UiCard>

    <UCard>
      <div class="flex items-center justify-between">
        <span class="text-sm font-medium">Was this tool helpful?</span>
        <div class="flex gap-2">
          <UButton size="xs" variant="outline" icon="i-lucide-thumbs-up">
            Yes
          </UButton>
          <UButton size="xs" variant="outline" icon="i-lucide-thumbs-down">
            No
          </UButton>
        </div>
      </div>
    </UCard>

    <UCard>
      <div class="flex items-center justify-between gap-4">
        <div>
          <h3 class="font-semibold">
            Monitor robots.txt changes automatically with Pro
          </h3>
          <p class="text-sm text-muted">
            Get alerts when a deploy accidentally blocks Googlebot.
          </p>
        </div>
        <UButton to="/pricing">
          Start Pro trial
        </UButton>
      </div>
    </UCard>

    <UiCard title="Troubleshooting robots.txt errors">
      <div class="space-y-2 text-sm text-muted">
        <p>Check that your file is served at the exact root path with HTTP 200 and plain text content type.</p>
        <p>Wildcard rules match the longest path prefix first; Allow overrides Disallow of equal length.</p>
      </div>
    </UiCard>

    <UiCard title="Framework setup: Nuxt, Next.js, and Astro">
      <div class="space-y-2 text-sm text-muted">
        <p>In Nuxt, install @nuxtjs/robots and configure rules inside nuxt.config.ts.</p>
        <p>In Next.js, export a robots() function from app/robots.ts.</p>
        <p>In Astro, place robots.txt in public/ or use astro-robots-txt.</p>
      </div>
    </UiCard>
  </div>
</template>
```

Give me the polished template and briefly explain each cut or move.
