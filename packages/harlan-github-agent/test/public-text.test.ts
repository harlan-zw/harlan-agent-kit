import type { Octokit } from 'octokit'
import type { PackageReleaseRecord, ReleaseNote } from '../src/package-release-store.ts'
import type { PrivateDetailLeak, PublicTextWriter } from '../src/public-text.ts'
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { candidateIssueBody, candidateIssueTitle } from '../src/candidate-issue-controller.ts'
import { createGitHubIssuePublisher } from '../src/github.ts'
import { packageReleaseStatus } from '../src/package-release-controller.ts'
import { releaseNoteApproval } from '../src/package-release.ts'
import { createPublicTextGuard, encodeEntities, inlineCode, isPublishedForm, neutralizeGitHubMarkdown, neutralizeGitHubTitle, privateDetailsFor, publicBody, publicFields, redactPrivateDetails, removalsByPosition } from '../src/public-text.ts'
import { ok } from '../src/result.ts'
import { openJournalStore } from '../src/store.ts'
import { repositoryMapping } from './fixtures.ts'

function encodedFindingMarker(fingerprint: string, identity: string): string {
  return `<!-- review-finding: ${fingerprint} ${Buffer.from(identity, 'utf8').toString('base64url')} -->`
}

/** The line that replaces any line naming a private detail. */
const removed = '_One line removed: it named a private path or host._'

const details = privateDetailsFor({
  home: '/home/harlan',
  storagePath: '/home/harlan/.local/share/harlan-github-agent/state.sqlite',
  checkoutRoots: ['/home/harlan/pkg', '/home/harlan/sites'],
  workerHomes: ['/home/agent', '/home/harlan/.local/share/harlan-agent-kit/worker-home'],
  serviceOrigins: ['https://harlan-github-agent.localhost', 'https://hogwild.tail1234.ts.net'],
})

/** Every fragment a leak could leave behind. None may survive anywhere in a written body. */
const fragments = [
  'notes.localhost',
  'harlan-github-agent.localhost',
  'tail1234',
  '/notes/',
  '/scratch',
  '/home/agent',
  '/pkg/',
  '/sites/',
  'fixture-',
  'pa/ss',
  'acquisition',
  'handover',
  '(1).pdf',
  '(b)',
  'secret',
]

function expectNoFragment(body: string): void {
  for (const fragment of fragments)
    expect(body).not.toContain(fragment)
}

const stores: Array<ReturnType<typeof openJournalStore>> = []

afterEach(() => {
  stores.splice(0).forEach(store => store.close())
})

function journal() {
  const store = openJournalStore(':memory:')
  stores.push(store)
  return store
}

describe('a private detail split across lines', () => {
  const withheld = '_This text was withheld: it named a private path or host across lines._'

  it.each([
    'Open /home/har\nlan/pkg/example now.',
  ])('withholds the body when only the joined lines name it: %s', (text) => {
    const redacted = redactPrivateDetails(text, details)

    expect(redacted.text).toBe(withheld)
    expect(redacted.text).not.toContain('localhost')
    expect(redacted.hits.length).toBeGreaterThan(0)
  })

  it('keeps the parser markers of a withheld body', () => {
    const source = '<!-- harlan-agent-kit:pr-triage -->\n<!-- reviewed-sha: abc -->\nOpen /home/har\nlan/pkg/example now.'

    expect(redactPrivateDetails(source, details).text).toBe(`<!-- harlan-agent-kit:pr-triage -->\n<!-- reviewed-sha: abc -->\n${withheld}`)
  })

  it('reads a withheld body as the published form of its source', () => {
    const source = '<!-- harlan-agent-kit:pr-triage -->\nOpen /home/har\nlan/pkg/example now.'

    expect(isPublishedForm(redactPrivateDetails(source, details).text, source)).toBe(true)
    expect(isPublishedForm(`<!-- other -->\n${withheld}`, source)).toBe(false)
  })

  it('keeps a body whose lines only touch at a public boundary', () => {
    const text = 'Line one ends here\n/usr/include stays public.'

    expect(redactPrivateDetails(text, details)).toEqual({ text, hits: [] })
  })
})

describe('review findings on #754, third round', () => {
  it('removes a private URL together with its credentials', () => {
    const redacted = redactPrivateDetails('Clone https://fixture-user:pa/ss@notes.localhost/x now.', details)

    expect(redacted.text).toBe(removed)
    expectNoFragment(redacted.text)
  })

  it('removes a quoted private path together with its suffix', () => {
    const redacted = redactPrivateDetails('Run "cat ~/notes/a(1).pdf" now.', details)

    expect(redacted.text).toBe(removed)
    expectNoFragment(redacted.text)
  })

  it.each([
    'Read [doc][ref] now.\n\n[ref]: <~/notes/a (b).md>',
    'Read [doc][ref] now.\n\n[ref]: https://notes.localhost/a(b)c',
  ])('removes a private Markdown destination together with its tail: %s', (text) => {
    const redacted = redactPrivateDetails(text, details)

    expect(redacted.text).toBe(`Read [doc][ref] now.\n\n${removed}`)
    expectNoFragment(redacted.text)
  })
})

describe('redactPrivateDetails', () => {
  it.each([
    '/home/harlan/public/../notes/private-evidence.md',
    '/home/harlan/public/a/../../notes/private-evidence.md',
    '~/public/../notes/private-evidence.md',
    '~harlan/public/../notes/private-evidence.md',
    '$HOME/public/../notes/private-evidence.md',
    `\${HOME}/public/../notes/private-evidence.md`,
    '/home/harlan/public/%2e%2e/notes/private-evidence.md',
    '/home/harlan/public//./../notes/private-evidence.md',
    '"/home/harlan/public directory/../notes/private-evidence.md"',
    '/home/harlan/public(copy)/../notes/private-evidence.md',
  ])('removes a diagnostic path that resolves through parent segments: %s', (path) => {
    const controllerDetails = privateDetailsFor({
      home: '/home/harlan',
      storagePath: ':memory:',
      checkoutRoots: [],
      workerHomes: [],
      serviceOrigins: [],
    })
    expect(redactPrivateDetails(`Failed to read ${path}`, controllerDetails)).toEqual({
      text: removed,
      hits: [
        {
          _tag: 'Path',
          entry: path.includes('/home/harlan/')
            ? '/home/harlan/notes'
            : `${path.split('/')[0]}/notes`,
        },
      ],
    })
  })

  it.each([
    'Ran /home/harlan/pkg/harlan-agent-kit.fix-x/packages/a/src/index.ts.',
    'Tilde ~/pkg/example.fix-x/src/a.ts',
    'Variable $HOME/sites/site.fix-y/app.vue',
    'Journal ~/.local/share/harlan-github-agent/worktrees/abc',
    'Cache at /home/agent/.cache/pnpm',
    'Evidence is in ~/scratch.',
    'Ran in /home/agent.',
    'See &#126;/scratch/ci-review&#95;2026/report.md for proof.',
    'Open `~/notes/client handover/acquisition.pdf` first.',
    'Read "~/notes/client handover/acquisition.pdf" first.',
    encodeEntities('The file `~/notes/acquisition(final)[internal].pdf` is stale.'),
    'Read [notes](https://notes.localhost/docs/acquisition(final)/internal.pdf) first.',
    'Read ![notes](~/notes/acquisition\\(final\\).png) first.',
    'See <https://fixture-user:p@ss@notes.localhost/report.md>.',
    encodeEntities('Read [notes](https://fixture-user:secret@notes.localhost/report.md) first.'),
    'See https://notes.localhost.',
    'Open https://harlan-github-agent.localhost/tasks/1 now.',
    'Open https://hogwild.tail1234.ts.net/ now.',
    'Open wss://harlan-github-agent.localhost/terminal now.',
    'Clone ssh://notes.localhost/x first.',
    'See [x](//notes.localhost/y).',
    'Mail fixture-user@notes.localhost about it.',
    'Client acquisition handover: see ~/notes/acme.md',
    '<a href="https://notes.localhost/a b">notes</a>',
  ])('removes a line that names a private detail: %s', (line) => {
    const redacted = redactPrivateDetails(line, details)

    expect(redacted.text).toBe(removed)
    expect(redacted.hits).not.toHaveLength(0)
    expectNoFragment(redacted.text)
  })

  it.each([
    'Set the key in /home/harlan/.config/opencode/opencode.json.',
    'The dev server answers on http://localhost:3000/api/health.',
    'The example config reads /home/harlan/.config/harlan-github-agent/app.pem.',
    'The preview runs at https://example.localhost.',
    'Paths like /home/harlan/scratchpad stay.',
    'A file named /home/harlan/scratch.txt stays.',
    'The host notes.localhost.example.com stays.',
    'The sibling /home/agent&#95;x/cache stays.',
    '~~Old text~~ and $HOMELESS/example stay.',
    '[View code](https://github.com/harlan-zw/example/blob/abc123/fixtures/notes.localhost/README.md#L3)',
    'See https://github.com/harlan-zw/example/blob/abc123/fixtures/notes.localhost/README.md.',
    'Harlan\'s note says it\'s fine.',
  ])('keeps a line a finding may legitimately quote: %s', (text) => {
    expect(redactPrivateDetails(text, details)).toEqual({ text, hits: [] })
  })

  it('changes only the lines that name a private detail', () => {
    const text = 'Two workflows failed on main.\nFull notes: https://notes.localhost/notes/ci-review\n\nThe fix is in main.'

    expect(redactPrivateDetails(text, details)).toEqual({
      text: `Two workflows failed on main.\n${removed}\n\nThe fix is in main.`,
      hits: [
        { _tag: 'Link', entry: 'notes.localhost' },
      ],
    })
  })

  it('keeps the blockquote, list, checkbox, and label structure of a removed line', () => {
    expect(redactPrivateDetails([
      '> See ~/notes/a.md.',
      '- Logged (40/100): Spans overlap at ~/pkg/x/src/a.ts.',
      '  Repair: Opening ~/notes/a.md <!-- logged-finding: abc -->',
      '  - [ ] Ask about ~/notes/a.md <!-- logged-finding: abc -->',
    ].join('\n'), details).text).toBe([
      `> ${removed}`,
      `- ${removed}`,
      `  Repair: ${removed} <!-- logged-finding: abc -->`,
      `  - [ ] ${removed} <!-- logged-finding: abc -->`,
    ].join('\n'))
  })

  it('drops an HTML comment that names a private detail, and keeps the others', () => {
    expect(redactPrivateDetails('Text ~/notes/a <!-- marker: ok --> <!-- note: ~/notes/b -->', details).text)
      .toBe(`${removed} <!-- marker: ok -->`)
  })

  it('protects worker aliases while keeping unrelated absolute controller paths public', () => {
    const configured = privateDetailsFor({
      home: '/home/harlan/./',
      storagePath: '/home/harlan/state/../journal/state.sqlite',
      checkoutRoots: ['/home/harlan/pkg/', '/home/harlan-other/sites', '/srv/checkouts'],
      workerHomes: ['/home/harlan/workers/agent', '/home/agent'],
      serviceOrigins: [],
    })
    const kept = [
      '/home/harlan/sites/example',
      '/home/harlan/checkouts/example',
      '/home/harlan/.config/app',
      '/home/harlan/pkg-extra/example',
    ]

    expect(redactPrivateDetails([
      '~/journal/run',
      '$HOME/journal/run',
      '~/workers/agent/cache',
      '$HOME/workers/agent/cache',
      '~/pkg/worktree',
      '$HOME/pkg/worktree',
      ...kept,
    ].join('\n'), configured).text)
      .toBe([
        ...Array.from({ length: 6 }).fill(removed),
        ...kept,
      ].join('\n'))
  })

  it('keeps the local dashboard host private when the configured origin is a Tailscale host', () => {
    const tailscaleOnly = privateDetailsFor({
      home: '/home/harlan',
      storagePath: ':memory:',
      checkoutRoots: [],
      workerHomes: [],
      serviceOrigins: ['https://hogwild.tail1234.ts.net'],
    })

    expect(redactPrivateDetails('Open https://harlan-github-agent.localhost/tasks/1.', tailscaleOnly).text).toBe(removed)
  })

  it('keeps scratch and notes private for a home directory with one segment', () => {
    const rootHome = privateDetailsFor({
      home: '/root',
      storagePath: ':memory:',
      checkoutRoots: [],
      workerHomes: [],
      serviceOrigins: [],
    })

    expect(redactPrivateDetails('See ~/notes/a.md.\nSee /root/scratch/b.log.', rootHome).text).toBe(`${removed}\n${removed}`)
  })
})

