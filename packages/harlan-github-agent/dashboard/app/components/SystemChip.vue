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
  if (chip.value._tag === 'Incident')
    return 'error'
  if (chip.value._tag === 'CannotStart' || chip.value._tag === 'GitHubRateLimited' || chip.value._tag === 'Unavailable' || chip.value._tag === 'DesktopUpdateRequired' || chip.value._tag === 'PulldOffline' || chip.value._tag === 'PulldDriverWarning')
    return 'warning'
  return chip.value._tag === 'Normal' && chip.value.live
    ? 'success'
    : 'neutral'
})

const tooltip = computed(() => chip.value._tag === 'PulldDriverWarning'
  ? `Pulld: ${chip.value.detail}`
  : 'System')

const pulldActive = computed(() => {
  if (chip.value._tag === 'Loading' || chip.value._tag === 'Unavailable')
    return undefined
  const pulld = chip.value.pulld
  if (pulld === undefined || (pulld.running === 0 && pulld.queued === 0))
    return undefined
  return pulld
})

const incidentLabel = computed(() => chip.value._tag === 'Incident'
  ? `${chip.value.incidents} ${chip.value.incidents === 1
    ? 'Incident'
    : 'Incidents'}`
  : undefined)

const ariaLabel = computed(() => {
  if (chip.value._tag === 'Loading')
    return 'System: loading'
  if (chip.value._tag === 'Unavailable')
    return 'System: Service data is unavailable'
  const agents = `${chip.value.active} of ${chip.value.maximum} agents running`
  const pulld = pulldActive.value
    ? `, ${pulldActive.value.label}`
    : ''
  if (chip.value._tag === 'Incident')
    return `System: ${agents}${pulld}, ${incidentLabel.value}`
  if (chip.value._tag === 'GitHubRateLimited')
    return `System: ${agents}${pulld}, GitHub rate limit, ${chip.value.incidents} other Incidents`
  if (chip.value._tag === 'CannotStart')
    return `System: ${agents}${pulld}, ${chip.value.reason}`
  if (chip.value._tag === 'DesktopUpdateRequired')
    return `System: ${agents}${pulld}, Desktop update required`
  if (chip.value._tag === 'PulldOffline')
    return `System: ${agents}, ${chip.value.reason}`
  if (chip.value._tag === 'PulldDriverWarning')
    return `System: ${agents}${pulld}, ${chip.value.reason}`
  return `System: ${agents}${pulld}`
})
</script>

<template>
  <UButton color="neutral" variant="outline" size="sm" :ui="{ base: 'rounded-full px-3' }" class="whitespace-nowrap" :aria-label="ariaLabel" :title="tooltip" @click="show">
    <LiveDot :tone="tone" :live="chip._tag !== 'Loading' && chip._tag !== 'Unavailable' && chip.live" />
    <span v-if="compact" class="sm:hidden">System</span>
    <span :class="compact ? 'hidden items-center gap-1.5 sm:inline-flex' : 'contents'">
      <span v-if="chip._tag === 'Loading'" class="font-mono text-dimmed">…</span>
      <span v-else-if="chip._tag === 'Unavailable'" class="status-warning">Unavailable</span>
      <span v-else class="font-mono text-toned">{{ chip.active }}/{{ chip.maximum }}</span>
      <span
        v-if="pulldActive"
        class="border-s border-default ps-2 font-mono"
        :class="pulldActive.running > 0 ? 'status-success' : 'text-toned'"
      >{{ pulldActive.label }}</span>
      <span v-if="chip._tag === 'CannotStart'" class="border-s border-default ps-2 status-warning">{{ chip.reason }}</span>
      <span v-else-if="chip._tag === 'PulldOffline'" class="border-s border-default ps-2 status-warning">{{ chip.reason }}</span>
      <span v-else-if="chip._tag === 'PulldDriverWarning'" class="border-s border-default ps-2 status-warning">{{ chip.reason }}</span>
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
    </span>
  </UButton>
</template>
