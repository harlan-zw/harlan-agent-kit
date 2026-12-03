// Pure core analyzers for independent live-site crawls. Zero I/O.

export type Severity = 'High' | 'Med' | 'Low'

export interface RobotsInfo {
  sitemaps: string[]
  disallowAll: boolean
  disallowedPaths: string[]
}

export interface SitemapEntry {
  loc: string
  lastmod?: string
}

export type ParsedSitemap
  = | { _tag: 'Index', children: string[] }
    | { _tag: 'UrlSet', entries: SitemapEntry[] }
    | { _tag: 'Invalid', reason: string }

export interface SitemapMetrics {
  url: string
  status: number
  bytes: number
  urlCount: number
  lastmodCount: number
  kind: 'index' | 'urlset' | 'invalid'
  error?: string
}

export interface TemplateCluster {
  template: string
  locale: string
  count: number
  share: number
  samples: string[]
}

export interface PageInput {
  url: string
  status: number
  headers: Record<string, string>
  html: string
  kind: 'sample' | 'probe-404' | 'probe-hub' | 'probe-private' | 'probe-query'
  inSitemap?: boolean
  template?: string
}

export interface PageAnalysis {
  url: string
  status: number
  kind: PageInput['kind']
  inSitemap: boolean
  template: string
  title: string | null
  h1: string | null
  htmlLang: string | null
  canonical: string | null
  metaRobots: string | null
  xRobotsTag: string | null
  hreflangs: Array<{ hreflang: string, href: string }>
  wordCount: number
  bodyTokens: string[]
  jsonLdCount: number
  jsonLdIssues: string[]
  hasLoginWallSignal: boolean
  hasSoft404Signal: boolean
  hasRobotsHeaderConflict: boolean
  hasAnonymousSessionCookie: boolean
  isDynamicEdgeCache: boolean
  hasAiLinkHeader: boolean
  canonicalRetainsProbeParams: boolean
  titleHasUndefined: boolean
}

export interface CrawlFinding {
  id: string
  severity: Severity
  title: string
  evidence: string
  affectedCount: number
  sampleUrls: string[]
}

export interface CrawlReport {
  siteUrl: string
  crawledAt: string
  requestsMade: number
  robots: RobotsInfo
  llmsTxt: { status: number, bytes: number } | null
  sitemaps: SitemapMetrics[]
  totalSitemapUrls: number
  locales: string[]
  templates: TemplateCluster[]
  pagesSampled: number
  findings: CrawlFinding[]
  doneWell: string[]
  hosting: {
    server: string | null
    poweredBy: string | null
    cfCacheStatus: string | null
    hasSetCookieOnHome: boolean
    hasAiLinkHeader: boolean
  }
}

export const SITEMAP_MAX_BYTES = 50 * 1024 * 1024
export const SITEMAP_MAX_URLS = 50_000

const LOCALE_SEGMENT_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i
const NUMERIC_OR_ID_RE = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const PRIVATE_PATH_RE = /^\/(?:[a-z]{2}\/)?(?:account|admin|login|signin|sign-in|auth|dashboard|settings|checkout|cart|billing|lobby\/history)(?:\/|$)/i
const LOGIN_WALL_RE = /\b(?:sign in|log in|login required|connect with steam|sign in with|create an account to|please log in|zaloguj si[eę]|wymagane logowanie)\b/i
const SOFT_404_RE = /\b(?:404|page not found|not found|nie znaleziono|seite nicht gefunden|page introuvable|does not exist)\b/i

export function normalizeHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined)
      continue
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
  }
  return out
}

export function parseRobotsTxt(text: string): RobotsInfo {
  const sitemaps: string[] = []
  const disallowedPaths: string[] = []
  let activeWildcard = false
  let disallowAll = false

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line)
      continue
    const colon = line.indexOf(':')
    if (colon === -1)
      continue
    const directive = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()

    if (directive === 'user-agent') {
      activeWildcard = value === '*'
    }
    else if (directive === 'sitemap' && value) {
      if (!sitemaps.includes(value))
        sitemaps.push(value)
    }
    else if (directive === 'disallow' && activeWildcard && value) {
      disallowedPaths.push(value)
      if (value === '/')
        disallowAll = true
    }
  }

  return { sitemaps, disallowAll, disallowedPaths }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .trim()
}