describe('isPublishedForm', () => {
  it('matches a body with more than 200 removed lines', () => {
    const source = Array.from({ length: 250 }, (_, index) => `Path ${index}: ~/notes/${index}.md`).join('\n')

    expect(isPublishedForm(redactPrivateDetails(source, details).text, source)).toBe(true)
  })

  it('refuses a body whose public lines changed', () => {
    const source = 'Status: READY\nNotes: ~/notes/a.md'

    expect(isPublishedForm(`Status: BLOCKED\nNotes: ${removed}`, source)).toBe(false)
    expect(isPublishedForm(`Status: READY\nOther: ${removed}`, source)).toBe(false)
  })
})

describe('the publish boundary', () => {
  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes the filename of a multiline private HTML destination before sending a %s', async (writer) => {
    for (const destination of ['https://notes.localhost/\nacquisition.pdf', 'file:///home/harlan/notes/\nacquisition.pdf']) {
      for (const tag of [`<a href="${destination}">evidence</a>`, `<img src='${destination}'>`, `<a\ntitle="a &quot; > b" href="${destination}">evidence</a>`]) {
        const input = `Public introduction.\n${tag}\n\nPublic conclusion.`
        const source = writer === 'review'
          ? encodeEntities(input)
          : input
        const written: string[] = []

        await publicBody({
          details,
          report: () => {},
        }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, source).send(async (body) => {
          written.push(body)
        })

        expect(written).toEqual([`Public introduction.\n${Array.from({ length: tag.split('\n').length }).fill(removed).join('\n')}\n\nPublic conclusion.`])
        expectNoFragment(written.join('\n'))
      }
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes source lines joined by HTML containing entity-encoded quotes before sending a %s', async (writer) => {
    for (const markup of [
      '<span title="&quot; > context\nmore context"></span>',
      '<span title=\'&#39; > context\nmore context\'></span>',
      '<span title="&#x22; > context\nmore context"></span>',
      '<span title="&quot; > context"></span>',
    ]) {
      for (const detail of [`/home/har${markup}lan/notes/acquisition.pdf`, `notes.${markup}localhost/acquisition`]) {
        const input = `Public introduction.\nRead ${detail} now.\nPublic conclusion.`
        const store = journal()
        const guard = createPublicTextGuard({
          details,
          store,
          now: () => new Date(),
          log: () => {},
        })

        const sent = await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
          ? encodeEntities(input)
          : input).send(async body => body)

        expect(sent).toBe(`Public introduction.\n${Array.from({ length: markup.split('\n').length }).fill(removed).join('\n')}\nPublic conclusion.`)
        expect(store.listIncidents()).toEqual([
          expect.objectContaining({ kind: 'private_detail' }),
        ])
      }
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes source lines joined by HTML with quoted angle brackets before sending a %s', async (writer) => {
    for (const markup of ['<span\ntitle="a > b"></span>', '<span title=\'a < b\'\ndata-x></span>', '<span title="a >\nb < c"></span>']) {
      for (const detail of [`/home/har${markup}lan/notes/acquisition.pdf`, `notes.${markup}localhost/acquisition`]) {
        const store = journal()
        const input = `Public introduction.\nRead ${detail} now.\nPublic conclusion.`
        const guard = createPublicTextGuard({
          details,
          store,
          now: () => new Date(),
          log: () => {},
        })

        const sent = await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
          ? encodeEntities(input)
          : input).send(async body => body)

        expect(sent).toBe(`Public introduction.\n${removed}\n${removed}\nPublic conclusion.`)
        expect(store.listIncidents()).toEqual([
          expect.objectContaining({ kind: 'private_detail' }),
        ])
      }
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes local file URI diagnostics and keeps public HTTPS examples before sending a %s', async (writer) => {
    for (const uri of [
      'file://localhost/home/harlan/notes/acquisition.pdf',
      'file://LOCALHOST/home/harlan/notes/acquisition.pdf',
      'file:///home/harlan/notes/acquisition.pdf',
      'file://localhost/home/harlan/public/../notes/acquisition.pdf',
      'file://localhost/%68ome/harlan/notes/acquisition.pdf',
    ]) {
      const store = journal()
      const example = 'Read https://example.com/home/harlan/notes/acquisition.pdf for syntax.'
      const input = `Failed to read ${uri}\n${example}`
      const guard = createPublicTextGuard({
        details,
        store,
        now: () => new Date(),
        log: () => {},
      })

      const sent = await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
        ? encodeEntities(input)
        : input).send(async body => body)

      expect(sent).toBe(`${removed}\n${example}`)
      expect(store.listIncidents()).toEqual([
        expect.objectContaining({ kind: 'private_detail' }),
      ])
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes every source line of multiline HTML private details before sending a %s', async (writer) => {
    for (const markup of ['<!-- hidden\nmore hidden\n-->', '<span\ntitle="context"\ndata-x></span>']) {
      for (const detail of [`/home/har${markup}lan/notes/acquisition.pdf`, `notes.${markup}localhost/acquisition`]) {
        const input = `Public introduction.\n\nRead ${detail} now.\n\nPublic conclusion.`
        const store = journal()
        const guard = createPublicTextGuard({
          details,
          store,
          now: () => new Date(),
          log: () => {},
        })
        const sent = await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
          ? encodeEntities(input)
          : input).send(async body => body)

        expect(sent).toBe(`Public introduction.\n\n${removed}\n${removed}\n${removed}\n\nPublic conclusion.`)
        expect(store.listIncidents()).toEqual([
          expect.objectContaining({ kind: 'private_detail' }),
        ])
      }
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes joined filesystem arguments before sending a %s and records one Incident', async (writer) => {
    const store = journal()
    const fixtureDetails = privateDetailsFor({
      home: '/home/fixture',
      storagePath: ':memory:',
      checkoutRoots: ['/home/fixture/pkg'],
      workerHomes: ['/home/worker'],
      serviceOrigins: [],
    })
    const diagnostics = [
      'cc -I/home/fixture/pkg/example/include input.c',
      'cc -L/home/fixture/pkg/example/lib input.c',
      'cc -isystem/home/fixture/pkg/example/include input.c',
      'cc -I/home/fixture/public/../pkg/example/include input.c',
      'cc -I~/pkg/example/include input.c',
      'cc -I$HOME/pkg/example/include input.c',
      `cc -I\${HOME}/pkg/example/include input.c`,
      'cc -I~fixture/pkg/example/include input.c',
      'cc -I/home/worker/cache input.c',
      'cc -I%2Fhome%2Ffixture%2Fpkg/example/include input.c',
      'CFLAGS=-I/home/fixture/pkg/example/include make',
      'cc -Wp,-I/home/fixture/pkg/example/include input.c',
      'cc -Wl,-rpath,/home/fixture/pkg/example/lib input.c',
      'export LD_LIBRARY_PATH=/opt/lib:/home/fixture/pkg/example/lib',
    ]
    const fingerprint = 'e'.repeat(64)
    const diagnostic = diagnostics.join('\n')
    const input = `${writer === 'review'
      ? encodeEntities(diagnostic)
      : diagnostic}\n${encodedFindingMarker(fingerprint, diagnostics[0]!)}`
    const sent = await publicBody(createPublicTextGuard({
      details: fixtureDetails,
      store,
      now: () => new Date(),
      log: () => {},
    }), { repository: 'harlan-zw/example', itemNumber: 24, writer }, input).send(async body => body)

    expect(sent.split('\n').slice(0, diagnostics.length)).toEqual(diagnostics.map(() => removed))
    expect(sent).not.toContain('/home/')
    expect(sent).toContain(`<!-- review-finding: ${fingerprint} -->`)
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail', occurrences: 1 }),
    ])
  })

  it.each([
    'cc -I/usr/include input.c',
    'Read https://example.com/-I/home/fixture/pkg/include for the syntax.',
    'Read https://example.com/-I/home/fixture/public/../pkg/include for the syntax.',
    'cc -I/home/fixture/pkg-other/include input.c',
  ])('keeps public joined argument examples: %s', (input) => {
    expect(redactPrivateDetails(input, {
      paths: ['/home/fixture/pkg'],
      hosts: [],
    })).toEqual({ text: input, hits: [] })
  })

  it.each([
    '~/.codex/private-session.json',
    '$HOME/.codex/private-session.json',
    `\${HOME}/.codex/private-session.json`,
    '~agent/.codex/private-session.json',
  ])('records an Incident when the only private detail is %s', async (path) => {
    const store = journal()
    const guard = createPublicTextGuard({
      details,
      store,
      now: () => new Date(),
      log: () => {},
    })

    const sent = await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'comment' }, `Failed to read ${path}`).send(async body => body)

    expect(sent).toBe(removed)
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail' }),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('redacts worker-home aliases and records an Incident for %s', async (writer) => {
    const store = journal()
    const paths = [
      '/home/agent/.codex/private-session.json',
      '~/.codex/private-session.json',
      '$HOME/.codex/private-session.json',
      `\${HOME}/.codex/private-session.json`,
      '~agent/.codex/private-session.json',
    ]
    const example = 'Example: /home/harlan/.config/example/config.json'
    const fingerprint = 'd'.repeat(64)
    const diagnostic = [
      ...paths.map(path => `Failed to read ${path}`),
      example,
    ].join('\n')
    const input = `${encodedFindingMarker(fingerprint, paths[1]!)}\n${writer === 'review'
      ? encodeEntities(diagnostic)
      : diagnostic}`
    const sent = await publicBody(createPublicTextGuard({
      details,
      store,
      now: () => new Date(),
      log: () => {},
    }), { repository: 'harlan-zw/example', itemNumber: 24, writer }, input).send(async body => body)

    expect(sent).toContain([
      ...paths.map(() => removed),
      example,
    ].join('\n'))
    expect(sent).not.toContain('private-session')
    expect(sent).toContain(`<!-- review-finding: ${fingerprint} -->`)
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail' }),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('guards encoded finding identities and parent paths for %s', async (writer) => {
    const store = journal()
    const fingerprint = 'c'.repeat(64)
    const source = encodedFindingMarker(fingerprint, '/home/harlan/public/../notes/private-evidence.md')
    const diagnostic = 'Failed to read /home/harlan/public/../notes/private-evidence.md'
    const input = `${source}\n${writer === 'review'
      ? encodeEntities(diagnostic)
      : diagnostic}`
    const sent = await publicBody(createPublicTextGuard({
      details,
      store,
      now: () => new Date(),
      log: () => {},
    }), { repository: 'harlan-zw/example', itemNumber: 24, writer }, input).send(async body => body)

    expect(sent).toContain(`<!-- review-finding: ${fingerprint} -->`)
    expect(sent).not.toContain('private-evidence')
    expect(sent).toContain(removed)
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail' }),
    ])
    expect(isPublishedForm(sent, input)).toBe(true)
  })

  it.each([
    ['create', true],
    ['update', true],
    ['create', false],
    ['update', false],
  ] as const)('guards a private title with a public body on %s, accepted: %s', async (operation, accepted) => {
    const store = journal()
    const sent: Array<{ title: string, body: string }> = []
    const write = async (input: { title: string, body: string }) => {
      sent.push({ title: input.title, body: input.body })
      if (!accepted)
        throw new Error('Fixture refuses the write.')
      return {
        data: { number: 24, html_url: 'https://github.com/harlan-zw/example/issues/24' },
      }
    }
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: { create: write, update: write },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })
    const input = {
      repository: repositoryMapping(),
      title: 'See https://%6eotes%2elocalhost:443',
      body: 'Public evidence.',
    }

    const result = operation === 'create'
      ? await publisher.createIssue(input)
      : await publisher.updateIssue({ ...input, issueNumber: 24 })

    expect(result._tag).toBe(accepted ? 'Ok' : 'Err')
    expect(sent).toEqual([
      { title: removed, body: input.body },
    ])
    expect(store.listIncidents()).toEqual(accepted
      ? [
          expect.objectContaining({
            kind: 'private_detail',
            occurrences: 1,
            message: expect.stringContaining('notes.localhost'),
          }),
        ]
      : [])
  })

  it.each([
    '[reference](https://%70rivate%2eexample:443)',
    '[reference](//%70rivate%2eexample:8443)',
    '[reference](https://user:password@%70rivate%2eexample:443)',
    '[reference](https://private。example:443)',
    '[reference](https://%70rivate%2eexample:443 "title")',
    '[reference](<https://%70rivate%2eexample:443>)',
    '[reference]: https://%70rivate%2eexample:443',
  ])('removes encoded hosts with ports through a publisher: %s', async (input) => {
    const store = journal()
    const sent: string[] = []
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: {
            createComment: async (request: { body: string }) => {
              sent.push(request.body)
              return {
                data: { id: 7 },
              }
            },
          },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details: {
          paths: [],
          hosts: ['private.example'],
        },
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })
    const publicLine = '[public](https://example.com:443/%70rivate%2eexample)'

    expect(await publisher.createComment({
      repository: repositoryMapping(),
      issueNumber: 24,
      body: `${input}\n${publicLine}`,
    })).toEqual(ok({ id: 7 }))
    expect(sent).toEqual([`${removed}\n${publicLine}`])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('private.example'),
      }),
    ])
  })

  it.each(['create', 'update'] as const)('guards a Candidate claim in both title and body on issue %s', async (operation) => {
    const store = journal()
    const sent: Array<{ title: string, body: string }> = []
    const write = async (input: { title: string, body: string }) => {
      sent.push({ title: input.title, body: input.body })
      return {
        data: { number: 24, html_url: 'https://github.com/harlan-zw/example/issues/24' },
      }
    }
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: { create: write, update: write },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })
    const candidate = {
      id: 'candidate-1',
      routineId: 'routine-1',
      runId: 'run-1',
      fingerprint: 'fixture',
      title: ' ',
      claim: 'Read ~/.codex/private-evidence.md',
      target: 'src/cache.ts',
      verification: 'pnpm test',
      estimatedChangedFiles: 1,
      result: { _tag: 'Proposed', pullRequest: null } as const,
      createdAt: '2026-11-22T06:05:00.000Z',
      updatedAt: '2026-11-22T06:05:00.000Z',
    }
    const input = {
      repository: repositoryMapping(),
      title: candidateIssueTitle(candidate),
      body: candidateIssueBody(candidate, { repository: 'harlan-zw/example', name: 'agent-retro', scheduledFor: '2026-11-22T06:00:00.000Z' }),
    }

    const result = operation === 'create'
      ? await publisher.createIssue(input)
      : await publisher.updateIssue({ ...input, issueNumber: 24 })

    expect(result._tag).toBe('Ok')
    expect(sent).toEqual([
      {
        title: removed,
        body: input.body.replace(candidate.claim, removed),
      },
    ])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail', occurrences: 1 }),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes normalized Markdown hosts before sending a %s', async (writer) => {
    const privateLines = [
      String.raw`[evidence](https://notes\.localhost/fixture.md)`,
      String.raw`[evidence](//notes\.localhost/fixture.md)`,
      String.raw`[ref]: <https://sub.notes\.localhost/fixture.md>`,
      '_notes.localhost_',
      '__harlan-github-agent.localhost__',
      '___hogwild.tail1234.ts.net___',
      '[evidence](https://%6eotes%2elocalhost/fixture.md)',
      '[evidence](https://%6eotes%2elocalhost:443)',
      '[evidence](//%6eotes%2elocalhost:8443)',
      '[evidence](https://notes。localhost/fixture.md)',
      String.raw`[evidence](https://fixture-user:fixture-password@notes\.localhost/fixture.md)`,
      String.raw`<!-- evidence: https://notes\.localhost/fixture.md -->`,
    ]
    const publicLines = [
      String.raw`[public](https://example.com/notes\.localhost/fixture.md)`,
      String.raw`[public](https://notes\.localhost.example.com/fixture.md)`,
      '[public](https://%6eotes%2elocalhost.example.com:443)',
      '[public](https://example.com:443/%6eotes%2elocalhost)',
      '_notes.localhost.example.com_',
    ]
    const input = [
      ...privateLines,
      ...publicLines,
    ].join('\n')
    const sent: string[] = []

    await publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, input).send(async (body) => {
      sent.push(body)
    })

    expect(sent).toEqual([
      [
        ...privateLines.map(() => removed),
        ...publicLines,
      ].join('\n'),
    ])
  })

  it.each([
    '<a href="https://notes.localhost/\nacquisition.pdf">evidence</a>',
    '/home/har<span title="&quot; > context\nmore context"></span>lan/notes/acquisition.pdf',
    '__~/notes/fixture.md__',
    '_$HOME/scratch/fixture.log_',
    '__/home/agent/fixture.log__',
    '__~/notes__',
    '_~/scratch_',
  ])('removes an underscore-emphasized path before publishing an issue comment: %s', async (input) => {
    const store = journal()
    const sent: string[] = []
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: {
            createComment: async (request: { body: string }) => {
              sent.push(request.body)
              return {
                data: { id: 7 },
              }
            },
          },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })

    expect(await publisher.createComment({
      repository: repositoryMapping(),
      issueNumber: 24,
      body: input,
    })).toEqual(ok({ id: 7 }))

    expect(sent).toEqual([
      input.split('\n').map(() => removed).join('\n'),
    ])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail' }),
    ])
  })

  it.each([
    '&#46;',
    '&#0000046;',
    '&#x2e;',
    '&#X2E;',
    '&period;',
  ])('removes an entity-encoded private destination before publishing an issue comment: %s', async (dot) => {
    const store = journal()
    const sent: string[] = []
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: {
            createComment: async (request: { body: string }) => {
              sent.push(request.body)
              return {
                data: { id: 7 },
              }
            },
          },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })

    expect(await publisher.createComment({
      repository: repositoryMapping(),
      issueNumber: 24,
      body: `Read [evidence](https://notes${dot}localhost/fixture.md) now.`,
    })).toEqual(ok({ id: 7 }))

    expect(sent).toEqual([removed])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({ kind: 'private_detail' }),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('protects emphasized paths and encoded hosts for %s while preserving public siblings', async (writer) => {
    const input = [
      '__~/notes/fixture.md__',
      '[evidence](https://notes&#46;localhost/fixture.md)',
      'Public text &amp; punctuation stays.',
      '__/home/harlan/notes_old/fixture.md__',
      '_/home/agent_old/fixture.log_',
      '[public](https://example.com/notes&#46;localhost/fixture.md)',
      '[public](https://notes&#46;localhost.example.com/fixture.md)',
    ]
    const sent: string[] = []

    await publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, input.join('\n')).send(async (body) => {
      sent.push(body)
    })

    expect(sent).toEqual([
      [
        removed,
        removed,
        ...input.slice(2),
      ].join('\n'),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes the whole line around a parenthesized private URL before sending a %s', async (writer) => {
    for (const destination of [
      'https://notes.localhost/reports/quarterly(final)/appendix.pdf',
      '<https://notes.localhost/reports/quarterly(final)/appendix.pdf>',
      'https://notes.localhost/reports/quarterly(a(b)c)',
      '<https://notes.localhost/reports/quarterly(final)>',
      '(https://notes.localhost/reports/quarterly(final)/appendix.pdf)',
    ]) {
      const input = `Read ${destination}. Public text survives.`
      const source = writer === 'review'
        ? encodeEntities(input)
        : input
      const sent: string[] = []
      await publicBody({
        details,
        report: () => {},
      }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, source).send(async (body) => {
        sent.push(body)
      })
      expect(sent).toEqual([removed])
    }
  })

  it.each(['', ' (public context)'])('keeps the lines after an unclosed private link%s', async (suffix) => {
    const input = `[notes](https://notes.localhost/reports/quarterly(final)/appendix.pdf\nPublic text${suffix}.\n\n\`\`\`\n- [ ] Add this draft to the GitHub release`
    const sent: string[] = []
    await publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'release comment' }, input).send(async (body) => {
      sent.push(body)
    })
    expect(sent).toEqual([
      input.replace('[notes](https://notes.localhost/reports/quarterly(final)/appendix.pdf', removed),
    ])
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes the whole line before sending a %s', async (writer) => {
    const input = 'Read [notes](https://fixture-user:fixture-password@notes.localhost/docs/acquisition(final)/internal.pdf). See `~/notes/acquisition(final)[internal].pdf`.'
    const sent: string[] = []
    await publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
      ? encodeEntities(input)
      : input)
      .send(async (body) => {
        sent.push(body)
      })

    expect(sent).toEqual([removed])
  })

  it('records no Incident for a write GitHub rejects', async () => {
    const store = journal()
    const guard = createPublicTextGuard({
      log: () => {},
      details,
      store,
      now: () => new Date('2026-11-22T06:05:00.000Z'),
    })

    await expect(publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'review comment' }, 'See ~/notes/a.md.')
      .send(() => Promise.reject(new Error('Validation Failed')))).rejects.toThrow('Validation Failed')
    expect(store.listIncidents()).toEqual([])
  })

  it('removes every spelling of a checkout root before GitHub receives a comment, and records an Incident', async () => {
    const store = journal()
    const sent: string[] = []
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: {
            createComment: async (input: { body: string }) => {
              sent.push(input.body)
              return {
                data: { id: 7 },
              }
            },
          },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        log: () => {},
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
      }),
      tokens: {
        getToken: async () => ok({ token: 'fixture-token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })
    const paths = [
      ...['pkg', 'sites'].flatMap(root => ['/home/harlan', '~', '$HOME'].map(home => `${home}/${root}/example-worktree`)),
      '~/.codex/private-session.json',
      '$HOME/.codex/private-session.json',
    ]

    expect(await publisher.createComment({
      repository: repositoryMapping({ github: 'harlan-zw/harlan-agent-kit' }),
      issueNumber: 271,
      body: [...paths, '/home/harlan/.config'].join('\n'),
    })).toEqual(ok({ id: 7 }))

    expect(sent).toEqual([
      [
        ...paths.map(() => removed),
        '/home/harlan/.config',
      ].join('\n'),
    ])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({
        scope: { _tag: 'Repository', repository: 'harlan-zw/harlan-agent-kit' },
        kind: 'private_detail',
        recovery: { _tag: 'ActionRequired' },
        message: expect.stringContaining('harlan-zw/harlan-agent-kit#271'),
      }),
    ])
  })
})

