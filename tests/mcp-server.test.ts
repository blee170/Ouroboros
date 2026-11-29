import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CONDUCTOR_SYSTEM_PROMPT } from '../src/main/claude-launcher'

/** The test runner's env without a Claude Code inbox: run inside a Claude session, the server would register that session's inbox. */
const childEnv = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE_CODE_MESSAGING_'))) as Record<string, string>

const script = resolve(__dirname, '../out/main/mcp-server.js')
const skillsDir = resolve(__dirname, '../resources/skills')

/** What each skill says: the Conductor prompt's own text, copied verbatim (editing one fails here until both agree). */
function conductorText(): Record<string, string> {
  const lines = CONDUCTOR_SYSTEM_PROMPT.split('\n')
  const line = (start: string): string => {
    const found = lines.filter((l) => l.startsWith(start))
    expect(found, start).toHaveLength(1)
    return found[0]
  }
  const from = CONDUCTOR_SYSTEM_PROMPT.indexOf('\n## Full pipeline, for large or risky work') + 1
  const to = CONDUCTOR_SYSTEM_PROMPT.indexOf('\n\n## Rules\n')
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return {
    pipeline: CONDUCTOR_SYSTEM_PROMPT.slice(from, to),
    'owner-action': [line('- task_create / task_claim / task_update / task_list'), line("- When a worker needs the owner's OK")].join('\n'),
    checkpoints: [line('- create_checkpoint / list_checkpoints / restore_checkpoint / delete_checkpoint'), line('- Human gates:')].join('\n')
  }
}

/** A SKILL.md's text after its frontmatter, line endings as written in this repo. */
function skillBody(text: string): string {
  const lf = text.replace(/\r\n/g, '\n')
  expect(lf.startsWith('---\n')).toBe(true)
  return lf.slice(lf.indexOf('\n---\n', 3) + 5).trim()
}

type Rpc = { id?: number; result?: Record<string, any>; error?: { code: number; message: string } } // eslint-disable-line @typescript-eslint/no-explicit-any

/** A raw protocol 2026-07-28 client, as interactive Claude Code speaks it: every request carries the _meta envelope. */
function modernClient(env: Record<string, string>) {
  const child = spawn(process.execPath, [script], { env, stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = new Map<number, (m: Rpc) => void>()
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buf += chunk
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      const m = line ? (JSON.parse(line) as Rpc) : undefined
      if (m?.id !== undefined) waiting.get(m.id)?.(m)
    }
  })
  let next = 0
  /** tasks=false: a client that did not declare the MCP Tasks extension on this request */
  const request = (method: string, params: Record<string, unknown> = {}, tasks = true): Promise<Rpc> =>
    new Promise((done) => {
      const id = ++next
      waiting.set(id, done)
      const _meta = {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'claude-code', version: '2.1.332' },
        'io.modelcontextprotocol/clientCapabilities': tasks ? { extensions: { 'io.modelcontextprotocol/tasks': {} } } : {}
      }
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta } }) + '\n')
    })
  return { request, close: () => child.kill() }
}