export function parseSitemapXml(xml: string): ParsedSitemap {
  const trimmed = xml.trim()
  if (!trimmed)
    return { _tag: 'Invalid', reason: 'Empty sitemap response.' }

  if (/<sitemapindex\b/i.test(trimmed)) {
    const children: string[] = []
    const blocks = trimmed.matchAll(/<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi)
    for (const block of blocks) {
      const locMatch = block[1]?.match(/<loc\b[^>]*>([\s\S]*?)<\/loc>/i)
      if (locMatch?.[1]) {
        const loc = decodeXmlEntities(locMatch[1])
        if (loc)
          children.push(loc)
      }
    }
    return { _tag: 'Index', children }
  }

  if (/<urlset\b/i.test(trimmed)) {
    const entries: SitemapEntry[] = []
    const blocks = trimmed.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)
    for (const block of blocks) {
      const inner = block[1] ?? ''
      const locMatch = inner.match(/<loc\b[^>]*>([\s\S]*?)<\/loc>/i)
      if (!locMatch?.[1])
        continue
      const loc = decodeXmlEntities(locMatch[1])
      if (!loc)
        continue
      const lastmodMatch = inner.match(/<lastmod\b[^>]*>([\s\S]*?)<\/lastmod>/i)
      const lastmod = lastmodMatch?.[1] ? decodeXmlEntities(lastmodMatch[1]) : undefined
      entries.push(lastmod ? { loc, lastmod } : { loc })
    }
    return { _tag: 'UrlSet', entries }
  }

  return { _tag: 'Invalid', reason: 'Response is neither <sitemapindex> nor <urlset>.' }
}

export function classifyUrlTemplate(pathname: string): { locale: string, template: string } {
  const clean = pathname.replace(/\/+$/, '') || '/'
  if (clean === '/')
    return { locale: 'default', template: '/' }

  const segments = clean.split('/').filter(Boolean)
  let locale = 'default'
  let rest = segments

  if (segments[0] && LOCALE_SEGMENT_RE.test(segments[0])) {
    locale = segments[0].toLowerCase()
    rest = segments.slice(1)
  }

  if (rest.length === 0)
    return { locale, template: `/${locale}` }

  const normalized = rest.map((seg, idx) => {
    if (NUMERIC_OR_ID_RE.test(seg))
      return ':id'
    if (idx === rest.length - 1 && rest.length >= 2 && (seg.length > 24 || seg.includes('-')))
      return ':slug'
    return seg.toLowerCase()
  })

  const prefix = locale === 'default' ? '' : `/${locale}`
  return { locale, template: `${prefix}/${normalized.join('/')}` }
}

export function clusterSitemapUrls(urls: readonly string[]): { locales: string[], templates: TemplateCluster[] } {
  const map = new Map<string, { locale: string, count: number, samples: string[] }>()
  const localeSet = new Set<string>()
  const total = urls.length || 1

  for (const raw of urls) {
    let pathname: string
    try {
      pathname = new URL(raw).pathname
    }
    catch {
      continue
    }
    const { locale, template } = classifyUrlTemplate(pathname)
    localeSet.add(locale)
    const existing = map.get(template)
    if (existing) {
      existing.count += 1
      if (existing.samples.length < 5)
        existing.samples.push(raw)
    }
    else {
      map.set(template, { locale, count: 1, samples: [raw] })
    }
  }

  const templates: TemplateCluster[] = [...map.entries()]
    .map(([template, info]) => ({
      template,
      locale: info.locale,
      count: info.count,
      share: info.count / total,
      samples: info.samples,
    }))
    .sort((a, b) => b.count - a.count)

  return {
    locales: [...localeSet].sort(),
    templates,
  }
}