const reviewHead = '1031dc93dddca88266cb32a085c7b90dcd58ec23'

describe('ported from the Service Repair 0b4efc07', () => {
  it.each([
    'Read https://fixture-user:fixture\'password@notes.localhost/report.md first.',
    '\'https://fixture-user:fixture\'password@notes.localhost\'',
    'https://fixture-user:fixture(password)@notes.localhost/report.md',
    'https://fixture-user:fixture;password@notes.localhost/report.md',
    'Read [notes]( https://notes.localhost/docs/report(final)/draft.pdf) first.',
    'Read [notes](\thttps://notes.localhost/docs/report(final)/draft.pdf) first.',
  ])('removes the whole line around unusual URL syntax: %s', (input) => {
    expect(redactPrivateDetails(input, details).text).toBe(removed)
    expect(redactPrivateDetails(encodeEntities(input), details).text).toBe(removed)
  })
})

describe('review findings on #754, fourth round', () => {
  it.each([
    'Open **https://harlan-github-agent.localhost** now.',
    'Open **https://harlan-github-agent.localhost/tasks/1** now.',
    'Open __https://notes.localhost__ now.',
    'Open ``~/notes/a`b(1).md`` now.',
  ])('removes a line with emphasis or a double-backtick span: %s', (line) => {
    expect(redactPrivateDetails(line, details).text).toBe(removed)
  })

  it('removes the destination line of a Markdown link that breaks after its parenthesis', () => {
    const redacted = redactPrivateDetails('Read [x](\nhttps://notes.localhost/docs/a(b)c.md) now.', details)

    expect(redacted.text).toBe(`Read [x](\n${removed}`)
    expectNoFragment(redacted.text)
  })

  it('protects a dedicated top-level worker home, and never a system directory', () => {
    const topLevel = privateDetailsFor({
      home: '/home/harlan',
      storagePath: ':memory:',
      checkoutRoots: [],
      workerHomes: ['/worker-data', '/home', '/tmp'],
      serviceOrigins: [],
    })

    expect(redactPrivateDetails('Cache at /worker-data/cache.', topLevel).text).toBe(removed)
    expect(redactPrivateDetails('Files in /home/other and /tmp/x stay.', topLevel).text).toBe('Files in /home/other and /tmp/x stay.')
  })
})

