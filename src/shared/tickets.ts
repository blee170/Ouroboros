/**
 * /to-tickets files into the task ledger, one way: the skill writes one file per ticket under
 * .scratch/<feature>/issues/<NN>-<slug>.md, and an import turns each into a task whose deps are its blocking edges.
 * Importing again updates a task whose file changed and leaves the rest alone, so the ledger's own edits survive.
 * Pure: main/tickets.ts reads the files.
 */
import { cleanLine, cleanText, createTask, DETAIL_MAX, isFeatureName, OWNER, TITLE_MAX, updateTask, type LedgerData, type Task } from './ledger'

/** Who an import the owner starts from the Tasks tab is attributed to: the text is a model's, never the owner's word. */
export const TICKET_ACTOR = 'tickets'

export interface TicketFile {
  name: string
  text: string
}

export interface Ticket {
  n: number
  file: string
  title: string
  /** the file without its heading, Blocked by and Status fields */
  body: string
  /** the Blocked by value as written ('' when there is none) */
  blockedText: string
}

export interface SkippedFile {
  file: string
  why: string
}

/** One set of ticket files: `where` is the folder that holds them, for the pointer line in each task's detail. */
export interface TicketSet {
  feature: string
  where: string
  files: readonly TicketFile[]
}

export type TicketImport =
  | { ok: true; data: LedgerData; created: Task[]; updated: Task[]; unchanged: Task[]; skipped: SkippedFile[]; warnings: string[] }
  | { ok: false; error: string }

/** A set the Tasks tab offers: `where` names the folder (the project, or the card it belongs to). */
export interface TicketSetInfo {
  feature: string
  count: number
  where: string
  cardId?: string
}

const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/
// `# 01: Title`, `# Ticket 12 - Title`, `# #4: Title`: the number only when a separator (or nothing) follows it
const NUMBERED = /^(?:ticket\s*)?#?(\d{1,6})\s*(?:[:.)–—-](?:\s+|$)|$)(.*)$/i
const FIELD = /^\s*(?:[-*+]\s+)?\*\*\s*([^*\n]{1,40}?)\s*(?::\s*\*\*|\*\*\s*:)\s?(.*)$/
const CHECKBOX = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/
const NONE = /^\s*(?:none|n\/a)\b/i

const pad = (n: number): string => String(n).padStart(2, '0')

