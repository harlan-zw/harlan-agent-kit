import type { PublicContributorSource } from '../src/contributor-snapshots.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { createContributorAnalysis, openContributorAnalysisStore } from '../src/contributor-analysis.ts'
import { createPublicContributorSource } from '../src/contributor-snapshots.ts'
import { err, ok } from '../src/result.ts'

const repository = 'harlan-zw/brundlefly'
const account = { id: 42, login: 'alice' }
const other = { id: 84, login: 'alice' }
const issue = {
  kind: 'issue' as const,
  number: 12,
  title: 'Parsing fails',
  body: 'Expected a result.',
  account,
  defaultBranch: 'main',
}
const commit = 'a'.repeat(40)
const finding = { kind: 'issue' as const, route: 'INVESTIGATE' as const, confidence: 0.9 }

function controller(path = ':memory:', selectedRepository = repository) {
  const storage = openContributorAnalysisStore(path)
  const source = {
    account: vi.fn(async () => ok(account)),
    candidates: vi.fn(async () => ok([issue])),
    snapshot: vi.fn<PublicContributorSource['snapshot']>(async () => ok({ kind: 'issue', base: commit, files: [] })),
  }
  const analyze = vi.fn(async () => ok(finding))
  let time = new Date('2026-11-30T00:00:00.000Z')
  let mayRun = true
  const pilot = createContributorAnalysis({
    repository: selectedRepository,
    storage,
    source,
    analyze,
    mayRun: () => mayRun,
    now: () => time,
  })
  return {
    pilot,
    source,
    analyze,
    setTime: (at: string) => time = new Date(at),
    pause: () => mayRun = false,
  }
}

