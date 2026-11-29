import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { cleanLine, isFeatureName } from '@shared/ledger'
import { formatImport, TICKET_ACTOR, type SkippedFile, type TicketFile, type TicketSetInfo } from '@shared/tickets'
import { folderOf, type Board } from './board'
import type { Ledger } from './ledger'
import { normalizePath } from './windows'

const MAX_FILE_BYTES = 64 * 1024
const MAX_FILES = 200

export type TicketReply = { ok: true; text: string } | { ok: false; error: string }

// a file link's Dirent is no file, so a linked ticket file is never read (a hard link is a file like any other)
const isTicketFile = (e: Dirent): boolean => e.isFile() && /\.md$/i.test(e.name)

/** Whether `dir` lies inside `realBase` once every link and junction on its path is resolved. */
function isInside(dir: string, realBase: string): boolean {
  const rel = relative(realBase, realpathSync(dir))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * The /to-tickets sets under `<base>/.scratch`: <feature>/issues folders that hold at least one .md file. A .scratch or
 * issues folder that is a link (a junction or a symlink) counts only when its real path stays inside `base`.
 */
export function findTicketSets(base: string): Array<{ feature: string; dir: string; count: number }> {
  if (!base) return []
  let features: Dirent[]
  let realBase: string
  try {
    realBase = realpathSync(base)
    features = readdirSync(join(base, '.scratch'), { withFileTypes: true })
  } catch {
    return []
  }
  const out: Array<{ feature: string; dir: string; count: number }> = []
  for (const f of features) {
    if (!f.isDirectory() || !isFeatureName(f.name)) continue
    const dir = join(base, '.scratch', f.name, 'issues')
    try {
      if (!isInside(dir, realBase)) continue
      const count = readdirSync(dir, { withFileTypes: true }).filter(isTicketFile).length
      if (count) out.push({ feature: f.name, dir, count })
    } catch {
      // no issues folder: not a ticket set
    }
  }
  return out.sort((a, b) => a.feature.localeCompare(b.feature))
}

/** A set's ticket files in name order: regular .md files of at most 64 KB, the first 200. */
export function readTicketFiles(dir: string): { files: TicketFile[]; skipped: SkippedFile[] } {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter(isTicketFile)
    .map((e) => e.name)
    .sort()
  const files: TicketFile[] = []
  const skipped: SkippedFile[] = []
  for (const name of names.slice(0, MAX_FILES)) {
    try {
      if (statSync(join(dir, name)).size > MAX_FILE_BYTES) skipped.push({ file: name, why: `larger than ${MAX_FILE_BYTES / 1024} KB` })
      else files.push({ name, text: readFileSync(join(dir, name), 'utf8') })
    } catch (e) {
      skipped.push({ file: name, why: `unreadable (${(e as NodeJS.ErrnoException).code ?? 'error'})` })
    }
  }
  if (names.length > MAX_FILES) skipped.push({ file: `${names.length - MAX_FILES} more files`, why: `only the first ${MAX_FILES} are read` })
  return { files, skipped }
}

/**
 * task_import_tickets and the Tasks tab. The folder comes from a card on this board, never from a path the caller
 * sends: the named card's (agent_id), else the caller's, then the project; the first that has the set (no feature:
 * the first that has any, and it must have only one). `self` is the caller's card, and who the tasks are by.
 */
export function importTicketsFor(board: Board, ledger: Ledger, input: { feature?: string; agent_id?: string }, self: string | undefined): TicketReply {
  const { feature, agent_id } = input
  if (feature !== undefined && !isFeatureName(feature)) return { ok: false, error: `feature is one folder name under .scratch (letters, digits, . _ -), not "${cleanLine(feature, 80)}"` }
  const named = agent_id ? board.nodes.get(agent_id) : undefined
  if (agent_id && !named) return { ok: false, error: `no card ${cleanLine(agent_id, 80)} on this board` }
  const card = named ?? (self ? board.nodes.get(self) : undefined)
  const folders: string[] = []
  for (const f of [card ? folderOf(board, card) : '', board.projectRoot]) if (f && !folders.some((g) => normalizePath(g) === normalizePath(f))) folders.push(f)
  for (const folder of folders) {
    const sets = findTicketSets(folder)
    const set = feature ? sets.find((s) => s.feature === feature) : sets[0]
    if (!set) continue
    if (!feature && sets.length > 1) return { ok: false, error: `${sets.length} ticket sets in ${folder}: ${sets.map((s) => `${s.feature} (${s.count})`).join(', ')}. Name one with feature.` }
    const read = readTicketFiles(set.dir)
    const r = ledger.importTickets({ feature: set.feature, where: set.dir.replace(/\\/g, '/'), files: read.files }, self || TICKET_ACTOR)
    if (!r.ok) return { ok: false, error: read.skipped.length ? `${r.error}; also skipped ${read.skipped.map((s) => `${s.file} (${s.why})`).join('; ')}` : r.error }
    return { ok: true, text: formatImport(set.feature, { ...r, skipped: [...read.skipped, ...r.skipped] }) }
  }
  const looked = folders.join(', ') || 'no folder (the board has no project)'
  return { ok: false, error: feature ? `no ticket set "${feature}" (.scratch/${feature}/issues/*.md) in ${looked}` : `no /to-tickets files (.scratch/<feature>/issues/*.md) in ${looked}` }
}

/** What the Tasks tab offers: the sets in the project and in every agent card's folder, once per folder. */
export function ticketSetsOn(board: Board): TicketSetInfo[] {
  const seen = new Set<string>()
  const out: TicketSetInfo[] = []
  const look = (dir: string, where: string, cardId?: string): void => {
    if (!dir || seen.has(normalizePath(dir))) return
    seen.add(normalizePath(dir))
    for (const s of findTicketSets(dir)) out.push({ feature: s.feature, count: s.count, where, ...(cardId ? { cardId } : {}) })
  }
  look(board.projectRoot, 'project')
  for (const n of board.nodes.values()) if (n.data.kind === 'claude' || n.data.kind === 'conductor') look(folderOf(board, n), n.data.title, n.id)
  return out
}
