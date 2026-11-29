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
  /** the heading without the ticket's number, as cleanLine leaves it (never empty) */
  title: string
  /** the file without its heading, Blocked by and Status fields */
  body: string
  /** the Blocked by value as written: '' when the field is empty, undefined when the file has no such field */
  blockedText: string | undefined
  /** the body lines right after a Blocked by value that it does not take, read only to say a ticket they name */
  blockedTail: string | undefined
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
// `# 01 Title`: the number is the ticket's only when it is the file's (`# 7 Habits` keeps its 7)
const SPACED = /^(?:ticket\s*)?#?(\d{1,6})\s+(.*)$/i
// `**Label:** x`, `**Label**: x`, `*Label:* x`; for the two fields read here also `**Label** x`
const EMPHASIS_FIELD = /^\s*(?:[-*+]\s+)?(\*\*|\*|__|_)\s*([^*_:\n]{1,40}?)\s*(:?)\s*\1(?![*_])\s*(:?)\s*(.*)$/
const PLAIN_FIELD = /^\s*(?:[-*+]\s+)?(blocked\s+by|status)\s*:\s*(.*)$/i
const CHECKBOX = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/
const LIST_ITEM = /^\s*(?:[-*+•]|\d{1,6}[.)])\s+\S/

const pad = (n: number): string => String(n).padStart(2, '0')

type FieldKind = 'blocked by' | 'status' | 'other'
const kindOf = (label: string): FieldKind => {
  const l = label.toLowerCase().replace(/\s+/g, ' ').trim()
  return l === 'blocked by' || l === 'status' ? l : 'other'
}

/** A field line: Blocked by and Status in any of their forms (a heading among them), any other only as a bold or italic label with a colon. */
function fieldAt(line: string): { kind: FieldKind; rest: string; heading: boolean } | undefined {
  const h = HEADING.exec(line)
  if (h) {
    const kind = kindOf(h[1].replace(/[*_]/g, '').replace(/:\s*$/, ''))
    return kind === 'other' ? undefined : { kind, rest: '', heading: true }
  }
  const e = EMPHASIS_FIELD.exec(line)
  if (e && (kindOf(e[2]) !== 'other' || e[3] || e[4])) return { kind: kindOf(e[2]), rest: e[5].trim(), heading: false }
  const p = PLAIN_FIELD.exec(line)
  return p ? { kind: kindOf(p[1]), rest: p[2].trim(), heading: false } : undefined
}

interface OpenField {
  blocked: boolean
  heading: boolean
  /** the field's own line holds a value, which ends with that line unless a list comes right under it */
  inline: boolean
  value: string[]
  /** blank lines seen since the last value line: the value's, or the body's once the next line says the value ended */
  held: number
  /** the value goes on as a list (under the field line), which runs on over blank lines between its items */
  list: boolean
}

/**
 * Whether a line after a field's value so far still belongs to it. A line right after it does, but under a value on the
 * field's own line only a list item does. After a blank line only a list under an empty field line does (or, under a
 * heading, its first block), so the prose after a field is body.
 */
function continues(f: OpenField, line: string): boolean {
  if (!f.held) return !f.inline || f.list || LIST_ITEM.test(line)
  if (!f.value.length) return f.heading || LIST_ITEM.test(line)
  return f.list && LIST_ITEM.test(line)
}

