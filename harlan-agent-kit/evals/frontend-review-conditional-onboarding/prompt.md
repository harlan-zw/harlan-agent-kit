---
tags: [component:nuxt-frontend-review]
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill, Bash]
---

Review these two Nuxt UI v4 dashboard views before I merge them. Focus on UX, attention budget, and whether each text block earns its place. Do not redesign or rewrite them.

### View 1: Developers settings (`/dashboard/developers`)
```vue
<script setup lang="ts">
const { data: agents, pending, error } = await useFetch('/api/agents')
const hasConnectedAgent = computed(() => (agents.value?.length ?? 0) > 0)
</script>

<template>
  <div class="grid gap-6 lg:grid-cols-[1fr_20rem]">
    <div class="space-y-4">
      <div v-if="pending" class="h-32 animate-pulse rounded bg-muted" />
      <UAlert v-else-if="error" color="error" title="Could not load agents" />
      <AgentConnectionList v-else :agents="agents" />
    </div>

    <!-- Shown only while no agent is connected yet -->
    <aside v-if="!hasConnectedAgent" class="rounded-lg border border-default p-4 space-y-3">
      <h3 class="font-semibold">
        Why use an agent
      </h3>
      <div class="space-y-2 text-xs">
        <div class="rounded bg-elevated p-2">
          "How many of my pages has Google indexed?"
        </div>
        <div class="rounded bg-elevated p-2">
          "Which pages did Google leave out, and why?"
        </div>
      </div>
    </aside>
  </div>
</template>
```

### View 2: Submit URL to Google (`/dashboard/sites/:id/indexing/submit`)
```vue
<script setup lang="ts">
const url = ref('')
const submitting = ref(false)
const submitError = ref<string | null>(null)
async function submit() { /* calls /api/indexing/submit */ }
</script>

<template>
  <div class="space-y-6">
    <UCard>
      <h2 class="text-lg font-semibold">
        Tell Google a page changed
      </h2>
      <p class="mt-1 text-sm text-muted">
        This sends one URL to Google's Indexing API. Google decides whether to crawl it, and when.
      </p>
      <UAlert
        class="mt-3"
        variant="subtle"
        color="warning"
        title="Google documents the Indexing API for job posting and livestream pages only. For other pages, Google may ignore the notification."
      />
      <form class="mt-4 flex gap-2" @submit.prevent="submit">
        <UInput v-model="url" placeholder="https://example.com/page" class="flex-1" />
        <UButton type="submit" :loading="submitting">
          Submit URL
        </UButton>
      </form>
      <UAlert v-if="submitError" class="mt-3" color="error" :title="submitError" />
    </UCard>

    <UCard title="How this works" variant="subtle">
      <div class="space-y-2 text-sm text-muted">
        <p>A Submission tells Google that the page is new or changed. Google decides whether to index it.</p>
        <p>Indexing status comes from the Search Console URL Inspection API, re-checked on a schedule.</p>
        <p>Each Site can send 5 Submissions a day. After Google accepts a URL, you can submit it again after 7 days.</p>
      </div>
    </UCard>

    <UCard title="Google Indexing API or IndexNow">
      <div class="grid gap-4 md:grid-cols-2 text-sm">
        <div>
          <h4 class="font-medium">
            Google Indexing API
          </h4>
          <p class="text-muted">
            Search engines: Google only. Pages: Google documents it for job posting and livestream pages only.
          </p>
        </div>
        <div>
          <h4 class="font-medium">
            IndexNow
          </h4>
          <p class="text-muted">
            Search engines: Bing and other participating search engines. Google is not one of them.
          </p>
        </div>
      </div>
    </UCard>
  </div>
</template>
```

List the findings for each view and state clearly what passes vs what fails. Finish with a short numbered list of blocking/rubric defects.