export function selectStratifiedSample(
  siteUrl: string,
  templates: readonly TemplateCluster[],
  allSitemapUrls: readonly string[],
  maxPages: number,
): Array<{ url: string, template: string, inSitemap: boolean }> {
  const picked = new Map<string, { url: string, template: string, inSitemap: boolean }>()
  const sitemapSet = new Set(allSitemapUrls)
  const add = (url: string, template: string) => {
    if (picked.size >= maxPages || picked.has(url))
      return
    picked.set(url, { url, template, inSitemap: sitemapSet.has(url) })
  }

  const homeUrl = `${siteUrl.replace(/\/$/, '')}/`
  add(homeUrl, '/')

  // Ensure every locale gets at least one sample.
  const seenLocales = new Set<string>()
  for (const cluster of templates) {
    if (!seenLocales.has(cluster.locale) && cluster.samples[0]) {
      seenLocales.add(cluster.locale)
      add(cluster.samples[0], cluster.template)
    }
  }

  // Flag any private/account URLs present in the sitemap.
  for (const raw of allSitemapUrls) {
    try {
      const pathname = new URL(raw).pathname
      if (PRIVATE_PATH_RE.test(pathname))
        add(raw, classifyUrlTemplate(pathname).template)
    }
    catch {
      // Ignore malformed sitemap URL here; reported elsewhere.
    }
    if (picked.size >= Math.floor(maxPages * 0.35))
      break
  }

  // Pick up to 3 siblings from each top template so thinness checks can compare siblings.
  for (const cluster of templates) {
    const perCluster = cluster.count >= 10 ? 3 : cluster.count >= 2 ? 2 : 1
    for (const sample of cluster.samples.slice(0, perCluster))
      add(sample, cluster.template)
    if (picked.size >= maxPages)
      break
  }

  return [...picked.values()]
}

export function deriveParentHubProbes(siteUrl: string, allSitemapUrls: readonly string[], limit = 6): string[] {
  const origin = siteUrl.replace(/\/$/, '')
  const existingPaths = new Set<string>()
  const parentCounts = new Map<string, number>()

  for (const raw of allSitemapUrls) {
    let parsed: URL
    try {
      parsed = new URL(raw)
    }
    catch {
      continue
    }
    const clean = parsed.pathname.replace(/\/+$/, '') || '/'
    existingPaths.add(clean)
    const parts = clean.split('/').filter(Boolean)
    if (parts.length < 2)
      continue
    const startIdx = LOCALE_SEGMENT_RE.test(parts[0]!) ? 1 : 0
    for (let depth = startIdx + 1; depth < parts.length; depth += 1) {
      const parent = `/${parts.slice(0, depth).join('/')}`
      parentCounts.set(parent, (parentCounts.get(parent) ?? 0) + 1)
    }
  }

  return [...parentCounts.entries()]
    .filter(([parent, count]) => count >= 2 && !existingPaths.has(parent) && !PRIVATE_PATH_RE.test(parent))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([parent]) => `${origin}${parent}`)
}

function extractAttr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const match = tag.match(re)
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? null)?.trim() || null
}

function stripTags(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u00C0-\u024F\u0400-\u04FF]+/)
    .filter(token => token.length >= 2)
}

