// Effectful CLI runner for independent live-site crawls.
// Delegates all parsing and analysis to pure helpers in crawl-analyze.ts.

import type { PageAnalysis, PageInput, SitemapMetrics } from './crawl-analyze.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  analyzePage,
  buildCrawlReport,
  clusterSitemapUrls,
  deriveParentHubProbes,
  parseRobotsTxt,
  parseSitemapXml,
  renderCrawlSummaryMarkdown,
  selectStratifiedSample,
} from './crawl-analyze.ts'

export interface CrawlCliArgs {
  siteUrl: string
  outDir: string
  maxPages: number
  timeoutMs: number
  maxSitemaps: number
}

const CRAWL_USAGE = `crawl-site.ts --url <https://example.com> --out <dir> [options]

Options:
  --url <url>           Required. Target site root URL
  --out <dir>           Required. Output directory for crawl-report.json and crawl-summary.md
  --max-pages <n>       Optional. Max stratified sample pages (default: 40)
  --max-sitemaps <n>    Optional. Max child sitemaps to inspect (default: 25)
  --timeout-ms <ms>     Optional. Per-request timeout in ms (default: 15000)
`

const USER_AGENT = 'OverserveAuditBot/1.0 (+https://nuxtseo.com)'

function readFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name)
  if (idx === -1)
    return undefined
  const val = argv[idx + 1]
  return !val || val.startsWith('--') ? undefined : val
}

export function parseCrawlArgs(argv: readonly string[]): { _tag: 'Ok', args: CrawlCliArgs } | { _tag: 'Err', message: string } {
  const rawUrl = readFlag(argv, '--url')
  if (!rawUrl)
    return { _tag: 'Err', message: 'Missing required --url.' }
  const outDir = readFlag(argv, '--out')
  if (!outDir)
    return { _tag: 'Err', message: 'Missing required --out.' }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`)
  }
  catch {
    return { _tag: 'Err', message: `Invalid --url: ${rawUrl}` }
  }

  const maxPages = Number(readFlag(argv, '--max-pages') ?? '40')
  const maxSitemaps = Number(readFlag(argv, '--max-sitemaps') ?? '25')
  const timeoutMs = Number(readFlag(argv, '--timeout-ms') ?? '15000')
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 200)
    return { _tag: 'Err', message: '--max-pages must be an integer between 1 and 200.' }
  if (!Number.isInteger(maxSitemaps) || maxSitemaps < 1 || maxSitemaps > 100)
    return { _tag: 'Err', message: '--max-sitemaps must be an integer between 1 and 100.' }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000)
    return { _tag: 'Err', message: '--timeout-ms must be between 1000 and 60000.' }

  return {
    _tag: 'Ok',
    args: {
      siteUrl: `${parsedUrl.protocol}//${parsedUrl.host}`,
      outDir,
      maxPages,
      maxSitemaps,
      timeoutMs,
    },
  }
}

interface FetchResult {
  status: number
  headers: Record<string, string>
  body: string
  bytes: number
  error?: string
}