describe('contributor analysis', () => {
  it('retries an unchanged issue after HTTP 503 and saves exactly one successful result', async () => {
    const { pilot, source, analyze, setTime } = controller()
    let requests = 0
    const publicSource = createPublicContributorSource({
      repository,
      fetch: async (input) => {
        if (String(input).endsWith('/commits/main')) {
          requests++
          return requests === 1
            ? new Response(null, { status: 503 })
            : Response.json({
                sha: commit,
                commit: {
                  tree: { sha: commit },
                },
              })
        }
        return String(input).includes('/git/trees/')
          ? Response.json({
              sha: commit,
              truncated: false,
              tree: [
                {
                  path: 'README.md',
                  type: 'blob',
                  mode: '100644',
                  sha: commit,
                  size: 5,
                },
              ],
            })
          : Response.json({ sha: commit, encoding: 'base64', content: 'SGVsbG8=' })
      },
    })
    source.snapshot.mockImplementation(publicSource.snapshot)
    const signal = new AbortController().signal
    try {
      await pilot.change({ action: 'grant', login: 'alice' }, signal)
      await pilot.poll(signal)
      expect(pilot.status().runs[0]?.error).toContain('HTTP 503')
      await pilot.poll(signal)
      expect(requests).toBe(1)
      setTime('2026-11-30T00:05:01.000Z')
      await pilot.poll(signal)
      expect(requests).toBe(2)
      expect(pilot.status().runs[0]?.result).toEqual(finding)
      setTime('2026-12-01T00:05:02.000Z')
      await pilot.poll(signal)
      expect(requests).toBe(2)
      expect(analyze).toHaveBeenCalledTimes(1)
      expect(pilot.status().runs).toEqual([
        expect.objectContaining({ number: 12, result: finding }),
      ])
    }
    finally { pilot.close() }
  })

  it('recovers an abandoned claim after restart without accepting its late result', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'contributor-analysis-'))
    const path = join(directory, 'pilot.sqlite')
    const storage = openContributorAnalysisStore(path)
    const start = new Date('2026-11-30T00:00:00.000Z')
    storage.grant(repository, account, start.toISOString())
    const grant = storage.grants(repository)[0]!
    const candidate = { ...issue, revision: 'unchanged' }
    const abandoned = storage.claim(repository, candidate, grant, start)!
    storage.close()
    const restarted = openContributorAnalysisStore(path)
    try {
      expect(restarted.claim(repository, candidate, restarted.grants(repository)[0]!, new Date('2026-11-30T00:02:00.000Z'))).toBeUndefined()
      const retry = restarted.claim(repository, candidate, restarted.grants(repository)[0]!, new Date('2026-11-30T00:05:01.000Z'))
      expect(retry).toBeDefined()
      restarted.finish(abandoned, { base: commit }, ok(finding))
      expect(restarted.runs(repository, start).filter(run => run.result !== null)).toEqual([])
      restarted.finish(retry!, { base: commit }, ok(finding))
      expect(restarted.runs(repository, start).filter(run => run.result !== null)).toEqual([
        expect.objectContaining({ result: finding }),
      ])
    }
    finally {
      restarted.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('bounds retries and counts failed claims toward daily limits', () => {
    const storage = openContributorAnalysisStore(':memory:')
    const start = new Date('2026-11-30T00:00:00.000Z')
    storage.grant(repository, account, start.toISOString())
    const grant = storage.grants(repository)[0]!
    const candidate = { ...issue, revision: 'unchanged' }
    try {
      for (const at of ['2026-11-30T00:00:00Z', '2026-11-30T00:05:01Z', '2026-12-01T00:05:02Z']) {
        const id = storage.claim(repository, candidate, grant, new Date(at))
        expect(id).toBeDefined()
        storage.finish(id!, null, err('Source unavailable'))
        if (at === '2026-11-30T00:05:01Z') {
          expect(storage.claim(repository, { ...candidate, number: 13 }, grant, new Date('2026-11-30T01:00:00Z'))).toBeUndefined()
        }
      }
      expect(storage.claim(repository, candidate, grant, new Date('2026-12-02T00:00:00Z'))).toBeUndefined()
    }
    finally { storage.close() }
  })

  it('preserves legacy results and recovers legacy unfinished claims', () => {
    const directory = mkdtempSync(join(tmpdir(), 'contributor-analysis-'))
    const path = join(directory, 'pilot.sqlite')
    const legacy = new DatabaseSync(path)
    legacy.exec(`
      CREATE TABLE contributor_grants (
        grantId INTEGER PRIMARY KEY, repository TEXT NOT NULL, id INTEGER NOT NULL,
        login TEXT NOT NULL, grantedAt TEXT NOT NULL, revokedAt TEXT
      ) STRICT;
      CREATE TABLE contributor_analysis_runs (
        id INTEGER PRIMARY KEY, repository TEXT NOT NULL,
        grantId INTEGER NOT NULL REFERENCES contributor_grants (grantId),
        kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull_request')),
        number INTEGER NOT NULL, revision TEXT NOT NULL, startedAt TEXT NOT NULL,
        snapshot TEXT, result TEXT, error TEXT,
        UNIQUE (repository, kind, number, revision)
      ) STRICT;
      CREATE INDEX contributor_analysis_recent ON contributor_analysis_runs (repository, startedAt);
    `)
    const at = '2026-11-30T00:00:00.000Z'
    legacy.prepare('INSERT INTO contributor_grants VALUES (1, ?, ?, ?, ?, NULL)').run(repository, account.id, account.login, at)
    const insert = legacy.prepare(`
      INSERT INTO contributor_analysis_runs VALUES (?, ?, 1, 'issue', ?, 'unchanged', ?, NULL, ?, NULL)
    `)
    insert.run(1, repository, 12, at, JSON.stringify(finding))
    insert.run(2, repository, 13, at, null)
    legacy.close()
    const storage = openContributorAnalysisStore(path)
    const now = new Date('2026-12-01T00:00:01.000Z')
    try {
      const grant = storage.grants(repository)[0]!
      expect(storage.claim(repository, { ...issue, revision: 'unchanged' }, grant, now)).toBeUndefined()
      const retry = storage.claim(repository, { ...issue, number: 13, revision: 'unchanged' }, grant, now)
      expect(retry).toBeDefined()
      storage.finish(retry!, { base: commit }, ok(finding))
      expect(storage.runs(repository, now).filter(run => run.result !== null).map(run => run.number)).toEqual([13, 12])
    }
    finally {
      storage.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('runs only for a grant matching the stable account ID and records one result per revision', async () => {
    const { pilot, source, analyze } = controller()
    try {
      await pilot.poll(new AbortController().signal)
      expect(source.candidates).not.toHaveBeenCalled()
      expect(await pilot.change({ action: 'grant', login: 'alice' }, new AbortController().signal)).toEqual(ok(undefined))
      source.candidates.mockResolvedValueOnce(ok([
        { ...issue, account: other },
      ]))
      await pilot.poll(new AbortController().signal)
      expect(analyze).not.toHaveBeenCalled()

      source.candidates.mockResolvedValue(ok([
        {
          ...issue,
          account: { id: 42, login: 'alice-renamed' },
        },
      ]))
      await pilot.poll(new AbortController().signal)
      await pilot.poll(new AbortController().signal)
      expect(analyze).toHaveBeenCalledTimes(1)
      expect(pilot.status().runs).toEqual([
        expect.objectContaining({ number: 12, accountId: 42, result: finding }),
      ])
    }
    finally { pilot.close() }
  })

  it('persists trust and revocation across restarts', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'contributor-analysis-'))
    const path = join(directory, 'pilot.sqlite')
    const first = controller(path).pilot
    await first.change({ action: 'grant', login: 'alice' }, new AbortController().signal)
    first.close()
    const elsewhere = controller(path, 'harlan-zw/other')
    try {
      await elsewhere.pilot.poll(new AbortController().signal)
      expect(elsewhere.analyze).not.toHaveBeenCalled()
    }
    finally { elsewhere.pilot.close() }
    const second = controller(path)
    try {
      await second.pilot.poll(new AbortController().signal)
      expect(second.analyze).toHaveBeenCalledTimes(1)
      await second.pilot.change({ action: 'revoke', accountId: 42 }, new AbortController().signal)
    }
    finally { second.pilot.close() }
    const third = controller(path)
    try {
      third.source.candidates.mockResolvedValue(ok([
        { ...issue, body: 'New details.' },
      ]))
      await third.pilot.poll(new AbortController().signal)
      expect(third.analyze).not.toHaveBeenCalled()
      expect(third.pilot.status().grants).toEqual([])
    }
    finally {
      third.pilot.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('discards a result if the grant was revoked while it ran, even after a new grant', async () => {
    const { pilot, analyze, setTime } = controller()
    const signal = new AbortController().signal
    try {
      await pilot.change({ action: 'grant', login: 'alice' }, signal)
      analyze.mockImplementationOnce(async () => {
        await pilot.change({ action: 'revoke', accountId: 42 }, signal)
        await pilot.change({ action: 'grant', login: 'alice' }, signal)
        return ok(finding)
      })
      await pilot.poll(signal)
      expect(pilot.status().runs).toEqual([])
      setTime('2026-11-30T00:05:01.000Z')
      await pilot.poll(signal)
      expect(analyze).toHaveBeenCalledTimes(2)
      expect(pilot.status().runs).toEqual([
        expect.objectContaining({ result: finding }),
      ])
    }
    finally { pilot.close() }
  })

  it('limits the same contributor to two revisions per rolling day and respects Pause', async () => {
    const { pilot, source, analyze, setTime, pause } = controller()
    const signal = new AbortController().signal
    try {
      await pilot.change({ action: 'grant', login: 'alice' }, signal)
      source.candidates.mockResolvedValue(ok([
        issue,
        { ...issue, number: 13 },
        { ...issue, number: 14 },
      ]))
      await pilot.poll(signal)
      await pilot.poll(signal)
      await pilot.poll(signal)
      expect(analyze).toHaveBeenCalledTimes(2)

      setTime('2026-12-01T00:00:01.000Z')
      pause()
      await pilot.poll(signal)
      expect(analyze).toHaveBeenCalledTimes(2)
    }
    finally { pilot.close() }
  })
})

describe('public snapshots', () => {
  it('never requests source files when GitHub reports a private repository', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ full_name: repository, private: true }))
    const source = createPublicContributorSource({ repository, fetch })
    const result = await source.candidates(new AbortController().signal)
    expect(result._tag).toBe('Err')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[1]?.headers).not.toHaveProperty('authorization')
  })

  it('reads only allowlisted, tracked text from the pinned default-branch commit', async () => {
    const tree = 'b'.repeat(40)
    const blob = 'c'.repeat(40)
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/commits/main')) {
        return Response.json({
          sha: commit,
          commit: {
            tree: { sha: tree },
          },
        })
      }
      if (url.pathname.endsWith(`/git/trees/${tree}`)) {
        return Response.json({
          sha: tree,
          truncated: false,
          tree: [
            {
              path: 'README.md',
              type: 'blob',
              mode: '100644',
              sha: blob,
              size: 5,
            },
            {
              path: 'package.json',
              type: 'blob',
              mode: '120000',
              sha: 'd'.repeat(40),
              size: 5,
            },
            {
              path: '.env',
              type: 'blob',
              mode: '100644',
              sha: 'e'.repeat(40),
              size: 5,
            },
          ],
        })
      }
      if (url.pathname.endsWith(`/git/blobs/${blob}`))
        return Response.json({ sha: blob, encoding: 'base64', content: 'SGVsbG8=' })
      return new Response(null, { status: 404 })
    })
    const source = createPublicContributorSource({ repository, fetch })
    expect(await source.snapshot({ ...issue, defaultBranch: 'main' }, new AbortController().signal))
      .toEqual(ok({
        kind: 'issue',
        base: commit,
        files: [
          { path: 'README.md', text: 'Hello' },
        ],
      }))
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      `/repos/${repository}/commits/main`,
      `/repos/${repository}/git/trees/${tree}`,
      `/repos/${repository}/git/blobs/${blob}`,
    ])
  })

  it('refuses a partial patch for an exact pull request head', async () => {
    const head = 'b'.repeat(40)
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      base_commit: { sha: commit },
      merge_base_commit: { sha: commit },
      files: [
        {
          filename: 'src.ts',
          additions: 2,
          deletions: 0,
          patch: '@@ -0,0 +1,1 @@\n+incomplete',
        },
      ],
    }))
    const source = createPublicContributorSource({ repository, fetch })
    expect((await source.snapshot({
      ...issue,
      kind: 'pull_request',
      base: commit,
      head,
    }, new AbortController().signal))._tag).toBe('Err')
    expect(new URL(String(fetch.mock.calls[0]?.[0])).pathname).toBe(`/repos/${repository}/compare/${commit}...${head}`)
  })

  it('returns complete text patches and identifies files GitHub omitted', async () => {
    const head = 'b'.repeat(40)
    const mergeBase = 'c'.repeat(40)
    const patch = '@@ -1 +1 @@\n-old\n+new'
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      base_commit: { sha: commit },
      merge_base_commit: { sha: mergeBase },
      files: [
        {
          filename: 'src.ts',
          additions: 1,
          deletions: 1,
          patch,
        },
        { filename: 'image.png', additions: 0, deletions: 0 },
      ],
    }))
    const source = createPublicContributorSource({ repository, fetch })
    expect(await source.snapshot({
      ...issue,
      kind: 'pull_request',
      base: commit,
      head,
    }, new AbortController().signal))
      .toEqual(ok({
        kind: 'pull_request',
        base: mergeBase,
        head,
        files: [
          { path: 'src.ts', patch },
        ],
        omittedFiles: ['image.png'],
      }))
  })
})
