import type { AddressInfo } from 'node:net'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readOpens, visitHandler } from './visits.mjs'

const phone = 'Mozilla/5.0 (Linux; Android 16; Pixel 10 Pro) Chrome/150.0 Mobile Safari/537.36'
const desktop = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0 Safari/537.36'
const headless = 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/150.0 Safari/537.36'

let directory: string
let file: string
let server: ReturnType<typeof createServer>

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'note-visits-'))
  file = join(directory, 'state', 'note-visits.jsonl')
  const handle = visitHandler(file, () => new Date('2026-12-26T00:00:00Z'))
  server = createServer((request, response) => void handle(request, response))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
})

afterEach(async () => {
  await new Promise(resolve => server.close(resolve))
  await rm(directory, { recursive: true, force: true })
})

function open(path: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, {
    method: 'POST',
    body: path,
    headers: { 'sec-fetch-site': 'same-origin', 'user-agent': desktop, ...headers },
  }).then(response => response.status)
}

it('counts opens by people and leaves out headless agents', async () => {
  expect(await open('/notes/weekly/a%20plan', { 'user-agent': phone })).toBe(204)
  expect(await open('/notes/weekly/a%20plan.html')).toBe(204)
  expect(await open('/notes/weekly/a%20plan', { 'user-agent': headless })).toBe(204)

  expect(await readOpens(file)).toEqual(new Map([
    ['weekly/a plan', 2],
  ]))
  const devices = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line).device)
  expect(devices).toEqual(['phone', 'desktop', 'agent'])
})

it('records nothing for another site, the home page, or a broken path', async () => {
  expect(await open('/notes/plan', { 'sec-fetch-site': 'cross-site' })).toBe(403)
  expect(await open('/')).toBe(400)
  expect(await open('/notes/%E0%A4%A')).toBe(400)
  expect(await open(`/notes/${'a'.repeat(3000)}`)).toBe(400)

  expect(await readOpens(file)).toEqual(new Map())
})

it('reports a malformed line and keeps the other opens', async () => {
  await open('/notes/plan')
  await appendFile(file, '{"note":"pl\n')
  const warnings: string[] = []

  expect(await readOpens(file, message => warnings.push(message))).toEqual(new Map([
    ['plan', 1],
  ]))
  expect(warnings).toEqual([`Skipped 1 malformed lines in ${file}`])
})
