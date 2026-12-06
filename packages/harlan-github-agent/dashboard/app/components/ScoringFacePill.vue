<script setup lang="ts">
import type { ScoringFace, ScoringTone } from '../utils/scoring-face.ts'

/**
 * Compact `[dot] Verdict · V##` face pill.
 *
 * Uses 3-state colour on the dot and verdict word, plus a neutral `4ch`
 * tabular-mono Value token on the strict 20-step grid (`V0..V100`).
 * Never renders a repository profile on card faces.
 */
const { face } = defineProps<{
  face: ScoringFace
}>()

const toneClass: Record<ScoringTone, string> = {
  success: 'status-success',
  warning: 'status-warning',
  error: 'status-error',
  neutral: 'text-muted',
}

const summaryTitle = computed(() => {
  const { worth, confidence, ease, reason } = face.breakdown
  const axes = `W${worth}/5 · C${confidence}% · E${ease}/5`
  return reason
    ? `${axes}: ${reason}`
    : axes
})
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs"
    :title="summaryTitle"
  >
    <span class="inline-flex items-center gap-1.5 font-medium" :class="toneClass[face.tone]">
      <LiveDot :tone="face.tone" />
      <span>{{ face.label }}</span>
    </span>
    <span class="text-dimmed" aria-hidden="true">·</span>
    <span class="inline-block w-[4ch] shrink-0 text-right font-mono font-medium text-highlighted tabular-nums">{{ face.valueLabel }}</span>
  </span>
</template>
