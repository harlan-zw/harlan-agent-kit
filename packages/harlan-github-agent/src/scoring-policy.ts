import type { Result } from './result.ts'
import { err, ok } from './result.ts'

/** Deterministic Ease tier (`0` hardest / blocked .. `5` trivial). */
export type EaseTier = 0 | 1 | 2 | 3 | 4 | 5

/** Anchored 0..5 Worth bucket (RICE-derived Reach + User Utility + Vision Fit). */
export type WorthTier = 0 | 1 | 2 | 3 | 4 | 5

/** Project vision alignment for an issue or item. */
export type VisionFit = 'Aligned' | 'Reconsider' | 'Misaligned'

/** Scope alignment between a change and its linked issue or goal. */
export type ScopeFit = 'Focused' | 'BatchedFollowUp' | 'ScopeCreep' | 'WrongPremise'

/** Path and size risk policy kept on repository preset configuration. */
export interface MergeRiskPolicy {
  maximumChangedFiles: number
  maximumChangedLines: number
  sensitivePaths: readonly string[]
  containedPaths: readonly string[]
  requireTestChange: boolean
}

/** Legacy auto-merge YAML policy accepted cleanly by config parsing. */
export type AutoMergeMethod = 'merge' | 'rebase' | 'squash'

export type AutoMergePolicy
  = | { _tag: 'Disabled' }
    | { _tag: 'Enabled', minimumConfidence: number, method: AutoMergeMethod }

/** Four universal starter presets derived from the (Ship speed, Must work, Budget) triangle. */
export type PresetBucket = 'strict' | 'balanced' | 'frugal' | 'rapid'

/**
 * Iron-Triangle weights where higher `budget` means more frugal (minimize token spend).
 * Weights are normalized on the simplex so callers cannot claim maximum speed, safety,
 * and frugality at the same time.
 */
export interface RiskTriangle {
  speed: number
  mustWork: number
  budget: number
}

export type ReviewModelTier = 'flagship' | 'standard' | 'fast'
export type SpecialistRole = 'correctness' | 'security' | 'regression' | 'perf'

export interface GenericPresetLabels {
  ready: string
  spec: string
  needsInfo: string
  autoMerge: string
  delicate: string
}

export interface VerifyAfterMergePolicy {
  mode: 'release-and-smoke' | 'deploy-and-smoke' | 'ci-only' | 'light-smoke'
  skipRevisionOnSkippedDeploy: boolean
  acceptSupersededDeploy: boolean
  failLoudOnSkippedDeploy: boolean
}

export interface ReviewPolicy {
  preset: PresetBucket
  name: string
  triangle: RiskTriangle
  /** Cross-repo fleet priority weight used as tie-breaker after Value (balanced 4 > strict 3 > frugal 2 > rapid 1). */
  fleetPriority: number
  multiAgentPool: boolean
  reviewers: readonly SpecialistRole[]
  modelTier: {
    default: ReviewModelTier
    stage1: ReviewModelTier
    elevated: ReviewModelTier
  }
  fastMerge: {
    minEase: 3 | 4 | 5
    minConfidence: number
    allowSanityProof: boolean
    docsAndDepsOnly: boolean
    requireTestChange: boolean
  }
  delicateMaxEase: 1 | 2 | 3
  issueSpecMaxEase: 1 | 2 | 3
  mergeRisk: MergeRiskPolicy
  repairMaxRounds: number
  labels: GenericPresetLabels
  verifyAfterMerge: VerifyAfterMergePolicy
}

export interface CustomPresetConfig {
  extends?: PresetBucket
  triangle?: RiskTriangle
  reviewers?: readonly SpecialistRole[]
  addReviewers?: readonly SpecialistRole[]
  modelTier?: Partial<ReviewPolicy['modelTier']>
  fastMerge?: Partial<ReviewPolicy['fastMerge']>
  delicateMaxEase?: 1 | 2 | 3
  issueSpecMaxEase?: 1 | 2 | 3
  sensitivePathsAdd?: readonly string[]
  containedPaths?: readonly string[]
  repairMaxRounds?: number
  labels?: Partial<GenericPresetLabels>
  verifyAfterMerge?: Partial<VerifyAfterMergePolicy>
}

