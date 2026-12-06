<script setup lang="ts">
import { systemChipState } from '../utils/system.ts'

/**
 * `n/max` agents and one state dot. Grey is normal, amber names why work cannot
 * start, red carries the Incident count. Everything else waits in the slideover.
 */
const { compact = false } = defineProps<{ compact?: boolean }>()
const { snapshot, now, lastLiveAt } = useDashboard()
const { show } = useSystemPane()

const chip = computed(() => systemChipState(snapshot.value, now.value, lastLiveAt.value || snapshot.value.generatedAt))

const tone = computed(() => {
  if (chip.value._tag === 'Incident' || chip.value._tag === 'RepairRecovery')
    return 'error'
  return chip.value._tag === 'CannotStart' || chip.value._tag === 'GitHubRateLimited' || chip.value._tag === 'Unavailable' || chip.value._tag === 'DesktopUpdateRequired'
    ? 'warning'
    : 'neutral'
})

const incidentLabel = computed(() => chip.value._tag === 'Incident'
  ? `${chip.value.incidents} ${chip.value.incidents === 1
    ? 'Incident'
    : 'Incidents'}`
  : undefined)
const recoveryLabel = computed(() => chip.value._tag === 'RepairRecovery'
  ? `Repair recovery: ${chip.value.repairs}`
  : undefined)

const ariaLabel = computed(() => {
  if (chip.value._tag === 'Loading')
    return 'System: loading'
  if (chip.value._tag === 'Unavailable')
    return 'System: Service data is unavailable'
  const agents = `${chip.value.active} of ${chip.value.maximum} agents running`
  if (chip.value._tag === 'Incident')
    return `System: ${agents}, ${incidentLabel.value}`
  if (chip.value._tag === 'GitHubRateLimited')
    return `System: ${agents}, GitHub rate limit, ${chip.value.incidents} other Incidents`
  if (chip.value._tag === 'RepairRecovery')
    return `System: ${agents}, ${recoveryLabel.value}`
  if (chip.value._tag === 'CannotStart')
    return `System: ${agents}, ${chip.value.reason}`
  if (chip.value._tag === 'DesktopUpdateRequired')
    return `System: ${agents}, Desktop update required`
  return `System: ${agents}`
})
</script>

<template>
  <UButton color="neutral" variant="outline" size="sm" :ui="{ base: 'rounded-full px-3' }" class="whitespace-nowrap" :aria-label="ariaLabel" title="System" @click="show">
    <LiveDot :tone="tone" :live="chip._tag !== 'Loading' && chip._tag !== 'Unavailable' && chip.live" />
    <span v-if="compact" class="sm:hidden">System</span>
    <span :class="compact ? 'hidden items-center gap-1.5 sm:inline-flex' : 'contents'">
      <span v-if="chip._tag === 'Loading'" class="font-mono text-dimmed">…</span>
      <span v-else-if="chip._tag === 'Unavailable'" class="status-warning">Unavailable</span>
      <span v-else class="font-mono text-toned">{{ chip.active }}/{{ chip.maximum }}</span>
      <span v-if="chip._tag === 'CannotStart'" class="border-s border-default ps-2 status-warning">{{ chip.reason }}</span>
      <span v-else-if="chip._tag === 'DesktopUpdateRequired'" class="border-s border-default ps-2 status-warning">
        <span class="sm:hidden">Update required</span><span class="hidden sm:inline">Desktop update required</span>
      </span>
      <template v-else-if="chip._tag === 'GitHubRateLimited'">
        <span class="border-s border-default ps-2 whitespace-nowrap status-warning">GitHub rate limit</span>
        <span v-if="chip.incidents > 0" class="whitespace-nowrap status-error" :title="`${chip.incidents} other Incidents`">
          {{ chip.incidents }}<span class="hidden sm:inline"> other Incidents</span>
        </span>
      </template>

      <span v-else-if="chip._tag === 'Incident'" class="border-s border-default ps-2 status-error">{{ incidentLabel }}</span>
      <span v-else-if="chip._tag === 'RepairRecovery'" class="border-s border-default ps-2 status-error">{{ recoveryLabel }}</span>
    </span>
  </UButton>
</template>
