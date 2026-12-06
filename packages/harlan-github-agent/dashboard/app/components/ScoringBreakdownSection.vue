<script setup lang="ts">
import type { RepoProfilePresentation, ScoringFace, ScoringTone } from '../utils/scoring-face.ts'
import { formatTriangleWeights, scoringAxisTone } from '../utils/scoring-face.ts'

/**
 * Detail slideover section showing the repository profile (`Strict | Balanced | Frugal | Rapid`)
 * and the independent W / C / E scoring breakdown. Kept off Board card faces by design.
 */
const { face, profile } = defineProps<{
  face?: ScoringFace
  profile: RepoProfilePresentation
}>()

const axisClass: Record<ScoringTone, string> = {
  success: 'status-success',
  warning: 'status-warning',
  error: 'status-error',
  neutral: 'text-highlighted',
}

const worthTone = computed(() => face === undefined
  ? 'neutral'
  : scoringAxisTone('worth', face.breakdown.worth))
const confidenceTone = computed(() => face === undefined
  ? 'neutral'
  : scoringAxisTone('confidence', face.breakdown.confidence))
const easeTone = computed(() => face === undefined
  ? 'neutral'
  : scoringAxisTone('ease', face.breakdown.ease))
</script>

<template>
  <section class="flex flex-col gap-3 rounded-md border border-default bg-muted/50 px-3 py-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="field-label">
        Scoring &amp; profile
      </p>
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span class="font-medium text-highlighted">
          {{ profile.label }}<span v-if="profile.customName" class="font-normal text-muted"> ({{ profile.customName }})</span>
        </span>
        <span class="font-mono text-dimmed">{{ formatTriangleWeights(profile.triangle) }}</span>
        <span v-if="profile.multiAgentPool" class="rounded border border-default px-1.5 py-0.5 font-mono text-[11px] text-muted">3-agent pool</span>
        <span v-if="!profile.configured" class="text-dimmed">default</span>
      </div>
    </div>

    <template v-if="face">
      <div class="flex flex-wrap items-center justify-between gap-2 border-t border-default pt-2.5">
        <ScoringFacePill :face="face" />
        <span class="font-mono text-xs text-dimmed">Priority {{ profile.fleetPriority }}</span>
      </div>

      <p v-if="face.breakdown.reason" class="text-xs text-muted">
        {{ face.breakdown.reason }}
      </p>

      <div class="grid grid-cols-3 gap-2 border-t border-default pt-2.5 text-xs">
        <div>
          <span class="field-label block">Worth</span>
          <p class="mt-0.5 font-mono font-medium" :class="axisClass[worthTone]">
            W{{ face.breakdown.worth }}/5
          </p>
          <p v-if="face.breakdown.visionFit" class="text-dimmed">
            {{ face.breakdown.visionFit }}
          </p>
        </div>
        <div>
          <span class="field-label block">Confidence</span>
          <p class="mt-0.5 font-mono font-medium" :class="axisClass[confidenceTone]">
            C{{ face.breakdown.confidence }}%
          </p>
          <p v-if="face.breakdown.scopeFit" class="text-dimmed">
            {{ face.breakdown.scopeFit }}
          </p>
        </div>
        <div>
          <span class="field-label block">Ease</span>
          <p class="mt-0.5 font-mono font-medium" :class="axisClass[easeTone]">
            E{{ face.breakdown.ease }}/5
          </p>
        </div>
      </div>
    </template>
  </section>
</template>
