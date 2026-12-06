import type { AgentEvent, AgentTurnRequest } from '../src/agent-provider.ts'
import type { OpencodeServer } from '../src/opencode-provider.ts'
import type { Result } from '../src/result.ts'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { extractJsonObject, jsonOutputInstruction } from '../src/agent-provider.ts'
import { createOpencodeProvider, opencodeAgentEvent, opencodeArguments, opencodeCachedTokensRead } from '../src/opencode-provider.ts'

function request(overrides: Partial<AgentTurnRequest> = {}): AgentTurnRequest {
  return {
    model: 'opencode-go/deepseek-v4-flash',
    outputSchema: { type: 'object' },
    prompt: 'Resolve the conflict.',
    sessionId: null,
    signal: new AbortController().signal,
    workspace: '/tmp/worktree',
    ...overrides,
  }
}

/** One real child process that replays a fixed opencode run. */
function replay(lines: unknown[], options: { exitCode?: number, standardError?: string, failWithSession?: boolean } = {}) {
  const script = `
    const args = process.argv.slice(1)
    if (${options.failWithSession === true} && args.includes('ses_missing00')) {
      process.stderr.write('\\u001B[91mError: \\u001B[0mSession not found')
      process.exit(1)
    }
    process.stdout.write(${JSON.stringify(lines.map(line => `${JSON.stringify(line)}\n`).join(''))})
    process.stderr.write(${JSON.stringify(options.standardError ?? '')})
    process.exit(${options.exitCode ?? 0})
  `
  return (args: string[]) => spawn(process.execPath, ['-e', script, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const items: AgentEvent[] = []
  for await (const event of events)
    items.push(event)
  return items
}

/** A turn server that records every message the provider sends into a session. */
function fakeServer(answer: Result<void, string> = { _tag: 'Ok', value: undefined }, messages: Result<unknown, string> = { _tag: 'Err', error: 'Missing persisted response.' }) {
  const steered: Array<{ sessionId: string, text: string }> = []
  const reads: string[] = []
  let closed = false
  const start = (): Promise<Result<OpencodeServer, string>> => Promise.resolve({
    _tag: 'Ok',
    value: {
      url: 'http://127.0.0.1:4097',
      password: 'turn-password',
      createSession: () => Promise.resolve({ _tag: 'Ok', value: 'ses_abc12345' }),
      readMessages: (sessionId: string) => {
        reads.push(sessionId)
        expect(closed).toBe(false)
        return Promise.resolve(messages)
      },
      steer: (sessionId: string, text: string) => {
        steered.push({ sessionId, text })
        return Promise.resolve(answer)
      },
      close: () => {
        closed = true
      },
    },
  })
  return {
    start,
    steered,
    reads,
    closed: () => closed,
  }
}

const bashLine = {
  type: 'tool_use',
  sessionID: 'ses_abc12345',
  part: {
    type: 'tool',
    tool: 'bash',
    state: {
      status: 'completed',
      input: { command: 'pnpm test' },
      output: 'ok\n',
      metadata: { exit: 0 },
    },
  },
}

const textLine = {
  type: 'text',
  sessionID: 'ses_abc12345',
  part: { type: 'text', text: '```json\n{"outcome":"resolved"}\n```' },
}
const completedLine = {
  type: 'step_finish',
  sessionID: 'ses_abc12345',
  part: { reason: 'stop' },
}

describe('opencodeArguments', () => {
  it('runs the pinned model in the prepared worktree with permissions answered', () => {
    expect(opencodeArguments(request(), 'http://127.0.0.1:4097')).toEqual([
      'run',
      '--server',
      'http://127.0.0.1:4097',
      '--format',
      'json',
      '--auto',
      '--model',
      'opencode-go/deepseek-v4-flash',
    ])
  })

  it('passes the reasoning variant the role pins', () => {
    expect(opencodeArguments(request({ reasoningEffort: 'high' }), 'http://127.0.0.1:4097'))
      .toEqual(expect.arrayContaining(['--model', 'opencode-go/deepseek-v4-flash#high']))
  })

  it('never resumes a saved session, because a resumed run ignores the prepared worktree', () => {
    expect(opencodeArguments(request({ sessionId: 'ses_abc12345' }), 'http://127.0.0.1:4097'))
      .not
      .toContain('--session')
  })
})

describe('attached result recovery', () => {
  it('shares a generated Task identity between the server and client', async () => {
    const server = fakeServer()
    const identities: unknown[] = []
    const provider = createOpencodeProvider({
      startOpencodeServer: async (_workspace, _environment, _paths, taskId) => {
        identities.push(taskId)
        return server.start()
      },
      spawnOpencode: (...input: unknown[]) => {
        identities.push(input[4])
        return replay([textLine, completedLine])(input[0] as string[])
      },
    })
    expect(await collect(provider.runTurn(request()))).toContainEqual({ _tag: 'TurnCompleted' })
    expect(identities).toEqual([
      expect.stringMatching(/^[a-f0-9-]{36}$/),
      identities[0],
    ])
  })
  it('attributes a startup memory failure to the Task budget', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: async () => ({
        _tag: 'Err',
        error: { _tag: 'ResourceLimit', reason: 'The Agent Task exceeded its memory budget.' },
      }),
    })
    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'Failed', reason: 'The Agent Task exceeded its memory budget.', cause: 'resource-limit' },
    ])
  })
  it('reports a closed prompt pipe and releases the turn server', async () => {
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: args => spawn(process.execPath, ['-e', `
        require('node:fs').closeSync(0)
        setInterval(() => {}, 1000)
      `, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    })
    const events = await collect(provider.runTurn(request({
      prompt: 'evidence'.repeat(128_000),
    })))
    expect(events).toEqual([
      {
        _tag: 'Failed',
        reason: expect.stringContaining('The OpenCode prompt delivery failed:'),
      },
    ])
    expect(server.closed()).toBe(true)
  })

  it('delivers a prompt larger than the OS argument limit without truncation', async () => {
    const prompt = 'Large conflict evidence 🐛\n'.repeat(16_000)
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: args => spawn(process.execPath, ['-e', `
        let prompt = ''
        process.stdin.setEncoding('utf8')
        process.stdin.on('data', chunk => { prompt += chunk })
        process.stdin.on('end', () => {
          console.log(JSON.stringify({ type: 'text', sessionID: 'ses_abc12345', part: { type: 'text', text: JSON.stringify({ prompt }) } }))
          console.log(JSON.stringify(${JSON.stringify(completedLine)}))
        })
      `, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
      }),
    })
    const events = await collect(provider.runTurn(request({ prompt })))
    expect(events.at(-1)).toEqual({ _tag: 'TurnCompleted' })
    const answer = events.find(event => event._tag === 'Message')
    expect(answer?._tag === 'Message' && JSON.parse(answer.text).prompt).toBe(`${prompt}\n\n${jsonOutputInstruction({ type: 'object' })}`)
    expect(server.closed()).toBe(true)
  })

  const identity = { sessionID: 'ses_abc12345', messageID: 'msg_current' }
  const start = {
    type: 'step_start',
    sessionID: identity.sessionID,
    part: { id: 'part_start', ...identity, type: 'step-start' },
  }
  const persisted = {
    data: [
      {
        id: 'msg_user',
        type: 'user',
        text: 'Check',
        time: { created: 40 },
      },
      {
        id: identity.messageID,
        type: 'assistant',
        finish: 'stop',
        time: { created: 50, completed: 100 },
        content: [
          { type: 'text', text: '{"outcome":"resolved"}' },
        ],
        tokens: {
          input: 5,
          output: 3,
          reasoning: 1,
          cache: { read: 2, write: 0 },
        },
      },
      {
        id: 'msg_idle',
        type: 'idle',
        outcome: 'succeeded',
        time: { created: 101 },
      },
    ],
    cursor: {},
  }
  const streamedAnswer = { ...identity, type: 'text', text: '{"outcome":"resolved"}' }

  it('delivers the persisted answer when the attached CLI exits before completion events', async () => {
    const server = fakeServer(undefined, { _tag: 'Ok', value: persisted })
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([start]),
    })
    const events = await collect(provider.runTurn(request()))
    expect(events).toEqual([
      { _tag: 'SessionStarted', sessionId: identity.sessionID },
      { _tag: 'Reasoning', text: 'Recovered the completed OpenCode result after its attached stream ended.' },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 7,
          cachedInput: 2,
          cacheWrite: 0,
          output: 3,
          reasoning: 1,
        },
      },
      { _tag: 'TurnCompleted' },
    ])
    expect(server.closed()).toBe(true)
  })

  it('never replays text or token usage already delivered by the stream', async () => {
    const server = fakeServer(undefined, { _tag: 'Ok', value: persisted })
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([
        start,
        { type: 'text', sessionID: identity.sessionID, part: streamedAnswer },
      ]),
    })
    const events = await collect(provider.runTurn(request()))
    expect(events.filter(event => event._tag === 'Message')).toEqual([
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
    ])
    expect(events.at(-1)).toEqual({ _tag: 'TurnCompleted' })
  })

  it('recovers zero stdout events using only its newly created empty session', async () => {
    const server = fakeServer(undefined, { _tag: 'Ok', value: persisted })
    let launched: string[] = []
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: (args) => {
        launched = args
        return replay([])(args)
      },
    })
    const events = await collect(provider.runTurn(request({ sessionId: 'ses_old' })))
    expect(launched[launched.indexOf('--session') + 1]).toBe(identity.sessionID)
    expect(events.filter(event => event._tag === 'SessionStarted')).toEqual([
      { _tag: 'SessionStarted', sessionId: identity.sessionID },
    ])
    expect(events.at(-1)).toEqual({ _tag: 'TurnCompleted' })
  })

  it('does not reconcile an already completed stream', async () => {
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([textLine, completedLine]),
    })
    expect((await collect(provider.runTurn(request()))).at(-1)).toEqual({ _tag: 'TurnCompleted' })
    expect(server.reads).toEqual([])
  })

  it.each([false, true])('never converts a nonzero exit into success with terminal=%s', async (terminal) => {
    const server = fakeServer(undefined, { _tag: 'Ok', value: persisted })
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([
        start,
        textLine,
        ...(terminal
          ? [completedLine]
          : []),
      ], { exitCode: 1 }),
    })
    const events = await collect(provider.runTurn(request()))
    expect(events.at(-1)).toMatchObject({ _tag: 'Failed' })
    expect(events.some(event => event._tag === 'TurnCompleted')).toBe(false)
    expect(server.reads).toEqual([])
  })

  it('rejects a streamed identity from a different session', async () => {
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([
        { ...start, sessionID: 'ses_other' },
      ]),
    })
    expect((await collect(provider.runTurn(request()))).at(-1)).toEqual({ _tag: 'Failed', reason: 'The OpenCode stream returned another session identity.' })
    expect(server.reads).toEqual([])
  })

  it.each(['signal', 'cancel'])('buffers terminal completion until a clean exit when stopped by %s', async (mode) => {
    const controller = new AbortController()
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: () => {
        const child = spawn(process.execPath, ['-e', `
        process.stdout.write(${JSON.stringify(`${JSON.stringify(textLine)}\n${JSON.stringify(completedLine)}\n`)})
        ${mode === 'signal'
          ? 'process.kill(process.pid, \'SIGTERM\')'
          : 'setInterval(() => {}, 1000)'}
      `], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        if (mode === 'cancel')
          child.stdout.once('data', () => controller.abort())
        return child
      },
    })
    const events = await collect(provider.runTurn(request({ signal: controller.signal })))
    expect(events.at(-1)).toMatchObject({ _tag: 'Failed' })
    expect(events.some(event => event._tag === 'TurnCompleted')).toBe(false)
    expect(server.reads).toEqual([])
  })

  it('does not publish a recovered answer when cancellation arrives during the read', async () => {
    const controller = new AbortController()
    const server = fakeServer()
    const provider = createOpencodeProvider({
      startOpencodeServer: async () => {
        const started = await server.start()
        if (started._tag === 'Err')
          return started
        return {
          _tag: 'Ok',
          value: {
            ...started.value,
            readMessages: async () => {
              controller.abort()
              return { _tag: 'Ok', value: persisted }
            },
          },
        }
      },
      spawnOpencode: replay([]),
    })
    const events = await collect(provider.runTurn(request({ signal: controller.signal })))
    expect(events.at(-1)).toEqual({ _tag: 'Failed', reason: 'The OpenCode result read was cancelled.' })
    expect(events.some(event => event._tag === 'TurnCompleted' || event._tag === 'Message')).toBe(false)
    expect(server.closed()).toBe(true)
  })

  it.each([false, true])('recovers completed command activity once with streamed=%s', async (streamed) => {
    const tool = {
      ...bashLine.part,
      id: 'part_check',
      ...identity,
      state: {
        ...bashLine.part.state,
        time: { start: 50, end: 75 },
      },
    }
    const storedTool = {
      type: 'tool',
      id: tool.id,
      name: 'shell',
      time: { created: 50, completed: 75 },
      state: {
        status: 'completed',
        input: tool.state.input,
        content: [
          { type: 'text', text: tool.state.output },
        ],
        metadata: { exit: 0 },
      },
    }
    const messages = {
      data: [
        persisted.data[0],
        {
          ...persisted.data[1],
          content: [storedTool, ...persisted.data[1]!.content!],
        },
        persisted.data[2],
      ],
      cursor: {},
    }
    const server = fakeServer(undefined, { _tag: 'Ok', value: messages })
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay(streamed
        ? [
            start,
            { type: 'tool_use', sessionID: identity.sessionID, part: tool },
          ]
        : []),
    })
    const events = await collect(provider.runTurn(request()))
    expect(events.filter(event => event._tag === 'CommandCompleted')).toEqual([
      {
        _tag: 'CommandCompleted',
        command: 'pnpm test',
        output: 'ok\n',
        exitCode: 0,
      },
    ])
    expect(events.at(-1)).toEqual({ _tag: 'TurnCompleted' })
  })

  it.each([
    {
      name: 'read failure',
      response: { _tag: 'Err', error: 'Read failed.' },
    },
    {
      name: 'unfinished assistant',
      response: {
        _tag: 'Ok',
        value: {
          ...persisted,
          data: [
            persisted.data[0],
            { ...persisted.data[1], finish: undefined },
            persisted.data[2],
          ],
        },
      },
    },
    {
      name: 'another turn',
      response: {
        _tag: 'Ok',
        value: {
          ...persisted,
          data: [
            persisted.data[0],
            { ...persisted.data[1], id: 'msg_old' },
            persisted.data[2],
          ],
        },
      },
    },
    {
      name: 'missing user',
      response: {
        _tag: 'Ok',
        value: {
          ...persisted,
          data: [persisted.data[1], persisted.data[2]],
        },
      },
    },
    {
      name: 'ambiguous user',
      response: {
        _tag: 'Ok',
        value: {
          ...persisted,
          data: [
            ...persisted.data,
            { ...persisted.data[0], id: 'msg_other' },
          ],
        },
      },
    },
  ])('fails explicitly on $name instead of accepting exit zero', async ({ response }) => {
    const server = fakeServer(undefined, response as Result<unknown, string>)
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: replay([start]),
    })
    const events = await collect(provider.runTurn(request()))
    expect(events.at(-1)).toMatchObject({ _tag: 'Failed' })
    expect(events.some(event => event._tag === 'TurnCompleted')).toBe(false)
  })
})