describe('ported from the Service Repair 73c25d86', () => {
  it.each(['**', '__', '*', '_'])('removes a private host-only URL inside %s emphasis', (delimiter) => {
    const input = `${delimiter}https://hogwild.tail1234.ts.net${delimiter}`
    expect(redactPrivateDetails(input, details).text).toBe(removed)
    expect(redactPrivateDetails(encodeEntities(input), details).text).toBe(removed)
  })

  it.each(['\n', '\r\n'])('removes the destination line of a Markdown link split by %j', (newline) => {
    const input = `Read [evidence](${newline}https://hogwild.tail1234.ts.net/docs/report(final)/private.pdf${newline}) first.`
    const expected = `Read [evidence](${newline}${removed}${newline}) first.`
    expect(redactPrivateDetails(input, details).text).toBe(expected)
    expect(redactPrivateDetails(encodeEntities(input), details).text).toBe(`${encodeEntities('Read [evidence](')}${newline}${removed}${newline}) first.`)
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('keeps protected details after a Journal restart for %s', async (writer) => {
    const directory = mkdtempSync(join(tmpdir(), 'private-details-'))
    const path = join(directory, 'journal.sqlite')
    const first = openJournalStore(path)
    createPublicTextGuard({
      log: () => {},
      details,
      store: first,
      now: () => new Date(),
    })
    first.close()
    const second = openJournalStore(path)
    try {
      const guard = createPublicTextGuard({
        log: () => {},
        details: {
          paths: [],
          hosts: ['other.example'],
        },
        store: second,
        now: () => new Date(),
      })
      const sent: string[] = []
      await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer }, 'https://hogwild.tail1234.ts.net/evidence\n~/notes/private.pdf').send(async (body) => {
        sent.push(body)
      })
      expect(sent).toEqual([`${removed}\n${removed}`])
    }
    finally {
      second.close()
      rmSync(directory, { recursive: true })
    }
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes emphasized and multiline destinations at the %s boundary', async (writer) => {
    const input = '**https://hogwild.tail1234.ts.net** Read [evidence](\nhttps://hogwild.tail1234.ts.net/docs/report(final)/private.pdf\n).'
    const sent: string[] = []
    await publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
      ? encodeEntities(input)
      : input).send(async (body) => {
      sent.push(body)
    })
    expect(sent).toEqual([`${removed}\n${removed}\n).`])
  })
})