export interface PresetSelectionConfig {
  preset?: string
  triangle?: RiskTriangle
  presets?: Record<string, CustomPresetConfig>
  reviewers?: {
    set?: readonly SpecialistRole[]
    add?: readonly SpecialistRole[]
  }
  policy?: {
    fastMerge?: Partial<ReviewPolicy['fastMerge']>
    sensitivePaths?: { add?: readonly string[] }
    containedPaths?: readonly string[]
    repairMaxRounds?: number
  }
  labels?: Partial<GenericPresetLabels>
  verifyAfterMerge?: Partial<VerifyAfterMergePolicy>
}

/**
 * Canonical integer anchors summing to 100, ordered strictly safety-first
 * (`strict > balanced > frugal > rapid`) so equidistant ties break safely.
 */
export const PRESET_ANCHORS: ReadonlyArray<{ bucket: PresetBucket } & RiskTriangle> = [
  {
    bucket: 'strict',
    speed: 15,
    mustWork: 70,
    budget: 15,
  },
  {
    bucket: 'balanced',
    speed: 40,
    mustWork: 45,
    budget: 15,
  },
  {
    bucket: 'frugal',
    speed: 15,
    mustWork: 35,
    budget: 50,
  },
  {
    bucket: 'rapid',
    speed: 55,
    mustWork: 10,
    budget: 35,
  },
]

export const DEFAULT_PRESET_LABELS: GenericPresetLabels = {
  ready: 'ready',
  spec: 'needs-spec',
  needsInfo: 'needs-info',
  autoMerge: 'auto-merge',
  delicate: 'delicate',
}

export const BUILTIN_SENSITIVE_PATHS: readonly string[] = [
  '**/migrations/**',
  '**/*.sql',
  '**/.env*',
  '**/auth/**',
  '**/*auth*',
  '**/security/**',
  '**/*security*',
  '**/permission*/**',
  '**/*permission*',
  '**/package.json',
  '**/.npmrc',
  '**/pnpm-workspace.yaml',
  '**/tsconfig*.json',
  '**/wrangler.*',
  '**/Dockerfile*',
  '**/docker-compose*.yml',
  '**/docker-compose*.yaml',
  '**/action.yml',
]