describe('opencodeAgentEvent', () => {
  it('maps a finished shell tool call to its command, output, and exit code', () => {
    expect(opencodeAgentEvent(bashLine)).toEqual({
      _tag: 'CommandCompleted',
      command: 'pnpm test',
      output: 'ok\n',
      exitCode: 0,
    })
  })

  it('maps a failed shell tool call to a non-zero exit code', () => {
    expect(opencodeAgentEvent({
      type: 'tool_use',
      part: {
        type: 'tool',
        tool: 'bash',
        state: {
          status: 'error',
          input: { command: 'pnpm test' },
          error: 'exit 1',
        },
      },
    })).toEqual({
      _tag: 'CommandCompleted',
      command: 'pnpm test',
      output: 'exit 1',
      exitCode: 1,
    })
  })

  it('reads a search tool call as its command line', () => {
    expect(opencodeAgentEvent({
      type: 'tool_use',
      part: {
        type: 'tool',
        tool: 'grep',
        state: {
          status: 'completed',
          input: { pattern: 'stretch' },
          output: 'nuxt.config.ts:4',
        },
      },
    })).toEqual({
      _tag: 'CommandCompleted',
      command: 'grep stretch',
      output: 'nuxt.config.ts:4',
      exitCode: 0,
    })
  })

  it('maps a file edit to a file change', () => {
    expect(opencodeAgentEvent({
      type: 'tool_use',
      part: {
        type: 'tool',
        tool: 'edit',
        state: {
          status: 'completed',
          input: { filePath: 'src/parser.ts' },
        },
      },
    })).toEqual({
      _tag: 'FileChanged',
      changes: [
        { path: 'src/parser.ts', kind: 'update' },
      ],
    })
  })

  it.each(['', 'All green. Work complete.\n\n'])('keeps code fences inside an implemented result with prefix %j', (prefix) => {
    const response = JSON.stringify({
      outcome: 'implemented',
      summary: 'The regression failed before the fix and passed afterwards.',
      pullRequestBody: 'Before:\n```\ncurl -w \'%{http_code} %{redirect_url}\'\n```\nAfter:\n```\n301 /docs/intro\n```',
    })

    expect(opencodeAgentEvent({
      type: 'text',
      part: { text: `${prefix}${response}` },
    }))
      .toEqual({ _tag: 'Message', text: response })
  })

  it('strips the code fence from the final message', () => {
    expect(opencodeAgentEvent(textLine)).toEqual({ _tag: 'Message', text: '{"outcome":"resolved"}' })
  })

  it('reads the Agent percentage from an intermediate progress message', () => {
    expect(opencodeAgentEvent({
      type: 'text',
      part: { type: 'text', text: '▓▓▓░░ 25% next-step (waitlist flow read). Now inspect the runtime.' },
    })).toEqual({
      _tag: 'Progress',
      percent: 25,
      text: 'next-step (waitlist flow read). Now inspect the runtime.',
    })
  })

  it('keeps the final JSON when it follows a quoted progress line', () => {
    expect(opencodeAgentEvent({
      type: 'text',
      part: { type: 'text', text: '▓▓▓░░ 25% quoted evidence\n{"outcome":"resolved"}' },
    })).toEqual({ _tag: 'Message', text: '{"outcome":"resolved"}' })
  })

  it('reports a session error as a turn failure', () => {
    expect(opencodeAgentEvent({
      type: 'error',
      error: {
        name: 'ProviderError',
        data: { message: 'Rate limited.' },
      },
    }))
      .toEqual({ _tag: 'Failed', reason: 'The opencode session failed: Rate limited.' })
  })

  it('completes the turn when the model stops', () => {
    expect(opencodeAgentEvent({
      type: 'step_finish',
      part: { reason: 'stop' },
    })).toEqual({ _tag: 'TurnCompleted' })
  })
})

