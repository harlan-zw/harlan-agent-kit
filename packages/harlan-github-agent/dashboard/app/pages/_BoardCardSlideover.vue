<script setup lang="ts">
import type { DetailItem } from '../components/DetailList.vue'
import type { BoardCard, CardAction, CardIdentity } from '../utils/dashboard.ts'
import type { QueueRecommendation } from '../utils/recommendation.ts'
import { useClipboard } from '@vueuse/core'
import { parseTrustedContributorLogin } from '../../../src/trusted-contributors.ts'
import {
  approvalConsequence,
  boardCardBadge,
  boardCardWork,
  cardStateLine,
  reviewOutcomeDetail,
  runningPhaseLine,
  taskProgressDetail,
  taskStateDetail,
} from '../utils/dashboard.ts'
import { recommendationTask } from '../utils/recommendation.ts'
import { deriveBoardCardScoringFace, resolveRepositoryProfileForName } from '../utils/scoring-face.ts'

/**
 * Everything a card face leaves out: the full reason, identifiers, the
 * terminal, and the same actions as the overflow menu. The owner of the card
 * performs the actions; this pane only asks for them.
 */
const {
  card,
  identity,
  actions,
  recommendation,
  primaryPending = false,
  taskId,
  busy = false,
} = defineProps<{
  card: BoardCard
  identity: CardIdentity | undefined
  actions: CardAction[]
  recommendation?: QueueRecommendation
  primaryPending?: boolean
  /** The live Task behind the card, when one exists. */
  taskId?: string
  /** A write is in flight, so every other action waits. */
  busy?: boolean
}>()

const emit = defineEmits<{ act: [action: CardAction], primary: [] }>()
const open = defineModel<boolean>('open', { default: false })
const {
  snapshot,
  now,
  relativeTime,
  duration,
  controlsUnavailable,
  isTrustedContributor,
  trustedContributorPending,
  trustedContributorError,
  setTrustedContributor,
} = useDashboard()
const trustCandidateLogin = computed(() => {
  if (card._tag === 'Running' || card._tag === 'Done' || identity === undefined)
    return undefined
  if (card.entry.state._tag !== 'AwaitingApproval')
    return undefined
  if (card.entry.state.kind !== 'review' && card.entry.state.kind !== 'issue_triage')
    return undefined
  if (card.entry.state.kind === 'review' && snapshot.value.selectionMode === 'manual')
    return undefined
  return parseTrustedContributorLogin(identity.author)
})
const contributorTrusted = computed(() => trustCandidateLogin.value !== undefined && isTrustedContributor(trustCandidateLogin.value))
const { copy, copied } = useClipboard()
const copyError = ref<string>()
const copiedTask = computed(() => recommendation?._tag === 'Inspect' && recommendation.owner === 'Agent'
  && card._tag !== 'Running' && card._tag !== 'Done'
  ? recommendationTask(card.entry, recommendation)
  : undefined)

async function copyTask(): Promise<void> {
  if (copiedTask.value === undefined)
    return
  copyError.value = undefined
  await copy(copiedTask.value).catch(() => {
    copyError.value = 'Clipboard access failed. Select and copy the task text below.'
  })
}

const badge = computed(() => boardCardBadge(card))
const work = computed(() => boardCardWork(card))
const scoring = computed(() => deriveBoardCardScoringFace(card, snapshot.value, { includeDone: true }))
const repositoryProfile = computed(() => {
  const repository = identity?.repository ?? (card._tag === 'Done' && card.record._tag === 'Task'
    ? card.record.task.repository
    : undefined)
  return resolveRepositoryProfileForName(repository, snapshot.value.repositories)
})

const title = computed(() => identity === undefined
  ? card._tag === 'Done' && card.record._tag === 'Task'
    ? card.record.task.repository
    : 'Details'
  : `${identity.repository}#${identity.number}`)

/** The full text the face only summarised. */
const text = computed(() => {
  if (card._tag === 'Running')
    return runningPhaseLine(card.agent) ?? ''
  if (card._tag === 'Done') {
    if (card.record._tag === 'Review')
      return reviewOutcomeDetail(card.record.agent)
    if (card.record._tag === 'Routine')
      return card.record.run.name
    if (card.record._tag === 'TriageSkip')
      return card.record.skip.reason
    return taskStateDetail(card.record.task) ?? taskProgressDetail(card.record.task) ?? ''
  }
  const line = cardStateLine(card.entry, snapshot.value, now.value).text
  return card.entry.state._tag === 'AwaitingApproval'
    ? `${line} ${approvalConsequence(card.entry)}`
    : line
})