/** Each file into a ticket, or a reason it was skipped. */
export function parseTickets(files: readonly TicketFile[]): { tickets: Ticket[]; skipped: SkippedFile[] } {
  const tickets: Ticket[] = []
  const skipped: SkippedFile[] = []
  for (const f of files) {
    const lines = f.text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
    const h = lines.findIndex((l) => HEADING.test(l) && !fieldAt(l))
    const heading = h < 0 ? '' : HEADING.exec(lines[h])![1]
    const fromName = /^\d{1,6}/.exec(f.name)
    const numbered = NUMBERED.exec(heading)
    const spaced = !numbered && fromName ? SPACED.exec(heading) : null
    const own = spaced && Number(spaced[1]) === Number(fromName![0]) ? spaced[2] : undefined
    const title = cleanLine(numbered ? numbered[2] : (own ?? heading), Number.MAX_SAFE_INTEGER)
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
    const body: string[] = []
    const tail: string[] = []
    let tailing = false
    let blocked: string[] | undefined
    let open: OpenField | undefined
    const close = (): void => {
      if (open?.blocked) blocked = [...(blocked ?? []), ...open.value]
      for (let k = 0; k < (open?.held ?? 0); k++) body.push('')
      open = undefined
    }
    lines.forEach((line, i) => {
      if (i === h) return
      const field = fieldAt(line)
      // a list item under an open field is part of it, a bold label in it too (- **01**: Add schema)
      const plain = (!field || LIST_ITEM.test(line)) && !HEADING.test(line) && !CHECKBOX.test(line)
      if (field && field.kind !== 'other') {
        tailing = false
        close()
        open = { blocked: field.kind === 'blocked by', heading: field.heading, inline: !!field.rest, value: field.rest ? [field.rest] : [], held: 0, list: false }
        if (open.blocked) blocked ??= []
      } else if (!line.trim()) {
        tailing = false
        if (open) open.held++
        else body.push(line)
      } else if (open && plain && continues(open, line)) {
        if (open.value.length === (open.inline ? 1 : 0)) open.list = LIST_ITEM.test(line)
        else for (; open.held; open.held--) open.value.push('')
        open.held = 0
        open.value.push(line)
      } else {
        // the lines right under a Blocked by value that it does not take are body, and say a ticket they name; so does
        // a list after a blank line under it, which could as well be the body's
        if (!plain) tailing = false
        else if (open) tailing = open.blocked && open.value.length > 0 && (!open.held || LIST_ITEM.test(line))
        close()
        body.push(line)
        if (tailing) tail.push(line)
      }
    })
    close()
    tickets.push({
      n,
      file: f.name,
      title,
      body: body.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
      blockedText: blocked?.join('\n').trim(),
      blockedTail: tail.length ? tail.join('\n') : undefined
    })
  }
  return { tickets, skipped }
}

/** How much of a Blocked by value is read: a list of blockers fits many times over, and the cost stays bounded. */
const BLOCKED_READ_MAX = 2000
// a value that says there is no blocker: None, N/A, Nothing, No blockers, 없음, or a dash alone
const NONE = /^[\s"'`“”‘’([*_+•-]*(?:none|n\/a|nothing|no\s+blockers?|없음)(?![\p{L}\p{N}])|^[\s*_–—-]+$/iu
// what may come before an item's reference: space, a bullet, quotes, brackets, emphasis
const LEAD = /[\s"'`“”‘’«»()[\]{}<>*_+•·-]*/y
// a ticket number at an item's start, after #, "ticket" or "issue" or not: 01, #1, Ticket 02
const REF = /(?:(?:tickets?|issues?)\s*#?\s*|#\s*)?(\d{1,6})(?![\p{L}\p{N}])/iuy
// the rest of a range of them: 01-03, 01 – 03, 01..03, 01 through 03, tickets 1 to 3
const RANGE = /(\s*)(-|–|—|\.\.|to(?![\p{L}\p{N}])|through(?![\p{L}\p{N}]))(\s*)#?(\d{1,6})(?![\p{L}\p{N}])/iuy
const PADDED = /^0\d/
// one more ticket number after a slash: 01/02, #1/#2
const SLASHED = /\s*\/\s*#?(\d{1,6})(?![\p{L}\p{N}])/uy
// the rest of a ticket's file name after its number: 03-phase-2-ui.md
const FILE_REST = /[-_]\p{L}[\p{L}\p{N}._-]*/uy
// digits joined by - . / or :, of which three groups or more are a date, a version or a time, never a ticket
const NUMBERS = /\d+(?:[-./:]\d+)*/y
const SEPARATOR = /[,;&+]|(?<![\p{L}\p{N}])(?:and|or|then|및)(?![\p{L}\p{N}])/uy
const SPACE = /\s+/y
// a line's leading 1. or 3) is a list's marker, in any order, never 01.: a leading zero is how a ticket number is written
const LIST_MARKER = /^\s*[1-9]\d{0,2}[.)](?=\s|$)/
// a markdown link's target, which is not read: [01](01-add-schema.md)
const LINK_TARGET = /\]\([^)\n]*\)/g
const BOUNDARY = /^(?![\p{L}\p{N}])/u
const WORD = /[\p{L}\p{N}]/u

