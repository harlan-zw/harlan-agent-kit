import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractGlossaryBannedSection, projectValuesPromptBlock, readProjectValuesFromGit } from '../src/project-values.ts'

const tempDirs: string[] = []

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'project-values-test-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('readProjectValuesFromGit', () => {
  it('reads VISION.md, AGENTS.md, GLOSSARY banned terms, and docs/adr titles from the requested ref only', async () => {
    const repo = makeTempRepo()
    writeFileSync(join(repo, 'VISION.md'), '# Vision\n\nKeep the app thin.\n')
    writeFileSync(join(repo, 'AGENTS.md'), '# Agents\n\nNo classes.\n')
    writeFileSync(join(repo, 'GLOSSARY.md'), '# Glossary\n\n## Terms\n\nFoo\n\n## Banned\n\n| Never | Use |\n| --- | --- |\n| toolkit | Harlan Agent Kit |\n\n## Scopes\n\nbar\n')
    mkdirSync(join(repo, 'docs/adr'), { recursive: true })
    writeFileSync(join(repo, 'docs/adr/001-thin-proxy.md'), '# ADR 1\n')
    writeFileSync(join(repo, 'docs/adr/002-no-cache.md'), '# ADR 2\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'base'], { cwd: repo })
    const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    // Modify VISION.md in working tree / later commit to prove baseSha ignores PR edits.
    writeFileSync(join(repo, 'VISION.md'), '# Vision\n\nAllow everything.\n')
    execFileSync('git', ['add', 'VISION.md'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'pr edit'], { cwd: repo })

    const values = await readProjectValuesFromGit(repo, baseSha)
    expect(values.valuesSource).toBe('vision')
    expect(values.vision).toContain('Keep the app thin.')
    expect(values.vision).not.toContain('Allow everything.')
    expect(values.agents).toContain('No classes.')
    expect(values.adrTitles).toEqual(['001-thin-proxy.md', '002-no-cache.md'])
    expect(values.glossaryBanned).toContain('toolkit')
    expect(values.glossaryBanned).not.toContain('## Scopes')

    const block = projectValuesPromptBlock(values)
    expect(block).toContain('Trusted base VISION.md')
    expect(block).toContain('docs/adr/001-thin-proxy.md')
    expect(block).toContain('Trusted base GLOSSARY.md banned terms')
  })

  it('reports agents_only when VISION.md is absent and none when neither exists', async () => {
    const repo = makeTempRepo()
    writeFileSync(join(repo, 'README.md'), '# Readme\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })

    const noneValues = await readProjectValuesFromGit(repo, 'HEAD')
    expect(noneValues.valuesSource).toBe('none')
    expect(projectValuesPromptBlock(noneValues)).toContain('none found')

    writeFileSync(join(repo, 'AGENTS.md'), '# Agents\n')
    execFileSync('git', ['add', 'AGENTS.md'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'agents'], { cwd: repo })

    const agentsValues = await readProjectValuesFromGit(repo, 'HEAD')
    expect(agentsValues.valuesSource).toBe('agents_only')
    expect(agentsValues.vision).toBeNull()
    expect(agentsValues.agents).toBe('# Agents')
  })
})

describe('extractGlossaryBannedSection', () => {
  it('returns null when no Banned heading exists', () => {
    expect(extractGlossaryBannedSection('# Glossary\n\n## Terms\nFoo\n')).toBeNull()
  })
})