export const BUILTIN_REVIEW_POLICIES: Record<PresetBucket, ReviewPolicy> = {
  strict: {
    preset: 'strict',
    name: 'strict',
    triangle: { speed: 15, mustWork: 70, budget: 15 },
    fleetPriority: 3,
    multiAgentPool: true,
    reviewers: ['correctness', 'security', 'regression'],
    modelTier: { default: 'flagship', stage1: 'flagship', elevated: 'flagship' },
    fastMerge: {
      minEase: 5,
      minConfidence: 95,
      allowSanityProof: false,
      docsAndDepsOnly: true,
      requireTestChange: true,
    },
    delicateMaxEase: 3,
    issueSpecMaxEase: 3,
    mergeRisk: {
      maximumChangedFiles: 6,
      maximumChangedLines: 150,
      sensitivePaths: [...BUILTIN_SENSITIVE_PATHS],
      containedPaths: [],
      requireTestChange: true,
    },
    repairMaxRounds: 3,
    labels: { ...DEFAULT_PRESET_LABELS },
    verifyAfterMerge: {
      mode: 'release-and-smoke',
      skipRevisionOnSkippedDeploy: true,
      acceptSupersededDeploy: true,
      failLoudOnSkippedDeploy: false,
    },
  },
  balanced: {
    preset: 'balanced',
    name: 'balanced',
    triangle: { speed: 40, mustWork: 45, budget: 15 },
    fleetPriority: 4,
    multiAgentPool: false,
    reviewers: ['correctness'],
    modelTier: { default: 'flagship', stage1: 'standard', elevated: 'flagship' },
    fastMerge: {
      minEase: 4,
      minConfidence: 90,
      allowSanityProof: true,
      docsAndDepsOnly: false,
      requireTestChange: true,
    },
    delicateMaxEase: 2,
    issueSpecMaxEase: 2,
    mergeRisk: {
      maximumChangedFiles: 12,
      maximumChangedLines: 300,
      sensitivePaths: [...BUILTIN_SENSITIVE_PATHS, '**/layers/admin/**', '**/billing/**'],
      containedPaths: [],
      requireTestChange: true,
    },
    repairMaxRounds: 3,
    labels: { ...DEFAULT_PRESET_LABELS },
    verifyAfterMerge: {
      mode: 'deploy-and-smoke',
      skipRevisionOnSkippedDeploy: true,
      acceptSupersededDeploy: true,
      failLoudOnSkippedDeploy: false,
    },
  },
  frugal: {
    preset: 'frugal',
    name: 'frugal',
    triangle: { speed: 15, mustWork: 35, budget: 50 },
    fleetPriority: 2,
    multiAgentPool: false,
    reviewers: ['correctness'],
    modelTier: { default: 'standard', stage1: 'fast', elevated: 'flagship' },
    fastMerge: {
      minEase: 4,
      minConfidence: 90,
      allowSanityProof: true,
      docsAndDepsOnly: false,
      requireTestChange: false,
    },
    delicateMaxEase: 2,
    issueSpecMaxEase: 2,
    mergeRisk: {
      maximumChangedFiles: 12,
      maximumChangedLines: 300,
      sensitivePaths: [...BUILTIN_SENSITIVE_PATHS],
      containedPaths: [],
      requireTestChange: false,
    },
    repairMaxRounds: 2,
    labels: { ...DEFAULT_PRESET_LABELS },
    verifyAfterMerge: {
      mode: 'ci-only',
      skipRevisionOnSkippedDeploy: true,
      acceptSupersededDeploy: true,
      failLoudOnSkippedDeploy: false,
    },
  },
  rapid: {
    preset: 'rapid',
    name: 'rapid',
    triangle: { speed: 55, mustWork: 10, budget: 35 },
    fleetPriority: 1,
    multiAgentPool: false,
    reviewers: ['correctness'],
    modelTier: { default: 'fast', stage1: 'fast', elevated: 'flagship' },
    fastMerge: {
      minEase: 3,
      minConfidence: 80,
      allowSanityProof: true,
      docsAndDepsOnly: false,
      requireTestChange: false,
    },
    delicateMaxEase: 1,
    issueSpecMaxEase: 1,
    mergeRisk: {
      maximumChangedFiles: 20,
      maximumChangedLines: 600,
      sensitivePaths: [...BUILTIN_SENSITIVE_PATHS],
      containedPaths: [],
      requireTestChange: false,
    },
    repairMaxRounds: 1,
    labels: { ...DEFAULT_PRESET_LABELS },
    verifyAfterMerge: {
      mode: 'light-smoke',
      skipRevisionOnSkippedDeploy: true,
      acceptSupersededDeploy: true,
      failLoudOnSkippedDeploy: false,
    },
  },
}

const VALID_BUCKETS = new Set<string>([
  'strict',
  'balanced',
  'frugal',
  'rapid',
])

export function isPresetBucket(value: string): value is PresetBucket {
  return VALID_BUCKETS.has(value)
}

/** Sanitizes potentially NaN or out-of-range numeric confidence values (fail-closed to 0). */
export function sanitizeConfidence(value: number): number {
  return Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : 0
}

/**
 * Converts an anchored 0..5 Worth tier + VisionFit onto the strict 20-step Value grid
 * (`V0 / V20 / V40 / V60 / V80 / V100`). `Reconsider` caps cleanly at `V60`.
 */
export function worthToValue(worth: WorthTier, visionFit: VisionFit = 'Aligned'): number {
  if (visionFit === 'Misaligned' || worth === 0)
    return 0
  const base = worth * 20
  return visionFit === 'Reconsider'
    ? Math.min(base, 60)
    : base
}

/**
 * Validates and resolves any non-negative Iron-Triangle coordinates on the simplex
 * to one canonical preset bucket using exact integer-scaled squared distance.
 * Equidistant boundary ties break safety-first (`strict > balanced > frugal > rapid`).
 */
export function resolvePresetBucket(triangle: RiskTriangle): Result<PresetBucket, string> {
  const { speed, mustWork, budget } = triangle
  if (!Number.isFinite(speed) || !Number.isFinite(mustWork) || !Number.isFinite(budget))
    return err('Risk triangle weights must be finite numbers.')
  if (speed < 0 || mustWork < 0 || budget < 0)
    return err('Risk triangle weights must be zero or positive.')
  const total = speed + mustWork + budget
  if (total <= 0)
    return err('Risk triangle weights must sum to a positive number.')

  let best: PresetBucket = 'strict'
  let bestDistance = Number.POSITIVE_INFINITY
  for (const anchor of PRESET_ANCHORS) {
    const ds = 100 * speed - total * anchor.speed
    const dm = 100 * mustWork - total * anchor.mustWork
    const db = 100 * budget - total * anchor.budget
    const distance = ds * ds + dm * dm + db * db
    if (distance < bestDistance) {
      bestDistance = distance
      best = anchor.bucket
    }
  }
  return ok(best)
}

