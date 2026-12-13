<script setup lang="ts">
import type { PulldBridgeStatus } from '../../../src/pulld-bridge-status.ts'
import { useLocalStorage } from '@vueuse/core'
import { formatElapsed, pulldBridgePresentation } from '../utils/system.ts'

const { status, now, relativeTime } = defineProps<{
  status: PulldBridgeStatus
  now: Date
  relativeTime: (value: string | null) => string
}>()

const emit = defineEmits<{ openSystem: [] }>()

const bridge = computed(() => pulldBridgePresentation(status))
const recentOpen = useLocalStorage('agent:board-pulld-recent-open', true, { initOnMounted: true })
const failedRecentCount = computed(() => bridge.value?.recentJobRows.filter(run => run.state === 'failed').length ?? 0)
const headerDotTone = computed(() => {
  if (!bridge.value)
    return 'neutral' as const
  if (bridge.value.tone === 'warning')
    return 'warning' as const
  return bridge.value.runningCount > 0
    ? 'success' as const
    : 'neutral' as const
})
const hasActiveContent = computed(() => (bridge.value?.activeJobRows.length ?? 0) > 0 || (bridge.value?.runningCount ?? 0) > 0)
const hasBridgeOfflineDetail = computed(() => bridge.value?._tag !== 'Connected' && bridge.value?.tone === 'warning' && Boolean(bridge.value.detail))
const hasUnhealthyDrivers = computed(() => (bridge.value?.unhealthyDrivers.length ?? 0) > 0)
const hasWarningContent = computed(() => hasBridgeOfflineDetail.value || hasUnhealthyDrivers.value)
</script>