describe('createOpencodeProvider', () => {
  it('passes local pixel files to OpenCode and deletes them after completion', async () => {
    let path = ''
    const image = {
      mime: 'image/png' as const,
      data: 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAKCAYAAAC0VX7mAAAAF0lEQVR4nGNkoDIYNZByMGog5YDqBgIAFJEAC2Vie2MAAAAASUVORK5CYII=',
      label: 'Before: diagram',
      source: 'https://github.com/user-attachments/assets/a',
    }
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      spawnOpencode: (args) => {
        path = args[args.indexOf('--file') + 1]!
        const script = 'const fs = require("node:fs"); if (fs.readFileSync(process.argv[1]).toString("base64") !== process.argv[2]) process.exit(1); process.stdout.write(process.argv[3]);'
        return spawn(process.execPath, [
          '-e',
          script,
          path,
          image.data,
          `${JSON.stringify(textLine)}\n`,
        ], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      },
    })
    expect(await collect(provider.runTurn(request({
      media: [image],
    })))).toContainEqual({ _tag: 'Message', text: '{"outcome":"resolved"}' })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to launch without the isolated worker configuration', async () => {
    const provider = createOpencodeProvider({
      environment: { HOME: '/missing/worker-controller' },
    })

    expect(await collect(provider.runTurn(request({
      workspace: process.cwd(),
    }))))
      .toEqual([
        {
          _tag: 'Failed',
          reason: expect.stringContaining('The Agent worker isolation failed:'),
          cause: 'sandbox-setup',
        },
      ])
  })

  it('starts OpenCode with the prepared Agent environment', async () => {
    let launchedEnvironment: NodeJS.ProcessEnv | undefined
    const environment = { PATH: '/bin', OPENCODE_CONFIG_CONTENT: '{"instructions":["/global/AGENTS.md"]}' }
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      environment,
      spawnOpencode: (args, workspace, receivedEnvironment) => {
        launchedEnvironment = receivedEnvironment
        return replay([textLine])(args)
      },
    })

    await collect(provider.runTurn(request()))

    expect(launchedEnvironment).toEqual({ ...environment, OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: 'turn-password' })
  })

  it('keeps repository values out of controller launch configuration', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'opencode-env-'))
    await writeFile(join(workspace, '.env'), 'NUXTSEO_TOKEN=from-repo\n')
    let launchedEnvironment: NodeJS.ProcessEnv | undefined
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      environment: { PATH: '/bin', HOME: '/home/agent' },
      spawnOpencode: (args, _workspace, receivedEnvironment) => {
        launchedEnvironment = receivedEnvironment
        return replay([textLine])(args)
      },
    })

    await collect(provider.runTurn(request({ workspace, taskId: 'owner/site:daily-checkin:2026-09-15T07:00:00.000Z' })))

    expect(launchedEnvironment).toEqual({
      PATH: '/bin',
      HOME: '/home/agent',
      OPENCODE_SERVER_USERNAME: 'opencode',
      OPENCODE_SERVER_PASSWORD: 'turn-password',
    })
  })

  it('reports the session before the events it produced', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      spawnOpencode: replay([bashLine, textLine, completedLine]),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      {
        _tag: 'CommandCompleted',
        command: 'pnpm test',
        output: 'ok\n',
        exitCode: 0,
      },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      { _tag: 'TurnCompleted' },
    ])
  })

  it('fails the turn with the reported error when the run exits non-zero', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      spawnOpencode: replay([], { exitCode: 1, standardError: 'Error: No such model' }),
    })

    expect(await collect(provider.runTurn(request())))
      .toEqual([
        { _tag: 'Failed', reason: 'The opencode session failed: No such model' },
      ])
  })

  it('starts a fresh session even when one was saved', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      spawnOpencode: replay([textLine, completedLine], { failWithSession: true }),
    })

    expect(await collect(provider.runTurn(request({ sessionId: 'ses_missing00' })))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      { _tag: 'TurnCompleted' },
    ])
  })

  it('stops a run that goes silent, so its task can retry', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      idleTimeoutMilliseconds: 1_000,
      // A run that prints its session, then hangs without exiting.
      spawnOpencode: () => spawn(process.execPath, ['-e', `
        process.stdout.write(${JSON.stringify(`${JSON.stringify({ type: 'step_start', sessionID: 'ses_abc12345' })}\n`)})
        setInterval(() => {}, 1000)
      `], {
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      { _tag: 'Failed', reason: 'The opencode session stopped sending output.' },
    ])
  })

  it('fails a terminal stream when its process never exits successfully', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      idleTimeoutMilliseconds: 1_000,
      spawnOpencode: () => spawn(process.execPath, ['-e', `
        process.stdout.write(${JSON.stringify([
          `${JSON.stringify(textLine)}\n`,
          `${JSON.stringify({
            type: 'step_finish',
            sessionID: 'ses_abc12345',
            part: { reason: 'stop' },
          })}\n`,
        ].join(''))})
        setInterval(() => {}, 1000)
      `], {
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      { _tag: 'Failed', reason: 'The opencode session stopped sending output.' },
    ])
  })
})