describe('spellings GitHub renders, review findings on #754, final round', () => {
  it.each([
    ['emphasis inside a path', 'Open ~/**notes**/fixture.md now.'],
    ['underscore emphasis around a path', 'Open __~/notes/fixture.md__ now.'],
    ['a bold path', 'Open **~/notes/fixture.md** now.'],
    ['strikethrough around a path', 'Open ~~~/notes/fixture.md~~ now.'],
    ['an inline tag inside a path', 'Open ~/<b>notes</b>/fixture.md now.'],
    ['backticks inside a path', 'Open ~/`notes`/fixture.md now.'],
    ['an entity-encoded host in a link destination', 'Read [notes](https://notes&#46;localhost/report.md) now.'],
    ['a named entity in a host', 'Read https://notes&period;localhost/report.md now.'],
    ['a hex entity in a path', 'Open &#x7E;/notes/fixture.md now.'],
    ['a named entity slash in a path', 'Open &sol;home&sol;agent&sol;cache now.'],
    ['a percent-encoded path', 'Open %7E/notes/fixture.md now.'],
    ['a percent-encoded slash in a path', 'Open %2Fhome%2Fagent%2Fcache now.'],
    ['a percent-encoded host', 'Read https://notes%2Elocalhost/report.md now.'],
    ['a zero-width character inside a host', 'Read https://notes\u200B.localhost/report.md now.'],
    ['an encoded zero-width character inside a host', 'Read https://notes&#8203;.localhost/report.md now.'],
    ['a backslash escape inside a path', 'Open \\~/notes\\/fixture.md now.'],
    // The braced variable is the spelling under test, not a template.
    // eslint-disable-next-line no-template-curly-in-string
    ['a braced home variable', 'Open ${HOME}/scratch/run.log now.'],
    ['a tilde with the user name', 'Open ~harlan/scratch/run.log now.'],
    ['an upper-case host', 'Read https://NOTES.LOCALHOST/report.md now.'],
  ])('removes the line for %s', (_name, line) => {
    const redacted = redactPrivateDetails(line, details)

    expect(redacted.text).toBe(removed)
    expect(redacted.hits).not.toHaveLength(0)
  })

  it.each([
    'Set the key in /home/harlan/.config/opencode/opencode.json.',
    'The sibling /home/agent_x/cache stays.',
    'Paths like /home/harlan/scratchpad stay.',
    'The host notes.localhost.example.com stays.',
    'Encode 100% of the input with &amp; escapes.',
  ])('keeps a public line after normalising it: %s', (line) => {
    expect(redactPrivateDetails(line, details)).toEqual({ text: line, hits: [] })
  })

  it('keeps line numbers when an entity decodes to a line break', () => {
    expect(redactPrivateDetails('First &#10; line\nOpen ~/notes/a.md\nLast line', details).text)
      .toBe(`First &#10; line\n${removed}\nLast line`)
  })

  it('keeps the accepted write when the Incident cannot be recorded', async () => {
    const logged: string[] = []
    const guard = createPublicTextGuard({
      details,
      store: {
        recordIncident: () => { throw new Error('database is locked') },
        retainPrivateDetails: value => value,
      },
      now: () => new Date('2026-11-22T06:05:00.000Z'),
      log: message => logged.push(message),
    })

    expect(await publicBody(guard, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'comment' }, 'See ~/notes/a.md.').send(async () => 'written')).toBe('written')
    expect(logged).toEqual([
      expect.stringContaining('database is locked'),
    ])
  })

  it('names the issue number GitHub returns, and removes a private title', async () => {
    const store = journal()
    const created: Array<{ title: string, body: string }> = []
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: {
            create: async (input: { title: string, body: string }) => {
              created.push(input)
              return {
                data: { number: 812, html_url: 'https://github.com/harlan-zw/example/issues/812' },
              }
            },
          },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
        log: () => {},
      }),
      tokens: {
        getToken: async () => ok({ token: 'token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })

    expect(await publisher.createIssue({
      repository: repositoryMapping(),
      title: 'Fix the cache in ~/pkg/example/src',
      body: 'The cache in ~/pkg/example/src leaks.',
    })).toEqual(ok({ number: 812, url: 'https://github.com/harlan-zw/example/issues/812' }))
    expect(created).toEqual([
      expect.objectContaining({ title: removed, body: removed }),
    ])
    expect(store.listIncidents().map(incident => incident.message)).toEqual([
      expect.stringContaining('harlan-zw/example#812'),
    ])
  })
})

describe('rendered views stay aligned and complete', () => {
  it('keeps every view aligned with the source when a tag spans two lines', () => {
    expect(redactPrivateDetails('if a <b\n> quoted\nOpen ~/**notes**/a.md', details).text).toBe(`if a <b\n> quoted\n${removed}`)
  })

  it.each(['__/srv/agent_home/cache__', '_/srv/agent_home_', '/srv/**agent_home**/cache'])('removes a root that holds a formatting character: %s', (line) => {
    const withUnderscore = privateDetailsFor({
      home: '/home/harlan',
      storagePath: ':memory:',
      checkoutRoots: [],
      workerHomes: ['/srv/agent_home'],
      serviceOrigins: [],
    })

    expect(redactPrivateDetails(line, withUnderscore).text).toBe(removed)
  })

  it.each([
    ['an entity-shaped suffix that never decodes', 'Open ~/notes&x; now.'],
    ['an isolate control inside a host', 'Read https://notes⁦.localhost now.'],
    ['a variation selector inside a path', 'Open ~/no️tes/a.md now.'],
    ['link brackets inside a path', 'Open ~/[notes](https://example.com)/a.md now.'],
    ['a tag with long attributes inside a path', `Open ~/<span title="${'x'.repeat(300)}">notes</span>/a.md now.`],
    ['a percent-encoded zero-width character in a host', 'Read https://notes%E2%80%8B.localhost now.'],
    ['a dot segment in a path', 'Open ~/./notes/a.md now.'],
    ['a doubled slash in a path', 'Open /home/harlan//pkg/example now.'],
    ['shell quoting around a home variable', 'Open "$HOME"/notes/a.md now.'],
    ['full-width letters in a host', 'Read https://ｎｏｔｅｓ.localhost now.'],
    ['an ideographic full stop in a host', 'Read https://notes。localhost now.'],
  ])('removes the line for %s', (_name, line) => {
    expect(redactPrivateDetails(line, details).text).toBe(removed)
  })

  it('removes the line for an inline HTML comment inside a path, and keeps the comment as a marker', () => {
    expect(redactPrivateDetails('Open ~/no<!-- -->tes/a.md now.', details).text).toBe(`${removed} <!-- -->`)
  })
})

