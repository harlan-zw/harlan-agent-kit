import { describe, expect, it } from 'vitest'
import {
  analyzePage,
  buildCrawlReport,
  classifyUrlTemplate,
  clusterSitemapUrls,
  deriveParentHubProbes,
  detectThinTemplates,
  parseRobotsTxt,
  parseSitemapXml,
  renderCrawlSummaryMarkdown,
  selectStratifiedSample,
  SITEMAP_MAX_BYTES,
  validateJsonLdBlocks,
} from './crawl-analyze.ts'

describe('parseRobotsTxt', () => {
  it('extracts sitemaps and detects wildcard Disallow: /', () => {
    const info = parseRobotsTxt(`
      # comment
      User-agent: *
      Disallow: /admin
      Disallow: /
      Sitemap: https://example.com/sitemap_index.xml
      Sitemap: https://example.com/extra.xml
    `)
    expect(info.disallowAll).toBe(true)
    expect(info.disallowedPaths).toEqual(['/admin', '/'])
    expect(info.sitemaps).toEqual([
      'https://example.com/sitemap_index.xml',
      'https://example.com/extra.xml',
    ])
  })
})

describe('parseSitemapXml', () => {
  it('parses sitemap index children', () => {
    const parsed = parseSitemapXml(`
      <sitemapindex>
        <sitemap><loc>https://example.com/s1.xml</loc></sitemap>
        <sitemap><loc><![CDATA[https://example.com/s2.xml]]></loc></sitemap>
      </sitemapindex>
    `)
    expect(parsed).toEqual({
      _tag: 'Index',
      children: ['https://example.com/s1.xml', 'https://example.com/s2.xml'],
    })
  })

  it('parses urlset entries with optional lastmod', () => {
    const parsed = parseSitemapXml(`
      <urlset>
        <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url>
        <url><loc>https://example.com/b</loc></url>
      </urlset>
    `)
    expect(parsed).toEqual({
      _tag: 'UrlSet',
      entries: [
        { loc: 'https://example.com/a?x=1&y=2', lastmod: '2026-12-01' },
        { loc: 'https://example.com/b' },
      ],
    })
  })

  it('returns Invalid for non-sitemap payloads', () => {
    expect(parseSitemapXml('<html>not a sitemap</html>')).toMatchObject({ _tag: 'Invalid' })
  })
})

describe('template clustering, sampling, and parent hub probes', () => {
  it('detects locales and groups high-cardinality numeric/slug paths', () => {
    expect(classifyUrlTemplate('/en/profiles/76561198000000001')).toEqual({
      locale: 'en',
      template: '/en/profiles/:id',
    })
    expect(classifyUrlTemplate('/servers/cs2/deathmatch-pro')).toEqual({
      locale: 'default',
      template: '/servers/cs2/:slug',
    })
  })

  it('samples across every locale and flags parent hubs missing from the sitemap', () => {
    const urls = [
      'https://example.com/servers/cs2/deathmatch',
      'https://example.com/servers/cs2/arena',
      'https://example.com/en/servers/cs2/deathmatch',
      'https://example.com/ru/servers/cs2/deathmatch',
      'https://example.com/account/settings',
    ]
    const { locales, templates } = clusterSitemapUrls(urls)
    expect(locales).toEqual(['default', 'en', 'ru'])

    const sample = selectStratifiedSample('https://example.com', templates, urls, 10)
    const sampleUrls = sample.map(s => s.url)
    expect(sampleUrls).toContain('https://example.com/')
    expect(sampleUrls).toContain('https://example.com/ru/servers/cs2/deathmatch')
    expect(sampleUrls).toContain('https://example.com/account/settings')

    const hubs = deriveParentHubProbes('https://example.com', urls)
    expect(hubs).toContain('https://example.com/servers')
    expect(hubs).toContain('https://example.com/servers/cs2')
  })
})

describe('validateJsonLdBlocks', () => {
  it('flags invalid FAQ acceptedAnswerText and duplicate @id', () => {
    const html = `
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "mainEntity": [
          { "@type": "Question", "@id": "https://example.com/#q", "name": "Q1", "acceptedAnswerText": "Wrong prop" },
          { "@type": "Question", "@id": "https://example.com/#q", "name": "Q2", "acceptedAnswer": { "@type": "Answer", "text": "Good" } }
        ]
      }
      </script>
    `
    const result = validateJsonLdBlocks(html)
    expect(result.count).toBe(1)
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('acceptedAnswerText'),
      expect.stringContaining('Duplicate JSON-LD @id'),
    ]))
  })

  it('ignores pure @id cross-references inside a JSON-LD @graph', () => {
    const html = `
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "WebSite", "@id": "https://example.com/#website", "name": "Example" },
          { "@type": "WebPage", "@id": "https://example.com/#webpage", "isPartOf": { "@id": "https://example.com/#website" } }
        ]
      }
      </script>
    `
    expect(validateJsonLdBlocks(html)).toEqual({ count: 1, issues: [] })
  })
})

