import type { AgentStatus, HookEvent } from './types'

export interface StatusUpdate {
  status: AgentStatus
  statusDetail?: string
  lastAssistantMessage?: string
  sessionId?: string
}

const NEEDS_YOU_NOTIFICATIONS = new Set(['permission_prompt', 'agent_needs_input', 'elicitation_dialog', 'elicitation_url_dialog'])
/** Notifications that an MCP server's question was answered (a link flow finished, or the answer went back) */
const ELICITATION_DONE_NOTIFICATIONS = new Set(['elicitation_complete', 'elicitation_response'])

/** The detail of a card waiting on an MCP server's question (Claude Code's Elicitation hook) */
export const MCP_QUESTION_PREFIX = 'mcp: '

export function isMcpQuestion(statusDetail: string | undefined): boolean {
  return (statusDetail ?? '').startsWith(MCP_QUESTION_PREFIX)
}

/**
 * What an MCP server asks (Elicitation hook: `mcp_server_name`, `message`, `mode` form | url, `url`), in one line:
 * "mcp: <server> asks: <message>", and for a link only its host (the card's own dialog shows the whole address).
 */
export function mcpQuestionDetail(event: HookEvent): string {
  const one = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const server = one(event.mcp_server_name, 60) || 'an MCP server'
  const message = one(event.message, 160) || 'a question'
  let host = ''
  if (event.mode === 'url' && typeof event.url === 'string') {
    try {
      host = new URL(event.url).host.slice(0, 80)
    } catch {
      host = 'a link'
    }
  }
  return `${MCP_QUESTION_PREFIX}${server} asks: ${message}${event.mode === 'url' ? ` (open ${host || 'a link'} in the card)` : ''}`
}

/** The detail of a "done" that only repeats a finished turn (Claude Code's idle reminder): not a new turn. */
export const DONE_ECHO_DETAIL = 'finished · idle'

function detailOf(event: HookEvent): string | undefined {
  if (typeof event.message === 'string' && event.message.trim()) return event.message.trim().slice(0, 200)
  return undefined
}

/**
 * What a StopFailure says went wrong, in words. Claude Code sends a code in `error` (rate_limit, server_error,
 * authentication_failed, …), the words it showed in `last_assistant_message`, sometimes the API's raw message in
 * `error_details`, and no `message` (recorded from 2.1.332); the other engines' hooks arrive with `message`
 * (main/agent-hook.ts). `unknown` is the code Claude Code sends when it has none, so it says nothing.
 */
export function stopFailureText(event: HookEvent): string | undefined {
  for (const said of [event.message, event.last_assistant_message, event.error_details, event.error === 'unknown' ? undefined : event.error]) {
    if (typeof said === 'string' && said.trim()) return said.trim().slice(0, 200)
  }
  return undefined
}

/** A card whose turn is over: done, idle, ended, or stopped on an error (a needs-you marked "failed:"). */
function isFinished(prev: AgentStatus | undefined, prevDetail: string | undefined): boolean {
  return prev === 'done' || prev === 'idle' || prev === 'ended' || (prev === 'needs-you' && !!failureOf(prevDetail))
}

/**
 * Pure reducer: previous status + Claude Code hook event -> next status.
 * Returns null when the event does not change anything we track.
 */