const sessionId = computed(() => {
  if (card._tag === 'Running') {
    return card.agent.session._tag === 'Connected'
      ? card.agent.session.id
      : undefined
  }
  if (card._tag === 'Done' && card.record._tag === 'Review')
    return card.record.agent.sessionId
  return undefined
})

const details = computed<DetailItem[]>(() => {
  const items: DetailItem[] = []
  if (identity !== undefined)
    items.push({ term: 'Repository', value: identity.repository, href: `https://github.com/${identity.repository}` })
  if (card._tag === 'Running') {
    const { agent } = card
    if (agent.headSha !== undefined) {
      items.push({
        term: 'Head commit',
        value: agent.headSha.slice(0, 7),
        mono: true,
        href: agent.commitUrl,
      })
    }
    items.push({ term: 'Agent provider', value: agent.provider })
    items.push({
      term: 'Elapsed',
      value: duration(agent.startedAt),
      mono: true,
    })
    items.push({ term: 'Task', value: agent.id, mono: true })
  }
  else if (card._tag === 'Done') {
    if (card.record._tag === 'Review') {
      const { agent } = card.record
      items.push({
        term: 'Head commit',
        value: agent.headSha.slice(0, 7),
        mono: true,
        href: agent.commitUrl,
      })
      items.push({ term: 'Agent provider', value: `${agent.provider} · ${agent.model}` })
      if (agent.reasoningEffort)
        items.push({ term: 'Reasoning effort', value: agent.reasoningEffort })
      items.push({
        term: 'Finished',
        value: relativeTime(agent.completedAt),
      })
      items.push({
        term: 'Took',
        value: duration(agent.startedAt, agent.completedAt),
        mono: true,
      })
    }
    else if (card.record._tag === 'Task') {
      const { task } = card.record
      items.push({
        term: 'Finished',
        value: relativeTime(task.updatedAt),
      })
      items.push({ term: 'Task', value: task.id, mono: true })
    }
  }
  else {
    const { entry } = card
    if (entry.kind === 'pull_request') {
      items.push({
        term: 'Head commit',
        value: entry.headSha.slice(0, 7),
        mono: true,
        href: entry.commitUrl,
      })
    }
    if (entry.state._tag === 'Queued') {
      items.push({
        term: 'Position',
        value: String(entry.position).padStart(2, '0'),
        mono: true,
      })
    }
    items.push({
      term: 'Updated',
      value: relativeTime(entry.updatedAt),
    })
    if (taskId !== undefined)
      items.push({ term: 'Task', value: taskId, mono: true })
  }
  if (sessionId.value !== undefined)
    items.push({ term: 'Session', value: sessionId.value, mono: true })
  return items
})

const activity = computed(() => card._tag === 'Running'
  ? card.agent.activity
  : [])

const actionLabels: Record<CardAction, string> = {
  open: 'Open on GitHub',
  rerun: 'Rerun review',
  cancel: 'Cancel task',
  dismiss: 'Dismiss',
}
</script>

