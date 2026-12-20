import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

// Exercise the installed transitive dependencies without adding them to the root manifest.
const dependency = createRequire(new URL('../node_modules/.pnpm/package.json', import.meta.url))

it('round trips a local package through pacote', async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'kit-pacote-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pacote = dependency('pacote')
  const opts = {
    Arborist: dependency('@npmcli/arborist'),
    cache: join(root, 'cache'),
    ignoreScripts: true,
  }
  const source = join(root, 'source')
  mkdirSync(source)
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }))
  writeFileSync(join(source, 'index.js'), 'module.exports = 42')
  const archive = join(root, 'fixture.tgz')
  await pacote.tarball.file(source, archive, opts)
  await pacote.extract(archive, join(root, 'output'), opts)
  expect(readFileSync(join(root, 'output/index.js'), 'utf8')).toBe('module.exports = 42')
})

it('packages and installs a local node-pre-gyp archive', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'kit-addon-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const cli = dependency.resolve('@mapbox/node-pre-gyp/bin/node-pre-gyp')
  const binding = join(root, 'lib/binding')
  const binary = join(binding, 'addon.node')
  mkdirSync(binding, { recursive: true })
  writeFileSync(binary, 'fixture')
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'fixture',
    version: '1.0.0',
    main: 'index.js',
    binary: {
      module_name: 'addon',
      module_path: './lib/binding',
      host: pathToFileURL(join(root, 'build/stage/')).href,
      package_name: 'addon.tar.gz',
    },
  }))
  const run = (command: string) => execFileSync(process.execPath, [cli, command], {
    cwd: root,
    stdio: 'pipe',
    timeout: 10000,
  })
  run('package')
  rmSync(binding, { recursive: true })
  run('install')
  expect(readFileSync(binary, 'utf8')).toBe('fixture')
})