<template>
  <section v-if="bridge" aria-labelledby="pulld-heading" class="shrink-0">
    <UiCard size="xs" flush>
      <template #header>
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <LiveDot :tone="headerDotTone" :live="bridge.runningCount > 0" />
          <h2 id="pulld-heading" class="text-sm font-medium text-highlighted">
            Pulld
          </h2>
          <StateBadge :tone="bridge.tone" :label="bridge.label" />
          <span class="font-mono text-xs text-muted">{{ bridge.capacitySummary }}</span>
          <span v-if="bridge.queuedCount > 0" class="font-mono text-xs text-toned">{{ bridge.queuedCount }} queued</span>
          <div class="ms-auto flex items-center gap-1.5">
            <UButton
              v-if="bridge.recentJobRows.length > 0"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 md:min-h-0"
              :icon="recentOpen ? 'i-octicon-chevron-down-16' : 'i-octicon-chevron-right-16'"
              :aria-expanded="recentOpen"
              aria-controls="pulld-recent-runs"
              @click="recentOpen = !recentOpen"
            >
              Recent
              <span class="font-mono text-muted">{{ bridge.recentJobRows.length }}</span>
              <span v-if="failedRecentCount > 0" class="font-mono status-error">{{ failedRecentCount }} failed</span>
            </UButton>
            <UButton
              v-if="bridge.tone === 'warning'"
              size="xs"
              color="neutral"
              variant="outline"
              class="min-h-11 md:min-h-0"
              @click="emit('openSystem')"
            >
              System
            </UButton>
          </div>
        </div>
      </template>

      <p v-if="hasBridgeOfflineDetail" class="px-3 py-2 text-sm status-warning">
        {{ bridge.detail }}
      </p>

      <div
        v-if="hasUnhealthyDrivers"
        role="status"
        aria-label="Pulld driver warnings"
        class="bg-warning/5 px-3 py-2 text-sm"
        :class="hasBridgeOfflineDetail ? 'border-t border-default' : undefined"
      >
        <ul class="space-y-1" role="list">
          <li
            v-for="driver in bridge.unhealthyDrivers"
            :key="driver.daemonId ? `${driver.daemonId}:${driver.id}` : driver.id"
            class="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5"
          >
            <span class="font-mono font-medium status-warning">{{ driver.kind }}</span>
            <span v-if="driver.daemonName" class="font-mono text-xs text-muted">({{ driver.daemonName }})</span>
            <span class="break-words status-warning">· {{ driver.detail || 'Driver is not ready.' }}</span>
          </li>
        </ul>
      </div>

      <ul
        v-if="bridge.activeJobRows.length > 0"
        aria-label="Active Pulld runs"
        class="max-h-48 divide-y divide-muted overflow-y-auto"
        :class="hasWarningContent ? 'border-t border-default' : undefined"
        role="list"
      >
        <li
          v-for="run in bridge.activeJobRows"
          :key="run.id"
          class="flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 text-sm"
        >
          <StateBadge :tone="run.tone" :label="run.stateLabel" :live="run.live" />
          <UBadge color="neutral" variant="outline" size="sm" class="font-mono">
            {{ run.trigger }}
          </UBadge>
          <a
            v-if="run.url"
            :href="run.url"
            target="_blank"
            rel="noreferrer"
            class="entity-link inline-flex min-w-0 items-center gap-1 font-medium text-highlighted"
          >
            <RepositoryIdentity :repository="run.repo">
              <span v-if="run.reference" class="font-mono font-normal text-muted"> {{ run.reference }}</span>
            </RepositoryIdentity>
            <UIcon name="i-octicon-link-external-16" class="size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
          </a>
          <span v-else class="inline-flex min-w-0 items-center gap-1 font-medium text-highlighted">
            <RepositoryIdentity :repository="run.repo">
              <span v-if="run.reference" class="font-mono font-normal text-muted"> {{ run.reference }}</span>
            </RepositoryIdentity>
          </span>
          <span class="font-mono text-xs text-muted">
            {{ run.backend }}<template v-if="run.daemonName"> · {{ run.daemonName }}</template>
          </span>
          <span class="ms-auto shrink-0 font-mono text-xs text-toned">{{ formatElapsed(Date.parse(run.createdAt), now) }}</span>
        </li>
      </ul>

      <p
        v-else-if="bridge.runningCount > 0"
        class="px-3 py-2 text-sm text-muted"
        :class="hasWarningContent ? 'border-t border-default' : undefined"
      >
        {{ bridge.runningCount }} active {{ bridge.runningCount === 1 ? 'run' : 'runs' }} on relay.
      </p>

      <ul
        v-if="bridge.recentJobRows.length > 0 && recentOpen"
        id="pulld-recent-runs"
        aria-label="Recent Pulld runs"
        class="max-h-44 divide-y divide-muted overflow-y-auto"
        :class="hasActiveContent || hasWarningContent ? 'border-t border-default' : undefined"
        role="list"
      >
        <li
          v-for="run in bridge.recentJobRows"
          :key="run.id"
          class="flex min-h-9 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-1.5 text-sm"
        >
          <StateBadge :tone="run.tone" :label="run.stateLabel" />
          <UBadge color="neutral" variant="subtle" size="sm" class="font-mono">
            {{ run.trigger }}
          </UBadge>
          <a
            v-if="run.url"
            :href="run.url"
            target="_blank"
            rel="noreferrer"
            class="entity-link inline-flex min-w-0 items-center gap-1 text-toned"
          >
            <RepositoryIdentity :repository="run.repo">
              <span v-if="run.reference" class="font-mono text-muted"> {{ run.reference }}</span>
            </RepositoryIdentity>
            <UIcon name="i-octicon-link-external-16" class="size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
          </a>
          <span v-else class="inline-flex min-w-0 items-center gap-1 text-toned">
            <RepositoryIdentity :repository="run.repo">
              <span v-if="run.reference" class="font-mono text-muted"> {{ run.reference }}</span>
            </RepositoryIdentity>
          </span>
          <span class="hidden font-mono text-xs text-dimmed sm:inline">
            {{ run.backend }}<template v-if="run.daemonName"> · {{ run.daemonName }}</template>
          </span>
          <time :datetime="run.updatedAt" class="ms-auto shrink-0 font-mono text-xs text-dimmed">{{ relativeTime(run.updatedAt) }}</time>
        </li>
      </ul>
    </UiCard>
  </section>
</template>
