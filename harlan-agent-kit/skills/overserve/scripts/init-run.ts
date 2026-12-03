// Pure planner + CLI to scaffold an overserve run directory and scorecard note.

import type { ProductId, ProductSpec } from './products.ts'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseProductId, PRODUCT_IDS, PRODUCTS, resolveProductRoutes } from './products.ts'

export interface InitRunArgs {
  product: ProductId
  domain: string
  user: string
  userId?: string
  siteId?: string
  date: string
  scratchRoot: string
  notesRoot: string
}

export interface RunManifest {
  schemaVersion: 1
  product: ProductId
  productName: string
  repoPath: string
  domain: string
  siteUrl: string
  user: string
  userId: string | null
  siteId: string | null
  date: string
  runDir: string
  notePath: string
  adminAuthNote: string
  impersonation: ProductSpec['impersonation'] & { resolvedStartUrl?: string }
  visionOwns: readonly string[]
  visionRejects: readonly string[]
  routes: Array<{ slug: string, label: string, url: string }>
}

export type InitPlanResult
  = | {
    _tag: 'Ok'
    runDir: string
    notePath: string
    manifest: RunManifest
    dossierMarkdown: string
    scorecardMarkdown: string
  }
  | { _tag: 'Err', message: string }

export const INIT_USAGE = `init-run.ts --product <nuxtseo|gscdump|requestindexing> --domain <domain> --user <handle> [options]

Options:
  --product <id>        Required. One of: ${PRODUCT_IDS.join(', ')}
  --domain <host>       Required. Customer site hostname or URL (e.g. example.com)
  --user <handle>       Required. Customer handle or name slug
  --user-id <id>        Optional. Product user ID (e.g. u_... on gscdump)
  --site-id <id>        Optional. Product site ID / publicId (e.g. s_... on nuxtseo)
  --date <YYYY-MM-DD>   Optional. Defaults to today (UTC)
  --scratch-root <dir>  Optional. Defaults to ~/scratch/overserve
  --notes-root <dir>    Optional. Defaults to ~/notes
`

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function sanitizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function normalizeDomain(input: string): { _tag: 'Ok', domain: string, siteUrl: string } | { _tag: 'Err', message: string } {
  const trimmed = input.trim()
  if (!trimmed)
    return { _tag: 'Err', message: 'Domain cannot be empty.' }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(withScheme)
    if (!parsed.hostname || !parsed.hostname.includes('.'))
      return { _tag: 'Err', message: `Invalid domain: ${input}` }
    const domain = parsed.hostname.toLowerCase()
    return { _tag: 'Ok', domain, siteUrl: `${parsed.protocol}//${parsed.host}` }
  }
  catch {
    return { _tag: 'Err', message: `Invalid domain URL: ${input}` }
  }
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  if (index === -1)
    return undefined
  const next = argv[index + 1]
  if (!next || next.startsWith('--'))
    return undefined
  return next
}

export function parseInitArgs(
  argv: readonly string[],
  defaults: { today: string, scratchRoot: string, notesRoot: string },
): { _tag: 'Ok', args: InitRunArgs } | { _tag: 'Err', message: string } {
  const productRaw = readFlag(argv, '--product')
  const product = parseProductId(productRaw)
  if (!product)
    return { _tag: 'Err', message: `Invalid or missing --product. Expected one of: ${PRODUCT_IDS.join(', ')}.` }

  const domain = readFlag(argv, '--domain')
  if (!domain)
    return { _tag: 'Err', message: 'Missing required --domain.' }

  const user = readFlag(argv, '--user')
  if (!user || !sanitizeSlug(user))
    return { _tag: 'Err', message: 'Missing required --user.' }

  const date = readFlag(argv, '--date') ?? defaults.today
  if (!DATE_RE.test(date))
    return { _tag: 'Err', message: `Invalid --date "${date}". Use YYYY-MM-DD.` }

  return {
    _tag: 'Ok',
    args: {
      product,
      domain,
      user: user.trim(),
      userId: readFlag(argv, '--user-id')?.trim(),
      siteId: readFlag(argv, '--site-id')?.trim(),
      date,
      scratchRoot: readFlag(argv, '--scratch-root') ?? defaults.scratchRoot,
      notesRoot: readFlag(argv, '--notes-root') ?? defaults.notesRoot,
    },
  }
}

