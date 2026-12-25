import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'

const maxBodyBytes = 2048

/** An empty XDG_STATE_HOME counts as unset, as in the Hook hit log. */
export function visitLogPath(env = process.env, home = homedir()) {
  return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'harlan-agent-kit', 'note-visits.jsonl')
}

/** Agents check pages in headless browsers. Those opens must not count as reading. */
export function visitDevice(userAgent = '') {
  if (!userAgent || /headless/i.test(userAgent))
    return 'agent'
  return /mobi|android/i.test(userAgent)
    ? 'phone'
    : 'desktop'
}

/** `/notes/dir/a%20b.html` becomes `dir/a b`. Other pages return undefined. */
export function noteName(path) {
  if (typeof path !== 'string' || !path.startsWith('/notes/') || !URL.canParse(path, 'http://notes'))
    return
  try {
    return decodeURIComponent(new URL(path, 'http://notes').pathname.slice('/notes/'.length)).replace(/\.(?:html|md)$/, '') || undefined
  }
  catch (error) {
    if (error instanceof URIError)
      return
    throw error
  }
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > maxBodyBytes)
      return
  }
  return body
}

/** Handles one POST whose body is the page path. Only the viewer's own pages may report. */
export function visitHandler(file, now = () => new Date()) {
  return async (request, response) => {
    const reply = (status) => {
      response.statusCode = status
      response.end()
    }
    if (request.method !== 'POST')
      return reply(405)
    if (request.headers['sec-fetch-site'] !== 'same-origin')
      return reply(403)
    const note = noteName(await readBody(request))
    if (!note)
      return reply(400)
    const visit = {
      time: now().toISOString(),
      note,
      device: visitDevice(request.headers['user-agent']),
    }
    await mkdir(dirname(file), { recursive: true })
    await appendFile(file, `${JSON.stringify(visit)}\n`, { mode: 0o600 })
    reply(204)
  }
}

export function noteVisits(file = visitLogPath()) {
  const handle = visitHandler(file)
  return {
    name: 'note-visits',
    configureServer(server) {
      server.middlewares.use('/__visit', (request, response, next) => {
        handle(request, response).catch(next)
      })
    },
  }
}

/** Opens by a person per note name. A missing log means no opens yet. */
export async function readOpens(file, warn = message => process.stderr.write(`${message}\n`)) {
  const text = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT')
      return ''
    throw error
  })
  const opens = new Map()
  let malformed = 0
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const { note, device } = JSON.parse(line)
      if (device !== 'agent')
        opens.set(note, (opens.get(note) ?? 0) + 1)
    }
    catch {
      malformed++
    }
  }
  if (malformed)
    warn(`Skipped ${malformed} malformed lines in ${file}`)
  return opens
}