describe('extractJsonObject', () => {
  it('takes the object out of a fenced block', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toBe('{"a":1}')
  })

  it('takes the object out of surrounding prose', () => {
    expect(extractJsonObject('Here is the result: {"a":1} Done.')).toBe('{"a":1}')
  })

  it('keeps the complete explanation when braces do not contain JSON', () => {
    const response = 'The command was curl -w \'%{http_code} %{redirect_url}\'. No response arrived.'
    expect(extractJsonObject(response)).toBe(response)
  })

  it('returns the text unchanged when it holds no object', () => {
    expect(extractJsonObject('I could not finish.')).toBe('I could not finish.')
  })
})

describe('context budget', () => {
  const stepFinish = (cacheRead: number, reason = 'tool-calls') => ({
    type: 'step_finish',
    sessionID: 'ses_abc12345',
    part: {
      type: 'step-finish',
      reason,
      tokens: {
        input: 12,
        output: 3,
        reasoning: 0,
        cache: { read: cacheRead, write: 0 },
      },
    },
  })

  it('reads the cached context tokens one step reports', () => {
    expect(opencodeCachedTokensRead(stepFinish(160_768))).toBe(160_768)
  })

  it('reads no cached context tokens from a line that reports none', () => {
    expect(opencodeCachedTokensRead(bashLine)).toBe(0)
  })

  it('stops a session that reads more cached context than its budget allows', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      cachedContextBudget: 300,
      spawnOpencode: replay([
        bashLine,
        stepFinish(200),
        stepFinish(200),
        textLine,
      ]),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      {
        _tag: 'CommandCompleted',
        command: 'pnpm test',
        output: 'ok\n',
        exitCode: 0,
      },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 424,
          cachedInput: 400,
          cacheWrite: 0,
          output: 6,
          reasoning: 0,
        },
      },
      { _tag: 'ContextBudgetExhausted', cachedTokensRead: 400 },
    ])
  })

  it('lets a session inside its budget finish and answer', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      cachedContextBudget: 1_000,
      spawnOpencode: replay([
        stepFinish(200),
        textLine,
        stepFinish(200, 'stop'),
      ]),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 424,
          cachedInput: 400,
          cacheWrite: 0,
          output: 6,
          reasoning: 0,
        },
      },
      { _tag: 'TurnCompleted' },
    ])
  })
})