export function validateJsonLdBlocks(html: string): { count: number, issues: string[] } {
  const blocks = [...html.matchAll(/<script\b[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
  const issues: string[] = []
  const seenIds = new Map<string, number>()

  function inspectNode(node: unknown) {
    if (!node || typeof node !== 'object')
      return
    if (Array.isArray(node)) {
      for (const item of node) inspectNode(item)
      return
    }
    const obj = node as Record<string, unknown>
    const keys = Object.keys(obj)
    const isDefinition = keys.some(key => key !== '@id')
    if (isDefinition && typeof obj['@id'] === 'string' && obj['@id'].trim()) {
      const id = obj['@id'].trim()
      seenIds.set(id, (seenIds.get(id) ?? 0) + 1)
    }

    const types = Array.isArray(obj['@type'])
      ? obj['@type'].map(String)
      : typeof obj['@type'] === 'string'
        ? [obj['@type']]
        : []

    if (types.includes('Question')) {
      const answer = obj.acceptedAnswer
      const hasValidAnswer = Boolean(
        answer
        && typeof answer === 'object'
        && !Array.isArray(answer)
        && ((answer as Record<string, unknown>)['@type'] === 'Answer' || typeof (answer as Record<string, unknown>).text === 'string'),
      )
      if (!hasValidAnswer) {
        if ('acceptedAnswerText' in obj)
          issues.push('FAQ Question uses invalid property "acceptedAnswerText" instead of "acceptedAnswer" -> Answer.')
        else
          issues.push('FAQ Question is missing a valid "acceptedAnswer" Answer object.')
      }
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object')
        inspectNode(value)
    }
  }

  for (const block of blocks) {
    const raw = (block[1] ?? '').trim()
    if (!raw)
      continue
    try {
      const parsed: unknown = JSON.parse(raw)
      inspectNode(parsed)
    }
    catch (err) {
      issues.push(`Invalid JSON-LD syntax: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  for (const [id, count] of seenIds.entries()) {
    if (count > 1)
      issues.push(`Duplicate JSON-LD @id "${id}" appears ${count} times on the same page.`)
  }

  return { count: blocks.length, issues: [...new Set(issues)] }
}

export function analyzePage(input: PageInput): PageAnalysis {
  const headers = normalizeHeaders(input.headers)
  const html = input.html
  const htmlTagMatch = html.match(/<html\b[^>]*>/i)
  const htmlLang = htmlTagMatch ? extractAttr(htmlTagMatch[0], 'lang') : null

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch?.[1] ? stripTags(titleMatch[1]) : null

  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
  const h1 = h1Match?.[1] ? stripTags(h1Match[1]) : null

  let metaRobots: string | null = null
  for (const meta of html.matchAll(/<meta\b[^>]*>/gi)) {
    const name = extractAttr(meta[0], 'name')?.toLowerCase()
    if (name === 'robots' || name === 'googlebot') {
      const content = extractAttr(meta[0], 'content')
      if (content)
        metaRobots = content
    }
  }

  let canonical: string | null = null
  const hreflangs: Array<{ hreflang: string, href: string }> = []
  for (const link of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = extractAttr(link[0], 'rel')?.toLowerCase()
    const href = extractAttr(link[0], 'href')
    if (!rel || !href)
      continue
    const relTokens = rel.split(/\s+/)
    if (relTokens.includes('canonical') && !canonical)
      canonical = href
    if (relTokens.includes('alternate')) {
      const hreflang = extractAttr(link[0], 'hreflang')
      if (hreflang)
        hreflangs.push({ hreflang, href })
    }
  }

  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  const textSource = mainMatch?.[1] ?? html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html
  const plainText = stripTags(textSource)
  const bodyTokens = tokenizeWords(plainText)
  const wordCount = bodyTokens.length

  const xRobotsTag = headers['x-robots-tag'] ?? null
  const xHasIndex = Boolean(xRobotsTag && /\bindex\b/i.test(xRobotsTag) && !/\bnoindex\b/i.test(xRobotsTag))
  const metaHasNoindex = Boolean(metaRobots && /\bnoindex\b/i.test(metaRobots))
  const hasRobotsHeaderConflict = xHasIndex && (metaHasNoindex || input.status >= 400)

  const isIndexable = input.status === 200 && !metaHasNoindex && !(xRobotsTag && /\bnoindex\b/i.test(xRobotsTag))
  const hasLoginWallSignal = isIndexable && wordCount <= 220 && LOGIN_WALL_RE.test(plainText)
  const hasSoft404Signal = input.kind === 'probe-404' && input.status === 200 && (SOFT_404_RE.test(title ?? '') || SOFT_404_RE.test(h1 ?? '') || SOFT_404_RE.test(plainText.slice(0, 600)))

  const cfCache = headers['cf-cache-status'] ?? null
  const cacheControl = headers['cache-control'] ?? ''
  const isDynamicEdgeCache = Boolean(
    (cfCache && /^dynamic$/i.test(cfCache))
    || (!cfCache && !/(?:max-age|s-maxage)=[1-9]/i.test(cacheControl)),
  )
  const hasAnonymousSessionCookie = input.status === 200 && Boolean(headers['set-cookie'])

  const linkHeader = headers.link ?? ''
  const hasAiLinkHeader = /llms\.txt|text\/markdown|rel="?describedby"?/i.test(linkHeader)

  const canonicalRetainsProbeParams = input.kind === 'probe-query'
    && Boolean(canonical && /utm_source=overserve_probe|overserve_probe=1/i.test(canonical))

  const titleHasUndefined = Boolean(title && /\bundefined\b/i.test(title))
  const jsonLd = validateJsonLdBlocks(html)

  let template = input.template
  if (!template) {
    try {
      template = classifyUrlTemplate(new URL(input.url).pathname).template
    }
    catch {
      template = '/'
    }
  }

  return {
    url: input.url,
    status: input.status,
    kind: input.kind,
    inSitemap: input.inSitemap ?? false,
    template,
    title,
    h1,
    htmlLang,
    canonical,
    metaRobots,
    xRobotsTag,
    hreflangs,
    wordCount,
    bodyTokens,
    jsonLdCount: jsonLd.count,
    jsonLdIssues: jsonLd.issues,
    hasLoginWallSignal,
    hasSoft404Signal,
    hasRobotsHeaderConflict,
    hasAnonymousSessionCookie,
    isDynamicEdgeCache,
    hasAiLinkHeader,
    canonicalRetainsProbeParams,
    titleHasUndefined,
  }
}

export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a)
  const setB = new Set(b)
  if (setA.size === 0 && setB.size === 0)
    return 1
  if (setA.size === 0 || setB.size === 0)
    return 0
  let intersection = 0
  for (const token of setA) {
    if (setB.has(token))
      intersection += 1
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

export function detectThinTemplates(
  pages: readonly PageAnalysis[],
  clusters: readonly TemplateCluster[],
): Array<{ template: string, sitemapCount: number, avgSimilarity: number, avgWordCount: number, samples: string[] }> {
  const clusterCount = new Map(clusters.map(c => [c.template, c.count]))
  const byTemplate = new Map<string, PageAnalysis[]>()
  for (const page of pages) {
    if (page.status !== 200 || page.kind !== 'sample')
      continue
    const list = byTemplate.get(page.template) ?? []
    list.push(page)
    byTemplate.set(page.template, list)
  }

  const flagged: Array<{ template: string, sitemapCount: number, avgSimilarity: number, avgWordCount: number, samples: string[] }> = []
  for (const [template, group] of byTemplate.entries()) {
    if (group.length < 2)
      continue
    let totalSim = 0
    let pairs = 0
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        totalSim += jaccardSimilarity(group[i]!.bodyTokens, group[j]!.bodyTokens)
        pairs += 1
      }
    }
    const avgSimilarity = pairs > 0 ? totalSim / pairs : 0
    const avgWordCount = Math.round(group.reduce((sum, p) => sum + p.wordCount, 0) / group.length)
    const sitemapCount = clusterCount.get(template) ?? group.length
    if (avgSimilarity >= 0.78 && sitemapCount >= 10) {
      flagged.push({
        template,
        sitemapCount,
        avgSimilarity: Math.round(avgSimilarity * 100) / 100,
        avgWordCount,
        samples: group.map(p => p.url),
      })
    }
  }

  return flagged.sort((a, b) => b.sitemapCount - a.sitemapCount)
}

export function buildCrawlReport(params: {
  siteUrl: string
  crawledAt: string
  requestsMade: number
  robots: RobotsInfo
  llmsTxt: { status: number, bytes: number } | null
  sitemaps: SitemapMetrics[]
  allSitemapUrls: string[]
  pages: PageAnalysis[]
  homeHeaders: Record<string, string>
}): CrawlReport {
  const { locales, templates } = clusterSitemapUrls(params.allSitemapUrls)
  const findings: CrawlFinding[] = []
  const doneWell: string[] = []

  if (params.robots.disallowAll) {
    findings.push({
      id: 'robots-disallow-all',
      severity: 'High',
      title: 'robots.txt blocks all crawlers with Disallow: /',
      evidence: 'User-agent: * has Disallow: / in robots.txt.',
      affectedCount: 1,
      sampleUrls: [`${params.siteUrl.replace(/\/$/, '')}/robots.txt`],
    })
  }

  const oversizedSitemaps = params.sitemaps.filter(s => s.bytes > SITEMAP_MAX_BYTES || s.urlCount > SITEMAP_MAX_URLS)
  if (oversizedSitemaps.length > 0) {
    findings.push({
      id: 'sitemap-size-limit',
      severity: 'High',
      title: 'Child sitemap exceeds Google 50 MB or 50,000 URL limit',
      evidence: oversizedSitemaps.map(s => `${s.url} (${(s.bytes / (1024 * 1024)).toFixed(1)} MB, ${s.urlCount} URLs)`).join('; '),
      affectedCount: oversizedSitemaps.length,
      sampleUrls: oversizedSitemaps.map(s => s.url),
    })
  }

  const invalidSitemaps = params.sitemaps.filter(s => s.status >= 400 || s.kind === 'invalid')
  if (invalidSitemaps.length > 0) {
    findings.push({
      id: 'sitemap-invalid',
      severity: 'High',
      title: 'Sitemap returned an HTTP error or invalid XML',
      evidence: invalidSitemaps.map(s => `${s.url} (HTTP ${s.status}${s.error ? `: ${s.error}` : ''})`).join('; '),
      affectedCount: invalidSitemaps.length,
      sampleUrls: invalidSitemaps.map(s => s.url),
    })
  }

  const thinTemplates = detectThinTemplates(params.pages, templates)
  for (const thin of thinTemplates) {
    findings.push({
      id: `thin-template-${thin.template}`,
      severity: thin.sitemapCount >= 500 ? 'High' : 'Med',
      title: `High-overlap template at scale (${thin.template})`,
      evidence: `${thin.sitemapCount} sitemap URLs; sampled siblings share ${Math.round(thin.avgSimilarity * 100)}% identical tokens (avg ${thin.avgWordCount} words).`,
      affectedCount: thin.sitemapCount,
      sampleUrls: thin.samples.slice(0, 3),
    })
  }

  const privateInSitemap = params.pages.filter(p => p.inSitemap && PRIVATE_PATH_RE.test(new URL(p.url).pathname))
  if (privateInSitemap.length > 0) {
    findings.push({
      id: 'private-urls-in-sitemap',
      severity: 'Med',
      title: 'Private or account routes are listed in the sitemap',
      evidence: `Found ${privateInSitemap.length} sampled private/account URLs inside the sitemap.`,
      affectedCount: privateInSitemap.length,
      sampleUrls: privateInSitemap.slice(0, 5).map(p => p.url),
    })
  }

  const loginWalls = params.pages.filter(p => p.hasLoginWallSignal)
  if (loginWalls.length > 0) {
    findings.push({
      id: 'indexable-login-walls',
      severity: 'High',
      title: 'Indexable login walls return HTTP 200 without noindex',
      evidence: `${loginWalls.length} sampled pages return 200 + indexable while showing sign-in prompt text.`,
      affectedCount: loginWalls.length,
      sampleUrls: loginWalls.slice(0, 5).map(p => p.url),
    })
  }

  const robotsConflicts = params.pages.filter(p => p.hasRobotsHeaderConflict)
  if (robotsConflicts.length > 0) {
    findings.push({
      id: 'x-robots-conflict',
      severity: 'Med',
      title: 'X-Robots-Tag header contradicts meta noindex or 404 status',
      evidence: `${robotsConflicts.length} responses sent X-Robots-Tag: index while returning noindex or HTTP >= 400.`,
      affectedCount: robotsConflicts.length,
      sampleUrls: robotsConflicts.slice(0, 5).map(p => p.url),
    })
  }

  const jsonLdBroken = params.pages.filter(p => p.jsonLdIssues.length > 0)
  if (jsonLdBroken.length > 0) {
    findings.push({
      id: 'invalid-json-ld',
      severity: 'High',
      title: 'Broken or invalid structured data (JSON-LD)',
      evidence: jsonLdBroken.slice(0, 3).map(p => `${p.url}: ${p.jsonLdIssues[0]}`).join(' | '),
      affectedCount: jsonLdBroken.length,
      sampleUrls: jsonLdBroken.slice(0, 5).map(p => p.url),
    })
  }

  const soft404s = params.pages.filter(p => p.hasSoft404Signal)
  if (soft404s.length > 0) {
    findings.push({
      id: 'soft-404',
      severity: 'Med',
      title: 'Unknown URL returns HTTP 200 soft 404',
      evidence: `Probe returned HTTP 200 with "not found" copy instead of 404/410.`,
      affectedCount: soft404s.length,
      sampleUrls: soft404s.map(p => p.url),
    })
  }

  const missingHubs = params.pages.filter(p => p.kind === 'probe-hub' && p.status === 404)
  if (missingHubs.length > 0) {
    findings.push({
      id: 'missing-parent-hubs',
      severity: 'Med',
      title: 'Parent hub paths return 404 while child routes exist',
      evidence: `${missingHubs.length} inferred parent hub paths returned HTTP 404.`,
      affectedCount: missingHubs.length,
      sampleUrls: missingHubs.map(p => p.url),
    })
  }

  const canonicalParamLeaks = params.pages.filter(p => p.canonicalRetainsProbeParams)
  if (canonicalParamLeaks.length > 0) {
    findings.push({
      id: 'canonical-keeps-query-params',
      severity: 'Med',
      title: 'Canonical URL retains unknown tracking query parameters',
      evidence: `Probed URL kept utm_source/overserve_probe inside <link rel="canonical">.`,
      affectedCount: canonicalParamLeaks.length,
      sampleUrls: canonicalParamLeaks.map(p => p.url),
    })
  }

  const undefinedTitles = params.pages.filter(p => p.status === 200 && p.titleHasUndefined)
  if (undefinedTitles.length > 0) {
    findings.push({
      id: 'undefined-in-title',
      severity: 'High',
      title: 'Rendered <title> contains literal "undefined"',
      evidence: undefinedTitles.slice(0, 3).map(p => `${p.url} -> "${p.title}"`).join(' | '),
      affectedCount: undefinedTitles.length,
      sampleUrls: undefinedTitles.slice(0, 5).map(p => p.url),
    })
  }

  const missingLang = params.pages.filter(p => p.status === 200 && p.kind === 'sample' && !p.htmlLang)
  if (missingLang.length > 0) {
    findings.push({
      id: 'missing-html-lang',
      severity: 'Low',
      title: 'HTTP 200 HTML pages are missing <html lang>',
      evidence: `${missingLang.length} sampled 200 pages had no lang attribute on <html>.`,
      affectedCount: missingLang.length,
      sampleUrls: missingLang.slice(0, 5).map(p => p.url),
    })
  }

  const cookieDynamic = params.pages.filter(p => p.kind === 'sample' && p.hasAnonymousSessionCookie && p.isDynamicEdgeCache)
  if (cookieDynamic.length > 0) {
    findings.push({
      id: 'uncached-html-set-cookie',
      severity: 'Med',
      title: 'Public HTML sends Set-Cookie and bypasses edge cache',
      evidence: `${cookieDynamic.length} public 200 pages sent Set-Cookie with DYNAMIC or uncached headers.`,
      affectedCount: cookieDynamic.length,
      sampleUrls: cookieDynamic.slice(0, 5).map(p => p.url),
    })
  }

  // Verified "Done well" signals
  const okSamples = params.pages.filter(p => p.status === 200 && p.kind === 'sample')
  if (okSamples.length > 0 && okSamples.every(p => Boolean(p.canonical)))
    doneWell.push(`All ${okSamples.length} sampled 200 pages declare a <link rel="canonical">.`)
  if (okSamples.length > 0 && okSamples.every(p => Boolean(p.htmlLang)))
    doneWell.push(`All ${okSamples.length} sampled 200 pages declare <html lang>.`)
  if (okSamples.some(p => p.hreflangs.some(h => h.hreflang.toLowerCase() === 'x-default')))
    doneWell.push('Hreflang alternates include x-default.')
  if (params.pages.some(p => p.kind === 'probe-404' && p.status === 404))
    doneWell.push('Unknown slug returns a real HTTP 404 status.')
  if (params.llmsTxt && params.llmsTxt.status === 200 && params.llmsTxt.bytes > 0)
    doneWell.push(`llms.txt is live (${params.llmsTxt.bytes} bytes).`)
  if (params.pages.some(p => p.hasAiLinkHeader))
    doneWell.push('HTTP Link header advertises llms.txt or markdown alternates.')

  const severityOrder: Record<Severity, number> = { High: 0, Med: 1, Low: 2 }
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity])

  const normalizedHome = normalizeHeaders(params.homeHeaders)
  return {
    siteUrl: params.siteUrl,
    crawledAt: params.crawledAt,
    requestsMade: params.requestsMade,
    robots: params.robots,
    llmsTxt: params.llmsTxt,
    sitemaps: params.sitemaps,
    totalSitemapUrls: params.allSitemapUrls.length,
    locales,
    templates: templates.slice(0, 25),
    pagesSampled: params.pages.length,
    findings,
    doneWell,
    hosting: {
      server: normalizedHome.server ?? null,
      poweredBy: normalizedHome['x-powered-by'] ?? null,
      cfCacheStatus: normalizedHome['cf-cache-status'] ?? null,
      hasSetCookieOnHome: Boolean(normalizedHome['set-cookie']),
      hasAiLinkHeader: params.pages.some(p => p.hasAiLinkHeader),
    },
  }
}

export function renderCrawlSummaryMarkdown(report: CrawlReport): string {
  const lines: string[] = [
    `# Independent Crawl Summary: ${report.siteUrl}`,
    '',
    `- **Crawled at:** ${report.crawledAt}`,
    `- **Requests made:** ${report.requestsMade}`,
    `- **Sitemap URLs discovered:** ${report.totalSitemapUrls} across ${report.sitemaps.length} sitemap file(s)`,
    `- **Locales detected:** ${report.locales.join(', ') || 'none'}`,
    `- **Pages sampled/probed:** ${report.pagesSampled}`,
    `- **Hosting hints:** server=\`${report.hosting.server ?? 'unknown'}\`, cf-cache-status=\`${report.hosting.cfCacheStatus ?? 'none'}\`, home Set-Cookie=${report.hosting.hasSetCookieOnHome ? 'yes' : 'no'}`,
    '',
    '## Prioritized findings',
    '',
  ]

  if (report.findings.length === 0) {
    lines.push('No automated red flags triggered. Run manual follow-up probes on product-specific flows.')
  }
  else {
    lines.push('| # | Severity | Issue | Count | Evidence |')
    lines.push('| --- | --- | --- | --- | --- |')
    report.findings.forEach((f, idx) => {
      lines.push(`| ${idx + 1} | ${f.severity} | ${f.title} | ${f.affectedCount} | ${f.evidence.replace(/\|/g, '/')} |`)
    })
  }

  lines.push('', '## Top sitemap templates', '')
  if (report.templates.length === 0) {
    lines.push('No sitemap URLs parsed.')
  }
  else {
    lines.push('| Template | Locale | URLs | Share | Sample |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const t of report.templates.slice(0, 12)) {
      lines.push(`| \`${t.template}\` | ${t.locale} | ${t.count} | ${(t.share * 100).toFixed(1)}% | ${t.samples[0] ?? ''} |`)
    }
  }

  lines.push('', '## Done well (verified)', '')
  if (report.doneWell.length === 0) {
    lines.push('- None verified automatically.')
  }
  else {
    for (const item of report.doneWell)
      lines.push(`- ${item}`)
  }

  return `${lines.join('\n')}\n`
}