export function reduceHook(prev: AgentStatus | undefined, event: HookEvent, prevDetail?: string): StatusUpdate | null {
  const sessionId = typeof event.session_id === 'string' ? event.session_id : undefined
  switch (event.hook_event_name) {
    case 'SessionStart':
      return { status: 'idle', statusDetail: event.source ? `session ${event.source}` : 'session started', sessionId }
    case 'UserPromptSubmit':
      return { status: 'working', statusDetail: 'thinking', sessionId }
    case 'PreToolUse':
      // a subagent's tool calls carry agent_id (the main agent's do not): a background subagent still working after
      // the turn ended does not make the finished card Working again; its report back starts a turn with UserPromptSubmit
      if (typeof event.agent_id === 'string' && event.agent_id && isFinished(prev, prevDetail)) return null
      return { status: 'working', statusDetail: event.tool_name ? `tool: ${event.tool_name}` : 'tool', sessionId }
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'SubagentStart':
    case 'SubagentStop':
      // These also arrive after a turn has ended (a background agent or shell finishing, the post-turn recap) and no
      // Stop follows them, so they never start a turn: a turn starts with UserPromptSubmit or PreToolUse. They keep a
      // working card working and resume one that was waiting on a permission prompt the owner just answered; a
      // needs-you marked "failed:" is a turn that ended on an error (StopFailure), not a prompt.
      if (isFinished(prev, prevDetail)) return null
      // a finished tool call is no longer in progress: "tool: …" (which earns the stall rules their longer grace) goes
      if (event.hook_event_name === 'PostToolUse' || event.hook_event_name === 'PostToolUseFailure') return { status: 'working', statusDetail: 'working', sessionId }
      return { status: 'working', statusDetail: prev === 'working' ? undefined : 'working', sessionId }
    // Compaction is not a turn: Claude Code also compacts while idle ("Compacted while idle, before the prompt
    // cache expired"), and no Stop follows that, so a card that was not working must stay idle/done.
    case 'PreCompact':
      return prev === 'working' ? { status: 'working', statusDetail: 'compacting context', sessionId } : null
    case 'PostCompact':
      return prev === 'working' ? { status: 'working', statusDetail: 'working', sessionId } : null
    // an MCP server asks the owner (a form, or a link to open) through Claude Code's dialog in the card
    case 'Elicitation':
      return { status: 'needs-you', statusDetail: mcpQuestionDetail(event), sessionId }
    // the owner answered it (or declined): the tool call that asked goes on, so it reads as one again ("tool: …"
    // keeps the long-tool grace of the stall rules)
    case 'ElicitationResult': {
      if (prev !== 'needs-you' || !isMcpQuestion(prevDetail)) return null
      const server = typeof event.mcp_server_name === 'string' ? event.mcp_server_name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
      return { status: 'working', statusDetail: server ? `tool: mcp__${server}` : 'working', sessionId }
    }
    case 'Notification': {
      const type = typeof event.notification_type === 'string' ? event.notification_type : ''
      if (ELICITATION_DONE_NOTIFICATIONS.has(type)) return prev === 'needs-you' && isMcpQuestion(prevDetail) ? { status: 'working', statusDetail: 'working', sessionId } : null
      // the reminder of a question the Elicitation hook already showed would only lose which server asks
      if ((type === 'elicitation_dialog' || type === 'elicitation_url_dialog') && prev === 'needs-you' && isMcpQuestion(prevDetail)) return null
      if (NEEDS_YOU_NOTIFICATIONS.has(type)) {
        // a permission prompt is marked as such: during an autonomous run no card may answer one
        const detail = detailOf(event) ?? type
        return { status: 'needs-you', statusDetail: type === 'permission_prompt' ? `permission: ${detail}` : detail, sessionId }
      }
      // idle_prompt just means "no input for a while": keep Done if it finished, otherwise Idle
      if (type === 'idle_prompt') return { status: prev === 'done' ? 'done' : 'idle', statusDetail: prev === 'done' ? DONE_ECHO_DETAIL : 'idle', sessionId }
      return null
    }
    case 'Stop':
      return {
        status: 'done',
        statusDetail: 'finished responding',
        lastAssistantMessage: typeof event.last_assistant_message === 'string' ? event.last_assistant_message : undefined,
        sessionId
      }
    case 'StopFailure':
      // "failed:" marks a turn that ended in an error (API failure, usage limit): the toast and the sidebar say so
      return { status: 'needs-you', statusDetail: `failed: ${stopFailureText(event) ?? 'turn failed (API error)'}`, sessionId }
    case 'SessionEnd':
      // /clear ends the old conversation and /resume leaves it for another, but the CLI stays open and ready for the next prompt
      if (event.reason === 'clear') return { status: 'idle', statusDetail: 'cleared', sessionId }
      if (event.reason === 'resume') return { status: 'idle', statusDetail: 'resumed', sessionId }
      return { status: 'ended', statusDetail: 'session ended', sessionId }
    default:
      return null
  }
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  starting: 'Starting',
  idle: 'Idle',
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  ended: 'Ended'
}