describe('a stopping step over budget', () => {
  it('keeps the answer a finished session already paid for', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: fakeServer().start,
      cachedContextBudget: 300,
      spawnOpencode: replay([
        {
          type: 'text',
          sessionID: 'ses_abc12345',
          part: { type: 'text', text: '{"outcome":"resolved"}' },
        },
        {
          type: 'step_finish',
          sessionID: 'ses_abc12345',
          part: {
            type: 'step-finish',
            reason: 'stop',
            tokens: {
              cache: { read: 500 },
            },
          },
        },
      ]),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 500,
          cachedInput: 500,
          cacheWrite: 0,
          output: 0,
          reasoning: 0,
        },
      },
      { _tag: 'TurnCompleted' },
    ])
  })
})

describe('context budget warning', () => {
  const stepFinish = (cacheRead: number) => ({
    type: 'step_finish',
    sessionID: 'ses_abc12345',
    part: {
      type: 'step-finish',
      reason: 'tool-calls',
      tokens: {
        input: 0,
        output: 0,
        reasoning: 0,
        cache: { read: cacheRead, write: 0 },
      },
    },
  })

  it('asks the session to wrap up once at three quarters of its budget and still stops it at the whole budget', async () => {
    const server = fakeServer()
    const provider = createOpencodeProvider({
      cachedContextBudget: 400,
      startOpencodeServer: server.start,
      spawnOpencode: replay([
        stepFinish(200),
        stepFinish(150),
        stepFinish(20),
        stepFinish(100),
        textLine,
      ]),
    })

    const events = await collect(provider.runTurn(request()))

    expect(server.steered).toEqual([
      {
        sessionId: 'ses_abc12345',
        text: expect.stringContaining('Return your final result now'),
      },
    ])
    expect(events).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      {
        _tag: 'ContextBudgetWarned',
        cachedTokensRead: 350,
        delivery: { _tag: 'Sent' },
      },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 470,
          cachedInput: 470,
          cacheWrite: 0,
          output: 0,
          reasoning: 0,
        },
      },
      { _tag: 'ContextBudgetExhausted', cachedTokensRead: 470 },
    ])
  })

  it('names a warning the session could not receive and lets the session run on', async () => {
    const server = fakeServer({ _tag: 'Err', error: 'The opencode server answered 500.' })
    const provider = createOpencodeProvider({
      cachedContextBudget: 400,
      startOpencodeServer: server.start,
      spawnOpencode: replay([
        stepFinish(350),
        textLine,
        {
          type: 'step_finish',
          sessionID: 'ses_abc12345',
          part: { reason: 'stop' },
        },
      ]),
    })

    expect(await collect(provider.runTurn(request()))).toEqual([
      { _tag: 'SessionStarted', sessionId: 'ses_abc12345' },
      {
        _tag: 'ContextBudgetWarned',
        cachedTokensRead: 350,
        delivery: { _tag: 'Failed', reason: 'The opencode server answered 500.' },
      },
      { _tag: 'Message', text: '{"outcome":"resolved"}' },
      {
        _tag: 'Usage',
        scope: 'Turn',
        usage: {
          _tag: 'Available',
          input: 350,
          cachedInput: 350,
          cacheWrite: 0,
          output: 0,
          reasoning: 0,
        },
      },
      { _tag: 'TurnCompleted' },
    ])
  })

  it('attaches the run to the turn server and stops the server with the run', async () => {
    const server = fakeServer()
    let launched: string[] = []
    const provider = createOpencodeProvider({
      startOpencodeServer: server.start,
      spawnOpencode: (args) => {
        launched = args
        return replay([textLine])(args)
      },
    })

    await collect(provider.runTurn(request()))

    expect(launched).toEqual(expect.arrayContaining(['--server', 'http://127.0.0.1:4097']))
    expect(server.closed()).toBe(true)
  })

  it('fails the turn when its server does not start', async () => {
    const provider = createOpencodeProvider({
      startOpencodeServer: () => Promise.resolve({ _tag: 'Err', error: 'The opencode server exited with code 1.' }),
      spawnOpencode: replay([textLine]),
    })

    expect(await collect(provider.runTurn(request())))
      .toEqual([
        { _tag: 'Failed', reason: 'The opencode session failed: The opencode server exited with code 1.' },
      ])
  })
})
