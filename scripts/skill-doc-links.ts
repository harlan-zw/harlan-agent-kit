import { dirname, join } from 'node:path'
import { marked } from 'marked'

export function missingMarkdownLinks(markdown: string, source: string, repoRoot: string, fileExists: (path: string) => boolean): string[] {
  const destinations = new Set<string>()
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== 'link' && token.type !== 'image' && token.type !== 'def')
      return
    const [target] = token.href.split('#', 1)
    if (target && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(target))
      destinations.add(target)
  })

  return [...destinations].filter((target) => {
    const base = target.startsWith('/')
      ? repoRoot
      : dirname(source)
    return !fileExists(join(base, decodeURIComponent(target)))
  })
}
