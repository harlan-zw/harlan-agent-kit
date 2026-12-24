import { dirname, join } from 'node:path'
import { marked } from 'marked'

function linkDestinations(markdown: string): Set<string> {
  const destinations = new Set<string>()
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== 'link' && token.type !== 'image' && token.type !== 'def')
      return
    if (token.href && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(token.href))
      destinations.add(token.href)
  })
  return destinations
}

function resolveTarget(target: string, source: string, repoRoot: string): string {
  return join(target.startsWith('/')
    ? repoRoot
    : dirname(source), decodeURIComponent(target))
}

export function missingMarkdownLinks(markdown: string, source: string, repoRoot: string, fileExists: (path: string) => boolean): string[] {
  const targets = new Set([
    ...linkDestinations(markdown),
  ].map(href => href.split('#', 1)[0]!).filter(Boolean))
  return [...targets].filter(target => !fileExists(resolveTarget(target, source, repoRoot)))
}

function headingTitles(markdown: string): string[] {
  const titles: string[] = []
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === 'heading')
      titles.push(token.text.replaceAll('`', ''))
  })
  return titles
}

// Matches GitHub's anchors for plain text and inline code headings, including the suffix on repeated ones.
function headingAnchors(titles: readonly string[]): Set<string> {
  const seen = new Map<string, number>()
  return new Set(titles.map((title) => {
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-')
    const count = seen.get(slug) ?? 0
    seen.set(slug, count + 1)
    return count === 0
      ? slug
      : `${slug}-${count}`
  }))
}

/** Reports `#anchor` links and `"Section" in [file](file.md)` references whose heading does not exist. Missing files belong to `missingMarkdownLinks`. */
export function missingMarkdownSections(markdown: string, source: string, repoRoot: string, readLinked: (path: string) => string | undefined): string[] {
  const titlesOf = (target: string): string[] | undefined => {
    if (!target)
      return headingTitles(markdown)
    const linked = target.endsWith('.md')
      ? readLinked(resolveTarget(target, source, repoRoot))
      : undefined
    return linked === undefined
      ? undefined
      : headingTitles(linked)
  }

  const anchors = [
    ...linkDestinations(markdown),
  ].filter((href) => {
    const [target, anchor] = href.split('#', 2) as [string, string?]
    const titles = anchor
      ? titlesOf(target)
      : undefined
    return titles !== undefined && !headingAnchors(titles).has(decodeURIComponent(anchor!))
  })

  const quoted = [
    ...markdown.matchAll(/"([^"\n]+)" in \[[^\]\n]+\]\(([^)#\s]+)\)/g),
  ]
    .filter(([, title, target]) => {
      const titles = titlesOf(target!)
      return titles !== undefined && !titles.includes(title!.replaceAll('`', ''))
    })
    .map(([, title, target]) => `"${title}" in ${target}`)

  return [
    ...anchors,
    ...quoted,
  ]
}
