// Pure product adapter definitions for the overserve harness.

export type ProductId = 'nuxtseo' | 'gscdump' | 'requestindexing'

export type ImpersonationSpec
  = | {
    _tag: 'RedirectCookie'
    startUrlTemplate: string
    stopUrl: string
    ttlLabel: string
    notes: string
  }
  | {
    _tag: 'AdminViewPost'
    adminUiUrl: string
    endpointTemplate: string
    exitMethod: string
    ttlLabel: string
    notes: string
  }
  | {
    _tag: 'Unavailable'
    reason: string
    workaround: string
    prerequisiteRepo: string
  }

export interface ProductRoute {
  slug: string
  label: string
  pathTemplate: string
}

export interface ProductSpec {
  id: ProductId
  name: string
  origin: string
  repoPath: string
  adminAuthNote: string
  impersonation: ImpersonationSpec
  visionOwns: readonly string[]
  visionRejects: readonly string[]
  routes: readonly ProductRoute[]
}

export const PRODUCT_IDS = ['nuxtseo', 'gscdump', 'requestindexing'] as const

export const PRODUCTS: Record<ProductId, ProductSpec> = {
  nuxtseo: {
    id: 'nuxtseo',
    name: 'Nuxt SEO Pro',
    origin: 'https://nuxtseo.com',
    repoPath: '~/sites/nuxtseo.com',
    adminAuthNote: 'x-admin-api-key header ($NUXT_ADMIN_API_KEY) for read-only /api/admin/* calls; Harlan Default Chrome session for impersonation.',
    impersonation: {
      _tag: 'RedirectCookie',
      startUrlTemplate: 'https://nuxtseo.com/api/admin/impersonate?userId={userId}',
      stopUrl: 'https://nuxtseo.com/api/admin/impersonate',
      ttlLabel: '4 hours',
      notes: 'Sets nuxt-seo-impersonate httpOnly cookie. Stopping clears the cookie without signing Harlan out.',
    },
    visionOwns: [
      'Crawl, technical SEO audit rules, and template-aware sampling',
      'Joined analysis across GSC, Bing, CrUX, Lighthouse, and DataForSEO',
      'Ranked Next Actions, Work Prompts, alerts, and scheduled reports',
    ],
    visionRejects: [
      'Raw Search Console archival or protocol plumbing (belongs in gscdump.com)',
    ],
    routes: [
      { slug: 'portfolio', label: 'Portfolio overview', pathTemplate: '/pro/dashboard' },
      { slug: 'overview', label: 'Site overview', pathTemplate: '/pro/dashboard/sites/{siteId}' },
      { slug: 'next-actions', label: 'Next actions', pathTemplate: '/pro/dashboard/sites/{siteId}/next-actions' },
      { slug: 'activity', label: 'Activity', pathTemplate: '/pro/dashboard/sites/{siteId}/activity' },
      { slug: 'search-console', label: 'Search Console', pathTemplate: '/pro/dashboard/sites/{siteId}/search-console' },
      { slug: 'search-console-pages', label: 'GSC pages', pathTemplate: '/pro/dashboard/sites/{siteId}/search-console/pages' },
      { slug: 'search-console-insights', label: 'GSC insights', pathTemplate: '/pro/dashboard/sites/{siteId}/search-console/insights' },
      { slug: 'search-console-indexing', label: 'GSC indexing', pathTemplate: '/pro/dashboard/sites/{siteId}/search-console/indexing' },
      { slug: 'webmaster-tools', label: 'Bing Webmaster Tools', pathTemplate: '/pro/dashboard/sites/{siteId}/webmaster-tools/indexing' },
      { slug: 'site-explorer', label: 'Site explorer', pathTemplate: '/pro/dashboard/sites/{siteId}/site-explorer' },
      { slug: 'keywords', label: 'Keywords', pathTemplate: '/pro/dashboard/sites/{siteId}/keywords' },
      { slug: 'serp', label: 'SERP', pathTemplate: '/pro/dashboard/sites/{siteId}/serp' },
      { slug: 'competitors', label: 'Competitors', pathTemplate: '/pro/dashboard/sites/{siteId}/competitors' },
      { slug: 'backlinks', label: 'Backlinks', pathTemplate: '/pro/dashboard/sites/{siteId}/backlinks' },
      { slug: 'mentions', label: 'Mentions', pathTemplate: '/pro/dashboard/sites/{siteId}/mentions' },
      { slug: 'web-analytics', label: 'Web analytics', pathTemplate: '/pro/dashboard/sites/{siteId}/web-analytics' },
      { slug: 'ai-traffic', label: 'AI traffic', pathTemplate: '/pro/dashboard/sites/{siteId}/ai-traffic' },
      { slug: 'indexnow', label: 'IndexNow', pathTemplate: '/pro/dashboard/sites/{siteId}/indexnow' },
      { slug: 'alerts', label: 'Alerts', pathTemplate: '/pro/dashboard/alerts' },
      { slug: 'reports', label: 'Reports', pathTemplate: '/pro/dashboard/reports' },
      { slug: 'settings', label: 'Site settings', pathTemplate: '/pro/dashboard/sites/{siteId}/settings' },
    ],
  },
  gscdump: {
    id: 'gscdump',
    name: 'gscdump.com',
    origin: 'https://gscdump.com',
    repoPath: '~/sites/gscdump.com',
    adminAuthNote: 'Self-minted admin x-api-key ($GSCDUMP_ADMIN_API_KEY) or Harlan Default Chrome session on /admin.',
    impersonation: {
      _tag: 'AdminViewPost',
      adminUiUrl: 'https://gscdump.com/admin/users',
      endpointTemplate: 'POST https://gscdump.com/api/admin/users/{userId}/view',
      exitMethod: 'Click "Exit user view" in the top banner (DELETE /api/_auth/session), then re-auth via /auth/google.',
      ttlLabel: '10 minutes (strict read-only allowlist)',
      notes: 'Requires u_... publicId. Replaces the operator cookie with a sealed read-only user session.',
    },
    visionOwns: [
      'GSC and Bing archival, backfill, sync coverage, and multi-engine indexing evidence',
      'MCP server, CLI, SDK, and public v1 partner protocol',
      'Plain-English insights, anomalies, multi-site portfolio views, and factual change digests on owned Search Console data',
    ],
    visionRejects: [
      'Site crawl scores, Lighthouse audits, DataForSEO rankings, hosted chat, or generic SEO fix actions (belongs in nuxtseo.com)',
    ],
    routes: [
      { slug: 'app-home', label: 'App home', pathTemplate: '/app' },
      { slug: 'sites', label: 'Sites list', pathTemplate: '/app/sites' },
      { slug: 'portfolio-gsc', label: 'Portfolio Search Console', pathTemplate: '/app/search-console-overview' },
      { slug: 'portfolio-indexing', label: 'Portfolio indexing', pathTemplate: '/app/indexing' },
      { slug: 'site-gsc', label: 'Site Search Console', pathTemplate: '/app/sites/{siteId}/search-console' },
      { slug: 'site-queries', label: 'Site queries', pathTemplate: '/app/sites/{siteId}/search-console/queries' },
      { slug: 'site-pages', label: 'Site pages', pathTemplate: '/app/sites/{siteId}/search-console/pages' },
      { slug: 'site-insights', label: 'Site insights', pathTemplate: '/app/sites/{siteId}/search-console/insights' },
      { slug: 'site-indexing', label: 'Site indexing', pathTemplate: '/app/sites/{siteId}/indexing' },
      { slug: 'site-sitemaps', label: 'Site sitemaps', pathTemplate: '/app/sites/{siteId}/indexing/sitemaps' },
      { slug: 'site-canonical', label: 'Canonical mismatches', pathTemplate: '/app/sites/{siteId}/indexing/canonical-mismatches' },
      { slug: 'site-bing', label: 'Site Bing', pathTemplate: '/app/sites/{siteId}/webmaster-tools' },
      { slug: 'site-indexnow', label: 'Site IndexNow', pathTemplate: '/app/sites/{siteId}/indexnow' },
      { slug: 'integrations', label: 'Integrations', pathTemplate: '/app/integrations' },
      { slug: 'developers', label: 'Developers', pathTemplate: '/app/developers' },
      { slug: 'settings-usage', label: 'Usage', pathTemplate: '/app/settings/usage' },
    ],
  },
  requestindexing: {
    id: 'requestindexing',
    name: 'Request Indexing',
    origin: 'https://requestindexing.com',
    repoPath: '~/sites/requestindexing.com',
    adminAuthNote: 'Session-only admin routes (/api/admin/*) for harlan@harlanzw.com in Default Chrome profile.',
    impersonation: {
      _tag: 'Unavailable',
      reason: 'requestindexing.com has no impersonation or read-only admin-view endpoint yet.',
      workaround: 'Inspect /api/admin/{users,sites,jobs,funnel,daily-health}, inspect linked gscdump account in read-only adminView if present, and run Subagent B live crawl.',
      prerequisiteRepo: '~/sites/requestindexing.com',
    },
    visionOwns: [
      'Single-purpose indexing UX: is my page indexed, why not, and what to do next',
      'First Site report, hosting-first IndexNow setup, sitemaps, recovery, watched URLs, and allowance copy',
    ],
    visionRejects: [
      'Underlying sync/storage/submission/MCP engine (belongs in gscdump.com)',
      'Crawler observability, LLM citation tracking, llms.txt injection, or generic Ahrefs-style SEO suites',
    ],
    routes: [
      { slug: 'overview', label: 'Dashboard overview', pathTemplate: '/pro/dashboard' },
      { slug: 'sites', label: 'Sites list', pathTemplate: '/pro/dashboard/sites' },
      { slug: 'indexing-hub', label: 'Indexing hub', pathTemplate: '/pro/dashboard/indexing' },
      { slug: 'site-home', label: 'Site home / First Site report', pathTemplate: '/pro/dashboard/sites/{siteId}' },
      { slug: 'site-indexing', label: 'Site indexing', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing' },
      { slug: 'site-urls', label: 'Indexing URLs', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/urls' },
      { slug: 'site-sitemaps', label: 'Sitemaps', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/sitemaps' },
      { slug: 'site-recovery', label: 'Recovery', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/recovery' },
      { slug: 'site-watched', label: 'Watched URLs', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/watched' },
      { slug: 'site-submit', label: 'Submit URLs', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/submit' },
      { slug: 'site-indexnow', label: 'IndexNow', pathTemplate: '/pro/dashboard/sites/{siteId}/indexing/indexnow' },
      { slug: 'site-gsc', label: 'Search Console', pathTemplate: '/pro/dashboard/sites/{siteId}/search-console' },
      { slug: 'integrations', label: 'Integrations', pathTemplate: '/pro/dashboard/integrations' },
      { slug: 'settings', label: 'Site settings', pathTemplate: '/pro/dashboard/sites/{siteId}/settings' },
    ],
  },
}

export function parseProductId(value: string | undefined): ProductId | undefined {
  if (!value)
    return undefined
  const normalized = value.trim().toLowerCase()
  if ((PRODUCT_IDS as readonly string[]).includes(normalized))
    return normalized as ProductId
  return undefined
}

export function resolveProductRoutes(product: ProductSpec, siteId?: string): Array<{ slug: string, label: string, url: string }> {
  const token = siteId ? encodeURIComponent(siteId) : '<siteId>'
  return product.routes.map(route => ({
    slug: route.slug,
    label: route.label,
    url: `${product.origin}${route.pathTemplate.replace('{siteId}', token)}`,
  }))
}
