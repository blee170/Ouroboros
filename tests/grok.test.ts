import { describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildGrokAgent, buildGrokLaunch, type EngineLaunchInput } from '../src/main/agent-launcher'
import { mapGrokHook } from '../src/main/agent-hook'
import { credentialEnvKeys, signedInFromFiles } from '../src/main/engines'
import { relaunchAction } from '../src/shared/autonomy'
import { MODEL_PRESETS, modelChoice } from '../src/shared/models'
import { normalizeEngine, type HookEvent } from '../src/shared/types'
import { reduceHook } from '../src/shared/status'

const base: EngineLaunchInput = {
  nodeId: 'n1',
  claude: {},
  boardTools: false,
  baseUrl: 'http://127.0.0.1:47821',
  tokenFile: 'C:\\data\\n1.token',
  mcpTokenFile: 'C:\\data\\n1.mail-token',
  nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
  hookScriptPath: 'C:\\App\\out\\main\\agent-hook.js',
  mcpScriptPath: 'C:\\App\\out\\main\\mcp-server.js',
  shell: 'powershell'
}

/** The frontmatter of a card agent file: its JSON lines, parsed. */
function frontmatter(text: string): { name: string; mcpServers: Array<Record<string, any>>; hooks: Record<string, Array<{ hooks: Array<{ type: string; command: string; timeout: number }> }>>; body: string } {
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? []
  const line = (k: string): string => (head.split('\n').find((l) => l.startsWith(`${k}: `)) ?? '').slice(k.length + 2)
  return { name: line('name'), mcpServers: JSON.parse(line('mcpServers')), hooks: JSON.parse(line('hooks')), body }
}

describe('Grok engine: agent file and launch line', () => {
  it('declares the hooks and the board MCP server without the token itself, with the role as the body', () => {
    const fm = frontmatter(buildGrokAgent({ ...base, rolePrompt: 'You review.\nLine two.', claude: { mcpServers: { aside: { command: 'aside', args: ['mcp'] } } } }))
    expect(fm.name).toBe('ouroboros-card-n1')
    expect(fm.body).toBe('You review.\nLine two.\n')
    // PostToolUse / StopCancelled end a permission wait the card's status would otherwise keep (Grok asks, then runs or is declined)
    expect(Object.keys(fm.hooks).sort()).toEqual(['Notification', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'StopCancelled', 'StopFailure', 'UserPromptSubmit'])
    // the first word is never quoted (PowerShell and cmd /c both misread a leading quote): node by name when its path has a space
    expect(fm.hooks.Stop[0].hooks[0].command).toBe('node C:/App/out/main/agent-hook.js grok --url http://127.0.0.1:47821 --node n1 --token-file C:/data/n1.token')
    const spaced = frontmatter(buildGrokAgent({ ...base, nodeBin: 'C:\\node\\node.exe', tokenFile: 'C:\\Users\\Jo Smith\\n1.token' })).hooks.Stop[0].hooks[0].command
    expect(spaced).toBe('C:/node/node.exe C:/App/out/main/agent-hook.js grok --url http://127.0.0.1:47821 --node n1 --token-file "C:/Users/Jo Smith/n1.token"')
    // servers go as a list with a name (Grok refuses a map in an agent file)
    expect(fm.mcpServers[0]).toMatchObject({ name: 'ouroboros', command: base.nodeBin, args: [base.mcpScriptPath], env: { OUROBOROS_SELF_ID: 'n1', OUROBOROS_TOOLS: 'mail', OUROBOROS_TOKEN_FILE: base.mcpTokenFile } })
    expect(fm.mcpServers[1]).toEqual({ name: 'aside', command: 'aside', args: ['mcp'] })
    expect(frontmatter(buildGrokAgent({ ...base, boardTools: true })).mcpServers[0].env.OUROBOROS_TOOLS).toBeUndefined()
  })
  it('gives a card without a role a short body, and an odd node id a safe name', () => {
    const fm = frontmatter(buildGrokAgent({ ...base, nodeId: 'a b:c' }))
    expect(fm.name).toBe('ouroboros-card-abc')
    expect(fm.body.trim().length).toBeGreaterThan(10)
  })
  it('passes the agent file, model, approval and resume flags, and turns off the owner Claude hooks and MCP servers', () => {
    const l = buildGrokLaunch({ ...base, rolePrompt: 'You review.', claude: { model: 'grok-4.7', permissionMode: 'bypassPermissions', resume: 'abc' } }, 'C:\\tmp\\n1.grok-agent.md')
    expect(l.command).toBe('& grok --agent C:\\tmp\\n1.grok-agent.md -m grok-4.7 --always-approve -r abc')
    expect(l.initialPrompt).toBeUndefined()
    expect(l.env).toEqual({ GROK_CLAUDE_HOOKS_ENABLED: '0', GROK_CLAUDE_MCPS_ENABLED: '0' })
    expect(frontmatter(l.files?.['C:\\tmp\\n1.grok-agent.md'] ?? '').body).toBe('You review.\n')
    // plan / acceptEdits have no Grok flag: the card starts in Grok's own default mode
    expect(buildGrokLaunch({ ...base, claude: { permissionMode: 'plan', continue: true } }, 'C:\\p.md').command).toBe('& grok --agent C:\\p.md -c')
    const posix = { ...base, shell: 'posix' as const, nodeBin: '/usr/bin/node', hookScriptPath: '/app/h.js', mcpScriptPath: '/app/m.js', tokenFile: '/d/t', mcpTokenFile: '/d/m' }
    expect(buildGrokLaunch({ ...posix, rolePrompt: 'x'.repeat(200000) }, '/tmp/n1.md').command).toBe('grok --agent /tmp/n1.md')
  })
})