describe('bundled mcp server', () => {
  it.skipIf(!existsSync(script))('is a single self-contained file (no relative requires, no node_modules)', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(script, 'utf8')
    expect(src).not.toMatch(/require\("\.\//)
    expect(src).not.toMatch(/require\("@modelcontextprotocol/)
    expect(src).not.toMatch(/require\("zod"\)/)
  })

  it.skipIf(!existsSync(script))('exposes the conductor tools and proxies them to the json api', async () => {
    const calls: Array<{ method: string; url: string; body: string }> = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        calls.push({ method: req.method ?? '', url: req.url ?? '', body })
        if (req.headers['x-ourob' + 'oros-token'] !== 'tok') {
          res.writeHead(401).end('{"error":"unauthorized"}')
          return
        }
        res.setHeader('content-type', 'application/json')
        if (req.url === '/api/agents' && req.method === 'GET') res.end(JSON.stringify({ agents: [{ id: 'me', title: 'Conductor' }, { id: 'a1', title: 'A' }] }))
        else if (req.url?.startsWith('/api/agents/a1/output')) res.end(JSON.stringify({ output: 'hello\nworld' }))
        else if (req.url === '/api/agents/a1/prompt') res.end(JSON.stringify({ ok: true }))
        else if (req.url === '/api/agents' && req.method === 'POST') res.end(JSON.stringify({ id: 'new1' }))
        else if (req.url === '/api/agents/a1' && req.method === 'PATCH') res.end(JSON.stringify({ ok: true }))
        else if (req.url?.startsWith('/api/tidy')) res.end(JSON.stringify({ candidates: [{ id: 'a1', title: 'A', reason: 'reported, done for 6 min' }], removed: 0 }))
        else if (req.url?.startsWith('/api/agents/a1/changes')) res.end(JSON.stringify({ repo: true, files: [{ path: 'x.ts', status: 'M', added: 1, deleted: 0 }] }))
        else if (req.url === '/api/agents/a1/checkpoints' && req.method === 'POST') res.end(JSON.stringify({ ok: true, checkpoint: { id: '1700000000000-abcd', label: 'before implement' } }))
        else if (req.url === '/api/agents/a1/checkpoints' && req.method === 'GET') res.end(JSON.stringify({ ok: true, checkpoints: [] }))
        else if (req.url === '/api/agents/a1/checkpoints/1700000000000-abcd/restore' && req.method === 'POST') res.end(JSON.stringify({ ok: true }))
        else if (req.url === '/api/agents/a1/checkpoints/1700000000000-abcd' && req.method === 'DELETE') res.end(JSON.stringify({ ok: true, id: '1700000000000-abcd' }))
        else if (req.url === '/api/tasks' && req.method === 'POST') res.end(JSON.stringify({ ok: true, task: { id: 'T1', title: 'plan', state: 'todo' } }))
        else if (req.url === '/api/tasks/T1/claim' && req.method === 'POST') res.end(JSON.stringify({ ok: true, task: { id: 'T1', state: 'doing', owner: 'a1' } }))
        else if (req.url === '/api/tasks/T1' && req.method === 'PATCH') res.writeHead(400).end(JSON.stringify({ ok: false, error: 'done needs a result: what was done and how it was checked' }))
        else if (req.url?.startsWith('/api/tasks') && req.method === 'GET') res.end(JSON.stringify({ text: '1 tasks: 0 todo · 1 doing · 0 blocked · 0 done · 0 dropped\nT1 [doing] plan · owner: A', tasks: [] }))
        else if (req.url === '/api/tickets/import' && req.method === 'POST') res.end(JSON.stringify({ ok: true, text: 'Tickets from drafts: 2 created, 0 updated, 0 unchanged.' }))
        else res.writeHead(404).end('{"error":"nf"}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [script],
      env: { ...childEnv(), OUROBOROS_URL: `http://127.0.0.1:${port}`, OUROBOROS_TOKEN: 'tok', OUROBOROS_SELF_ID: 'me', OUROBOROS_SKILLS_DIR: skillsDir } as Record<string, string>
    })
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(transport)
    // a 2025-era client (Codex, Gemini, Grok) gets the capabilities it always had: no skills
    expect(client.getServerCapabilities()?.extensions).toBeUndefined()
    expect(client.getServerCapabilities()?.resources).toBeUndefined()
    const tools = await client.listTools()
    expect(tools.tools.map((t) => t.name).sort()).toEqual(['ack', 'ask_owner', 'browser_bookmarks', 'browser_click', 'browser_links', 'browser_list', 'browser_navigate', 'browser_open', 'browser_read', 'browser_screenshot', 'browser_type', 'check_inbox', 'connect_agents', 'create_agent', 'create_checkpoint', 'delete_checkpoint', 'fire_handoff', 'get_changes', 'handoff_to_grok_bot', 'list_agents', 'list_checkpoints', 'list_grok_bots', 'list_handoffs', 'list_roles', 'owner_words', 'post_discord', 'read_output', 'relay_owner_words', 'remove_agent', 'remove_handoff', 'restore_checkpoint', 'send_message', 'send_prompt', 'set_board_tools', 'set_note', 'task_claim', 'task_create', 'task_import_tickets', 'task_list', 'task_update', 'tidy_board', 'wait_for_agents'])
    // the title limit is in the schema the model reads, so it is not found out by a refused call
    for (const name of ['task_create', 'task_update']) {
      const props = (tools.tools.find((t) => t.name === name)!.inputSchema as { properties: Record<string, { description?: string; maxLength?: number }> }).properties
      expect(props.title.maxLength).toBe(120)
      expect(props.title.description).toContain('120 characters')
    }

    const list = await client.callTool({ name: 'list_agents', arguments: {} })
    const listText = (list.content as Array<{ text: string }>)[0].text
    expect(JSON.parse(listText)).toEqual([{ id: 'me', title: 'Conductor', self: true }, { id: 'a1', title: 'A', self: false }])

    const out = await client.callTool({ name: 'read_output', arguments: { agent_id: 'a1', lines: 5 } })
    expect((out.content as Array<{ text: string }>)[0].text).toBe('hello\nworld')

    await client.callTool({ name: 'send_prompt', arguments: { agent_id: 'a1', text: 'go' } })
    expect(calls.find((c) => c.url === '/api/agents/a1/prompt')?.body).toBe('{"text":"go"}')

    const self = await client.callTool({ name: 'send_prompt', arguments: { agent_id: 'me', text: 'loop' } })
    expect(self.isError).toBe(true)

    const created = await client.callTool({ name: 'create_agent', arguments: { cwd: '/tmp', prompt: 'hi', engine: 'codex', light_mcp: true } })
    expect((created.content as Array<{ text: string }>)[0].text).toContain('new1')
    expect(JSON.parse(calls.find((c) => c.url === '/api/agents' && c.method === 'POST')?.body ?? '{}')).toMatchObject({ engine: 'codex', kind: 'claude', report_to: 'me', light_mcp: true })

    const self2 = await client.callTool({ name: 'set_board_tools', arguments: { agent_id: 'me' } })
    expect(self2.isError).toBe(true)
    await client.callTool({ name: 'set_board_tools', arguments: { agent_id: 'a1' } })

    const tidy = await client.callTool({ name: 'tidy_board', arguments: { dry_run: true } })
    expect((tidy.content as Array<{ text: string }>)[0].text).toContain('reported, done for 6 min')
    expect(calls.find((c) => c.url.startsWith('/api/tidy'))).toMatchObject({ method: 'GET', url: '/api/tidy?minutes=30&dry_run=1' })
    expect(calls.find((c) => c.url === '/api/agents/a1' && c.method === 'PATCH')?.body).toBe('{"board_tools":true,"restart":true}')
    expect(calls.every((c) => c.method !== 'PATCH' || c.url === '/api/agents/a1')).toBe(true)
    const ch = await client.callTool({ name: 'get_changes', arguments: { agent_id: 'a1', diff: true } })
    expect((ch.content as Array<{ text: string }>)[0].text).toContain('x.ts')
    expect(calls.find((c) => c.url.startsWith('/api/agents/a1/changes'))?.url).toBe('/api/agents/a1/changes?diff=1')

    const cpc = await client.callTool({ name: 'create_checkpoint', arguments: { agent_id: 'a1', label: 'before implement' } })
    expect((cpc.content as Array<{ text: string }>)[0].text).toContain('1700000000000-abcd')
    expect(calls.find((c) => c.url === '/api/agents/a1/checkpoints' && c.method === 'POST')?.body).toBe('{"label":"before implement"}')
    await client.callTool({ name: 'list_checkpoints', arguments: { agent_id: 'a1' } })
    expect(calls.some((c) => c.url === '/api/agents/a1/checkpoints' && c.method === 'GET')).toBe(true)
    await client.callTool({ name: 'restore_checkpoint', arguments: { agent_id: 'a1', checkpoint_id: '1700000000000-abcd' } })
    expect(calls.find((c) => c.url === '/api/agents/a1/checkpoints/1700000000000-abcd/restore')?.body).toBe('{"move_head":false}')
    await client.callTool({ name: 'delete_checkpoint', arguments: { agent_id: 'a1', checkpoint_id: '1700000000000-abcd' } })
    expect(calls.some((c) => c.url === '/api/agents/a1/checkpoints/1700000000000-abcd' && c.method === 'DELETE')).toBe(true)

    // the task ledger
    const tc = await client.callTool({ name: 'task_create', arguments: { title: 'plan', deps: [], detail: 'write it' } })
    expect((tc.content as Array<{ text: string }>)[0].text).toContain('"id": "T1"')
    expect(calls.find((c) => c.url === '/api/tasks' && c.method === 'POST')?.body).toBe('{"title":"plan","detail":"write it","deps":[]}')
    await client.callTool({ name: 'task_claim', arguments: { task_id: 'T1', agent_id: 'a1' } })
    expect(calls.find((c) => c.url === '/api/tasks/T1/claim')?.body).toBe('{"agent_id":"a1"}')
    const tu = await client.callTool({ name: 'task_update', arguments: { task_id: 'T1', state: 'done' } })
    expect(tu.isError).toBe(true)
    expect((tu.content as Array<{ text: string }>)[0].text).toContain('done needs a result')
    expect(calls.find((c) => c.url === '/api/tasks/T1' && c.method === 'PATCH')?.body).toBe('{"state":"done"}')
    const tl = await client.callTool({ name: 'task_list', arguments: { owner: 'a1', all: true } })
    expect((tl.content as Array<{ text: string }>)[0].text).toBe('1 tasks: 0 todo · 1 doing · 0 blocked · 0 done · 0 dropped\nT1 [doing] plan · owner: A')
    expect(calls.find((c) => c.url.startsWith('/api/tasks?'))?.url).toBe('/api/tasks?owner=a1&all=1')
    const ti = await client.callTool({ name: 'task_import_tickets', arguments: { feature: 'drafts', agent_id: 'a1' } })
    expect((ti.content as Array<{ text: string }>)[0].text).toBe('Tickets from drafts: 2 created, 0 updated, 0 unchanged.')
    expect(calls.find((c) => c.url === '/api/tickets/import')).toMatchObject({ method: 'POST', body: '{"feature":"drafts","agent_id":"a1"}' })

    await client.close()
    server.close()
  }, 20000)

  it.skipIf(!existsSync(script))('a mail-only server (no board tools) lists the mail tools and sends as the card', async () => {
    const calls: Array<{ method: string; url: string; body: string; self?: string }> = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        calls.push({ method: req.method ?? '', url: req.url ?? '', body, self: String(req.headers['x-ouroboros-self'] ?? '') })
        res.setHeader('content-type', 'application/json')
        if (req.url === '/api/mail' && req.method === 'POST') res.end(JSON.stringify({ ok: true, id: 'M4', to: 'chief' }))
        else if (req.url?.startsWith('/api/mail?') && req.method === 'GET') res.end(JSON.stringify({ count: 0, text: 'No messages.' }))
        else if (req.url === '/api/mail/ask') res.end(JSON.stringify({ ok: true, id: 'D1', answered: false, text: 'pending D1: wait' }))
        else if (req.url === '/api/mail/M4/ack') res.writeHead(404).end(JSON.stringify({ ok: false, error: 'no message M4 in your inbox' }))
        else res.writeHead(404).end('{"error":"nf"}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [script],
      env: { ...childEnv(), OUROBOROS_URL: `http://127.0.0.1:${port}`, OUROBOROS_TOKEN: 'mail-tok', OUROBOROS_SELF_ID: 'w1', OUROBOROS_TOOLS: 'mail' } as Record<string, string>
    })
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(transport)
    expect((await client.listTools()).tools.map((x) => x.name).sort()).toEqual(['ack', 'ask_owner', 'check_inbox', 'owner_words', 'relay_owner_words', 'send_message'])
    const s = await client.callTool({ name: 'send_message', arguments: { to: 'chief', body: 'done: tests pass', kind: 'worker_done' } })
    expect((s.content as Array<{ text: string }>)[0].text).toBe('Sent M4 to chief.')
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/mail', self: 'w1', body: '{"to":"chief","body":"done: tests pass","kind":"worker_done"}' })
    const inbox = await client.callTool({ name: 'check_inbox', arguments: {} })
    expect((inbox.content as Array<{ text: string }>)[0].text).toBe('No messages.')
    expect(calls[1].url).toBe('/api/mail?unread=1')
    const ack = await client.callTool({ name: 'ack', arguments: { id: 'M4' } })
    expect(ack.isError).toBe(true)
    const ask = await client.callTool({ name: 'ask_owner', arguments: { question: 'Ship it?', choices: ['Yes', 'Not yet'] } })
    expect((ask.content as Array<{ text: string }>)[0].text).toBe('pending D1: wait')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/mail/ask', self: 'w1', body: '{"question":"Ship it?","choices":["Yes","Not yet"]}' })
    await client.close()
    server.close()
  }, 20000)

  it.skipIf(!existsSync(script))('runs ask_owner and wait_for_agents in the background for a client that declared MCP Tasks, and blocks for one that did not', async () => {
    const calls: Array<{ method: string; url: string; body: string }> = []
    let answered = false
    let ready = false
    let flaky = false
    const answer = '[owner decision D7] Your question: Ship it?\nAnswer: Yes'
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        calls.push({ method: req.method ?? '', url: req.url ?? '', body })
        res.setHeader('content-type', 'application/json')
        const url = req.url ?? ''
        if (url === '/api/mail/ask' && req.method === 'POST') res.end(JSON.stringify(JSON.parse(body).task ? { ok: true, id: 'D7', task: true } : { ok: true, id: 'D8', answered: true, text: 'answered while waiting' }))
        else if (url === '/api/mail/ask/D7' && req.method === 'GET' && flaky) res.writeHead(503).end(JSON.stringify({ error: 'no window open' }))
        else if (url === '/api/mail/ask/D7' && req.method === 'GET') res.end(JSON.stringify(answered ? { ok: true, state: 'answered', text: answer } : { ok: true, state: 'pending', text: '' }))
        // waiting on every card: the caller ("me", whose own turn ended) is always among the ready ones
        else if (url.startsWith('/api/agents-wait?') && !url.includes('ids=')) res.end(JSON.stringify({ timedOut: false, ready: [{ id: 'me', status: 'done' }, ...(ready ? [{ id: 'a1', status: 'done' }] : [])], pending: [] }))
        else if (url.startsWith('/api/agents-wait?')) res.end(JSON.stringify(ready || !url.endsWith('timeout=0') ? { timedOut: false, ready: [{ id: 'a1', status: 'done' }], pending: [] } : { timedOut: true, ready: [], pending: new URLSearchParams(url.split('?')[1]).get('ids')!.split(',') }))
        else if (url === '/api/agents' && req.method === 'GET') res.end(JSON.stringify({ agents: [{ id: 'me' }, { id: 'a1' }] }))
        else res.writeHead(404).end('{"error":"nf"}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const c = modernClient({ ...childEnv(), OUROBOROS_URL: `http://127.0.0.1:${port}`, OUROBOROS_TOKEN: 'tok', OUROBOROS_SELF_ID: 'me' })
    try {
      const discovered = await c.request('server/discover')
      expect(discovered.result?.capabilities?.extensions).toEqual({ 'io.modelcontextprotocol/tasks': {} })
      const get = (taskId: string) => c.request('tasks/get', { taskId })

      // ask_owner: asked without a wait, then each look reads the question until the owner answers
      const asked = await c.request('tools/call', { name: 'ask_owner', arguments: { question: 'Ship it?' } })
      expect(asked.result).toMatchObject({ resultType: 'task', status: 'working', ttlMs: 86_400_000, pollIntervalMs: 10_000 })
      const askId = asked.result!.taskId as string
      expect(askId).toMatch(/^ask-D7-me$/)
      expect(JSON.parse(calls.find((x) => x.url === '/api/mail/ask')!.body)).toEqual({ question: 'Ship it?', task: true })
      expect((await get(askId)).result).toMatchObject({ resultType: 'complete', taskId: askId, status: 'working' })
      expect((await get(askId)).result?.result).toBeUndefined()
      // a look that fails for a moment (the app restarting) keeps the call running
      flaky = true
      expect((await get(askId)).result).toMatchObject({ status: 'working' })
      flaky = false
      answered = true
      const done = await get(askId)
      expect(done.result).toMatchObject({ status: 'completed', result: { content: [{ type: 'text', text: answer }] } })
      const looks = calls.filter((x) => x.url === '/api/mail/ask/D7').length
      expect((await get(askId)).result).toMatchObject({ status: 'completed', result: { content: [{ type: 'text', text: answer }] } })
      expect(calls.filter((x) => x.url === '/api/mail/ask/D7').length).toBe(looks) // settled: the app is not asked again

      // wait_for_agents: each look asks without waiting until one of them is ready, then the blocking call's text
      const waited = await c.request('tools/call', { name: 'wait_for_agents', arguments: { agent_ids: ['a1'], timeout_seconds: 25 } })
      expect(waited.result).toMatchObject({ resultType: 'task', status: 'working', ttlMs: 86_400_000, pollIntervalMs: 10_000 })
      const waitId = waited.result!.taskId as string
      expect((await get(waitId)).result).toMatchObject({ status: 'working' })
      expect(calls.filter((x) => x.url.startsWith('/api/agents-wait')).map((x) => x.url)).toEqual(['/api/agents-wait?ids=a1&timeout=0'])
      ready = true
      expect((await get(waitId)).result).toMatchObject({ status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify({ timedOut: false, ready: [{ id: 'a1', status: 'done' }], pending: [] }, null, 2) }] } })

      // a card it waits on that is not on the board is said to be gone; the wait goes on for the others, and ends
      // when none of them is left (no instant completion every turn while one card is retired)
      ready = false
      const gone = (await c.request('tools/call', { name: 'wait_for_agents', arguments: { agent_ids: ['a1', 'removed'] } })).result!.taskId as string
      expect((await get(gone)).result).toMatchObject({ status: 'working' })
      ready = true
      expect((await get(gone)).result).toMatchObject({ status: 'completed', result: { content: [{ type: 'text', text: expect.stringContaining('"gone": [\n    "removed"\n  ]') }] } })
      ready = false
      const allGone = (await c.request('tools/call', { name: 'wait_for_agents', arguments: { agent_ids: ['removed', 'old'] } })).result!.taskId as string
      expect((await get(allGone)).result).toMatchObject({ status: 'completed', result: { content: [{ type: 'text', text: expect.stringContaining('"gone": [\n    "removed",\n    "old"\n  ]') }] } })

      // waiting on every card: the caller itself being ready (its turn ended) is not news
      ready = false
      const all = (await c.request('tools/call', { name: 'wait_for_agents', arguments: {} })).result!.taskId as string
      expect((await get(all)).result).toMatchObject({ status: 'working' })
      ready = true
      const allDone = (await get(all)).result as { status: string; result: { content: Array<{ text: string }> } }
      expect(allDone.status).toBe('completed')
      expect(JSON.parse(allDone.result.content[0].text).ready).toEqual([{ id: 'a1', status: 'done' }])

      // a cancelled call stays cancelled; an unknown task is an invalid-params error
      const other = (await c.request('tools/call', { name: 'wait_for_agents', arguments: { agent_ids: ['a1'] } })).result!.taskId as string
      expect((await c.request('tasks/cancel', { taskId: other })).result).toMatchObject({ resultType: 'complete' })
      expect((await get(other)).result).toMatchObject({ status: 'cancelled' })
      expect((await get('nope')).error?.code).toBe(-32602)

      // a request without the extension: the blocking call, exactly as before
      const plainAsk = await c.request('tools/call', { name: 'ask_owner', arguments: { question: 'Again?' } }, false)
      expect(plainAsk.result).toMatchObject({ content: [{ type: 'text', text: 'answered while waiting' }] })
      expect(plainAsk.result?.resultType).not.toBe('task')
      expect(calls.filter((x) => x.url === '/api/mail/ask').at(-1)!.body).toBe('{"question":"Again?"}')
      const plainWait = await c.request('tools/call', { name: 'wait_for_agents', arguments: { agent_ids: ['a1'] } }, false)
      expect(plainWait.result).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('"timedOut": false') }] })
      expect(calls.at(-1)!.url).toBe('/api/agents-wait?ids=a1&timeout=20')
    } finally {
      c.close()
      server.close()
    }
  }, 20000)

  const skillsEnv = (dir: string): Record<string, string> => ({ ...childEnv(), OUROBOROS_URL: 'http://127.0.0.1:9', OUROBOROS_TOKEN: 'tok', OUROBOROS_SELF_ID: 'me', OUROBOROS_SKILLS_DIR: dir })
  const TASKS = 'io.modelcontextprotocol/tasks'
  const SKILLS = 'io.modelcontextprotocol/skills'
  type Listed = { uri: string; frontmatter: { name: string; description: string } }

  it.skipIf(!existsSync(script))("serves the Conductor's skills over the Skills extension on a board-tools server, never on a mail-only one", async () => {
    const board = modernClient(skillsEnv(skillsDir))
    const mail = modernClient({ ...skillsEnv(skillsDir), OUROBOROS_TOOLS: 'mail' })
    try {
      expect(Object.keys((await board.request('server/discover')).result?.capabilities?.extensions ?? {}).sort()).toEqual([SKILLS, TASKS])
      const listed = (await board.request('skills/list')).result?.skills as Listed[]
      expect(listed.map((s) => s.frontmatter.name).sort()).toEqual(['checkpoints', 'owner-action', 'pipeline'])
      for (const [name, body] of Object.entries(conductorText())) {
        const uri = `skill://${name}/SKILL.md`
        const entry = listed.find((s) => s.frontmatter.name === name)!
        expect(entry.uri).toBe(uri)
        expect(entry.frontmatter.description).toMatch(/\w.{30,}/)
        expect((await board.request('skills/get', { uri })).result?.skill).toMatchObject({ uri, frontmatter: entry.frontmatter })
        const read = (await board.request('resources/read', { uri })).result?.contents as Array<{ uri: string; text: string }>
        expect(read[0].uri).toBe(uri)
        expect(skillBody(read[0].text)).toBe(body)
      }
      // a card without board tools: no skills extension, no skills methods
      expect((await mail.request('server/discover')).result?.capabilities?.extensions).toEqual({ [TASKS]: {} })
      expect((await mail.request('skills/list')).error).toBeDefined()
    } finally {
      board.close()
      mail.close()
    }
  }, 20000)

  it.skipIf(!existsSync(script))('still serves its tools when the skills folder is missing, and skips a malformed skill', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ouro-skills-'))
    mkdirSync(join(tmp, 'good'))
    writeFileSync(join(tmp, 'good', 'SKILL.md'), '---\nname: good\ndescription: A skill that is well formed.\n---\nBody.\n')
    mkdirSync(join(tmp, 'bad'))
    writeFileSync(join(tmp, 'bad', 'SKILL.md'), 'no frontmatter here\n')
    const missing = modernClient(skillsEnv(join(tmp, 'not-there')))
    const mixed = modernClient(skillsEnv(tmp))
    try {
      expect((await missing.request('server/discover')).result?.capabilities?.extensions).toEqual({ [TASKS]: {} })
      expect(((await missing.request('tools/list')).result?.tools as Array<{ name: string }>).map((t) => t.name)).toContain('create_agent')
      expect(Object.keys((await mixed.request('server/discover')).result?.capabilities?.extensions ?? {}).sort()).toEqual([SKILLS, TASKS])
      expect(((await mixed.request('skills/list')).result?.skills as Listed[]).map((s) => s.frontmatter.name)).toEqual(['good'])
      expect(((await mixed.request('tools/list')).result?.tools as Array<{ name: string }>).map((t) => t.name)).toContain('create_agent')
    } finally {
      missing.close()
      mixed.close()
      rmSync(tmp, { recursive: true, force: true })
    }
  }, 20000)
})
