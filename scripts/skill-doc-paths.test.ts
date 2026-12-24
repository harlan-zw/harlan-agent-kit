import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { missingMarkdownLinks, missingMarkdownSections } from './skill-doc-links.ts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const skillsDir = join(repoRoot, 'harlan-agent-kit', 'skills')

it('resolves every repository path quoted in a skill to a file in this repository', () => {
  const missing: string[] = []
  for (const skill of readdirSync(skillsDir)) {
    const file = join(skillsDir, skill, 'SKILL.md')
    if (!existsSync(file))
      continue
    const quoted = readFileSync(file, 'utf8').match(/`[^`\n]+`/g) ?? []
    for (const tick of quoted) {
      const quotedPath = tick.slice(1, -1)
      if (!quotedPath.startsWith('harlan-agent-kit/') || quotedPath.includes('<'))
        continue
      if (!existsSync(join(repoRoot, quotedPath)))
        missing.push(`${quotedPath} in ${skill}/SKILL.md`)
    }
  }
  expect(missing).toEqual([])
})

it('resolves local Markdown links from Skills and References', () => {
  const missing: string[] = []
  for (const directory of [
    skillsDir,
    join(repoRoot, 'harlan-agent-kit/references'),
  ]) {
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      const source = join(entry.parentPath, entry.name)
      const pathInDirectory = relative(directory, source)
      // Templates link to files in the repository that installs them.
      if (!entry.isFile() || !entry.name.endsWith('.md') || pathInDirectory.split(sep).includes('templates'))
        continue
      for (const target of missingMarkdownLinks(readFileSync(source, 'utf8'), source, repoRoot, existsSync))
        missing.push(`${relative(repoRoot, source)}: ${target}`)
    }
  }
  expect(missing).toEqual([])
})

it('resolves the sections that Skills and References name in local Markdown files', () => {
  const missing: string[] = []
  for (const directory of [
    skillsDir,
    join(repoRoot, 'harlan-agent-kit/references'),
  ]) {
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      const source = join(entry.parentPath, entry.name)
      if (!entry.isFile() || !entry.name.endsWith('.md') || relative(directory, source).split(sep).includes('templates'))
        continue
      const readLinked = (path: string) => existsSync(path)
        ? readFileSync(path, 'utf8')
        : undefined
      for (const section of missingMarkdownSections(readFileSync(source, 'utf8'), source, repoRoot, readLinked))
        missing.push(`${relative(repoRoot, source)}: ${section}`)
    }
  }
  expect(missing).toEqual([])
})

const nestedSkill = join(repoRoot, 'harlan-agent-kit/skills/example/SKILL.md')

it('accepts link destinations with balanced parentheses', () => {
  const file = join(repoRoot, 'harlan-agent-kit/skills/example/guide(v2).md')

  expect(missingMarkdownLinks('[Guide](guide(v2).md)', nestedSkill, repoRoot, path => path === file)).toEqual([])
})

it('checks repository-root links from a nested Skill', () => {
  const file = join(repoRoot, 'docs/guide.md')
  const markdown = '[Guide](/docs/guide.md) [Missing](/docs/missing.md) [Remote](//example.com/docs)'

  expect(missingMarkdownLinks(markdown, nestedSkill, repoRoot, path => path === file)).toEqual(['/docs/missing.md'])
})

it('reports anchors and quoted section names that the linked file lacks', () => {
  const guide = join(repoRoot, 'harlan-agent-kit/skills/example/guide.md')
  const markdown = [
    '[Pick](guide.md#8-record-the-pick) [Gone](guide.md#old-name) [Local](#here) [Lost](#nowhere)',
    '',
    '"Record `the` pick" in [guide](guide.md) and "Old Ladder" in [guide](guide.md)',
    '',
    '## Here',
  ].join('\n')
  const readLinked = (path: string) => path === guide
    ? '## 8. Record the pick\n\n## Record `the` pick'
    : undefined

  expect(missingMarkdownSections(markdown, nestedSkill, repoRoot, readLinked)).toEqual([
    'guide.md#old-name',
    '#nowhere',
    '"Old Ladder" in guide.md',
  ])
})

it('numbers the anchors of repeated headings', () => {
  const markdown = '[One](#setup) [Two](#setup-1) [Three](#setup-2)\n\n## Setup\n\n## Setup'

  expect(missingMarkdownSections(markdown, nestedSkill, repoRoot, () => undefined)).toEqual(['#setup-2'])
})

it('ignores links in inline and multiline HTML comments', () => {
  const markdown = [
    'Text <!-- [Example](inline-placeholder.md) -->',
    '',
    '<!--',
    '[Example](block-placeholder.md)',
    '-->',
    '',
    '[Missing](real-link.md)',
  ].join('\n')

  expect(missingMarkdownLinks(markdown, nestedSkill, repoRoot, () => false)).toEqual(['real-link.md'])
})

it('publishes no skill output to the retired scratch notes path', () => {
  const retired: string[] = []
  function scan(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory())
        scan(path)
      else if (readFileSync(path, 'utf8').includes('~/scratch/notes/'))
        retired.push(path)
    }
  }
  scan(skillsDir)
  expect(retired).toEqual([])
})

it('claims no enforcement of the root docs contract that the contract disclaims', () => {
  const contract = readFileSync(join(repoRoot, 'harlan-agent-kit', 'references', 'root-docs.md'), 'utf8')
  const agents = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8')
  const enforcement = contract.split('## Enforcement')[1] ?? ''
  if (!/nothing enforces this contract yet/i.test(enforcement))
    return
  const claimants = [
    ...agents.matchAll(/([^\s`]+)`?\s+enforces?\s+it\b/gi),
  ]
    .map(match => match[1])
    .filter(subject => !/^(?:nothing|nobody|no one|none)$/i.test(subject))
  expect(claimants).toEqual([])
})

it('never orders the design template filler to run the copywriting init workflow', () => {
  const template = readFileSync(join(repoRoot, 'harlan-agent-kit', 'skills', 'nuxt-frontend-design', 'templates', 'DESIGN.md'), 'utf8')
  expect(template.replace(/\s+/g, ' ')).not.toMatch(/run the copywriting skill's init/)
})

function rootSetRows(contract: string) {
  const section = contract.split('## Root set')[1]?.split('\n## ')[0] ?? ''
  const rows: { files: string[], readers: string }[] = []
  for (const line of section.split('\n')) {
    if (!line.trim().startsWith('| `'))
      continue
    const cells = line.split('|')
    const files = (cells[1]?.match(/`[^`]+`/g) ?? []).map(tick => tick.slice(1, -1))
    rows.push({ files, readers: cells[3] ?? '' })
  }
  return rows
}

it('lists the same root-set files in the contract and the glossary Root docs term', () => {
  const contract = readFileSync(join(repoRoot, 'harlan-agent-kit', 'references', 'root-docs.md'), 'utf8')
  const glossary = readFileSync(join(repoRoot, 'GLOSSARY.md'), 'utf8')
  const contractFiles = rootSetRows(contract)
    .filter(row => row.files.length === 1)
    .map(row => row.files[0])
  const term = glossary.split('### Root docs')[1]?.split('\n### ')[0] ?? ''
  const useFor = term.split('**Use for:**')[1]?.split('**')[0] ?? ''
  const glossaryFiles = (useFor.match(/`[^`]+`/g) ?? [])
    .map(tick => tick.slice(1, -1))
    .filter(path => path.endsWith('.md'))
  expect(glossaryFiles).toEqual(contractFiles)
})

it('routes every sites-only root document in the AGENTS.md template', () => {
  const contract = readFileSync(join(repoRoot, 'harlan-agent-kit', 'references', 'root-docs.md'), 'utf8')
  const template = readFileSync(join(repoRoot, 'harlan-agent-kit', 'skills', 'pkg-conform', 'templates', 'AGENTS.md'), 'utf8')
  const sitesOnly = rootSetRows(contract)
    .filter(row => row.files.length === 1 && row.readers.trim() === 'sites only')
    .map(row => row.files[0])
  const readFirst = template.split('## Read first')[1]?.split('\n## ')[0] ?? ''
  const routed = (readFirst.match(/`[^`]+`/g) ?? [])
    .map(tick => tick.slice(1, -1))
    .filter(path => path.endsWith('.md'))
  expect(routed).toEqual(expect.arrayContaining(sitesOnly))
})
