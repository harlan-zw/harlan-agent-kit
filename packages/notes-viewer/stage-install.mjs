import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'

const [source, target] = process.argv.slice(2)
if (!source || !target) {
  console.error('usage: node stage-install.mjs <source-dir> <target-dir>')
  process.exit(1)
}

const workspaceRoot = resolve(source, '../..')

mkdirSync(join(target, '.vitepress', 'theme'), { recursive: true })
copyFileSync(join(source, 'package.json'), join(target, 'package.json'))
copyFileSync(join(source, 'start.mjs'), join(target, 'start.mjs'))
copyFileSync(join(source, 'visits.mjs'), join(target, 'visits.mjs'))
copyFileSync(join(source, '.vitepress', 'config.mjs'), join(target, '.vitepress', 'config.mjs'))
copyFileSync(join(source, '.vitepress', 'theme', 'index.mjs'), join(target, '.vitepress', 'theme', 'index.mjs'))

// The standalone viewer has no build tools that use the workspace archive patches.
// Keep each tar override with its adapter. pnpm rejects unused patches.
const workspace = parse(readFileSync(join(workspaceRoot, 'pnpm-workspace.yaml'), 'utf8'))
for (const caller of Object.keys(workspace.patchedDependencies ?? {}))
  delete workspace.overrides[`${caller}>tar`]
delete workspace.patchedDependencies
writeFileSync(join(target, 'pnpm-workspace.yaml'), stringify(workspace))

const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
for (const name of Object.keys(manifest.dependencies)) {
  manifest.dependencies[name] = JSON.parse(readFileSync(join(source, 'node_modules', name, 'package.json'), 'utf8')).version
}
writeFileSync(join(target, 'package.json'), JSON.stringify(manifest, null, 2))