/** State colours for what cannot carry a glyph (the minimap). Colour marks state only; the chrome itself is grey. */
export const STATUS_COLOR: Record<AgentStatus, string> = {
  starting: '#737373',
  idle: '#525252',
  working: '#f0b100',
  'needs-you': '#ff6900',
  done: '#00bc7d',
  ended: '#3a3a3a'
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
/** a cursor move forward (ESC[<n>C): a TUI draws the blanks between words that way */
// eslint-disable-next-line no-control-regex
const FORWARD = /\u001b\[(\d*)C/g
const FORWARD_CAP = 200

/** True when a chunk of terminal output shows the Claude Code TUI is up (fallback when SessionStart hooks do not arrive). */
export function detectClaudeReady(chunk: string): boolean {
  const text = stripAnsi(chunk.replace(FORWARD, (_, n: string) => ' '.repeat(Math.min(Number(n) || 1, FORWARD_CAP))))
  return /Claude Code v\d|\? for shortcuts|Try "|auto mode on|accept edits on|plan mode on|OpenAI Codex|Tips for getting started|Type your message/i.test(text)
}

/** A "failed:" detail (StopFailure, a launch whose CLI is missing) without the marker, or undefined. */
export function failureOf(statusDetail: string | undefined): string | undefined {
  const m = /^failed:\s*(.*)$/s.exec(statusDetail ?? '')
  return m ? m[1].trim() || 'failed' : undefined
}

/**
 * The command the shell could not find in a launch's output, or null. PowerShell's message is localised
 * ("The term 'claude' is not recognized …" / "'claude' 용어가 … 인식되지 않습니다"), so it is read from the parts
 * that are not: the `ObjectNotFound: (claude:String) [], CommandNotFoundException` line (5.1), or the first
 * line's shape `claude : 'claude' …` / `claude: The term 'claude'` (7, ConciseView). cmd: "'claude' is not
 * recognized as an internal or external command" (English; Korean cmd keeps the quoted name too). bash/zsh/sh:
 * "bash: claude: command not found", "zsh: command not found: claude". Read within seconds of the launch, so a
 * card whose CLI is not installed does not sit on "starting" until a stall timer gives up on it.
 */
export function detectMissingCommand(output: string, expect?: string): string | null {
  const names = findMissingCommands(output)
  if (!expect) return names[0] ?? null
  // only the CLI the card launches counts: a tool missing from the shell's own profile (oh-my-posh, starship)
  // is not this card's failure
  const base = (n: string): string => n.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase() ?? ''
  return names.find((n) => base(n) === expect.toLowerCase()) ?? null
}

/**
 * A CLI that exited at launch (an unknown flag, a bad config) prints its error and gives the shell back: the card must
 * not take that shell for the CLI. Returns the CLI's error line once it is followed by the shell's prompt again (or a
 * usage text); null otherwise. A prompt alone is not enough: the terminal repaints it when the card is resized.
 */
export function detectLaunchExit(output: string, command: string): string | null {
  const at = splitAtLaunch(output, command)
  if (!at) return null
  // only what the CLI printed after its own launch line counts: a shell profile's "error:" comes before it
  const error = /(?:^|\n)\s*((?:error|Error|ERROR)(?:\[[\w-]+\])?: [^\n]{1,200})/.exec(at.after)
  if (!error) return null
  const rest = at.after.slice(error.index + error[0].length)
  const usage = /(?:^|\n)\s*Usage: \S+/.test(rest)
  return usage || promptIn(rest, at.prompt) ? error[1].trim() : null
}

/** The output ends on the shell's bare prompt after the launch line: the CLI it started is not running. */
export function endsAtShellPrompt(output: string, command: string): boolean {
  const at = splitAtLaunch(output, command)
  if (!at) return false
  const last = at.after.replace(/\s+$/, '').split('\n').pop()?.trim() ?? ''
  // a window-title sequence may sit glued in front of the prompt: the line ends with it
  return last.length > 0 && ((at.prompt.length >= 3 && last.endsWith(at.prompt)) || /PS [A-Za-z]:\\[^>]{0,260}>$/.test(last))
}

/** A pattern for text the terminal may have wrapped anywhere (a card is narrow). */
function wrapped(text: string): RegExp {
  return new RegExp(
    [...text].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\r?\\n)?'),
    'g'
  )
}

/**
 * The shell's prompt (the text in front of the echoed launch line) and the output after that line. Null while the
 * echo is not there yet. The line may be echoed more than once (the shell redraws it): the last copy counts.
 */
/**
 * The CLI, after its own launch line, asks whether to trust the folder (Grok Build in a folder it has not seen:
 * "Do you trust the contents of this directory?"; Claude Code's "Quick safety check … Yes, I trust this folder",
 * whose first choice is "No, exit"). The TUIs draw words without spaces, so they are read joined.
 */
export function detectTrustQuestion(output: string, command: string): boolean {
  const s = splitAtLaunch(output, command)
  return Boolean(s) && /doyoutrust(this|the)(folder|directory|contentsofthis|filesinthis)|quicksafetycheck|yes,?itrustthisfolder/i.test(s!.after.replace(/\s+/g, '').slice(-3000))
}

function splitAtLaunch(output: string, command: string): { prompt: string; after: string } | null {
  const clean = stripAnsi(output)
  const cmd = command.trim()
  if (cmd.length < 4) return null
  const head = wrapped(cmd.slice(0, Math.min(12, cmd.length))).exec(clean)
  if (!head) return null
  const prompt = clean.slice(0, head.index).split('\n').pop()?.trim() ?? ''
  const tail = cmd.slice(-Math.min(16, cmd.length))
  let end = -1
  for (const m of clean.matchAll(wrapped(tail))) end = m.index + m[0].length
  if (end < 0) return null
  return { prompt, after: clean.slice(end) }
}

/** The shell's prompt shows up again in this text. */
function promptIn(text: string, prompt: string): boolean {
  const lines = text.split('\n').map((l) => l.trim())
  if (prompt.length >= 2 && lines.some((l) => l === prompt || l.startsWith(prompt + ' '))) return true
  // a card is narrow and PowerShell lines wrap mid-word: its prompt is looked for in the joined text too
  return /PS [A-Za-z]:\\[^>]{0,260}>/.test(text.replace(/\r?\n/g, ''))
}

/** Every command the output says was not found, first first. */
function findMissingCommands(output: string): string[] {
  const clean = stripAnsi(output)
  // a card is ~60 columns wide: the terminal wraps PowerShell's lines mid-word, so they are read joined
  const flat = clean.replace(/\r?\n/g, '')
  const patterns: Array<[RegExp, string]> = [
    [/ObjectNotFound:\s*\(([^:)\s]+):String\)\s*\[\],\s*CommandNotFoundException/g, flat],
    [/(?:^|\n)\s*([^\s:'"]+) ?: (?:The term )?'\1'/g, clean],
    [/The term '([^']+)' is not recognized/g, flat],
    [/'([^']+)' 용어가/g, flat],
    [/'([^']+)' is not recognized as an internal or external command/g, flat],
    [/'([^']+)'(?:은\(는\)|은|는) 내부 또는 외부 명령/g, flat],
    [/command not found: ([^\s'"]+)/g, clean], // zsh, before bash's shape: "zsh: command not found: x" would read as "zsh"
    [/(?:^|\n)\s*(?:[\w.-]+: )?(?:line \d+: )?([^\s:'"]+): command not found/g, clean]
  ]
  const out: string[] = []
  for (const [re, text] of patterns) for (const m of text.matchAll(re)) if (!out.includes(m[1])) out.push(m[1])
  return out
}