interface TitleNode {
  next: Map<string, TitleNode>
  n?: number
}

/** What a set's Blocked by values are read against: its ticket numbers, sorted, and its titles in a trie (lower case). */
interface TicketIndex {
  known: ReadonlySet<number>
  numbers: readonly number[]
  titles: TitleNode
  /** each ticket's title as written, to name it in a warning */
  names: ReadonlyMap<number, string>
}

function indexTickets(tickets: readonly Ticket[]): TicketIndex {
  const titles: TitleNode = { next: new Map() }
  for (const t of tickets) {
    const title = t.title.toLowerCase()
    if (title.length > BLOCKED_READ_MAX) continue
    let node = titles
    for (const ch of title) {
      let child = node.next.get(ch)
      if (!child) node.next.set(ch, (child = { next: new Map() }))
      node = child
    }
    node.n ??= t.n
  }
  const known = new Set(tickets.map((t) => t.n))
  return { known, numbers: [...known].sort((a, b) => a - b), titles, names: new Map(tickets.map((t) => [t.n, cleanLine(t.title, 80)])) }
}

/** The longest title `s` starts with at `at` that no letter or digit follows: one walk down the trie. */
function titleAt(s: string, at: number, root: TitleNode): { n: number; end: number } | undefined {
  let found: { n: number; end: number } | undefined
  let node: TitleNode | undefined = root
  for (let i = at; i < s.length; ) {
    const ch = String.fromCodePoint(s.codePointAt(i)!)
    node = node.next.get(ch)
    if (!node) break
    i += ch.length
    if (node.n !== undefined && BOUNDARY.test(s.slice(i, i + 2))) found = { n: node.n, end: i }
  }
  return found
}

type Refs = Array<[n: number, raw: string]>

/** The ticket numbers a reference at `at` names (a number, a range or a slashed list of them, a file name), and where it ends. */
function numberAt(s: string, at: number, index: TicketIndex): { refs: Refs; end: number } | undefined {
  REF.lastIndex = at
  const m = REF.exec(s)
  if (!m) return undefined
  let end = REF.lastIndex
  NUMBERS.lastIndex = end - m[1].length
  if (NUMBERS.exec(s)![0].split(/[-./:]/).length > 2) return undefined
  const a = Number(m[1])
  RANGE.lastIndex = end
  const r = RANGE.exec(s)
  // a dash makes a range only between numbers written alike: 01 – 03 or 1-3, never 02 - 3 endpoints
  if (r && (!/[-–—]/.test(r[2]) || !(r[1] || r[3]) || (PADDED.test(m[1]) && PADDED.test(r[4])))) {
    const b = Number(r[4])
    if (index.known.has(a) && index.known.has(b)) {
      const [lo, hi] = a < b ? [a, b] : [b, a]
      return { refs: index.numbers.filter((n) => n >= lo && n <= hi).map((n) => [n, String(n)]), end: RANGE.lastIndex }
    }
    // not a range between two tickets: the first number is the reference, an unknown second one is still said, and a
    // ticket's number second is left to the mentions
    if (!index.known.has(b)) return { refs: [[a, m[1]], [b, r[4]]], end: RANGE.lastIndex }
  }
  const refs: Refs = [[a, m[1]]]
  // after a ticket's number, more numbers after slashes: 01/02, never 2024/05 or a URL's path
  while (index.known.has(a)) {
    SLASHED.lastIndex = end
    const p = SLASHED.exec(s)
    if (!p) break
    refs.push([Number(p[1]), p[1]])
    end = SLASHED.lastIndex
  }
  FILE_REST.lastIndex = end
  if (FILE_REST.exec(s)) end = FILE_REST.lastIndex
  return { refs, end }
}