describe('analyzePage and buildCrawlReport', () => {
  it('detects robots header conflict, login wall, soft 404, thin templates, and oversized sitemaps', () => {
    const sharedBody = 'Player stats kills deaths headshots rank steam profile server history season points rating leaderboard match'.repeat(2)
    const profile1 = analyzePage({
      url: 'https://example.com/profiles/1001',
      status: 200,
      headers: { 'cf-cache-status': 'DYNAMIC', 'set-cookie': 'nuxt-session=abc' },
      html: `<html lang="en"><head><title>Player 1001</title><link rel="canonical" href="https://example.com/profiles/1001"></head><body><main>${sharedBody} 1001</main></body></html>`,
      kind: 'sample',
      inSitemap: true,
      template: '/profiles/:id',
    })
    const profile2 = analyzePage({
      url: 'https://example.com/profiles/1002',
      status: 200,
      headers: {},
      html: `<html lang="en"><head><title>Player 1002</title><link rel="canonical" href="https://example.com/profiles/1002"></head><body><main>${sharedBody} 1002</main></body></html>`,
      kind: 'sample',
      inSitemap: true,
      template: '/profiles/:id',
    })
    const loginWall = analyzePage({
      url: 'https://example.com/leaderboard',
      status: 200,
      headers: { 'x-robots-tag': 'index, follow' },
      html: '<html lang="en"><head><title>undefined - Leaderboard</title></head><body><main>Please log in with Steam to view the leaderboard.</main></body></html>',
      kind: 'sample',
      inSitemap: true,
    })
    const conflict404 = analyzePage({
      url: 'https://example.com/servers',
      status: 404,
      headers: { 'x-robots-tag': 'index, follow' },
      html: '<html><head><title>Not Found</title></head><body>Not found</body></html>',
      kind: 'probe-hub',
    })
    const soft404 = analyzePage({
      url: 'https://example.com/__overserve-probe-does-not-exist-404',
      status: 200,
      headers: {},
      html: '<html lang="en"><head><title>Page not found</title></head><body><h1>404 Page Not Found</h1></body></html>',
      kind: 'probe-404',
    })
    const queryLeak = analyzePage({
      url: 'https://example.com/?utm_source=overserve_probe&overserve_probe=1',
      status: 200,
      headers: {},
      html: '<html lang="en"><head><link rel="canonical" href="https://example.com/?utm_source=overserve_probe"></head><body>Home</body></html>',
      kind: 'probe-query',
    })

    const manyProfileUrls = Array.from({ length: 600 }, (_, i) => `https://example.com/profiles/${1000 + i}`)
    const { templates } = clusterSitemapUrls(manyProfileUrls)
    const thin = detectThinTemplates([profile1, profile2], templates)
    expect(thin).toHaveLength(1)
    expect(thin[0]!.sitemapCount).toBe(600)

    const report = buildCrawlReport({
      siteUrl: 'https://example.com',
      crawledAt: '2026-12-03T00:00:00Z',
      requestsMade: 12,
      robots: { sitemaps: ['https://example.com/sitemap.xml'], disallowAll: false, disallowedPaths: [] },
      llmsTxt: { status: 200, bytes: 1024 },
      sitemaps: [{
        url: 'https://example.com/profiles.xml',
        status: 200,
        bytes: SITEMAP_MAX_BYTES + 1,
        urlCount: 60_000,
        lastmodCount: 0,
        kind: 'urlset',
      }],
      allSitemapUrls: manyProfileUrls,
      pages: [profile1, profile2, loginWall, conflict404, soft404, queryLeak],
      homeHeaders: { 'server': 'cloudflare', 'cf-cache-status': 'DYNAMIC', 'set-cookie': 'nuxt-session=abc' },
    })

    const ids = report.findings.map(f => f.id)
    expect(ids).toEqual(expect.arrayContaining([
      'sitemap-size-limit',
      'thin-template-/profiles/:id',
      'indexable-login-walls',
      'undefined-in-title',
      'x-robots-conflict',
      'soft-404',
      'missing-parent-hubs',
      'canonical-keeps-query-params',
      'uncached-html-set-cookie',
    ]))
    expect(report.doneWell).toContain('llms.txt is live (1024 bytes).')

    const md = renderCrawlSummaryMarkdown(report)
    expect(md).toContain('# Independent Crawl Summary: https://example.com')
    expect(md).toContain('sitemap-size-limit'.length > 0 ? '50 MB' : '')
  })
})