function dedupe<T>(items: readonly T[]): T[] {
  return [
    ...new Set(items),
  ]
}

/**
 * Resolves a declarative YAML preset selection (built-in preset, triangle, or custom
 * `presets.<name>.extends`) into a concrete `ReviewPolicy` while preserving immutable
 * built-in sensitive paths.
 */
export function resolveReviewPolicy(config: PresetSelectionConfig): Result<ReviewPolicy, string> {
  let bucket: PresetBucket = 'balanced'
  let name = 'balanced'
  let custom: CustomPresetConfig | undefined

  if (config.preset !== undefined) {
    const customDef = config.presets !== undefined && Object.hasOwn(config.presets, config.preset)
      ? config.presets[config.preset]
      : undefined
    if (customDef !== undefined) {
      custom = customDef
      name = config.preset
      if (customDef.triangle !== undefined) {
        const resolved = resolvePresetBucket(customDef.triangle)
        if (resolved._tag === 'Err')
          return resolved
        bucket = resolved.value
      }
      else if (customDef.extends !== undefined) {
        if (!isPresetBucket(customDef.extends))
          return err(`Unknown base preset: ${customDef.extends}.`)
        bucket = customDef.extends
      }
      else if (isPresetBucket(config.preset)) {
        bucket = config.preset
      }
    }
    else if (isPresetBucket(config.preset)) {
      bucket = config.preset
      name = config.preset
    }
    else {
      return err(`Unknown preset: ${config.preset}.`)
    }
  }
  else if (config.triangle !== undefined) {
    const resolved = resolvePresetBucket(config.triangle)
    if (resolved._tag === 'Err')
      return resolved
    bucket = resolved.value
    name = bucket
  }

  const base = BUILTIN_REVIEW_POLICIES[bucket]
  let reviewers: SpecialistRole[] = custom?.reviewers
    ? [...custom.reviewers]
    : [...base.reviewers]
  if (custom?.addReviewers) {
    reviewers = dedupe([
      ...reviewers,
      ...custom.addReviewers,
    ])
  }
  if (config.reviewers?.set)
    reviewers = [...config.reviewers.set]
  if (config.reviewers?.add) {
    reviewers = dedupe([
      ...reviewers,
      ...config.reviewers.add,
    ])
  }

  const sensitivePaths = dedupe([
    ...BUILTIN_SENSITIVE_PATHS,
    ...base.mergeRisk.sensitivePaths,
    ...(custom?.sensitivePathsAdd ?? []),
    ...(config.policy?.sensitivePaths?.add ?? []),
  ])

  const fastMerge = {
    ...base.fastMerge,
    ...custom?.fastMerge,
    ...config.policy?.fastMerge,
  }

  return ok({
    ...base,
    name,
    triangle: config.triangle ?? custom?.triangle ?? base.triangle,
    multiAgentPool: reviewers.length > 1,
    reviewers,
    modelTier: {
      ...base.modelTier,
      ...custom?.modelTier,
    },
    fastMerge,
    delicateMaxEase: custom?.delicateMaxEase ?? base.delicateMaxEase,
    issueSpecMaxEase: custom?.issueSpecMaxEase ?? base.issueSpecMaxEase,
    mergeRisk: {
      ...base.mergeRisk,
      sensitivePaths,
      containedPaths: config.policy?.containedPaths ?? custom?.containedPaths ?? base.mergeRisk.containedPaths,
      requireTestChange: fastMerge.requireTestChange,
    },
    repairMaxRounds: config.policy?.repairMaxRounds ?? custom?.repairMaxRounds ?? base.repairMaxRounds,
    labels: {
      ...base.labels,
      ...custom?.labels,
      ...config.labels,
    },
    verifyAfterMerge: {
      ...base.verifyAfterMerge,
      ...custom?.verifyAfterMerge,
      ...config.verifyAfterMerge,
    },
  })
}
