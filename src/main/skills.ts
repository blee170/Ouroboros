import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { SkillEntry } from '@shared/protocol'

/** Claude Code's own commands that are always there (the ones the picker should offer). */
const BUILTIN: Array<[string, string]> = [
  ['clear', 'Start a fresh conversation'],
  ['code-review', 'Review the current diff, or a PR / branch / path, for bugs in a fresh sub-agent (effort first: low … max)'],
  ['compact', 'Compact the conversation (optional focus text)'],
  ['config', 'Settings'],
  ['cost', 'Token usage of this session'],
  ['doctor', 'Check the installation'],
  ['help', 'Commands and shortcuts'],
  ['init', 'Write a CLAUDE.md for this project'],
  ['mcp', 'MCP servers'],
  ['memory', 'Edit memory files'],
  ['model', 'Switch the model'],
  ['permissions', 'Allow / deny rules'],
  ['resume', 'Resume a past session'],
  ['review', 'Review a pull request'],
  ['status', 'Version, model, account'],
  ['fast', 'Toggle fast mode'],
  ['voice', 'Voice dictation: hold or tap Space to speak (claude.ai sign-in; /voice tap, /voice off)']
]

function frontmatter(file: string): { name?: string; description?: string } {
  let text = ''
  try {
    text = readFileSync(file, 'utf8').slice(0, 4000)
  } catch {
    return {}
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return {}
  const get = (key: string): string | undefined => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(m[1])
    const v = line?.[1].trim().replace(/^["']|["']$/g, '')
    return v && !/^[>|]/.test(v) ? v : undefined
  }
  return { name: get('name'), description: get('description') }
}

/** A folder's entries, or none when the path is missing or is no folder (a manifest may name a file). */
function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function commandsIn(dir: string, prefix: string, source: SkillEntry['source'], out: SkillEntry[]): void {
  for (const f of entriesOf(dir)) {
    if (f.isDirectory()) commandsIn(join(dir, f.name), prefix, source, out)
    else if (f.name.endsWith('.md')) out.push({ name: prefix + basename(f.name, '.md'), description: frontmatter(join(dir, f.name)).description, source })
  }
}

function skillAt(dir: string, prefix: string, source: SkillEntry['source'], out: SkillEntry[]): boolean {
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) return false
  const fm = frontmatter(file)
  out.push({ name: prefix + (fm.name || basename(dir)), description: fm.description, source })
  return true
}

function skillsIn(dir: string, prefix: string, source: SkillEntry['source'], out: SkillEntry[]): void {
  for (const f of entriesOf(dir)) if (f.isDirectory()) skillAt(join(dir, f.name), prefix, source, out)
}

/**
 * The skill paths a plugin's .claude-plugin/plugin.json names (a string or a list): a folder with a SKILL.md is one
 * skill, any other a folder of skill folders. Only these: a repository keeps unlisted groups (deprecated, in-progress)
 * next to the listed ones, and a path that leaves the plugin's folder is not the plugin's.
 */
function manifestSkills(root: string, prefix: string, out: SkillEntry[]): void {
  let paths: unknown
  try {
    paths = (JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')) as { skills?: unknown }).skills
  } catch {
    return
  }
  for (const p of typeof paths === 'string' ? [paths] : Array.isArray(paths) ? paths : []) {
    if (typeof p !== 'string') continue
    const dir = resolve(root, p)
    const rel = relative(root, dir)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
    if (!skillAt(dir, prefix, 'plugin', out)) skillsIn(dir, prefix, 'plugin', out)
  }
}

/**
 * Slash commands a Claude Code card in `cwd` would offer: built-ins, the user's and the project's
 * commands and skills, and every installed plugin's (as `plugin:name`). Pure over the given roots.
 */
export function listSkillsIn(o: { configDir: string; cwd: string }): SkillEntry[] {
  const out: SkillEntry[] = []
  commandsIn(join(o.configDir, 'commands'), '', 'user', out)
  skillsIn(join(o.configDir, 'skills'), '', 'user', out)
  if (o.cwd) {
    commandsIn(join(o.cwd, '.claude', 'commands'), '', 'project', out)
    skillsIn(join(o.cwd, '.claude', 'skills'), '', 'project', out)
  }
  try {
    const manifest = JSON.parse(readFileSync(join(o.configDir, 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, Array<{ installPath?: string }>> }
    for (const [key, installs] of Object.entries(manifest.plugins ?? {})) {
      const plugin = key.split('@')[0]
      const root = installs?.[0]?.installPath
      if (!plugin || !root) continue
      commandsIn(join(root, 'commands'), `${plugin}:`, 'plugin', out)
      skillsIn(join(root, 'skills'), `${plugin}:`, 'plugin', out)
      manifestSkills(root, `${plugin}:`, out)
    }
  } catch {
    /* no plugins */
  }
  // built-ins last: a command or skill of the same name on disk is listed as what it is (the owner's, the project's)
  for (const [name, description] of BUILTIN) out.push({ name, description, source: 'builtin' })
  const seen = new Set<string>()
  return out
    .filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
    .map((s) => ({ ...s, description: s.description?.slice(0, 140) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const cache = new Map<string, { at: number; list: SkillEntry[] }>()

/** `listSkillsIn` for the real config dir, cached for 30 s per folder (the picker opens often). */
export function listSkills(cwd: string): SkillEntry[] {
  const hit = cache.get(cwd)
  if (hit && Date.now() - hit.at < 30_000) return hit.list
  const list = listSkillsIn({ configDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), cwd })
  cache.set(cwd, { at: Date.now(), list })
  return list
}