function buildDossierTemplate(manifest: RunManifest): string {
  return `# User Persona Dossier: ${manifest.user} (${manifest.domain})

Product: **${manifest.productName}**
Date: ${manifest.date}
Site URL: ${manifest.siteUrl}
User ID: \`${manifest.userId ?? '<fill from Stage 1>'}\`
Site ID: \`${manifest.siteId ?? '<fill from Stage 1>'}\`

> Fill this dossier in Stage 1 from read-only admin data BEFORE starting Subagent A.
> Keep it strictly factual about the customer (no internal code bugs or live-crawl findings).

## 1. Who they are (inferred)
- **Role / business type:** <solo dev / agency / small business / content publisher>
- **SEO skill level:** <New to it / Know the basics / Pro>
- **Primary market and language:** <country / locale>
- **Site count:** <connected vs available properties>
- **Plan / stage:** <Free / Trial / Pro + signup date>

## 2. What they are trying to do
- **Stated goals / About-you answers:** <paste exact onboarding answers or notes>
- **Observed workflow:** <web UI vs MCP (Claude/ChatGPT/Codex) vs CLI vs API>
- **Recent activity:** <last login, recent crawls/syncs, pages/tools used>

## 3. Known customer-visible friction (from account logs)
- <e.g. failed jobs, sync errors, empty rows, support/feedback messages>

## 4. Questions this user cares about today
1. <Primary question they expect ${manifest.productName} to answer>
2. <Secondary question>
3. <What would make them trust and keep using the product>
`
}

function buildScorecardTemplate(manifest: RunManifest): string {
  return `# ${manifest.domain} Over-Serve Audit (${manifest.productName}, ${manifest.date})

- **Product:** \`${manifest.product}\` (${manifest.repoPath})
- **Customer:** ${manifest.user} (User \`${manifest.userId ?? '<userId>'}\`)
- **Site:** \`${manifest.domain}\` (\`${manifest.siteId ?? '<siteId>'}\`)
- **Evidence folder:** \`${manifest.runDir}\`

## 1. Account Inventory & Persona Summary
- **Persona:** <role, SEO level, locale, site count, primary goal>
- **Account health:** <sync/crawl state, failed jobs, connected sources>

## 2. Impersonated Walkthrough (Subagent A)
- **Evidence:** \`${manifest.runDir}/roleplay/REPORT.md\`
- **Top trust risks:**
  - 
- **Count / data contradictions:**
  - 
- **Likely support questions:**
  - 

## 3. Independent Live-Site Crawl (Subagent B)
- **Evidence:** \`${manifest.runDir}/crawl/REPORT.md\`

| # | Site issue | Severity | Surfaced by ${manifest.productName}? | In VISION.md? |
| --- | --- | --- | --- | --- |
| 1 | | High | Yes / No | Yes / Sibling / No |
| 2 | | High | Yes / No | Yes / Sibling / No |
| 3 | | Med | Yes / No | Yes / Sibling / No |

## 4. Product PRs Opened (Fleet-Wide Fixes)
| Defect / Gap | Owning Repo | PR | Regression Test | Verified on Customer |
| --- | --- | --- | --- | --- |
| | ${manifest.repoPath} | # | ✅ / ⏳ | ✅ / ⏳ |

## 5. Account Changes Applied (Reversible Log)
| Timestamp (UTC) | Field / Action | Before | After | Reversible via |
| --- | --- | --- | --- | --- |
| | | | | |

## 6. Outreach Status
- [ ] Impersonated post-fix UI check passed
- [ ] Draft email shown to Harlan and approved
- [ ] Email sent and \`~/notes/overserve-tracker.md\` updated
`
}