describe('review findings on #754, follow-ups', () => {
  const withheld = '_This text was withheld: it named a private path or host across lines._'

  it.each([
    ['a quoted path', '> Open /home/har\n> lan/pkg/example now.'],
    ['a listed path', '- Open /home/har\n  lan/pkg/example now.'],
    ['a quoted URL', '> Read https://notes.\n> localhost/acquisition.pdf now.'],
  ])('withholds a body whose private detail splits across the lines of %s', (_name, text) => {
    for (const input of [text, `<!-- harlan-agent-kit:pr-triage -->\n${text}`]) {
      const redacted = redactPrivateDetails(input, details)

      expect(redacted.text).toBe(input.startsWith('<!--')
        ? `<!-- harlan-agent-kit:pr-triage -->\n${withheld}`
        : withheld)
      expect(redacted.hits).not.toHaveLength(0)
    }
  })

  it.each([
    ['a blockquote', '> See <a href="https://notes.\n> localhost/acquisition.pdf">docs</a>.'],
    ['a nested blockquote', '> > See <a href="https://notes.\n> > localhost/acquisition.pdf">docs</a>.'],
    ['a list item', '- See <a href="https://notes.\n  localhost/acquisition.pdf">docs</a>.'],
    ['a numbered list item', '1. See <img src="https://notes.\n   localhost/acquisition.png">'],
    ['a tag with a line per attribute', '<a\nhref="https://notes.\nlocalhost/acquisition.pdf">docs</a>'],
  ])('removes every line of an HTML link whose private host splits across the lines of %s', (_name, text) => {
    const structure = /^[ \t]*(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/
    const redacted = redactPrivateDetails(text, details)

    expect(redacted.text).toBe(text.split('\n').map(line => `${structure.exec(line)?.[0] ?? ''}${removed}`).join('\n'))
    expect(redacted.hits).toContainEqual({ _tag: 'Link', entry: 'notes.localhost' })
  })

  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes quoted split HTML hosts at the %s boundary, from the Service Repair 45bd9228', async (writer) => {
    for (const input of [
      '> <a href="https://hogwild.tail1234.\n> ts.net/acquisition.pdf">evidence</a>',
      '<a\nhref="https://notes.\nlocalhost/acquisition.pdf">docs</a>',
      '<img\nsrc="https://harlan-github-agent.\nlocalhost/acquisition.png">',
    ]) {
      const reports: PrivateDetailLeak[] = []
      const sent = await publicBody({
        details,
        report: hit => reports.push(hit),
      }, { repository: 'harlan-zw/example', itemNumber: 24, writer }, writer === 'review'
        ? encodeEntities(input)
        : input).send(async body => body)
      const prefix = writer !== 'review' && input.startsWith('>')
        ? '> '
        : ''
      expect(sent).toBe(input.split('\n').map(() => `${prefix}${removed}`).join('\n'))
      expect(reports).toEqual([
        expect.objectContaining({
          hits: expect.arrayContaining([
            expect.objectContaining({ _tag: 'Link' }),
          ]),
        }),
      ])
    }
  })
  const control = `  - [ ] Ask an agent to verify and fix this finding <!-- logged-finding: ${'f'.repeat(64)} -->`

  it.each([
    ['with marker lines', `<!-- harlan-agent-kit:candidate ${'a'.repeat(64)} -->\nOpen /home/har\nlan/pkg/example now.`, `<!-- harlan-agent-kit:candidate ${'a'.repeat(64)} -->\n${withheld}`],
    ['without marker lines', 'Open /home/har\nlan/pkg/example now.', withheld],
  ])('keeps an issue title when its body is withheld %s', async (_name, body, expected) => {
    const store = journal()
    const written: Array<{ title: string, body: string }> = []
    const write = async (input: { title: string, body: string }) => {
      written.push({ title: input.title, body: input.body })
      return {
        data: { number: 812, html_url: 'https://github.com/harlan-zw/example/issues/812' },
      }
    }
    const publisher = createGitHubIssuePublisher({
      createClient: () => ({
        rest: {
          issues: { create: write, update: write },
        },
      }) as unknown as Octokit,
      publicText: createPublicTextGuard({
        details,
        store,
        now: () => new Date('2026-11-22T06:05:00.000Z'),
        log: () => {},
      }),
      tokens: {
        getToken: async () => ok({ token: 'token', expiresAt: '2099-01-01T00:00:00.000Z' }),
        invalidate: () => undefined,
      },
    })

    expect(await publisher.createIssue({
      repository: repositoryMapping(),
      title: 'Fix the docs link',
      body,
    })).toEqual(ok({ number: 812, url: 'https://github.com/harlan-zw/example/issues/812' }))
    expect(await publisher.updateIssue({
      repository: repositoryMapping(),
      issueNumber: 812,
      title: 'Fix the docs link',
      body,
    })).toEqual(ok(undefined))
    expect(written).toEqual([
      { title: 'Fix the docs link', body: expected },
      { title: 'Fix the docs link', body: expected },
    ])
    expect(store.listIncidents()).toEqual([
      expect.objectContaining({
        kind: 'private_detail',
        message: expect.stringContaining('harlan-zw/example#812'),
      }),
    ])
  })

  it.each([
    ['a tab', 'notes.\tlocalhost'],
    ['a carriage return', 'notes.\rlocalhost'],
    ['an encoded tab', 'notes.&#9;localhost'],
    ['a named tab', 'notes.&Tab;localhost'],
    ['an encoded line break', 'notes.&#10;localhost'],
    ['a named line break', 'notes.&NewLine;localhost'],
  ])('removes an HTML link whose private host holds %s', (_name, host) => {
    for (const tag of [`<a href="https://${host}/acquisition.pdf">docs</a>`, `<img src='https://${host}/acquisition.pdf'>`, `<a href="ht\ttps:/\t/${host}/acquisition.pdf">docs</a>`]) {
      for (const line of [
        `Read ${tag} now.`,
        encodeEntities(`Read ${tag} now.`),
      ]) {
        const redacted = redactPrivateDetails(line, details)

        expect(redacted.text).toBe(removed)
        expect(redacted.hits).toContainEqual({ _tag: 'Link', entry: 'notes.localhost' })
      }
    }
  })

  it('keeps the release draft approval when a draft line names a private path before a comment opener', () => {
    const record = {
      repository: 'harlan-zw/example',
      pullRequestNumber: 24,
      commentId: 99,
      body: '',
      plan: {
        _tag: 'Available',
        bump: 'patch',
        version: '1.0.1',
        previousVersion: '1.0.0',
        previousTag: 'v1.0.0',
        packageName: 'example',
        headSha: reviewHead,
        sourceSha: reviewHead,
        mergeSha: reviewHead,
      },
      state: { _tag: 'Completed', url: 'https://github.com/harlan-zw/example/releases/tag/v1.0.1' },
      policy: '',
    } as unknown as PackageReleaseRecord
    const body = packageReleaseStatus(record, {
      state: { _tag: 'Drafted', text: 'Fixed the cache.\nSee ~/scratch/plan.md <!-- todo\nThanks to every contributor.' },
    } as ReleaseNote)
    const redacted = redactPrivateDetails(body, details)
    const ticked = redacted.text.replace(/^- \[ \] Add this draft/m, '- [x] Add this draft')

    expect(redacted.text).toBe(body.replace('> See ~/scratch/plan.md &lt;!-- todo', `> ${removed}`))
    expect(releaseNoteApproval('issue_comment', {
      action: 'edited',
      repository: { full_name: 'harlan-zw/example' },
      issue: { number: 24, pull_request: {} },
      sender: { login: 'harlan-zw' },
      comment: {
        id: 99,
        user: { login: 'harlan-github-agent[bot]' },
        body: ticked,
      },
      changes: {
        body: { from: redacted.text },
      },
    })).not.toBeNull()
  })

  it.each([
    ['a code span', 'See ~/notes/a.md and `<!--` here.', removed],
    ['a fenced block', '```html\nSee ~/notes/a.md <!-- here.\n```', `\`\`\`html\n${removed}\n\`\`\``],
    ['an encoded opener', 'See ~/notes/a.md &lt;!-- here.', removed],
    ['a comment that never closes', 'See ~/notes/a.md <!-- here.', removed],
  ])('removes only the private line when a comment opener sits in %s', (_name, first, expected) => {
    for (const later of ['Public line.', `- Follow-up\n${control}`, '\nA later paragraph. <!-- marker -->']) {
      expect(redactPrivateDetails(`${first}\n${later}`, details).text).toBe(`${expected}\n${later}`)
    }
  })

  it.each([
    ['a code span', '`/home/har<span title="&quot; > x"></span>lan/notes/a.pdf`', removed],
    ['a fenced block', '```\n/home/har<span title="&quot; > x"></span>lan/notes/a.pdf\n```', `\`\`\`\n${removed}\n\`\`\``],
    ['a code span with a comment', '`/home/har<!-- x -->lan/notes/a.pdf`', `${removed} <!-- x -->`],
  ])('removes a path that markup on one line splits inside %s', (_name, text, expected) => {
    expect(redactPrivateDetails(text, details).text).toBe(expected)
  })
})

describe('review findings on #759', () => {
  it.each<PublicTextWriter>([
    'automated review',
    'automated triage',
    'review comment',
    'review',
    'comment',
    'issue',
    'pull request description',
    'release comment',
    'GitHub release',
  ])('removes a private multiline href inside raw HTML before sending a %s', async (writer) => {
    for (const opening of [
      '<div>',
      '<custom>',
      '<pre>\n',
      '<div>\n>\n```html',
    ]) {
      const source = `${opening}\nPublic prose.\nSee <a href="https://notes.localhost/\n> acquisition.pdf">docs</a>.\n</div>`
      const input = writer === 'review'
        ? encodeEntities(source)
        : source
      const guard = {
        details,
        report: () => {},
      }
      const target = { repository: 'harlan-zw/example', itemNumber: 24, writer }
      const sent = await publicBody(guard, target, input).send(async body => body)
      const fields = await publicFields(guard, target, { title: 'Public title', body: input }).send(async fields => fields)

      expectNoFragment(sent)
      expect(sent).toContain(removed)
      expect(fields).toEqual({ title: 'Public title', body: sent })
    }
  })

  it.each([false, true])('removes filenames exposed by newly redacted fence openers with kept removals: %s', async (keep) => {
    const source = 'Old private line.\n\n```html ~/notes\nSee <a href="https://notes.localhost/\nacquisition.pdf">docs</a>.\n```'
    const published = source.replace('Old private line.', removed)
    const outgoing = publicBody({
      details,
      report: () => {},
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'review comment' }, source, keep
      ? removalsByPosition(published)
      : undefined)
    const sent = await outgoing.send(async body => body)

    expectNoFragment(sent)
    expect(sent).toBe(`${keep ? removed : 'Old private line.'}\n\n${removed}\n${removed}\n${removed}\n\`\`\``)
  })

  it.each([
    ['an ordered item that does not start at one', '2. acquisition.pdf">docs</a>.', `2. ${removed}`],
    ['an ordered item with a parenthesis', '3) acquisition.pdf">docs</a>.', `3) ${removed}`],
    ['an empty bullet item', '*\nacquisition.pdf">docs</a>.', `${removed}\n${removed}`],
    ['a quote marker after four spaces', '    > acquisition.pdf">docs</a>.', `    > ${removed}`],
    ['a heading marker after four spaces', '    # acquisition.pdf">docs</a>.', `    ${removed}`],
  ])('removes a private destination that continues on %s', (_name, continuation, expected) => {
    const redacted = redactPrivateDetails(`See <a href="https://notes.localhost/\n${continuation}`, details)

    expect(redacted.text).toBe(`${removed}\n${expected}`)
    expectNoFragment(redacted.text)
  })

  it.each([
    ['a blockquote', '> acquisition.pdf">docs</a>. `'],
    ['a nested blockquote', '> > acquisition.pdf">docs</a>. `'],
  ])('removes a private destination when a code span would have to cross into %s', (_name, continuation) => {
    const quote = continuation.startsWith('> >')
      ? '> > '
      : '> '
    const redacted = redactPrivateDetails(`Run \`x\n${quote}See <a href="https://notes.localhost/\n${continuation}`, details)

    expect(redacted.text).toBe(`Run \`x\n${quote}${removed}\n${quote}${removed}`)
    expectNoFragment(redacted.text)
  })

  it.each([
    ['a comment', 'See ~/notes/a.md <!--  literal\n>   marker  -->'],
    ['a tag', 'See ~/notes/a.md <span title="  literal\n>   marker  ">'],
    ['a comment and a nested quote', '> See ~/notes/a.md <!--  literal\n> >   marker  -->'],
  ])('keeps a public blockquote line when %s would have to cross into it', (_name, text) => {
    const [, quoted] = text.split('\n')
    const structure = text.startsWith('>')
      ? '> '
      : ''

    expect(redactPrivateDetails(text, details).text).toBe(`${structure}${removed}\n${quoted}`)
  })

  it.each([
    ['a quote inside a list item that starts four spaces in', '- a\n    > x <a href="https://notes.\n  > localhost/acquisition.pdf">y</a>', `- a\n    > ${removed}\n  > ${removed}`],
    ['an HTML block before a quote marker', '<details>\nSee <a href="https://notes.localhost/\n> acquisition.pdf">docs</a>.\n</details>', `<details>\n${removed}\n> ${removed}\n</details>`],
    ['an HTML block holding a heading marker', '<div>\n# Title <a href="https://notes.localhost/\nacquisition.pdf">docs</a>\n</div>', `<div>\n${removed}\n${removed}\n</div>`],
    ['an HTML block holding a list marker', '<div>\nSee <a href="https://notes.localhost/\n- acquisition.pdf">docs</a>\n</div>', `<div>\n${removed}\n- ${removed}\n</div>`],
  ])('removes every line of a private tag that continues through %s', (_name, text, expected) => {
    const redacted = redactPrivateDetails(text, details)

    expect(redacted.text).toBe(expected)
    expectNoFragment(redacted.text)
  })

  it.each(['<br>', '<span class="x">', '</kbd>'])('removes a private tag after a fence that a lone %s inside a paragraph cannot hide', (tag) => {
    const fence = '\`\`\`\ncode\n\nmore code\n\`\`\`'
    const redacted = redactPrivateDetails(`Some prose\n${tag}\n${fence}\nSee <a href="https://notes.localhost/\nacquisition.pdf">docs</a>.`, details)

    expect(redacted.text).toBe(`Some prose\n${tag}\n${fence}\n${removed}\n${removed}`)
    expectNoFragment(redacted.text)
  })

  it('removes a private tag after a fence that a lone tag on a lazy quote line cannot hide', () => {
    const fence = '\`\`\`\ncode\n\nmore code\n\`\`\`'
    const redacted = redactPrivateDetails(`> Some prose\n<br>\n${fence}\nSee <a href="https://notes.localhost/\nacquisition.pdf">docs</a>.`, details)

    expect(redacted.text).toBe(`> Some prose\n<br>\n${fence}\n${removed}\n${removed}`)
    expectNoFragment(redacted.text)
  })

  it.each([
    ['a setext heading', 'Title\n==='],
    ['indented code', '    indented code'],
  ])('removes a private tag inside the raw HTML block a lone tag opens after %s', (_name, before) => {
    const redacted = redactPrivateDetails(`${before}\n<span>\nSee <a href="https://notes.localhost/\n> acquisition.pdf">docs</a>.`, details)

    expect(redacted.text).toBe(`${before}\n<span>\n${removed}\n> ${removed}`)
    expectNoFragment(redacted.text)
  })

  it('keeps the removals a carried fence removal exposes in a finding comment edit', async () => {
    const header = '<!-- harlan-agent-kit:pr-triage -->\n**Minor (40/100): The cache leaks**\n'
    const published = `${header}\n${removed}\nProof line two.`
    const source = `${header}\n\`\`\`html\n<a href="https://notes.localhost/\nacquisition.pdf">docs</a>\n\`\`\``
    const reports: PrivateDetailLeak[] = []

    const outgoing = publicBody({
      details,
      report: leak => reports.push(leak),
    }, { repository: 'harlan-zw/example', itemNumber: 24, writer: 'review comment' }, source, removalsByPosition(published))

    const sent = await outgoing.send(async body => body)

    expect(sent).toBe(`${header}\n${removed}\n${removed}\n${removed}\n\`\`\``)
    expectNoFragment(sent)
    expect(reports).toEqual([
      expect.objectContaining({
        itemNumber: 24,
        hits: [
          { _tag: 'Link', entry: 'notes.localhost' },
        ],
      }),
    ])
  })

  it.each([
    ['bullet items', '- Read the notes.\n- localhost is a loopback name.'],
    ['numbered items', '1. Read the notes.\n2. localhost is a loopback name.'],
    ['quoted bullet items', '> - Read the notes.\n> - localhost is a loopback name.'],
    ['a heading', 'Read the notes.\n# localhost is a loopback name.'],
    ['nested quote lines', '> Read the notes.\n> > localhost is a loopback name.'],
  ])('keeps a body whose %s only touch at a public boundary', (_name, text) => {
    expect(redactPrivateDetails(text, details)).toEqual({ text, hits: [] })
  })
})

