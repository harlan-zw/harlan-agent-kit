import type { ValuesSource } from './direction.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Trusted repository filter documents read from the base commit.
 *
 * Read from Git at the base SHA (never from a pull request head) so untrusted
 * pull request edits cannot alter project values during Review.
 */
export interface ProjectValuesContext {
  valuesSource: ValuesSource
  vision: string | null
  agents: string | null
  adrTitles: readonly string[]
  glossaryBanned: string | null
}

const VISION_CHARACTER_BUDGET = 12_000
const AGENTS_CHARACTER_BUDGET = 6_000
const GLOSSARY_BANNED_BUDGET = 2_500
const MAXIMUM_ADR_TITLES = 40
const GIT_READ_TIMEOUT_MS = 5_000

function boundedSection(text: string, limit: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= limit)
    return trimmed
  return `${trimmed.slice(0, limit).trimEnd()}\n[... truncated ...]`
}

/** Extracts the `## Banned` section from a GLOSSARY.md file, or null when absent. */
export function extractGlossaryBannedSection(glossary: string): string | null {
  const lines = glossary.split(/\r?\n/)
  const start = lines.findIndex(line => /^## Banned\b/.test(line))
  if (start === -1)
    return null
  const endOffset = lines.slice(start + 1).findIndex(line => line.startsWith('## '))
  const sectionLines = endOffset === -1 ? lines.slice(start + 1) : lines.slice(start + 1, start + 1 + endOffset)
  const body = sectionLines.join('\n').trim()
  return body.length === 0 ? null : boundedSection(body, GLOSSARY_BANNED_BUDGET)
}

async function gitShowFile(workspace: string, ref: string, path: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspace, 'show', `${ref}:${path}`], {
      timeout: GIT_READ_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    })
    const trimmed = stdout.trim()
    return trimmed.length === 0 ? null : trimmed
  }
  catch {
    // Missing file at the base revision is expected for repositories without every root doc.
    return null
  }
}

async function gitListAdrTitles(workspace: string, ref: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', workspace, 'ls-tree', '--name-only', `${ref}:docs/adr`], {
      timeout: GIT_READ_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
    })
    return stdout
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.endsWith('.md'))
      .sort()
      .slice(0, MAXIMUM_ADR_TITLES)
  }
  catch {
    // Repositories without docs/adr/ return a non-zero exit code.
    return []
  }
}

/** Reads trusted repository values (`VISION.md`, `AGENTS.md`, `GLOSSARY.md` bans, `docs/adr/` names) from one Git ref. */
export async function readProjectValuesFromGit(workspace: string, ref: string): Promise<ProjectValuesContext> {
  const [visionRaw, agentsRaw, glossaryRaw, adrTitles] = await Promise.all([
    gitShowFile(workspace, ref, 'VISION.md'),
    gitShowFile(workspace, ref, 'AGENTS.md'),
    gitShowFile(workspace, ref, 'GLOSSARY.md'),
    gitListAdrTitles(workspace, ref),
  ])
  const vision = visionRaw === null ? null : boundedSection(visionRaw, VISION_CHARACTER_BUDGET)
  const agents = agentsRaw === null ? null : boundedSection(agentsRaw, AGENTS_CHARACTER_BUDGET)
  const glossaryBanned = glossaryRaw === null ? null : extractGlossaryBannedSection(glossaryRaw)
  const valuesSource: ValuesSource = vision !== null
    ? 'vision'
    : agents !== null
      ? 'agents_only'
      : 'none'
  return { valuesSource, vision, agents, adrTitles, glossaryBanned }
}

/** Formats trusted base filter documents for a Review, Issue triage, or Issue work prompt. */
export function projectValuesPromptBlock(values: ProjectValuesContext | null | undefined): string {
  if (values === null || values === undefined)
    return ''
  const parts: string[] = []
  if (values.vision !== null) {
    parts.push(`Trusted base VISION.md (product filter: what belongs here and what to reject):\n${values.vision}`)
  }
  if (values.agents !== null) {
    parts.push(`Trusted base AGENTS.md (repository rules and routing):\n${values.agents}`)
  }
  if (values.adrTitles.length > 0) {
    parts.push(`Trusted base architecture decision records under docs/adr/:\n${values.adrTitles.map(title => `- docs/adr/${title}`).join('\n')}`)
  }
  if (values.glossaryBanned !== null) {
    parts.push(`Trusted base GLOSSARY.md banned terms:\n${values.glossaryBanned}`)
  }
  if (parts.length === 0)
    return 'Trusted base filter docs: none found (no VISION.md or AGENTS.md at base). Judge Direction from codebase architecture and simplicity.'
  return parts.join('\n\n')
}