export function planRunInit(args: InitRunArgs): InitPlanResult {
  const normalized = normalizeDomain(args.domain)
  if (normalized._tag === 'Err')
    return normalized

  const product = PRODUCTS[args.product]
  const domainSlug = sanitizeSlug(normalized.domain)
  const userSlug = sanitizeSlug(args.user)
  const runSlug = `${args.product}-${domainSlug}-${args.date}`
  const runDir = join(args.scratchRoot, runSlug)
  const notePath = join(args.notesRoot, `${args.product}-${domainSlug}-overserve-${args.date}.md`)

  const impersonation: RunManifest['impersonation']
    = product.impersonation._tag === 'RedirectCookie'
      ? {
          ...product.impersonation,
          resolvedStartUrl: product.impersonation.startUrlTemplate.replace(
            '{userId}',
            args.userId ? encodeURIComponent(args.userId) : '<userId>',
          ),
        }
      : product.impersonation._tag === 'AdminViewPost'
        ? {
            ...product.impersonation,
            resolvedStartUrl: product.impersonation.endpointTemplate.replace(
              '{userId}',
              args.userId ? encodeURIComponent(args.userId) : '<u_publicId>',
            ),
          }
        : { ...product.impersonation }

  const manifest: RunManifest = {
    schemaVersion: 1,
    product: product.id,
    productName: product.name,
    repoPath: product.repoPath,
    domain: normalized.domain,
    siteUrl: normalized.siteUrl,
    user: userSlug ? args.user : normalized.domain,
    userId: args.userId ?? null,
    siteId: args.siteId ?? null,
    date: args.date,
    runDir,
    notePath,
    adminAuthNote: product.adminAuthNote,
    impersonation,
    visionOwns: product.visionOwns,
    visionRejects: product.visionRejects,
    routes: resolveProductRoutes(product, args.siteId),
  }

  return {
    _tag: 'Ok',
    runDir,
    notePath,
    manifest,
    dossierMarkdown: buildDossierTemplate(manifest),
    scorecardMarkdown: buildScorecardTemplate(manifest),
  }
}

export async function executeRunInit(plan: Extract<InitPlanResult, { _tag: 'Ok' }>): Promise<{ noteCreated: boolean }> {
  await mkdir(join(plan.runDir, 'roleplay'), { recursive: true })
  await mkdir(join(plan.runDir, 'crawl', 'probes'), { recursive: true })
  await writeFile(join(plan.runDir, 'run-manifest.json'), `${JSON.stringify(plan.manifest, null, 2)}\n`, 'utf8')

  const dossierPath = join(plan.runDir, 'dossier.md')
  if (!existsSync(dossierPath))
    await writeFile(dossierPath, plan.dossierMarkdown, 'utf8')

  const noteExists = existsSync(plan.notePath)
  if (!noteExists) {
    await mkdir(join(plan.notePath, '..'), { recursive: true })
    await writeFile(plan.notePath, plan.scorecardMarkdown, 'utf8')
  }

  return { noteCreated: !noteExists }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(INIT_USAGE)
    return
  }

  const parsed = parseInitArgs(argv, {
    today: new Date().toISOString().slice(0, 10),
    scratchRoot: join(homedir(), 'scratch', 'overserve'),
    notesRoot: join(homedir(), 'notes'),
  })
  if (parsed._tag === 'Err') {
    process.stderr.write(`${parsed.message}\n\n${INIT_USAGE}`)
    process.exitCode = 1
    return
  }

  const plan = planRunInit(parsed.args)
  if (plan._tag === 'Err') {
    process.stderr.write(`${plan.message}\n`)
    process.exitCode = 1
    return
  }

  const { noteCreated } = await executeRunInit(plan)
  process.stdout.write(`${JSON.stringify({
    runDir: plan.runDir,
    manifestPath: join(plan.runDir, 'run-manifest.json'),
    dossierPath: join(plan.runDir, 'dossier.md'),
    notePath: plan.notePath,
    noteCreated,
    impersonation: plan.manifest.impersonation,
    routeCount: plan.manifest.routes.length,
  }, null, 2)}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  })
}