/** The fastest of five runs, in milliseconds, so one slow run on a busy runner cannot decide. */
function fastest(...runs: Array<() => void>): number[] {
  const best = runs.map(() => Number.POSITIVE_INFINITY)
  // CPU time leaves out the time that other processes take on a busy runner.
  // It counts every thread of this process. The forks pool keeps other test files in other processes.
  // The runs alternate, so any slowdown that remains reaches each run alike.
  for (let attempt = 0; attempt < 5; attempt++) {
    runs.forEach((run, index) => {
      const started = process.cpuUsage()
      run()
      const spent = process.cpuUsage(started)
      best[index] = Math.min(best[index]!, (spent.user + spent.system) / 1_000)
    })
  }
  return best
}

/**
 * Asserts that redaction scales linearly, whatever the runner's speed or load.
 *
 * One side redacts the small input 4 times. The other side redacts the large input once.
 * Both sides do the same work when the cost is linear, so their times match.
 * A quadratic cost makes the large side about 4 times slower, so a ratio below 2 separates them.
 * The absolute ceiling is only a hang guard.
 */
function expectLinear(build: (size: number) => string): void {
  const small = build(16_384)
  const large = build(65_536)
  const [smallTime, largeTime] = fastest(() => {
    for (let copy = 0; copy < 4; copy++)
      redactPrivateDetails(small, details)
  }, () => redactPrivateDetails(large, details))
  expect(largeTime).toBeLessThan(2_000)
  expect(largeTime! / smallTime!).toBeLessThan(2)
}

describe('redaction time', () => {
  it.each([
    '[',
    '](',
    '<https://',
    '`',
    '"',
    'a.',
    '![x](',
    '[a',
    '&#96;',
    '//',
    '~/notes/a ',
    '\n',
    'a\n',
    '~/notes/a\n',
    '](https://notes.localhost/a',
    '[x](https://notes.localhost/a)',
    '](https://notes.localhost/a)\n',
    '> - 1. ',
    '>\n',
    '> > a\n',
    '`` ```\n`',
    '> ```\n',
    '```\n<!--\n',
    '`<!--` ',
    '<b title="\n- ',
    '\t',
    '&#9;',
  ])('scales linearly on repeated %j', (unit) => {
    expectLinear(size => unit.repeat(Math.ceil(size / unit.length)).slice(0, size))
  })

  it.each([
    '<!--',
    '&#8203;',
    '%2F',
    '\\~',
    '&sol;',
    '<b ',
    '[[',
    '((',
    '%E2%80%8B',
    '<!-- ',
    '<!--\n- ',
    '`<!--',
    '`\n',
    '> <a href="https://notes.\n',
    '<a href="https://notes.\tlocalhost/',
  ])('scales linearly on a private line followed by repeated %j', (unit) => {
    expectLinear(size => `~/notes/a ${unit.repeat(Math.ceil(size / unit.length))}`.slice(0, size))
  })
})

