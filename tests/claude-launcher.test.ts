import { describe, expect, it } from 'vitest'
import { CONDUCTOR_SKILLS_PROMPT, CONDUCTOR_SYSTEM_PROMPT, modelLoadsSkills, buildClaudeCommand, buildHookSettings, buildMcpConfig, quoteArg, safeSessionName } from '../src/main/claude-launcher'

describe('CONDUCTOR_SYSTEM_PROMPT', () => {
  it('sizes the team to the task before it sets up cards, and keeps one change in one card', () => {
    const p = CONDUCTOR_SYSTEM_PROMPT
    const size = p.indexOf('## Team size')
    expect(size).toBeGreaterThan(0)
    expect(size).toBeLessThan(p.indexOf('## Operating procedure'))
    expect(p).toContain('one worker card does plan → implement → test')
    expect(p).toContain('one independent review')
    // a worker's own review is its word: the Conductor still reads the diff
    expect(p).toMatch(/code-review skill \(when it has one\) on its own diff[^.]*; that is the worker's word, so read the diff yourself with get_changes/)
    // a built board's role cards and lines are used as wired
    expect(p).toContain('use them as wired')
    expect(p).toContain('## Full pipeline, for large or risky work')
    // the old rules pushed every task towards many cards
    expect(p).not.toContain('Prefer small parallel cards')
    expect(p).not.toContain('one role per card')
    expect(p).not.toContain('## Default pipeline')
    // every section the Conductor relies on is still there
    for (const h of ['## Tools (MCP server "ouroboros")', '## How results reach you', '## Decision briefs', '## Markers every card must end its reply with', '## Rules']) expect(p).toContain(h)
    expect(p).toContain('APPROVED BY OWNER')
    expect(p).not.toContain('`'.repeat(3))
  })
})

describe('buildHookSettings', () => {
  it('registers http hooks for every lifecycle event with matcher on tool events', () => {
    const s = buildHookSettings('http://127.0.0.1:1234', 'node1') as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ url: string }> }>> }
    expect(s.hooks.Stop[0].hooks[0].url).toBe('http://127.0.0.1:1234/hook/node1')
    expect(s.hooks.PreToolUse[0].matcher).toBe('*')
    expect(s.hooks.Stop[0].matcher).toBeUndefined()
    expect(s.hooks.PermissionDenied).toHaveLength(1) // Autonomous mode's report counts denials
  })
})