describe('Grok engine: hook mapping', () => {
  const b = { sessionId: 's', cwd: '/p' }
  it('maps camelCase Grok events (and snake_case Claude-style ones) to Ouroboros events', () => {
    expect(mapGrokHook({ ...b, hookEventName: 'SessionStart' })).toEqual({ hook_event_name: 'SessionStart', session_id: 's', cwd: '/p' })
    expect(mapGrokHook({ ...b, hookEventName: 'UserPromptSubmit' })).toMatchObject({ hook_event_name: 'UserPromptSubmit' })
    expect(mapGrokHook({ ...b, hookEventName: 'PreToolUse', toolName: 'bash' })).toMatchObject({ hook_event_name: 'PreToolUse', tool_name: 'bash' })
    expect(mapGrokHook({ ...b, hookEventName: 'Stop', lastAssistantMessage: 'RESULT: ok' })).toMatchObject({ hook_event_name: 'Stop', last_assistant_message: 'RESULT: ok' })
    expect(mapGrokHook({ hook_event_name: 'Stop', session_id: 'x', last_assistant_message: 'done' })).toMatchObject({ session_id: 'x', last_assistant_message: 'done' })
    expect(mapGrokHook({ ...b, hookEventName: 'Stop' })).toMatchObject({ last_assistant_message: '' })
    expect(mapGrokHook({ ...b, hookEventName: 'StopFailure', error: 'rate limited' })).toEqual({ hook_event_name: 'StopFailure', session_id: 's', cwd: '/p', message: 'rate limited' })
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', message: 'Approve bash: rm x?' })).toMatchObject({ notification_type: 'permission_prompt' })
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'idle', message: 'waiting' })).toMatchObject({ notification_type: 'idle' })
    expect(mapGrokHook({ ...b, hookEventName: 'SessionEnd' })).toMatchObject({ hook_event_name: 'SessionEnd' })
    expect(mapGrokHook({ ...b, hookEventName: 'PreCompact' })).toBeNull()
    // what Grok 1.0.70 actually sends: snake_case hookEventName beside the Claude-style name
    expect(mapGrokHook({ ...b, hookEventName: 'user_prompt_submit' })).toMatchObject({ hook_event_name: 'UserPromptSubmit' })
    expect(mapGrokHook({ ...b, hookEventName: 'stop', hook_event_name: 'Stop', last_assistant_message: 'hi' })).toMatchObject({ hook_event_name: 'Stop', last_assistant_message: 'hi' })
    expect(mapGrokHook({ ...b, hookEventName: 'pre_tool_use', tool_name: 'bash' })).toMatchObject({ hook_event_name: 'PreToolUse', tool_name: 'bash' })
    expect(mapGrokHook({ ...b }, 'session_start')).toMatchObject({ hook_event_name: 'SessionStart' })
    // the event name from GROK_HOOK_EVENT when the payload has none
    expect(mapGrokHook({ ...b }, 'SessionStart')).toMatchObject({ hook_event_name: 'SessionStart' })
  })
  it('reads the notification type Grok names, and falls back to the message only when it names none', () => {
    // a type that is not a permission prompt stays what it is, whatever its display text says
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'task_complete', message: 'Changes approved and merged' })).toMatchObject({ notification_type: 'task_complete' })
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'idle_prompt', message: 'Waiting for permission' })).toMatchObject({ notification_type: 'idle_prompt' })
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'permission_prompt', message: 'Tool permission requested' })).toMatchObject({ notification_type: 'permission_prompt', message: 'Tool permission requested' })
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', message: 'Tool permission requested' })).toMatchObject({ notification_type: 'permission_prompt' })
    // a subagent's notification says so (Grok's subagentType), so the app can tell it from the session's own
    expect(mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'permission_prompt', subagentType: 'explore' })).toMatchObject({ subagent_type: 'explore' })
  })
  it('passes a finished tool call and a cancelled turn, which end a permission wait', () => {
    expect(mapGrokHook({ ...b, hookEventName: 'post_tool_use', toolName: 'write' })).toMatchObject({ hook_event_name: 'PostToolUse', tool_name: 'write' })
    expect(mapGrokHook({ ...b, hookEventName: 'PostToolUseFailure', toolName: 'bash' })).toMatchObject({ hook_event_name: 'PostToolUseFailure', tool_name: 'bash' })
    // a turn that ended without completing (a declined prompt, an interrupt): the card is idle, not done and not waiting
    expect(mapGrokHook({ ...b, hookEventName: 'stop_cancelled', reason: 'permission_rejected', promptId: 'p1' })).toMatchObject({ hook_event_name: 'Notification', notification_type: 'idle_prompt', cancelled_prompt_id: 'p1' })
    // a subagent's own cancel is not the session's
    expect(mapGrokHook({ ...b, hookEventName: 'StopCancelled', subagentType: 'explore' })).toBeNull()
  })
  it("drops a subagent's own session and tool events, which would pass as the card's (Grok runs the card's hooks inside subagents)", () => {
    const sub = { sessionId: 'child', cwd: '/p', subagentType: 'general-purpose' }
    for (const ev of ['session_start', 'user_prompt_submit', 'pre_tool_use', 'post_tool_use', 'post_tool_use_failure', 'stop', 'session_end', 'stop_cancelled']) {
      expect(mapGrokHook({ ...sub, hookEventName: ev, toolName: 'write' }), ev).toBeNull()
    }
    // a subagent's permission prompt is still the owner's to answer (it shows under its parent)
    expect(mapGrokHook({ ...sub, hookEventName: 'notification', notificationType: 'permission_prompt' })).toMatchObject({ notification_type: 'permission_prompt', subagent_type: 'general-purpose' })
    // the turn a prompt starts is named, so a cancel reported late can be told from the turn that runs now
    expect(mapGrokHook({ ...b, hookEventName: 'user_prompt_submit', promptId: 'p2' })).toMatchObject({ hook_event_name: 'UserPromptSubmit', prompt_id: 'p2' })
  })
  it('lets a Grok card leave "needs you" once the asked tool runs or the turn is cancelled', () => {
    const asked = reduceHook('working', mapGrokHook({ ...b, hookEventName: 'Notification', notificationType: 'permission_prompt', message: 'Tool permission requested' }) as HookEvent)
    expect(asked).toMatchObject({ status: 'needs-you', statusDetail: 'permission: Tool permission requested' })
    expect(reduceHook('needs-you', mapGrokHook({ ...b, hookEventName: 'PostToolUse', toolName: 'write' }) as HookEvent, asked?.statusDetail)).toMatchObject({ status: 'working' })
    expect(reduceHook('needs-you', mapGrokHook({ ...b, hookEventName: 'StopCancelled' }) as HookEvent, asked?.statusDetail)).toMatchObject({ status: 'idle' })
  })
})