/** Each file into a ticket, or a reason it was skipped. */
export function parseTickets(files: readonly TicketFile[]): { tickets: Ticket[]; skipped: SkippedFile[] } {
  const tickets: Ticket[] = []
  const skipped: SkippedFile[] = []
  for (const f of files) {
    const lines = f.text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
    const h = lines.findIndex((l) => HEADING.test(l))
    const heading = h < 0 ? '' : HEADING.exec(lines[h])![1]
    const numbered = NUMBERED.exec(heading)
    const title = (numbered ? numbered[2] : heading).trim()
    const fromName = /^\d{1,6}/.exec(f.name)
    const n = fromName ? Number(fromName[0]) : numbered ? Number(numbered[1]) : NaN
    if (Number.isNaN(n)) {
      skipped.push({ file: f.name, why: 'no ticket number in the file name (01-…) or the heading (# 01: …)' })
      continue
    }
    if (!title) {
      skipped.push({ file: f.name, why: `no title (a heading "# ${pad(n)}: <title>")` })
      continue
    }
    const taken = tickets.find((t) => t.n === n)
    if (taken) {
      skipped.push({ file: f.name, why: `number ${pad(n)} is taken by ${taken.file}` })
      continue
    }
    // a field's value runs until the next field, checkbox or heading: a Blocked by list on the lines below is one value
    const body: string[] = []
    const blocked: string[] = []
    let into: string[] | undefined
    lines.forEach((line, i) => {
      if (i === h) return
      const field = FIELD.exec(line)
      if (field) {
        const label = field[1].toLowerCase().replace(/\s+/g, ' ')
        into = label === 'blocked by' ? blocked : label === 'status' ? [] : undefined
        if (into) into.push(field[2])
        else body.push(line)
      } else if (CHECKBOX.test(line) || HEADING.test(line)) {
        into = undefined
        body.push(line)
      } else (into ?? body).push(line)
    })
    tickets.push({ n, file: f.name, title, body: body.join('\n').replace(/\n{3,}/g, '\n\n').trim(), blockedText: blocked.join('\n').trim() })
  }
  return { tickets, skipped }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NUMBER = /(?<![\p{L}\p{N}])\d+(?![\p{L}\p{N}])/gu
const RANGE = /(?<![\p{L}\p{N}])(\d{1,6})\s*(?:-|–|—|\.\.)\s*(\d{1,6})(?![\p{L}\p{N}])/gu

/** The ticket numbers a ticket's Blocked by names: titles first (their own digits are no numbers), then numbers and ranges. */
function resolveBlockers(t: Ticket, all: readonly Ticket[]): { blockers: number[]; warnings: string[] } {
  if (!t.blockedText || NONE.test(t.blockedText)) return { blockers: [], warnings: [] }
  const found = new Set<number>()
  const unknown = new Set<string>()
  let self = false
  const refer = (n: number, raw: string): void => {
    if (n === t.n) self = true
    else if (all.some((o) => o.n === n)) found.add(n)
    else unknown.add(cleanLine(raw, 12))
  }
  // longest first, so a title inside a longer one is not taken from it
  const titles = [...all].sort((a, b) => b.title.length - a.title.length).map((o) => ({ o, re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(o.title)}(?![\\p{L}\\p{N}])`, 'giu') }))
  let text = t.blockedText
    .split('\n')
    .map((line) => {
      let rest = line
      for (const { o, re } of titles) {
        const next = rest.replace(re, ' ')
        if (next === rest) continue
        rest = next
        refer(o.n, o.title)
      }
      // "1. 02: API": an ordered list's own number is no ticket when the item names one another way
      const marker = /^\s*\d{1,3}[.)]\s+/.exec(rest)
      return marker && (rest !== line || /\d/.test(rest.slice(marker[0].length))) ? rest.slice(marker[0].length) : rest
    })
    .join('\n')
  // 01-03 between two ticket numbers is every ticket from 01 to 03; any other pair of numbers counts one by one
  text = text.replace(RANGE, (m, a: string, b: string) => {
    if (!all.some((o) => o.n === Number(a)) || !all.some((o) => o.n === Number(b))) return m
    const [lo, hi] = [Math.min(Number(a), Number(b)), Math.max(Number(a), Number(b))]
    for (const o of all) if (o.n >= lo && o.n <= hi) refer(o.n, String(o.n))
    return ' '
  })
  for (const m of text.matchAll(NUMBER)) refer(Number(m[0]), m[0])
  const warnings: string[] = []
  if (unknown.size) warnings.push(`${t.file}: Blocked by names ${[...unknown].join(', ')}, which ${unknown.size === 1 ? 'is no ticket' : 'are no tickets'} of this set (no edge)`)
  if (self) warnings.push(`${t.file}: Blocked by names the ticket itself (no edge)`)
  return { blockers: [...found].sort((a, b) => a - b), warnings }
}

/** Blockers before the tickets they block (lowest number first among the free ones), or the loop that prevents it. */
function blockingOrder(tickets: readonly Ticket[], edges: ReadonlyMap<number, number[]>): { ok: true; order: Ticket[] } | { ok: false; error: string } {
  const sorted = [...tickets].sort((a, b) => a.n - b.n)
  const placed = new Set<number>()
  const order: Ticket[] = []
  while (order.length < sorted.length) {
    const next = sorted.find((t) => !placed.has(t.n) && edges.get(t.n)!.every((b) => placed.has(b)))
    if (!next) {
      // every ticket left waits for another one left: walk the waits until one comes round again
      const path: number[] = []
      let cur = sorted.find((t) => !placed.has(t.n))!.n
      while (!path.includes(cur)) {
        path.push(cur)
        cur = edges.get(cur)!.find((b) => !placed.has(b))!
      }
      const loop = [...path.slice(path.indexOf(cur)), cur].map(pad)
      return { ok: false, error: `the tickets block each other in a loop: ${loop.join(' waits for ')}. Fix their Blocked by lines and import again; nothing was imported` }
    }
    placed.add(next.n)
    order.push(next)
  }
  return { ok: true, order }
}

/** FNV-1a, 8 hex digits: enough to see that one ticket changed (the ledger keeps the format, shared/ledger.ts). */
function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

const CUT_NOTE = '[cut to fit: the ticket file below has the rest]'

/** The body, then a line that points at the file; a body that does not fit is cut so the pointer still does. */
function ticketDetail(t: Ticket, where: string): { detail: string; cut: boolean } {
  const pointer = cleanLine(`Ticket: ${where}/${t.file}`, 1000)
  const body = cleanText(t.body, Number.MAX_SAFE_INTEGER)
  const full = body ? `${body}\n\n${pointer}` : pointer
  if (full.length <= DETAIL_MAX) return { detail: full, cut: false }
  const room = DETAIL_MAX - pointer.length - CUT_NOTE.length - 2
  return { detail: `${body.slice(0, room).trimEnd()}\n${CUT_NOTE}\n${pointer}`, cut: true }
}

/**
 * One import as one fold over createTask / updateTask, so a refusal anywhere leaves the ledger as it was. A ticket
 * with no task becomes one; a done or dropped task stays as it is; an open task whose file did not change since the
 * last import is left (with the ledger's own edits); one whose file changed takes the file's title, detail and edges.
 */
export function importTickets(data: LedgerData, set: TicketSet, by: string, now = Date.now()): TicketImport {
  if (!isFeatureName(set.feature)) return { ok: false, error: `not a ticket set name: ${cleanLine(set.feature, 80)}` }
  // ticket text is written by a model: it never carries the owner's mark, whoever starts the import
  const actor = cleanLine(by, 80) && cleanLine(by, 80) !== OWNER ? by : TICKET_ACTOR
  const { tickets, skipped } = parseTickets(set.files)
  if (!tickets.length) return { ok: false, error: `no ticket could be read in ${set.feature}${skipped.length ? `: ${skipped.slice(0, 5).map((s) => `${s.file} (${s.why})`).join('; ')}` : ''}` }
  const warnings: string[] = []
  const edges = new Map<number, number[]>()
  for (const t of tickets) {
    const r = resolveBlockers(t, tickets)
    edges.set(t.n, r.blockers)
    warnings.push(...r.warnings)
  }
  const sorted = blockingOrder(tickets, edges)
  if (!sorted.ok) return sorted
  const prefix = `${set.feature}#`
  const ofSet = new Set(data.tasks.filter((x) => x.ticket?.startsWith(prefix)).map((x) => x.id))
  const ids = new Map<number, string>()
  const created: Task[] = []
  const updated: Task[] = []
  const unchanged: Task[] = []
  let d = data
  for (const t of sorted.order) {
    const key = `${prefix}${t.n}`
    const blockers = edges.get(t.n)!
    // the resolved edges count too: a blocker whose file appears later changes what the same text means
    const ticketHash = hash([t.title, t.body, t.blockedText, blockers.join(',')].join('\0'))
    const existing = d.tasks.find((x) => x.ticket === key)
    if (existing && (existing.state === 'done' || existing.state === 'dropped' || existing.ticketHash === ticketHash)) {
      unchanged.push(existing)
      ids.set(t.n, existing.id)
      continue
    }
    const title = cleanLine(t.title, TITLE_MAX)
    if (cleanLine(t.title, Number.MAX_SAFE_INTEGER).length > TITLE_MAX) warnings.push(`${t.file}: title cut to ${TITLE_MAX} characters`)
    const { detail, cut } = ticketDetail(t, set.where)
    if (cut) warnings.push(`${t.file}: body cut to fit a task's detail (the file has all of it)`)
    const deps = blockers.map((n) => ids.get(n)!)
    const r = existing
      ? updateTask(d, existing.id, { title, detail, deps: [...existing.deps.filter((x) => !ofSet.has(x)), ...deps] }, actor, now)
      : createTask(d, { title, detail, deps }, actor, now)
    if (!r.ok) return { ok: false, error: `${t.file}: ${r.error}; nothing was imported` }
    const task: Task = { ...r.task, ticket: key, ticketHash }
    d = { ...r.data, tasks: r.data.tasks.map((x) => (x.id === task.id ? task : x)) }
    ;(existing ? updated : created).push(task)
    ids.set(t.n, task.id)
  }
  return { ok: true, data: d, created, updated, unchanged, skipped, warnings }
}

const LIST_MAX = 30
const REPLY_MAX = 4000

/** What an import did, for the tool's result and the Tasks tab. */
export function formatImport(feature: string, r: Extract<TicketImport, { ok: true }>): string {
  const lines = [`Tickets from ${feature}: ${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged.`]
  const list = (head: string, items: string[]): void => {
    if (!items.length) return
    lines.push(head, ...items.slice(0, LIST_MAX).map((s) => `  ${s}`))
    if (items.length > LIST_MAX) lines.push(`  … ${items.length - LIST_MAX} more`)
  }
  list(
    'Created:',
    r.created.map((t) => `${t.id} ${pad(Number(t.ticket?.split('#')[1]))}: ${t.title}${t.deps.length ? ` (after ${t.deps.join(', ')})` : ''}`)
  )
  list('Skipped files:', r.skipped.map((s) => `${s.file}: ${s.why}`))
  list('Warnings:', r.warnings)
  const text = lines.join('\n')
  return text.length > REPLY_MAX ? `${text.slice(0, REPLY_MAX - 2)} …` : text
}

/** The Tasks tab's details line: the ticket a task came from, else who added it. */
export function taskOrigin(t: Task, titles: ReadonlyMap<string, string>): string {
  const who = t.createdBy === OWNER ? 'you' : (titles.get(t.createdBy) ?? `card ${t.createdBy}`)
  if (!t.ticket) return `Added by ${who}`
  return t.createdBy === TICKET_ACTOR ? `From ticket ${t.ticket}` : `From ticket ${t.ticket}, imported by ${who}`
}
