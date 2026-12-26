import { MermaidMarkdown, MermaidPlugin } from 'vitepress-plugin-mermaid'
import { noteVisits } from '../visits.mjs'

export default {
  title: 'Notes',
  description: 'Reports and diagrams',
  srcDir: '.content',
  cleanUrls: true,
  ignoreDeadLinks: true,
  markdown: { html: false, config: MermaidMarkdown },
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'All notes', link: '/' },
    ],
    outline: 'deep',
  },
  vite: {
    plugins: [
      MermaidPlugin({ securityLevel: 'strict' }),
      noteVisits(),
    ],
    optimizeDeps: {
      include: ['mermaid'],
    },
    server: {
      strictPort: true,
      allowedHosts: ['notes.localhost'],
    },
    build: {
      // Each npm package becomes its own chunk, so the entry chunk shrinks
      // from 676 kB to a few vendor chunks that cache independently. Mermaid
      // is the exception: its hash-suffixed dist files are the lazy dynamic
      // entries for each diagram and layout, and re-homing them with
      // manualChunks merges them into one static chunk that loads on every
      // page, so only their static core becomes a chunk. Their ELK layout
      // still ships as one prebundled elkjs module of about 1.5 MB that
      // Rollup cannot split, which is why the warning limit sits at 1600.
      chunkSizeWarningLimit: 1600,
      rollupOptions: {
        output: {
          manualChunks(id, { getModuleInfo } = {}) {
            if (!id.includes('node_modules') || id.endsWith('.css'))
              return
            const tail = id.split(/[/\\]node_modules[/\\]/).pop()
            if (/mermaid|elkjs/.test(tail.split('/')[0]) && /-[A-Z0-9]{8}\.mjs$/.test(tail))
              return
            // Modules Rollup has already shaken to nothing (mermaid's unused
            // d3 tree, vue's re-export barrel) would otherwise force empty
            // one-byte vendor chunks. Leave them to Rollup's placement.
            if (getModuleInfo && !getModuleInfo(id)?.isIncluded)
              return
            const name = tail.startsWith('@')
              ? tail.split('/').slice(0, 2).join('/')
              : tail.split('/')[0]
            // vitepress-plugin-mermaid imports vitepress and vitepress imports
            // the plugin's global component, so separate chunks form an import
            // cycle that Rollup warns about on every build.
            return `vendor/${(name === 'vitepress-plugin-mermaid'
              ? 'vitepress'
              : name).replace(/[^\w-]/g, '-')}`
          },
        },
      },
    },
  },
}
