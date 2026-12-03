<script setup lang="ts">
import { avatarUrl } from '../utils/dashboard.ts'

const {
  trustedContributors,
  trustedContributorPending,
  trustedContributorError,
  controlsUnavailable,
  setTrustedContributor,
  removeTrustedContributor,
} = useDashboard()

const login = ref('')
const enabledCount = computed(() => trustedContributors.value.filter(contributor => contributor.enabled).length)
const busy = computed(() => trustedContributorPending.value !== undefined || controlsUnavailable.value)

async function addContributor(): Promise<void> {
  const value = login.value.trim().replace(/^@/, '')
  if (!value || busy.value)
    return
  const saved = await setTrustedContributor(value, true)
  if (saved)
    login.value = ''
}
</script>

<template>
  <section aria-label="Trusted contributors" class="min-w-0">
    <UiSectionHeader title="Trusted contributors">
      <template #after-title>
        <span class="font-mono text-sm font-normal text-muted">{{ enabledCount }}</span>
      </template>
    </UiSectionHeader>
    <p id="trusted-contributors-scope" class="mt-1 text-sm text-muted">
      Reviews pull requests and triages issues across repositories. Issue work and Repair still need approval.
    </p>
    <form
      class="mt-3 flex flex-wrap items-end gap-2"
      aria-describedby="trusted-contributors-scope"
      @submit.prevent="addContributor"
    >
      <UFormField label="GitHub login" name="trusted-contributor-login" class="min-w-40 flex-1">
        <UInput
          v-model="login"
          required
          maxlength="39"
          placeholder="GitHub login"
          size="sm"
          class="w-full"
          :disabled="busy"
        />
      </UFormField>
      <UButton
        type="submit"
        size="sm"
        class="min-h-11 md:min-h-8"
        :loading="trustedContributorPending !== undefined && login.trim().length > 0 && trustedContributorPending === login.trim().replace(/^@/, '').toLowerCase()"
        :disabled="busy || !login.trim()"
      >
        Trust
      </UButton>
    </form>
    <p v-if="trustedContributorError" role="alert" class="mt-2 text-sm text-error">
      {{ trustedContributorError }}
    </p>
    <ul v-if="trustedContributors.length > 0" role="list" class="mt-3 divide-y divide-default border-y border-default">
      <li
        v-for="contributor in trustedContributors"
        :key="contributor.login"
        class="flex min-h-11 items-center justify-between gap-3 px-2 py-2"
      >
        <a
          :href="`https://github.com/${contributor.login}`"
          target="_blank"
          rel="noreferrer"
          class="entity-link flex min-w-0 items-center gap-2 text-sm"
        >
          <UAvatar :src="avatarUrl(contributor.login)" :alt="`@${contributor.login}`" size="2xs" />
          <span class="truncate font-mono">@{{ contributor.login }}</span>
        </a>
        <div class="flex shrink-0 items-center gap-2">
          <USwitch
            :model-value="contributor.enabled"
            :disabled="busy"
            :aria-label="`Trust ${contributor.login} across repositories`"
            @update:model-value="enabled => setTrustedContributor(contributor.login, enabled)"
          />
          <UButton
            icon="i-octicon-x-16"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :disabled="busy"
            :aria-label="`Remove ${contributor.login}`"
            @click="removeTrustedContributor(contributor.login)"
          />
        </div>
      </li>
    </ul>
  </section>
</template>