/**
 * Where the item after `from` starts (-1: none), and whether a letter or digit comes before that. Brackets opened after
 * `from` hold no separator and no words: 01 (schema and API) is one item, 01 02 (API) a chain.
 */
function itemAfter(s: string, from: number): { next: number; words: boolean } {
  let words = false
  let depth = 0
  for (let i = from; i < s.length; i++) {
    const c = s[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1)
    else if (!depth) {
      SEPARATOR.lastIndex = i
      if (SEPARATOR.test(s)) return { next: SEPARATOR.lastIndex, words }
      words ||= WORD.test(c)
    }
  }
  return { next: -1, words }
}

/**
 * Each item of a line refers the reference it starts with: a ticket number, a range or a file name of one, else a
 * ticket's whole title. Numbers right after a number with only spaces between count too, when nothing else follows
 * them in the item (01 02, never 01 2 endpoints). Returns the line with what was taken blanked out.
 */
function readItems(line: string, index: TicketIndex, refer: (n: number, raw: string) => void): string {
  const taken: Array<[number, number]> = []
  for (let start = 0; start >= 0 && start < line.length; ) {
    LEAD.lastIndex = start
    LEAD.exec(line)
    const at = LEAD.lastIndex
    let end = at
    const first = numberAt(line, at, index)
    if (first) {
      const refs = [...first.refs]
      end = first.end
      const chain: Refs = []
      let chainEnd = end
      for (;;) {
        SPACE.lastIndex = chainEnd
        const next = SPACE.test(line) ? numberAt(line, SPACE.lastIndex, index) : undefined
        if (!next) break
        chain.push(...next.refs)
        chainEnd = next.end
      }
      if (chain.length && !itemAfter(line, chainEnd).words) {
        refs.push(...chain)
        end = chainEnd
      }
      for (const [n, raw] of refs) refer(n, raw)
    } else {
      const title = titleAt(line, at, index.titles)
      if (title) {
        refer(title.n, '')
        end = title.end
      }
    }
    if (end > at) taken.push([at, end])
    start = itemAfter(line, end).next
  }
  let rest = ''
  let from = 0
  for (const [a, b] of taken) {
    rest += line.slice(from, a) + ' '.repeat(b - a)
    from = b
  }
  return rest + line.slice(from)
}

/**
 * A value's lines as they are read: at most BLOCKED_READ_MAX characters, never ending in a word or number cut in two (12
 * read as 1), lower case, list markers and link targets blanked.
 */
function readable(text: string): string[] {
  let end = Math.min(text.length, BLOCKED_READ_MAX)
  if (end < text.length && WORD.test(text[end])) while (end && WORD.test(text[end - 1])) end--
  return text
    .slice(0, end)
    .toLowerCase()
    .replace(LINK_TARGET, (m) => `]${' '.repeat(m.length - 1)}`)
    .split('\n')
    .map((line) => line.replace(LIST_MARKER, (m) => ' '.repeat(m.length)))
}

/** Each ticket a line mentions by its number or its title, into `into` (ticket → how to name it). */
function mentionsIn(line: string, index: TicketIndex, into: Map<number, string>): void {
  for (let i = 0; i < line.length; ) {
    if (i && WORD.test(line[i - 1])) {
      i++
      continue
    }
    const title = titleAt(line, i, index.titles)
    if (title) {
      if (!into.has(title.n)) into.set(title.n, `"${index.names.get(title.n)}"`)
      i = title.end
      continue
    }
    NUMBERS.lastIndex = i
    const m = NUMBERS.exec(line)
    if (!m) {
      i++
      continue
    }
    i = NUMBERS.lastIndex
    const groups = m[0].split(/[-./:]/)
    if (groups.length <= 2 && !WORD.test(line[i] ?? '')) {
      for (const n of groups.map(Number)) if (index.known.has(n) && !into.has(n)) into.set(n, pad(n))
    }
    FILE_REST.lastIndex = i
    if (groups.length === 1 && FILE_REST.exec(line)) i = FILE_REST.lastIndex
  }
}

