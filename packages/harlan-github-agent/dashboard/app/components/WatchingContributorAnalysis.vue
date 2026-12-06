<script setup lang="ts">
import type { ContributorAnalysisStatus, ContributorTrustChange } from '../../../src/contributor-analysis.ts'

const status = shallowRef<ContributorAnalysisStatus>({ _tag: 'Off' })
const pilot = computed(() => status.value._tag === 'Enabled'
  ? status.value
  : undefined)
const login = ref('')
const pending = ref(false)
const requestError = ref('')
const issueRoutes = {
  INVESTIGATE: 'Investigate',
  NEEDS_INFO: 'Needs more information',
  DISCUSSION: 'Discussion',
}
const reviewAssessments = {
  NO_FINDING: 'No finding in supplied patch',
  CORRECTNESS: 'Possible correctness defect',
  REGRESSION: 'Possible regression',
  ROBUSTNESS: 'Possible failure handling defect',
  SECURITY: 'Possible security concern',
  INSUFFICIENT_CONTEXT: 'Needs more context',
}

async function refresh(): Promise<void> {
  pending.value = true
  requestError.value = ''
  try {
    status.value = await $fetch<ContributorAnalysisStatus>('/api/contributor-analysis')
  }
  catch {
    requestError.value = 'Contributor analysis could not refresh.'
  }
  finally { pending.value = false }
}

async function changeTrust(change: ContributorTrustChange): Promise<void> {
  pending.value = true
  requestError.value = ''
  try {
    status.value = await $fetch<ContributorAnalysisStatus>('/api/contributor-analysis/trust', { method: 'POST', body: change })
    if (change.action === 'grant')
      login.value = ''
  }
  catch {
    requestError.value = change.action === 'grant'
      ? 'Trust could not be granted. Check the GitHub login and try again.'
      : 'Trust could not be revoked. Try again.'
  }
  finally { pending.value = false }
}

onMounted(() => void refresh())
</script>

<template>
  <section v-if="pilot" aria-label="Contributor analysis" class="min-w-0">
    <UiSectionHeader title="Contributor analysis">
      <template #actions>
        <UButton color="neutral" variant="ghost" size="sm" class="min-h-11" :loading="pending" @click="refresh">
          Refresh
        </UButton>
      </template>
    </UiSectionHeader>
    <a class="text-sm text-default underline" :href="`https://github.com/${pilot.repository}`">{{ pilot.repository }}</a>
    <p id="contributor-trust-scope" class="mt-1 text-sm text-muted">
      Issue work and Repair still need approval.
    </p>
    <form
      class="mt-3 flex flex-wrap items-end gap-2"
      aria-describedby="contributor-trust-scope"
      @submit.prevent="changeTrust({ action: 'grant', login: login.trim() })"
    >
      <UFormField label="GitHub login" name="login" class="min-w-40 flex-1">
        <UInput v-model="login" required maxlength="39" size="lg" class="w-full" :ui="{ base: 'min-h-11' }" />
      </UFormField>
      <UButton type="submit" size="lg" class="min-h-11" :disabled="pending || !login.trim()">
        Trust for analysis
      </UButton>
    </form>
    <p v-if="requestError || pilot.error" role="alert" class="mt-2 text-sm text-error">
      {{ requestError || pilot.error }}
    </p>
    <ul v-if="pilot.grants.length" role="list" class="mt-3 divide-y divide-default border-y border-default">
      <li v-for="grant in pilot.grants" :key="grant.id" class="flex items-center justify-between gap-2">
        <span class="min-w-0 wrap-anywhere">@{{ grant.login }}</span>
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          class="min-h-11 shrink-0"
          :aria-label="`Revoke trust for ${grant.login}`"
          :disabled="pending"
          @click="changeTrust({ action: 'revoke', accountId: grant.id })"
        >
          Revoke trust
        </UButton>
      </li>
    </ul>
    <div v-if="pilot.runs.length" class="mt-4">
      <h3 class="mb-2 text-sm font-medium">
        Recent analysis
      </h3>
      <ul role="list" class="divide-y divide-default border-y border-default">
        <li v-for="run in pilot.runs" :key="`${run.kind}:${run.number}:${run.revision}`" class="space-y-1 py-2 text-sm">
          <a class="underline" :href="`https://github.com/${pilot.repository}/${run.kind === 'issue' ? 'issues' : 'pull'}/${run.number}`">
            {{ run.kind === 'issue' ? 'Issue' : 'Pull request' }} #{{ run.number }}
          </a>
          <span v-if="run.snapshot" class="ms-2 font-mono text-muted">{{ (run.snapshot.head ?? run.snapshot.base).slice(0, 12) }}</span>
          <p v-if="run.error" class="text-error">
            {{ run.error }}
          </p>
          <p v-else-if="!run.result" class="text-muted">
            Analysis in progress.
          </p>
          <p v-if="run.result?.kind === 'issue'">
            {{ issueRoutes[run.result.route] }} · {{ Math.round(run.result.confidence * 100) }}%
          </p>
          <template v-if="run.result?.kind === 'pull_request'">
            <ul role="list" class="space-y-1">
              <li v-for="file in run.result.files" :key="file.path" class="wrap-anywhere">
                <span class="font-mono">{{ file.path }}</span>
                <span class="block text-muted">{{ reviewAssessments[file.assessment] }} · {{ Math.round(file.confidence * 100) }}%</span>
              </li>
            </ul>
            <p v-if="run.result.omittedFiles.length" class="text-muted wrap-anywhere">
              GitHub supplied no text patch for {{ run.result.omittedFiles.join(', ') }}.
            </p>
          </template>
        </li>
      </ul>
    </div>
    <p v-else-if="pilot.grants.length" class="mt-3 text-sm text-muted">
      No analysis results yet.
    </p>
  </section>
</template>