<template>
  <USlideover v-model:open="open" :title="title" :description="identity?.title">
    <template #body>
      <div class="flex flex-col gap-5">
        <div class="flex flex-wrap items-center gap-2">
          <StateBadge :tone="badge.tone" :label="badge.label" :confidence="badge.confidence" :uppercase="badge.uppercase" />
          <WorkChip v-if="work" :work="work" />
          <span v-if="card._tag === 'Running'" class="flex items-center gap-2 text-sm text-muted">
            <LiveDot tone="success" live label="Agent running" />
            <span class="font-mono text-sm">{{ duration(card.agent.startedAt) }}</span>
          </span>
        </div>

        <div v-if="recommendation" class="space-y-2">
          <p class="field-label">
            {{ recommendation.owner === 'You' ? 'You act next' : 'An agent acts next' }} · {{ recommendation.blocker }}
          </p>
          <p class="text-sm font-medium text-default">
            {{ recommendation.summary }}
          </p>
          <p class="text-sm text-muted">
            {{ recommendation.description }}
          </p>
          <p v-if="recommendation._tag === 'Inspect' && recommendation.owner === 'You'" class="whitespace-pre-wrap text-sm text-default">
            {{ recommendation.instructions }}
          </p>
          <pre v-if="copiedTask" class="whitespace-pre-wrap break-words text-sm font-sans text-default">{{ copiedTask }}</pre>
          <p v-if="copyError" role="alert" class="text-sm text-error">
            {{ copyError }}
          </p>
        </div>

        <p v-if="text.length > 0 && recommendation?._tag !== 'Inspect'" class="text-sm text-default whitespace-pre-wrap">
          {{ text }}
        </p>

        <ScoringBreakdownSection
          v-if="repositoryProfile"
          :face="scoring"
          :profile="repositoryProfile"
        />

        <DetailList :items="details" />

        <div
          v-if="trustCandidateLogin"
          class="rounded-md border border-default bg-muted/50 px-3 py-2.5"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="text-sm font-medium text-default">
                Trust @{{ trustCandidateLogin }} across repositories
              </p>
              <p class="mt-0.5 text-xs text-muted">
                Reviews pull requests and triages issues without approval. Issue work and Repair still need approval.
              </p>
            </div>
            <USwitch
              :model-value="contributorTrusted"
              :disabled="controlsUnavailable || trustedContributorPending !== undefined"
              :aria-label="`Trust ${trustCandidateLogin} across repositories`"
              @update:model-value="enabled => setTrustedContributor(trustCandidateLogin!, enabled)"
            />
          </div>
          <p v-if="trustedContributorError" role="alert" class="mt-2 text-xs text-error">
            {{ trustedContributorError }}
          </p>
        </div>

        <div v-if="sessionId" class="flex items-center gap-2">
          <UButton
            size="xs"
            variant="outline"
            color="neutral"
            :icon="copied ? 'i-octicon-check-16' : 'i-octicon-copy-16'"
            @click="copy(sessionId)"
          >
            {{ copied ? 'Copied' : 'Copy session id' }}
          </UButton>
        </div>

        <div v-if="activity.length > 0">
          <p class="field-label mb-2">
            Terminal
          </p>
          <ol class="terminal" role="list">
            <li v-for="(item, index) in activity" :key="index">
              <template v-if="item._tag === 'Command'">
                <p>
                  <span class="mr-1.5 text-dimmed" aria-hidden="true">$</span>
                  <span>{{ item.command }}</span>
                  <span v-if="item.exitCode !== null && item.exitCode !== 0" class="status-error"> exit {{ item.exitCode }}</span>
                </p>
                <pre v-if="item.output.length > 0" class="whitespace-pre-wrap">{{ item.output }}</pre>
              </template>
              <p v-else-if="item._tag === 'FileChange'">
                <span class="text-dimmed">edited</span>
                {{ item.changes.map(change => change.path).join(', ') }}
              </p>
              <p v-else class="text-dimmed">
                {{ item.text }}
              </p>
            </li>
          </ol>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_a]:min-h-11 md:[&_button]:min-h-0 md:[&_a]:min-h-0">
        <UButton v-if="card._tag === 'Running'" color="neutral" variant="outline" icon="i-octicon-terminal-16" :to="{ path: '/sessions', query: { task: card.agent.id } }">
          Watch logs
        </UButton>
        <UButton v-if="copiedTask" size="sm" :icon="copied ? 'i-octicon-check-16' : 'i-octicon-copy-16'" @click="copyTask">
          {{ copied ? 'Copied' : 'Copy task' }}
        </UButton>
        <UButton
          v-else-if="recommendation && recommendation._tag !== 'Inspect'"
          size="sm"
          :loading="primaryPending"
          :disabled="busy && recommendation._tag !== 'OpenGitHub'"
          :to="recommendation._tag === 'OpenGitHub' ? recommendation.url : undefined"
          :target="recommendation._tag === 'OpenGitHub' ? '_blank' : undefined"
          :rel="recommendation._tag === 'OpenGitHub' ? 'noreferrer' : undefined"
          @click="recommendation._tag !== 'OpenGitHub' && emit('primary')"
        >
          {{ recommendation.label }}
        </UButton>
        <template v-for="action in actions" :key="action">
          <UButton
            v-if="action === 'open' && identity"
            size="sm"
            variant="outline"
            color="neutral"
            icon="i-octicon-link-external-16"
            :to="identity.url"
            target="_blank"
            rel="noreferrer"
          >
            {{ actionLabels.open }}
          </UButton>
          <UButton
            v-else-if="action !== 'open'"
            size="sm"
            variant="outline"
            :color="action === 'rerun' ? 'neutral' : 'error'"
            :icon="action === 'rerun' ? 'i-octicon-sync-16' : action === 'cancel' ? 'i-octicon-x-16' : 'i-octicon-circle-slash-16'"
            :disabled="busy"
            @click="emit('act', action)"
          >
            {{ actionLabels[action] }}
          </UButton>
        </template>
      </div>
    </template>
  </USlideover>
</template>