/**
 * The tickets a ticket's Blocked by names. Each line, split at , ; & + "and" "or" "then" "및", is an item, and an item
 * is a reference only by how it starts. Every other ticket number or title of the set left in the value is said in a
 * warning, unless its ticket is a blocker anyway. One pass over at most BLOCKED_READ_MAX characters, whatever the number
 * of tickets.
 */
function resolveBlockers(t: Ticket, index: TicketIndex): { blockers: number[]; warnings: string[] } {
  if (t.blockedText === undefined) return { blockers: [], warnings: [`${t.file}: no Blocked by field (no edge)`] }
  if (!t.blockedText) return { blockers: [], warnings: [`${t.file}: empty Blocked by field (no edge)`] }
  const found = new Set<number>()
  const unknown = new Set<string>()
  let self = false
  const refer = (n: number, raw: string): void => {
    if (n === t.n) self = true
    else if (index.known.has(n)) found.add(n)
    else unknown.add(raw)
  }
  const mentioned = new Map<number, string>()
  for (const line of readable(t.blockedText)) mentionsIn(readItems(line, index, refer), index, mentioned)
  // the lines right after the value, unless it said there is no blocker
  const after = new Map<number, string>()
  if (t.blockedTail && (found.size || !NONE.test(t.blockedText))) for (const line of readable(t.blockedTail)) mentionsIn(line, index, after)
  const loose = [...mentioned].filter(([n]) => !found.has(n)).map(([, name]) => name)
  const below = [...after].filter(([n]) => !found.has(n)).map(([, name]) => name)
  const warnings: string[] = []
  if (t.blockedText.length > BLOCKED_READ_MAX) warnings.push(`${t.file}: Blocked by is longer than ${BLOCKED_READ_MAX} characters, and only the first ${BLOCKED_READ_MAX} were read`)
  if (unknown.size) warnings.push(`${t.file}: Blocked by names ${[...unknown].join(', ')}, which ${unknown.size === 1 ? 'is no ticket' : 'are no tickets'} of this set (no edge)`)
  if (self) warnings.push(`${t.file}: Blocked by names the ticket itself (no edge)`)
  if (!found.size && !unknown.size && !self && (loose.length || !NONE.test(t.blockedText))) {
    warnings.push(`${t.file}: no blocker recognised in Blocked by "${cleanLine(t.blockedText, 80)}"${loose.length ? `, which mentions ${loose.join(', ')}` : ''} (no edge)`)
  } else if (loose.length) {
    warnings.push(`${t.file}: Blocked by mentions ${loose.join(', ')}, but not as ${loose.length === 1 ? 'a blocker' : 'blockers'} (no edge)`)
  }
  if (below.length) warnings.push(`${t.file}: Blocked by ends before a line that mentions ${below.join(', ')}, which is read as body (no edge)`)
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
const POINTER = 'Ticket: '

const pointerLine = (where: string, file: string): string => cleanLine(`${POINTER}${where}/${file}`, 1000)

/** The folder a detail's last line points at, while that line is still a ticket pointer (the ledger's edits may replace it). */
function pointerFolder(detail: string | undefined): string | undefined {
  const last = detail ? detail.slice(detail.lastIndexOf('\n') + 1) : ''
  const slash = last.lastIndexOf('/')
  return last.startsWith(POINTER) && slash >= POINTER.length ? last.slice(POINTER.length, slash) : undefined
}

/** The body, then a line that points at the file; a body that does not fit is cut so the pointer still does. */
function ticketDetail(t: Ticket, where: string): { detail: string; cut: boolean } {
  const pointer = pointerLine(where, t.file)
  const body = cleanText(t.body, Number.MAX_SAFE_INTEGER)
  const full = body ? `${body}\n\n${pointer}` : pointer
  if (full.length <= DETAIL_MAX) return { detail: full, cut: false }
  const room = DETAIL_MAX - pointer.length - CUT_NOTE.length - 2
  return { detail: `${body.slice(0, room).trimEnd()}\n${CUT_NOTE}\n${pointer}`, cut: true }
}

/**
 * One import as one fold over createTask / updateTask, so a refusal anywhere leaves the ledger as it was. A ticket
 * with no task becomes one; a done or dropped task stays as it is (with a warning when its ticket changed since); an
 * open task whose file did not change since the last import is left (with the ledger's own edits); one whose file
 * changed takes the file's title, detail and edges. No edge goes to a dropped task, and a set with the name of one
 * imported from another folder is refused.
 */
export function importTickets(data: LedgerData, set: TicketSet, by: string, now = Date.now()): TicketImport {
  if (!isFeatureName(set.feature)) return { ok: false, error: `not a ticket set name: ${cleanLine(set.feature, 80)}` }
  const prefix = `${set.feature}#`
  // one name in two folders shares ticket keys, so the second set would overwrite the first one's tasks. Capitals do
  // not count: a Windows folder can come with another drive letter case from a card than from the project
  const mine = (pointerFolder(pointerLine(set.where, 'x')) ?? '').toLowerCase()
  for (const x of data.tasks) {
    const theirs = x.ticket?.startsWith(prefix) ? pointerFolder(x.detail) : undefined
    if (theirs !== undefined && theirs.toLowerCase() !== mine) {
      return { ok: false, error: `ticket set "${set.feature}" in ${set.where} has the name of the set imported from ${theirs}, and the two would overwrite each other's tasks. Rename one of the two feature folders and import again; nothing was imported` }
    }
  }
  // ticket text is written by a model: it never carries the owner's mark, whoever starts the import
  const actor = cleanLine(by, 80) && cleanLine(by, 80) !== OWNER ? by : TICKET_ACTOR
  const { tickets, skipped } = parseTickets(set.files)
  if (!tickets.length) return { ok: false, error: `no ticket could be read in ${set.feature}${skipped.length ? `: ${skipped.slice(0, 5).map((s) => `${s.file} (${s.why})`).join('; ')}` : ''}` }
  const warnings: string[] = []
  const edges = new Map<number, number[]>()
  const index = indexTickets(tickets)
  for (const t of tickets) {
    const r = resolveBlockers(t, index)
    edges.set(t.n, r.blockers)
    warnings.push(...r.warnings)
  }
  const sorted = blockingOrder(tickets, edges)
  if (!sorted.ok) return sorted
  const ofSet = new Set(data.tasks.filter((x) => x.ticket?.startsWith(prefix)).map((x) => x.id))
  const ids = new Map<number, string>()
  /** tickets whose task is dropped: a dep on one could never be met */
  const dropped = new Set<number>()
  const created: Task[] = []
  const updated: Task[] = []
  const unchanged: Task[] = []
  let d = data
  for (const t of sorted.order) {
    const key = `${prefix}${t.n}`
    const blockers = edges.get(t.n)!
    // the resolved edges count too: a blocker whose file appears later changes what the same text means
    const ticketHash = hash([t.title, t.body, t.blockedText ?? '', blockers.join(',')].join('\0'))
    const existing = d.tasks.find((x) => x.ticket === key)
    const finished = existing?.state === 'done' || existing?.state === 'dropped'
    // a renumbered set would otherwise put new work under a finished task with no word
    if (finished && existing.ticketHash !== ticketHash) warnings.push(`${t.file}: changed after its task ${existing.id} was ${existing.state}; the task is left as it is`)
    if (existing && (finished || existing.ticketHash === ticketHash)) {
      unchanged.push(existing)
      ids.set(t.n, existing.id)
      if (existing.state === 'dropped') dropped.add(t.n)
      continue
    }
    const title = cleanLine(t.title, TITLE_MAX)
    if (t.title.length > TITLE_MAX) warnings.push(`${t.file}: title cut to ${TITLE_MAX} characters`)
    const { detail, cut } = ticketDetail(t, set.where)
    if (cut) warnings.push(`${t.file}: body cut to fit a task's detail (the file has all of it)`)
    for (const n of blockers) if (dropped.has(n)) warnings.push(`${t.file}: blocked by ${pad(n)}, whose task ${ids.get(n)} is dropped (no edge)`)
    const deps = blockers.filter((n) => !dropped.has(n)).map((n) => ids.get(n)!)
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