describe('prepareLaunch', () => {
  it('writes the extra settings (deny rules) beside the hooks', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { prepareLaunch } = await import('../src/main/claude-launcher')
    const tmpDir = mkdtempSync(join(tmpdir(), 'ouro-launch-'))
    try {
      const l = prepareLaunch({ nodeId: 'n1', kind: 'claude', claude: {}, shell: 'powershell.exe', baseUrl: 'http://127.0.0.1:1', token: 't', apiToken: 'api-t', mailToken: 'mail-t', tmpDir, execPath: 'x', mcpScriptPath: 'm.js', settingsExtra: { permissions: { deny: ['Bash(git push*)'] } } })
      const written = JSON.parse(readFileSync(l.settingsPath!, 'utf8')) as { hooks: unknown; permissions: { deny: string[] } }
      expect(written.hooks).toBeTruthy()
      expect(written.permissions.deny).toEqual(['Bash(git push*)'])
      // the card's token is in its environment only; the hooks name the variable
      expect(l.env).toEqual({ OUROBOROS_HOOK_TOKEN: 't', OUROBOROS_CARD_MAIL_TOKEN: 'mail-t' }) // no board tools: no API token, only the mail one
      const stop = (written.hooks as Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>).Stop[0].hooks[0]
      expect(stop).toMatchObject({ headers: { 'x-ouroboros-token': '$OUROBOROS_HOOK_TOKEN' }, allowedEnvVars: ['OUROBOROS_HOOK_TOKEN'] })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('buildMcpConfig', () => {
  it('uses system node when available and electron-as-node otherwise', () => {
    const base = { execPath: 'C:\\App\\Ouroboros.exe', scriptPath: 'C:\\App\\mcp.js', baseUrl: 'http://127.0.0.1:1', nodeId: 'n' }
    const withNode = buildMcpConfig({ ...base, nodeBin: 'C:\\nodejs\\node.exe' }) as { mcpServers: { ouroboros: { command: string; env: Record<string, string> } } }
    expect(withNode.mcpServers.ouroboros.command).toBe('C:\\nodejs\\node.exe')
    expect(withNode.mcpServers.ouroboros.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    const fallback = buildMcpConfig(base) as { mcpServers: { ouroboros: { command: string; env: Record<string, string> } } }
    expect(fallback.mcpServers.ouroboros.command).toBe('C:\\App\\Ouroboros.exe')
    expect(fallback.mcpServers.ouroboros.env.ELECTRON_RUN_AS_NODE).toBe('1')
    // Claude Code expands this from the card's environment when it starts the server (checked on 2.1.310)
    expect(fallback.mcpServers.ouroboros.env.OUROBOROS_TOKEN).toBe('${OUROBOROS_CARD_API_TOKEN}')
  })
})

describe('safeSessionName', () => {
  it('strips shell-hostile characters', () => {
    expect(safeSessionName('  🎼 Conductor · "chill"\n$x `y`  ')).toBe('🎼 Conductor · chill x y')
  })
})

describe('quoteArg / buildClaudeCommand', () => {
  it('quotes for powershell, cmd and posix', () => {
    expect(quoteArg('C:\\Users\\me\\x y.json', 'powershell')).toBe('"C:\\Users\\me\\x y.json"')
    expect(quoteArg('say "hi" $x', 'powershell')).toBe('"say `"hi`" `$x"')
    expect(quoteArg('a "b"', 'cmd')).toBe('"a ""b"""')
    expect(quoteArg("it's", 'posix')).toBe("'it'\\''s'")
  })
  it('builds a claude command line', () => {
    const cmd = buildClaudeCommand(
      { continue: true, model: 'claude-opus-5-5', permissionMode: 'acceptEdits', appendSystemPrompt: 'be  brief\nplease' },
      { settingsPath: '/tmp/a b.json', mcpConfigPath: '/tmp/m.json', systemPromptPath: '/tmp/s.md', sessionName: 'Reviewer card' },
      'posix'
    )
    expect(cmd).toBe("claude --settings '/tmp/a b.json' --continue --model claude-opus-5-5 --permission-mode acceptEdits --mcp-config /tmp/m.json --append-system-prompt-file /tmp/s.md --system-prompt-snapshot off --name 'Reviewer card'")
    expect(cmd).not.toContain('be brief')
    expect(buildClaudeCommand({}, { settingsPath: 'C:\\x\\s.json' }, 'powershell')).toBe('& claude --settings C:\\x\\s.json')
  })
  it('passes the reasoning effort as --effort and leaves it out when unset', () => {
    expect(buildClaudeCommand({ effort: 'high' }, { settingsPath: 'C:\\x\\s.json' }, 'powershell')).toBe('& claude --settings C:\\x\\s.json --effort high')
    expect(buildClaudeCommand({ model: 'opus', effort: 'xhigh' }, { settingsPath: '/tmp/s.json' }, 'posix')).toBe('claude --settings /tmp/s.json --model opus --effort xhigh')
    expect(buildClaudeCommand({ effort: undefined }, { settingsPath: '/tmp/s.json' }, 'posix')).not.toContain('--effort')
  })
  it('adds --strict-mcp-config after --mcp-config on a light card, never without a config file and never by default', () => {
    expect(buildClaudeCommand({ lightMcp: true }, { settingsPath: '/tmp/s.json', mcpConfigPath: '/tmp/m.json' }, 'posix')).toBe('claude --settings /tmp/s.json --mcp-config /tmp/m.json --strict-mcp-config')
    expect(buildClaudeCommand({ lightMcp: true }, { settingsPath: '/tmp/s.json' }, 'posix')).toBe('claude --settings /tmp/s.json')
    expect(buildClaudeCommand({}, { settingsPath: '/tmp/s.json', mcpConfigPath: '/tmp/m.json' }, 'posix')).not.toContain('--strict-mcp-config')
  })
})

describe('CONDUCTOR_SYSTEM_PROMPT light cards', () => {
  it('tells the Conductor when to ask for a light card', () => {
    expect(CONDUCTOR_SYSTEM_PROMPT).toContain('create_agent light_mcp=true')
    expect(CONDUCTOR_SYSTEM_PROMPT).toContain('default off')
  })
})

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareLaunch } from '../src/main/claude-launcher'

describe('prepareLaunch', () => {
  it('writes an mcp config when a plain claude card has extra servers, and merges the board server for conductors', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ouro-launch-'))
    const base = { shell: '/bin/bash', baseUrl: 'http://127.0.0.1:1', token: 't', apiToken: 'api-t', mailToken: 'mail-t', tmpDir: tmp, execPath: '/el', mcpScriptPath: '/mcp.js' }
    const plain = prepareLaunch({ ...base, nodeId: 'p1', kind: 'claude', claude: {} })
    // every card has the board server for its mail; without board tools it is mail-only and gets no Conductor prompt
    const plainCfg = JSON.parse(readFileSync(plain.mcpConfigPath!, 'utf8')) as { mcpServers: { ouroboros: { env: Record<string, string> } } }
    expect(plainCfg.mcpServers.ouroboros.env).toMatchObject({ OUROBOROS_TOOLS: 'mail', OUROBOROS_TOKEN: '${OUROBOROS_CARD_MAIL_TOKEN}' })
    expect(plain.systemPromptPath).toBeUndefined()
    const role = prepareLaunch({ ...base, nodeId: 'r1', kind: 'claude', title: 'Ops "card"', claude: { appendSystemPrompt: 'Role: Ops. Say "APPROVED BY OWNER" only when asked.' } })
    expect(readFileSync(role.systemPromptPath!, 'utf8')).toContain('APPROVED BY OWNER')
    // the path may be quoted (e.g. Windows short names contain '~')
    expect(role.command).toMatch(/--append-system-prompt-file '?[^' ]*r1\.system\.md'?/)
    expect(role.command).not.toContain('APPROVED')
    expect(role.command).not.toContain('--system-prompt-snapshot')
    expect(role.command).toContain("--name 'Ops card'")
    expect(role.command).not.toMatch(/"/)
    const withAside = prepareLaunch({ ...base, nodeId: 'p2', kind: 'claude', claude: { mcpServers: { aside: { command: 'aside', args: ['mcp'] } } } })
    expect(Object.keys((JSON.parse(readFileSync(withAside.mcpConfigPath!, 'utf8')) as { mcpServers: object }).mcpServers).sort()).toEqual(['aside', 'ouroboros'])
    expect(withAside.command).toContain('--mcp-config')
    expect(withAside.command).not.toContain('--strict-mcp-config')
    // a light card still gets its own config file (board server + its servers) and only that
    const light = prepareLaunch({ ...base, nodeId: 'l1', kind: 'claude', claude: { lightMcp: true, mcpServers: { aside: { command: 'aside', args: ['mcp'] } } } })
    expect(Object.keys((JSON.parse(readFileSync(light.mcpConfigPath!, 'utf8')) as { mcpServers: object }).mcpServers).sort()).toEqual(['aside', 'ouroboros'])
    expect(light.command).toMatch(/--mcp-config \S*l1\.mcp\.json'? --strict-mcp-config/)
    const cond = prepareLaunch({ ...base, nodeId: 'c1', kind: 'conductor', claude: { continue: true, mcpServers: { aside: { command: 'aside', args: ['mcp'] } } } })
    expect(cond.command).toContain('--system-prompt-snapshot off')
    expect(readFileSync(cond.systemPromptPath!, 'utf8')).toContain('Conductor')
    expect(readFileSync(cond.systemPromptPath!, 'utf8')).toContain('create_checkpoint')
    expect(readFileSync(cond.systemPromptPath!, 'utf8')).toContain('list_roles')
    expect(readFileSync(cond.systemPromptPath!, 'utf8')).toContain('task_create / task_claim / task_update / task_list')
    expect(readFileSync(cond.systemPromptPath!, 'utf8')).toContain('task_import_tickets instead when a card has written /to-tickets files')
    const cfg = JSON.parse(readFileSync(cond.mcpConfigPath!, 'utf8')) as { mcpServers: Record<string, { command: string }> }
    expect(Object.keys(cfg.mcpServers).sort()).toEqual(['aside', 'ouroboros'])
    expect(cfg.mcpServers.ouroboros.command).toBe('/el') // no nodeBin given -> electron-as-node fallback
    rmSync(tmp, { recursive: true, force: true })
  })

describe('card tokens at launch', () => {
  it('gives the API token only to the Conductor and board-tools cards, and refuses ids that are not file-safe', async () => {
    const { mkdtempSync, readFileSync, rmSync, existsSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { prepareLaunch } = await import('../src/main/claude-launcher')
    const tmpDir = mkdtempSync(join(tmpdir(), 'ouro-tok-'))
    try {
      const p = { shell: 'powershell.exe', baseUrl: 'http://127.0.0.1:1', token: 'hook-t', apiToken: 'api-t', mailToken: 'mail-t', tmpDir, execPath: 'x', mcpScriptPath: 'm.js' }
      expect(prepareLaunch({ ...p, nodeId: 'c1', kind: 'conductor', claude: {} }).env).toEqual({ OUROBOROS_HOOK_TOKEN: 'hook-t', OUROBOROS_CARD_API_TOKEN: 'api-t' })
      expect(prepareLaunch({ ...p, nodeId: 'w1', kind: 'claude', claude: { boardTools: true } }).env).toEqual({ OUROBOROS_HOOK_TOKEN: 'hook-t', OUROBOROS_CARD_API_TOKEN: 'api-t' })
      expect(prepareLaunch({ ...p, nodeId: 'w2', kind: 'claude', claude: {} }).env).toEqual({ OUROBOROS_HOOK_TOKEN: 'hook-t', OUROBOROS_CARD_MAIL_TOKEN: 'mail-t' })
      expect(readFileSync(join(tmpDir, 'w2.mcp.json'), 'utf8')).not.toContain('mail-t')
      expect(readFileSync(join(tmpDir, 'c1.mcp.json'), 'utf8')).not.toContain('api-t')
      // Codex / Gemini: the hook token always in a file, the API token only with board tools
      prepareLaunch({ ...p, nodeId: 'g1', kind: 'claude', engine: 'gemini', claude: {}, hookScriptPath: 'h.js', nodeBin: 'node' })
      expect(readFileSync(join(tmpDir, 'g1.token'), 'utf8')).toBe('hook-t')
      expect(existsSync(join(tmpDir, 'g1.api-token'))).toBe(false)
      expect(readFileSync(join(tmpDir, 'g1.mail-token'), 'utf8')).toBe('mail-t')
      prepareLaunch({ ...p, nodeId: 'g2', kind: 'conductor', engine: 'gemini', claude: {}, hookScriptPath: 'h.js', nodeBin: 'node' })
      expect(readFileSync(join(tmpDir, 'g2.api-token'), 'utf8')).toBe('api-t')
      for (const bad of ['../evil', 'a/b', 'external', 'owner', '', 'x'.repeat(65)]) expect(() => prepareLaunch({ ...p, nodeId: bad, kind: 'claude', claude: {} }), bad).toThrow(/cannot be launched/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
})

describe('skills folder at launch', () => {
  it("names the skills folder to the board server of the Conductor and board-tools cards, never to a mail-only card's", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ouro-skills-launch-'))
    try {
      const skillsDir = 'C:\\App\\resources\\skills'
      const p = { shell: 'powershell.exe', baseUrl: 'http://127.0.0.1:1', token: 't', apiToken: 'api-t', mailToken: 'mail-t', tmpDir, execPath: 'x', mcpScriptPath: 'm.js', skillsDir }
      const env = (l: { mcpConfigPath?: string }): Record<string, string> => (JSON.parse(readFileSync(l.mcpConfigPath!, 'utf8')) as { mcpServers: { ouroboros: { env: Record<string, string> } } }).mcpServers.ouroboros.env
      expect(env(prepareLaunch({ ...p, nodeId: 'c1', kind: 'conductor', claude: {} })).OUROBOROS_SKILLS_DIR).toBe(skillsDir)
      expect(env(prepareLaunch({ ...p, nodeId: 'w1', kind: 'claude', claude: { boardTools: true } })).OUROBOROS_SKILLS_DIR).toBe(skillsDir)
      expect(env(prepareLaunch({ ...p, nodeId: 'w2', kind: 'claude', claude: {} })).OUROBOROS_SKILLS_DIR).toBeUndefined()
      expect(env(prepareLaunch({ ...p, skillsDir: undefined, nodeId: 'c2', kind: 'conductor', claude: {} })).OUROBOROS_SKILLS_DIR).toBeUndefined()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('the Conductor prompt without the parts that are skills', () => {
  it('leaves a pointer for each skill and keeps the rest, the human gates rule included', () => {
    const t = CONDUCTOR_SKILLS_PROMPT
    for (const skill of ['/ouroboros:pipeline', '/ouroboros:owner-action', '/ouroboros:checkpoints']) expect(t).toContain(skill)
    // the parts that moved are gone
    expect(t).not.toContain('## Markers every card must end its reply with')
    expect(t).not.toContain('Plan/Design → Design review')
    expect(t).not.toContain('kind=approve when a card can do it once they say yes')
    expect(t).not.toContain('first saves a "before restore" snapshot')
    expect(t).not.toContain('relay_owner_words(id, to) passes those exact words')
    // what stays: the gates, the team size, the procedure, the tools list
    expect(t).toContain('- Human gates: production deploys, destructive git')
    expect(t).toContain('## Team size — decide at intake')
    expect(t).toContain('## Operating procedure — ALWAYS set up first, then run')
    expect(t).toContain('mcp__ouroboros__create_agent, not create_agent')
    // the markers and the condition example stay in the prompt exactly as the full one writes them (every team needs them)
    const example = CONDUCTOR_SYSTEM_PROMPT.match(/"\/SCORE: \(\[89\]\|10\)[^"]*"/)?.[0]
    expect(example).toBeDefined()
    expect(t).toContain(example!)
    expect(t).toContain('RESULT: <what changed, how verified> · SCORE: <n>/10')
    expect(t).toContain('give cards you may roll back their own worktree')
    expect(t.length).toBeLessThan(CONDUCTOR_SYSTEM_PROMPT.length - 2000)
  })
  it('loads skills only on models Claude Code loads them with', () => {
    for (const m of [undefined, '', 'opus', 'sonnet', 'haiku', 'fable', 'opus[1m]', 'claude-opus-4-8', 'claude-opus-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']) expect(modelLoadsSkills(m)).toBe(true)
    for (const m of ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-20250514', 'claude-3-5-sonnet-20241022', 'gpt-5']) expect(modelLoadsSkills(m)).toBe(false)
  })
  it('goes to a Claude Conductor that gets the skills and runs such a model; the others keep the whole prompt', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ouro-skills-prompt-'))
    try {
      const p = { shell: 'powershell.exe', baseUrl: 'http://127.0.0.1:1', token: 't', apiToken: 'api-t', mailToken: 'mail-t', tmpDir, execPath: 'x', mcpScriptPath: 'm.js', skillsDir: 'C:\\App\\resources\\skills' }
      const prompt = (l: { systemPromptPath?: string }): string => readFileSync(l.systemPromptPath!, 'utf8')
      expect(prompt(prepareLaunch({ ...p, nodeId: 'c1', kind: 'conductor', claude: {} }))).toContain('/ouroboros:pipeline')
      expect(prompt(prepareLaunch({ ...p, nodeId: 'c2', kind: 'conductor', claude: { model: 'claude-sonnet-4-6' } }))).toContain('## Markers every card must end its reply with')
      expect(prompt(prepareLaunch({ ...p, skillsDir: undefined, nodeId: 'c3', kind: 'conductor', claude: {} }))).toContain('## Markers every card must end its reply with')
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('the Conductor prompt names its tools the way Claude Code knows them', () => {
  it('says the full name carries the server prefix, so a bare create_agent is not tried first', () => {
    expect(CONDUCTOR_SYSTEM_PROMPT).toContain('mcp__ouroboros__create_agent, not create_agent')
    expect(CONDUCTOR_SYSTEM_PROMPT.indexOf('mcp__ouroboros__create_agent')).toBeLessThan(CONDUCTOR_SYSTEM_PROMPT.indexOf('- list_agents'))
  })
})