describe('Grok engine: sign-in, credentials, autonomy, models', () => {
  it('counts a ~/.grok sign-in file or XAI_API_KEY as signed in', () => {
    const files = new Set<string>()
    const exists = (p: string): boolean => files.has(p.split('\\').join('/'))
    expect(signedInFromFiles('grok', '/h', {}, exists, () => '')).toBe(false)
    expect(signedInFromFiles('grok', '/h', { XAI_API_KEY: 'k' }, exists, () => '')).toBe(true)
    // a ~/.grok folder without a sign-in file we know is unknown, not signed out
    files.add('/h/.grok')
    expect(signedInFromFiles('grok', '/h', {}, exists, () => '')).toBeUndefined()
    files.add('/h/.grok/auth.json')
    expect(signedInFromFiles('grok', '/h', {}, exists, () => '')).toBe(true)
  })
  it('keeps XAI_API_KEY for Grok cards only and strips the other engines keys from them', () => {
    const env = { XAI_API_KEY: 'x', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' }
    expect(credentialEnvKeys(env, 'grok', false).sort()).toEqual(['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY'])
    for (const e of ['claude', 'codex', 'gemini'] as const) expect(credentialEnvKeys(env, e, false)).toContain('XAI_API_KEY')
    expect(credentialEnvKeys(env, 'grok', true)).toEqual([])
  })
  it('closes Grok cards when a run starts, normalizes the engine and offers grok-4.7', () => {
    expect(relaunchAction({ kind: 'claude', engine: 'grok', ptyAlive: true, status: 'idle' })).toBe('close')
    expect(normalizeEngine('grok')).toBe('grok')
    expect(MODEL_PRESETS.grok.map((p) => p.value)).toContain('grok-4.7')
    expect(modelChoice('grok', 'grok-4.7')).toBe('grok-4.7')
    expect(modelChoice('grok', 'grok-code-x')).toBe('custom')
  })
})

const script = resolve(__dirname, '../out/main/agent-hook.js')
describe('agent-hook.js grok adapter (bundled)', () => {
  it.skipIf(!existsSync(script))('reads the stdin event, posts it with the token from --token-file and prints {}', async () => {
    const received: Array<{ url: string; body: unknown; token: string }> = []
    const tokenFile = join(mkdtempSync(join(tmpdir(), 'ouro-grok-')), 'card.token')
    writeFileSync(tokenFile, 'tok\n')
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        received.push({ url: req.url ?? '', body: JSON.parse(body), token: String(req.headers['x-ouroboros-token'] ?? '') })
        res.writeHead(200).end('{}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const out = await new Promise<string>((ok, fail) => {
      const child = execFile(process.execPath, [script, 'grok', '--url', url, '--node', 'g1', '--token-file', tokenFile], (err, stdout) => (err ? fail(err) : ok(stdout)))
      child.stdin?.end(JSON.stringify({ hookEventName: 'Stop', sessionId: 'S', lastAssistantMessage: 'done' }))
    })
    server.close()
    expect(out).toBe('{}')
    expect(received).toEqual([{ url: '/hook/g1', body: { hook_event_name: 'Stop', session_id: 'S', last_assistant_message: 'done' }, token: 'tok' }])
  }, 20000)
})