async function fetchText(url: string, timeoutMs: number): Promise<FetchResult> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'user-agent': USER_AGENT,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    })
    const buf = new Uint8Array(await res.arrayBuffer())
    const headers: Record<string, string> = {}
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })
    return {
      status: res.status,
      headers,
      body: new TextDecoder().decode(buf),
      bytes: buf.byteLength,
    }
  }
  catch (err) {
    return {
      status: 0,
      headers: {},
      body: '',
      bytes: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

async function runCrawl(args: CrawlCliArgs) {
  let requestsMade = 0
  const get = async (url: string): Promise<FetchResult> => {
    requestsMade += 1
    return fetchText(url, args.timeoutMs)
  }

  const robotsRes = await get(`${args.siteUrl}/robots.txt`)
  const robots = robotsRes.status === 200 ? parseRobotsTxt(robotsRes.body) : { sitemaps: [], disallowAll: false, disallowedPaths: [] }

  const llmsRes = await get(`${args.siteUrl}/llms.txt`)
  const llmsTxt = llmsRes.status > 0 ? { status: llmsRes.status, bytes: llmsRes.bytes } : null

  const sitemapQueue = robots.sitemaps.length > 0
    ? [...robots.sitemaps]
    : [`${args.siteUrl}/sitemap_index.xml`, `${args.siteUrl}/sitemap.xml`]
  const seenSitemaps = new Set<string>()
  const sitemapMetrics: SitemapMetrics[] = []
  const allSitemapUrls: string[] = []

  while (sitemapQueue.length > 0 && seenSitemaps.size < args.maxSitemaps) {
    const nextUrl = sitemapQueue.shift()!
    if (seenSitemaps.has(nextUrl))
      continue
    seenSitemaps.add(nextUrl)

    const res = await get(nextUrl)
    if (res.status !== 200) {
      // Only report default guessed sitemaps as broken if robots.txt explicitly named them.
      if (robots.sitemaps.includes(nextUrl) || sitemapMetrics.length > 0) {
        sitemapMetrics.push({
          url: nextUrl,
          status: res.status,
          bytes: res.bytes,
          urlCount: 0,
          lastmodCount: 0,
          kind: 'invalid',
          error: res.error,
        })
      }
      continue
    }

    const parsed = parseSitemapXml(res.body)
    if (parsed._tag === 'Index') {
      sitemapMetrics.push({
        url: nextUrl,
        status: res.status,
        bytes: res.bytes,
        urlCount: parsed.children.length,
        lastmodCount: 0,
        kind: 'index',
      })
      for (const child of parsed.children) {
        if (!seenSitemaps.has(child))
          sitemapQueue.push(child)
      }
    }
    else if (parsed._tag === 'UrlSet') {
      const lastmodCount = parsed.entries.filter(e => Boolean(e.lastmod)).length
      sitemapMetrics.push({
        url: nextUrl,
        status: res.status,
        bytes: res.bytes,
        urlCount: parsed.entries.length,
        lastmodCount,
        kind: 'urlset',
      })
      for (const entry of parsed.entries)
        allSitemapUrls.push(entry.loc)
    }
    else {
      sitemapMetrics.push({
        url: nextUrl,
        status: res.status,
        bytes: res.bytes,
        urlCount: 0,
        lastmodCount: 0,
        kind: 'invalid',
        error: parsed.reason,
      })
    }
  }

  const { templates } = clusterSitemapUrls(allSitemapUrls)
  const samples = selectStratifiedSample(args.siteUrl, templates, allSitemapUrls, args.maxPages)
  const hubProbes = deriveParentHubProbes(args.siteUrl, allSitemapUrls, 6)

  const tasks: Array<{ url: string, kind: PageInput['kind'], inSitemap?: boolean, template?: string }> = [
    ...samples.map(s => ({ url: s.url, kind: 'sample' as const, inSitemap: s.inSitemap, template: s.template })),
    ...hubProbes.map(url => ({ url, kind: 'probe-hub' as const })),
    { url: `${args.siteUrl}/__overserve-probe-does-not-exist-404`, kind: 'probe-404' },
    { url: `${args.siteUrl}/?utm_source=overserve_probe&overserve_probe=1`, kind: 'probe-query' },
  ]

  const pages: PageAnalysis[] = []
  let homeHeaders: Record<string, string> = {}

  // Polite sequential-batched fetching (concurrency = 4)
  const concurrency = 4
  for (let i = 0; i < tasks.length; i += concurrency) {
    const batch = tasks.slice(i, i + concurrency)
    const results = await Promise.all(batch.map(async (task) => {
      const res = await get(task.url)
      if (task.url === `${args.siteUrl}/`)
        homeHeaders = res.headers
      return analyzePage({
        url: task.url,
        status: res.status,
        headers: res.headers,
        html: res.body,
        kind: task.kind,
        inSitemap: task.inSitemap,
        template: task.template,
      })
    }))
    pages.push(...results)
  }

  const report = buildCrawlReport({
    siteUrl: args.siteUrl,
    crawledAt: new Date().toISOString(),
    requestsMade,
    robots,
    llmsTxt,
    sitemaps: sitemapMetrics,
    allSitemapUrls,
    pages,
    homeHeaders,
  })

  await mkdir(args.outDir, { recursive: true })
  const reportPath = join(args.outDir, 'crawl-report.json')
  const summaryPath = join(args.outDir, 'crawl-summary.md')
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(summaryPath, renderCrawlSummaryMarkdown(report), 'utf8')

  return { report, reportPath, summaryPath }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(CRAWL_USAGE)
    return
  }

  const parsed = parseCrawlArgs(argv)
  if (parsed._tag === 'Err') {
    process.stderr.write(`${parsed.message}\n\n${CRAWL_USAGE}`)
    process.exitCode = 1
    return
  }

  const { report, reportPath, summaryPath } = await runCrawl(parsed.args)
  process.stdout.write(`${JSON.stringify({
    siteUrl: report.siteUrl,
    requestsMade: report.requestsMade,
    totalSitemapUrls: report.totalSitemapUrls,
    pagesSampled: report.pagesSampled,
    findingsCount: report.findings.length,
    reportPath,
    summaryPath,
  }, null, 2)}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  })
}
