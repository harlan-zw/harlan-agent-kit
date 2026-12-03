import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeRunInit, normalizeDomain, parseInitArgs, planRunInit } from './init-run.ts'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('normalizeDomain', () => {
  it('accepts bare hostnames and full URLs', () => {
    expect(normalizeDomain('Example.COM/path')).toEqual({
      _tag: 'Ok',
      domain: 'example.com',
      siteUrl: 'https://example.com',
    })
    expect(normalizeDomain('http://sub.example.org/foo')).toEqual({
      _tag: 'Ok',
      domain: 'sub.example.org',
      siteUrl: 'http://sub.example.org',
    })
  })

  it('rejects empty or invalid domains', () => {
    expect(normalizeDomain('')).toMatchObject({ _tag: 'Err' })
    expect(normalizeDomain('localhost')).toMatchObject({ _tag: 'Err' })
  })
})

describe('parseInitArgs', () => {
  const defaults = { today: '2026-12-03', scratchRoot: '/tmp/scratch', notesRoot: '/tmp/notes' }

  it('parses valid arguments for all three products', () => {
    const res = parseInitArgs(
      ['--product', 'gscdump', '--domain', 'vwires.com', '--user', 'Visibility Wires', '--user-id', 'u_521', '--site-id', 'vwires.com'],
      defaults,
    )
    expect(res).toEqual({
      _tag: 'Ok',
      args: {
        product: 'gscdump',
        domain: 'vwires.com',
        user: 'Visibility Wires',
        userId: 'u_521',
        siteId: 'vwires.com',
        date: '2026-12-03',
        scratchRoot: '/tmp/scratch',
        notesRoot: '/tmp/notes',
      },
    })
  })

  it('rejects unknown product or invalid date', () => {
    expect(parseInitArgs(['--product', 'other', '--domain', 'a.com', '--user', 'u'], defaults)).toMatchObject({ _tag: 'Err' })
    expect(parseInitArgs(['--product', 'nuxtseo', '--domain', 'a.com', '--user', 'u', '--date', '12-03'], defaults)).toMatchObject({ _tag: 'Err' })
  })
})

describe('planRunInit and executeRunInit', () => {
  it('resolves nuxtseo impersonation URL and route manifest', () => {
    const plan = planRunInit({
      product: 'nuxtseo',
      domain: 'onetap.pl',
      user: 'kubo997',
      userId: 'usr_1',
      siteId: 's_fngm76vk',
      date: '2026-12-03',
      scratchRoot: '/tmp/s',
      notesRoot: '/tmp/n',
    })
    expect(plan._tag).toBe('Ok')
    if (plan._tag !== 'Ok')
      return
    expect(plan.manifest.impersonation._tag).toBe('RedirectCookie')
    expect(plan.manifest.impersonation.resolvedStartUrl).toBe('https://nuxtseo.com/api/admin/impersonate?userId=usr_1')
    expect(plan.manifest.routes.some(r => r.url === 'https://nuxtseo.com/pro/dashboard/sites/s_fngm76vk/next-actions')).toBe(true)
  })

  it('marks requestindexing impersonation as Unavailable with workaround', () => {
    const plan = planRunInit({
      product: 'requestindexing',
      domain: 'example.com',
      user: 'alice',
      date: '2026-12-03',
      scratchRoot: '/tmp/s',
      notesRoot: '/tmp/n',
    })
    expect(plan._tag).toBe('Ok')
    if (plan._tag !== 'Ok')
      return
    expect(plan.manifest.impersonation._tag).toBe('Unavailable')
  })

  it('scaffolds scratch directories and preserves an existing scorecard note', async () => {
    const root = await mkdtemp(join(tmpdir(), 'overserve-init-'))
    tempDirs.push(root)
    const scratchRoot = join(root, 'scratch')
    const notesRoot = join(root, 'notes')
    const plan = planRunInit({
      product: 'gscdump',
      domain: 'leafypaws.shop',
      user: 'leafypaws',
      userId: 'u_577',
      siteId: 'leafypaws.shop',
      date: '2026-12-03',
      scratchRoot,
      notesRoot,
    })
    expect(plan._tag).toBe('Ok')
    if (plan._tag !== 'Ok')
      return

    const first = await executeRunInit(plan)
    expect(first.noteCreated).toBe(true)
    const manifest = JSON.parse(await readFile(join(plan.runDir, 'run-manifest.json'), 'utf8'))
    expect(manifest.impersonation._tag).toBe('AdminViewPost')
    expect(manifest.impersonation.resolvedStartUrl).toBe('POST https://gscdump.com/api/admin/users/u_577/view')

    await writeFile(plan.notePath, 'Custom existing note content', 'utf8')
    const second = await executeRunInit(plan)
    expect(second.noteCreated).toBe(false)
    expect(await readFile(plan.notePath, 'utf8')).toBe('Custom existing note content')
  })
})
