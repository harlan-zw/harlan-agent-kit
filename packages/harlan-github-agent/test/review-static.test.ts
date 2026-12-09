import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createReviewStaticReader } from '../src/review-static.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('bounds directory entries even when every entry is an ignored symlink', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-static-entries-'))
  roots.push(root)
  await Promise.all(Array.from({ length: 4001 }, (_, index) => symlink('/etc', join(root, `ignored-${index}`))))
  expect(await createReviewStaticReader(root).search('needle')).toEqual({ _tag: 'Matches', matches: [], truncated: true })
})

it('refuses secret symlinks, nested directory aliases, and absolute escapes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-static-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const privateHome = join(root, 'controller')
  await Promise.all([
    mkdir(workspace),
    mkdir(privateHome),
  ])
  await writeFile(join(privateHome, 'token'), 'fake-controller-secret')
  await writeFile(join(workspace, 'source.ts'), 'export const safe = true')
  await symlink(join(privateHome, 'token'), join(workspace, 'token'))
  await symlink(privateHome, join(workspace, 'alias'))
  const reader = createReviewStaticReader(workspace)
  expect(await reader.read('source.ts')).toEqual({ _tag: 'Read', text: 'export const safe = true', truncated: false })
  for (const path of [
    'token',
    'alias/token',
    '../controller/token',
    join(privateHome, 'token'),
  ])
    expect((await reader.read(path))._tag).toBe('Refused')
})

it('bounds file reads and searches without traversing symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-static-'))
  roots.push(root)
  await writeFile(join(root, 'large.ts'), 'x'.repeat(70_000))
  await writeFile(join(root, 'match.ts'), 'export const needle = 1')
  await symlink('/etc', join(root, 'external'))
  const reader = createReviewStaticReader(root)
  const read = await reader.read('large.ts')
  expect(read._tag).toBe('Read')
  if (read._tag === 'Read') {
    expect(read.text.length).toBe(64_000)
    expect(read.truncated).toBe(true)
    expect(read.nextOffset).toBe(64_000)
  }
  const search = await reader.search('needle')
  expect(search._tag).toBe('Matches')
  if (search._tag === 'Matches') {
    expect(search.matches).toEqual([
      { path: 'match.ts', line: 1, text: 'export const needle = 1' },
    ])
    expect(search.truncated).toBe(false)
  }
})

it('searches past 16KB in large files and marks truncation only past 1MB', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-static-large-search-'))
  roots.push(root)
  await writeFile(join(root, 'store.ts'), `${'a'.repeat(25_000)}\nexport const deepNeedle = true\n`)
  const reader = createReviewStaticReader(root)
  const result = await reader.search('deepNeedle')
  expect(result).toEqual({
    _tag: 'Matches',
    matches: [
      { path: 'store.ts', line: 2, text: 'export const deepNeedle = true' },
    ],
    truncated: false,
  })
  await writeFile(join(root, 'huge.ts'), `${'b'.repeat(1_000_050)}\nneverReached\n`)
  const hugeResult = await reader.search('neverReached')
  expect(hugeResult).toEqual({
    _tag: 'Matches',
    matches: [],
    truncated: true,
  })
})

it('supports path prefix, glob filtering, and regex search safely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-static-filters-'))
  roots.push(root)
  await mkdir(join(root, 'src/nested'), { recursive: true })
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, 'src/app.ts'), 'export const alpha123 = 1\n')
  await writeFile(join(root, 'src/nested/util.ts'), 'export const alpha456 = 2\n')
  await writeFile(join(root, 'src/nested/util.test.ts'), 'export const alpha789 = 3\n')
  await writeFile(join(root, 'docs/readme.md'), 'alpha000\n')
  await symlink('/etc', join(root, 'src/escape'))
  const reader = createReviewStaticReader(root)

  expect(await reader.search('alpha', { path: 'src/nested' })).toEqual({
    _tag: 'Matches',
    matches: expect.arrayContaining([
      { path: 'src/nested/util.ts', line: 1, text: 'export const alpha456 = 2' },
      { path: 'src/nested/util.test.ts', line: 1, text: 'export const alpha789 = 3' },
    ]),
    truncated: false,
  })
  expect(await reader.search('alpha', { path: 'src/app.ts' })).toEqual({
    _tag: 'Matches',
    matches: [
      { path: 'src/app.ts', line: 1, text: 'export const alpha123 = 1' },
    ],
    truncated: false,
  })
  expect(await reader.search('alpha', { glob: '*.test.ts' })).toEqual({
    _tag: 'Matches',
    matches: [
      { path: 'src/nested/util.test.ts', line: 1, text: 'export const alpha789 = 3' },
    ],
    truncated: false,
  })
  expect(await reader.search('alpha', { path: 'src', glob: 'src/nested/*.ts' })).toEqual({
    _tag: 'Matches',
    matches: expect.arrayContaining([
      { path: 'src/nested/util.ts', line: 1, text: 'export const alpha456 = 2' },
      { path: 'src/nested/util.test.ts', line: 1, text: 'export const alpha789 = 3' },
    ]),
    truncated: false,
  })
  expect(await reader.search('alpha(123|456)', { regex: true })).toEqual({
    _tag: 'Matches',
    matches: expect.arrayContaining([
      { path: 'src/app.ts', line: 1, text: 'export const alpha123 = 1' },
      { path: 'src/nested/util.ts', line: 1, text: 'export const alpha456 = 2' },
    ]),
    truncated: false,
  })
  expect((await reader.search('[unclosed', { regex: true }))._tag).toBe('Refused')
  expect((await reader.search('alpha', { path: '../outside' }))._tag).toBe('Refused')
  expect((await reader.search('alpha', { path: 'src/escape' }))._tag).toBe('Refused')
})