describe('outbound GitHub Markdown neutralization', () => {
  it.each([
    ['cc @octocat', 'cc @\u200Boctocat'],
    ['cc @harlan-zw and (@alice, @bob-2)', 'cc @\u200Bharlan-zw and (@\u200Balice, @\u200Bbob-2)'],
    ['cc @oxc-project/core and @org/team', 'cc @\u200Boxc-project/core and @\u200Borg/team'],
    ['**@octocat** and _@alice_', '**@\u200Boctocat** and _@\u200Balice_'],
    ['@@octocat', '@@\u200Boctocat'],
    ['@octocat/', '@\u200Boctocat/'],
  ])('defuses unintended @mentions and team mentions in prose: %s', (input, expected) => {
    expect(neutralizeGitHubMarkdown(input, { mode: 'comment' })).toBe(expected)
    expect(neutralizeGitHubMarkdown(input, { mode: 'pr-body' })).toBe(expected)
  })

  it.each([
    'Contact user@domain.com or first.last+tag@sub.example.co.uk.',
    'Install `@scope/pkg` and `@nuxt/ui@4.0.0` and `@oxc-project/types`.',
    'See https://example.com/@octocat and https://npmjs.com/package/@nuxt/ui.',
    'Mail mailto:user@domain.com for details.',
    'Read [profile](https://example.com/@octocat) and <https://example.com/@alice>.',
    'Release nuxt-seo@6.1.0 is ready.',
  ])('preserves emails, scoped packages in code/URLs, and URLs: %s', (input) => {
    expect(neutralizeGitHubMarkdown(input, { mode: 'comment' })).toBe(input)
    expect(neutralizeGitHubMarkdown(input, { mode: 'pr-body' })).toBe(input)
  })

  it('preserves scoped npm packages in prose only for trusted package scopes', () => {
    expect(neutralizeGitHubMarkdown('Install @scope/pkg and @nuxt/ui@4.0.0, not @org/team.', {
      mode: 'comment',
      allowedPackageScopes: ['@scope', 'nuxt'],
    })).toBe('Install @scope/pkg and @nuxt/ui@4.0.0, not @\u200Borg/team.')
  })

  it('defuses mentions right after a link or autolink ends', () => {
    expect(neutralizeGitHubMarkdown('[link](https://example.com/a)@octocat', { mode: 'comment' }))
      .toBe('[link](https://example.com/a)@\u200Boctocat')
    expect(neutralizeGitHubMarkdown('<https://example.com/a>@octocat', { mode: 'comment' }))
      .toBe('<https://example.com/a>@\u200Boctocat')
  })

  it('preserves explicitly allowed handles without allowing prefix matches', () => {
    expect(neutralizeGitHubMarkdown('cc @harlan-zw, @Harlan-ZW, @harlan-zw-bot, and @octocat', {
      mode: 'comment',
      allowedMentions: ['harlan-zw'],
    })).toBe('cc @harlan-zw, @Harlan-ZW, @\u200Bharlan-zw-bot, and @\u200Boctocat')
    expect(neutralizeGitHubMarkdown('cc @pulld and @octocat', {
      mode: 'comment',
      allowedMentions: ['@pulld'],
    })).toBe('cc @pulld and @\u200Boctocat')
  })

  it('preserves @mentions and closing keywords inside code spans and fenced code blocks in comments', () => {
    const comment = [
      'Run `@harlan-agent rerun` or `@octocat` and `Fixes #43`.',
      '',
      '```ts',
      '/** @param x */',
      '// Fixes #43',
      '// Closes owner/repo#43',
      'Promise.resolve()',
      '```',
      '',
      'Outside code: @octocat and Fixes #43.',
    ].join('\n')

    expect(neutralizeGitHubMarkdown(comment, { mode: 'comment' })).toBe([
      'Run `@harlan-agent rerun` or `@octocat` and `Fixes #43`.',
      '',
      '```ts',
      '/** @param x */',
      '// Fixes #43',
      '// Closes owner/repo#43',
      'Promise.resolve()',
      '```',
      '',
      'Outside code: @\u200Boctocat and F\u200Bixes #43.',
    ].join('\n'))
  })

  it('defuses closing keywords inside fenced code blocks and inline code in PR descriptions', () => {
    const body = [
      'Example `Fixes #43` in inline code.',
      '',
      '```md',
      'Fixes #43',
      'Closes owner/repo#43',
      '\uFB01xes #43',
      'Resolves https://github.com/harlan-zw/harlan-agent-kit/issues/43',
      '```',
    ].join('\n')

    const out = neutralizeGitHubMarkdown(body, { mode: 'pr-body' })
    expect(out).toBe([
      'Example `F\u200Bixes #43` in inline code.',
      '',
      '```md',
      'F\u200Bixes #43',
      'C\u200Bloses owner/repo#43',
      '\uFB01\u200Bxes #43',
      'R\u200Besolves https://github.com/harlan-zw/harlan-agent-kit/issues/43',
      '```',
    ].join('\n'))
    expect(out.replaceAll('\u200B', '')).toBe(body)
  })

  it.each([
    'Close #43',
    'Closes #43',
    'Closed #43',
    'Fix #43',
    'Fixes #43',
    'Fixed #43',
    'Fixes: #43',
    'Resolve #43',
    'Resolves #43',
    'Resolved #43',
    '\uFB01x #43',
    '\uFB01xes #43',
    '\uFB01xed #43',
    'Closes owner/repo#43',
    'RESOLVES harlan-zw/harlan-agent-kit#43',
    'Fixes GH-43',
    'Resolves https://github.com/harlan-zw/harlan-agent-kit/issues/43',
    'Fixes <https://github.com/harlan-zw/harlan-agent-kit/issues/43>',
    'Fixes www.github.com/harlan-zw/harlan-agent-kit/issues/43',
    'Fixes [#43](https://github.com/harlan-zw/harlan-agent-kit/issues/43)',
    '**Fixes** #43',
    '__Fixes__ #43',
    'Fixes \\#43',
    'Fixes &num;43',
    'Fixes\n#43',
    'fix#43',
    '\u00E9fixes #43',
  ])('defuses accidental closing keyword pattern: %s', (input) => {
    const out = neutralizeGitHubMarkdown(input, { mode: 'pr-body' })
    expect(out).not.toMatch(/(?:close[sd]?|(?:fi|\uFB01)x(?:e[sd])?|resolve[sd]?)/i)
    expect(out.replaceAll('\u200B', '')).toBe(input)
  })

  it('keeps URL destinations intact while breaking a trailing issue reference', () => {
    expect(neutralizeGitHubMarkdown('https://x.com/fix #43', { mode: 'pr-body' }))
      .toBe('https://x.com/fix \u200B#43')
    expect(neutralizeGitHubMarkdown('<https://x.com/fix> #43', { mode: 'pr-body' }))
      .toBe('<https://x.com/fix> \u200B#43')
    expect(neutralizeGitHubMarkdown('https://x.com/fix\n#43', { mode: 'pr-body' }))
      .toBe('https://x.com/fix\n\u200B#43')
  })

  it.each([
    'prefix #43 and fixture #43 and enclosed #43 and resolver #43',
    'See src/fix.rs and src/fix/a.ts and ?q=fixed+x&a=resolve-z.',
    '[dir](https://github.com/o/r/tree/main/src/fix)',
    'https://github.com/o/r/pulls?state=closed&x=1',
    'https://example.com/fix#section',
    'https://example.com/fix:8080/api',
    '[x](README.md#fixes)',
    'This fixes the parser bug.',
    '- [x] 🐞 Bug fix\n- [ ] 👌 Enhancement',
    'Fixed.\n\n### Linked Issues',
  ])('leaves safe words, URLs, paths, and ordinary prose intact: %s', (input) => {
    expect(neutralizeGitHubMarkdown(input, { mode: 'pr-body' })).toBe(input)
    expect(neutralizeGitHubMarkdown(input, { mode: 'comment' })).toBe(input)
  })

  it('defuses mentions and closing keywords when fake code spans or uncertain fences appear in comments', () => {
    for (const input of [
      '\\`@octocat fixes #43`',
      '<span title="`">@octocat fixes #43`</span>',
      '| `a | @octocat fixes #43 | b` |',
      'Unterminated:\n```\n@octocat fixes #43',
      'x\n~~~\n@octocat fixes #43\n~~~',
      'x\n<pre>\n```\n</pre>\n@octocat fixes #43\n```',
      '```ts ~/notes/secret.md\n@octocat fixes #43\n```',
    ]) {
      const out = neutralizeGitHubMarkdown(input, { mode: 'comment' })
      expect(out, input).not.toMatch(/@octocat/)
      expect(out, input).not.toMatch(/\bfixes #43/)
    }

    const redacted = redactPrivateDetails(neutralizeGitHubMarkdown('```ts ~/notes/secret.md\n@octocat\n```', { mode: 'comment' }), details)
    expect(redacted.text).toBe(`${removed}\n@\u200Boctocat\n\`\`\``)
  })

  it('keeps authorized controller closing lines intact while defusing unauthorized ones', () => {
    const body = [
      '### Description',
      '',
      'Avoids panic when parsing empty input. Does not mean Fixes #99 or Closes other/repo#12 or \uFB01xes #12.',
      '',
      '```md',
      'Fixes #12',
      '```',
      '',
      '### Linked Issues',
      '',
      'Fixes #12',
      'Closes #13.',
      'Closes #123.',
    ].join('\n')

    const out = neutralizeGitHubMarkdown(body, {
      mode: 'pr-body',
      allowedClosingIssues: [12, 13],
    })

    expect(out).toBe([
      '### Description',
      '',
      'Avoids panic when parsing empty input. Does not mean F\u200Bixes #99 or C\u200Bloses other/repo#12 or \uFB01\u200Bxes #12.',
      '',
      '```md',
      'F\u200Bixes #12',
      '```',
      '',
      '### Linked Issues',
      '',
      'Fixes #12',
      'Closes #13.',
      'C\u200Bloses #123.',
    ].join('\n'))
  })

  it('defuses untrusted HTML comments while preserving allowed template comments verbatim', () => {
    const templateComment = '<!-- or "Related to #NUMBER" if not a full fix -->'
    const body = `${templateComment}\nText <!-- harlan-agent-kit:baseline-repair -->`
    expect(neutralizeGitHubMarkdown(body, {
      mode: 'pr-body',
      allowedHtmlComments: [templateComment],
    })).toBe(`${templateComment}\nText <\u200B!-- harlan-agent-kit:baseline-repair -->`)
  })

  it('preserves conventional commit headers in titles for release discovery while defusing unsafe references and mentions', () => {
    const releaseTitle = /^(?:feat|fix|perf)(?:\([^\n]*\))?:|^[a-z]+(?:\([^\n]*\))?!:/i
    for (const title of [
      'fix: keep buffered bytes',
      'fix(parser): keep buffered bytes',
      'fix(@scope/pkg): keep buffered bytes',
      'fix(a,b)!: drop legacy flag',
      'fix(github-agent): handle user@domain.com safely',
    ]) {
      expect(neutralizeGitHubTitle(title)).toBe(title)
      expect(releaseTitle.test(neutralizeGitHubTitle(title))).toBe(true)
    }

    const codeSubject = neutralizeGitHubTitle('fix(parser): `no-foo` false positive')
    expect(codeSubject).toBe('fix(parser): \u200B`no-foo` false positive')
    expect(releaseTitle.test(codeSubject)).toBe(true)

    const pathSubject = neutralizeGitHubTitle('fix(parser): src/foo.ts panics')
    expect(pathSubject).toBe('fix(parser): \u200Bsrc/foo.ts panics')
    expect(releaseTitle.test(pathSubject)).toBe(true)

    expect(neutralizeGitHubTitle('fix(parser): ping @octocat and fixes #43'))
      .toBe('fix(parser): ping @\u200Boctocat and f\u200Bixes #43')

    const refSubject = neutralizeGitHubTitle('fix: #43 crashes')
    expect(refSubject).toBe('fix: \u200B#43 crashes')
    expect(releaseTitle.test(refSubject)).toBe(true)

    const refScope = neutralizeGitHubTitle('fix(#43): crash')
    expect(refScope).toBe('fix(#\u200B43): crash')
    expect(releaseTitle.test(refScope)).toBe(true)

    const ligatureSubject = neutralizeGitHubTitle('fix: \uFB01xes #43')
    expect(ligatureSubject).toBe('fix: \u200B\uFB01\u200Bxes #43')
    expect(releaseTitle.test(ligatureSubject)).toBe(true)

    expect(neutralizeGitHubTitle('Fixes #43')).toBe('F\u200Bixes #43')
  })

  it('wraps untrusted inline code with a fence longer than any inner backtick run', () => {
    expect(inlineCode('src/store.ts', { mode: 'comment' })).toBe('`src/store.ts`')
    expect(inlineCode('a`b @octocat\n<!-- marker -->', { mode: 'comment' }))
      .toBe('``a`b @octocat <\u200B!-- marker -->``')
    expect(inlineCode('`leading`', { mode: 'comment' })).toBe('`` `leading` ``')
  })

  it('is idempotent on already neutralized text and titles', () => {
    const input = 'cc @octocat, @org/team, Fixes #43, \uFB01xes #44, https://x.com/fix #45, <!-- marker -->, user@domain.com, `@scope/pkg`'
    const once = neutralizeGitHubMarkdown(input, { mode: 'pr-body' })
    expect(neutralizeGitHubMarkdown(once, { mode: 'pr-body' })).toBe(once)

    for (const title of ['fix: #43 crashes', 'fix(#43): crash', 'fix(parser): `no-foo` false positive']) {
      const first = neutralizeGitHubTitle(title)
      expect(neutralizeGitHubTitle(first)).toBe(first)
    }
  })
})
