import { describe, expect, it } from 'vitest'
import { createTask, emptyLedger, formatTasks, OWNER, sanitizeLedger, updateTask, type LedgerData, type Task } from '@shared/ledger'
import { formatImport, importTickets, parseTickets, taskOrigin, TICKET_ACTOR, type TicketFile } from '@shared/tickets'

const WHERE = 'C:/p/.scratch/f/issues'
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-')
/** A ticket file in the shape /to-tickets writes. */
const ticket = (n: string, title: string, blocked = 'None (can start immediately)', body = 'A user can do the thing.'): TicketFile => ({
  name: `${n}-${slug(title)}.md`,
  text: `# ${n}: ${title}\n\n**What to build:** ${body}\n\n**Blocked by:** ${blocked}\n\n**Status:** ready-for-agent\n\n- [ ] it works\n- [ ] it is tested\n`
})
const run = (files: TicketFile[], data: LedgerData = emptyLedger(), by = 'cond') => {
  const r = importTickets(data, { feature: 'f', where: WHERE, files }, by, 5)
  if (!r.ok) throw new Error(r.error)
  return r
}
const byTicket = (d: LedgerData, n: number): Task => d.tasks.find((t) => t.ticket === `f#${n}`)!
const ok = (r: ReturnType<typeof createTask>): LedgerData => {
  if (!r.ok) throw new Error(r.error)
  return r.data
}

describe('parseTickets', () => {
  const template = [
    '# 01: Add the schema',
    '',
    '**What to build:** A user can save a draft and see it again after a reload.',
    '',
    '**Blocked by:** None (can start immediately)',
    '',
    '**Status:** ready-for-agent',
    '',
    '- [ ] Drafts survive a reload',
    '- [ ] An empty draft is not saved',
    ''
  ]

  it('reads the /to-tickets template: number, title, body without the Blocked by and Status fields', () => {
    const { tickets, skipped } = parseTickets([{ name: '01-add-the-schema.md', text: template.join('\n') }])
    expect(skipped).toEqual([])
    expect(tickets).toEqual([
      {
        n: 1,
        file: '01-add-the-schema.md',
        title: 'Add the schema',
        blockedText: 'None (can start immediately)',
        body: '**What to build:** A user can save a draft and see it again after a reload.\n\n- [ ] Drafts survive a reload\n- [ ] An empty draft is not saved'
      }
    ])
  })

  it('reads CRLF text (and a BOM) the same as LF', () => {
    const lf = parseTickets([{ name: '01-a.md', text: template.join('\n') }])
    const crlf = parseTickets([{ name: '01-a.md', text: `\ufeff${template.join('\r\n')}` }])
    expect(crlf).toEqual(lf)
  })

  it('takes the number from the file name, else from the heading', () => {
    const { tickets } = parseTickets([
      { name: '07-x.md', text: '# 03: The name wins\n' },
      { name: 'later.md', text: '# Ticket 12 - From the heading\n' },
      { name: 'odd.md', text: '# #4: Hash form\n' }
    ])
    expect(tickets.map((t) => [t.n, t.title])).toEqual([
      [7, 'The name wins'],
      [12, 'From the heading'],
      [4, 'Hash form']
    ])
  })

  it('skips a file with no number, no title or a number already taken, with the reason', () => {
    const { tickets, skipped } = parseTickets([
      { name: '01-first.md', text: '# 01: First\n' },
      { name: '01-again.md', text: '# 01: Again\n' },
      { name: 'notes.md', text: '# Notes\n\nnothing numbered here' },
      { name: '05-empty.md', text: '# 05:\n\n**Blocked by:** 01\n' },
      { name: '06-no-heading.md', text: 'just a paragraph' }
    ])
    expect(tickets.map((t) => t.file)).toEqual(['01-first.md'])
    expect(skipped.map((s) => s.file)).toEqual(['01-again.md', 'notes.md', '05-empty.md', '06-no-heading.md'])
    expect(skipped[0].why).toMatch(/01 is taken by 01-first\.md/)
    expect(skipped[1].why).toMatch(/number/)
    expect(skipped[2].why).toMatch(/title/)
    expect(skipped[3].why).toMatch(/title/)
  })

  it('a Blocked by value runs over following lines until the next field, checkbox or heading', () => {
    const { tickets } = parseTickets([{ name: '03-c.md', text: '# 03: C\n\n**Blocked by:**\n- 01: Add schema\n\n- 02: API\n**Status:** ready\nmore status\n\n- [ ] done when\n\n## Notes\nkept' }])
    expect(tickets[0].blockedText).toBe('- 01: Add schema\n\n- 02: API')
    expect(tickets[0].body).toBe('- [ ] done when\n\n## Notes\nkept')
  })
})

describe('importTickets: blocking edges', () => {
  const BASE = [ticket('01', 'Add schema'), ticket('02', 'API'), ticket('03', 'OAuth2 login')]
  /** The tickets the task of a fourth ticket waits for, given its Blocked by text. */
  const blockersOf = (blocked: string) => {
    const r = run([...BASE, ticket('04', 'Export', blocked)])
    const t4 = byTicket(r.data, 4)
    return { deps: t4.deps.map((id) => r.data.tasks.find((t) => t.id === id)!.ticket).sort(), warnings: r.warnings }
  }

  it.each([
    ['None (can start immediately)', []],
    ['01', ['f#1']],
    ['01, 02', ['f#1', 'f#2']],
    ['#1 and #2', ['f#1', 'f#2']],
    ['01: Add schema, 02: API', ['f#1', 'f#2']],
    ['\n- 01: Add schema\n- 02: API', ['f#1', 'f#2']],
    ['01-03', ['f#1', 'f#2', 'f#3']],
    ['add SCHEMA', ['f#1']],
    ['the OAuth2 login work', ['f#3']],
    // an ordered list's own numbers are no tickets when the item names one; a bare "NN." still is one
    ['\n1. 02: API\n2. 03', ['f#2', 'f#3']],
    ['\n1. API\n2. OAuth2 login', ['f#2', 'f#3']],
    ['02. after the API shape is agreed', ['f#2']],
    ['01. needs the data first', ['f#1']]
  ])('%j', (blocked, deps) => {
    expect(blockersOf(blocked)).toEqual({ deps, warnings: [] })
  })

  it('an unknown number and a reference to itself are warnings, not edges', () => {
    const r = blockersOf('01, 07 and 04')
    expect(r.deps).toEqual(['f#1'])
    expect(r.warnings).toHaveLength(2)
    expect(r.warnings.join('\n')).toMatch(/04-export\.md.*07/)
    expect(r.warnings.join('\n')).toMatch(/04-export\.md.*itself/)
  })

  it('creates in blocking order, not file order', () => {
    const r = run([ticket('01', 'Needs the other', '02'), ticket('02', 'Comes first')])
    expect(r.created.map((t) => [t.id, t.ticket, t.deps])).toEqual([
      ['T1', 'f#2', []],
      ['T2', 'f#1', ['T1']]
    ])
  })

  it('a cycle refuses the whole import and names the tickets', () => {
    const before = run([ticket('09', 'Unrelated')]).data
    const r = importTickets(before, { feature: 'f', where: WHERE, files: [ticket('01', 'A', '02'), ticket('02', 'B', '03'), ticket('03', 'C', '01'), ticket('04', 'D')] }, 'cond')
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.error).toMatch(/01.*02.*03/)
    expect(before.tasks.map((t) => t.ticket)).toEqual(['f#9'])
  })
})

describe('importTickets: a second import', () => {
  const FILES = [ticket('01', 'Schema'), ticket('02', 'API', '01'), ticket('03', 'UI', '02')]

  it('changes nothing when the files did not change (CRLF or not)', () => {
    const first = run(FILES)
    expect(first.created).toHaveLength(3)
    const again = run(
      FILES.map((f) => ({ ...f, text: f.text.replace(/\n/g, '\r\n') })),
      first.data
    )
    expect([again.created.length, again.updated.length, again.unchanged.length]).toEqual([0, 0, 3])
    expect(again.data).toEqual(first.data)
  })

  it("keeps the ledger's own edits to a task whose ticket did not change", () => {
    let d = run(FILES).data
    d = ok(updateTask(d, byTicket(d, 1).id, { title: 'Schema, as the owner put it', detail: 'mine' }, OWNER))
    const again = run(FILES, d)
    expect(byTicket(again.data, 1)).toMatchObject({ title: 'Schema, as the owner put it', detail: 'mine', updatedBy: OWNER })
  })

  it('a changed file updates its task only: title, detail and edges; state, owner, reason and result stay', () => {
    let d = run(FILES).data
    const api = byTicket(d, 2).id
    d = ok(updateTask(d, byTicket(d, 1).id, { state: 'done', result: 'shipped' }, 'c1'))
    d = ok(updateTask(d, api, { owner: 'c1', reason: 'half way' }, 'cond'))
    const r = run([FILES[0], ticket('02', 'API v2', 'None', 'Now with paging.'), FILES[2]], d)
    expect(r.updated.map((t) => t.id)).toEqual([api])
    expect(r.unchanged).toHaveLength(2)
    expect(byTicket(r.data, 2)).toMatchObject({ title: 'API v2', state: 'doing', owner: 'c1', reason: 'half way', deps: [] })
    expect(byTicket(r.data, 2).detail).toMatch(/^\*\*What to build:\*\* Now with paging\./)
    expect(byTicket(r.data, 3)).toEqual(byTicket(d, 3))
  })

  it('a done or dropped task is left exactly as it is, and still serves as a dependency', () => {
    let d = run(FILES).data
    d = ok(updateTask(d, byTicket(d, 1).id, { state: 'done', result: 'shipped' }, 'c1'))
    d = ok(updateTask(d, byTicket(d, 3).id, { state: 'dropped', reason: 'not needed' }, 'cond'))
    const r = run([ticket('01', 'Schema rewritten', 'None', 'other'), FILES[1], ticket('03', 'UI rewritten'), ticket('04', 'Docs', '01')], d)
    expect(byTicket(r.data, 1)).toEqual(byTicket(d, 1))
    expect(byTicket(r.data, 3)).toEqual(byTicket(d, 3))
    expect(byTicket(r.data, 4).deps).toEqual([byTicket(d, 1).id])
  })

  it('an update keeps deps on tasks that are not tickets of this set, and drops a ticket edge the file no longer has', () => {
    let d = run(FILES).data
    d = ok(createTask(d, { title: 'Design review' }, 'cond'))
    const review = d.tasks.at(-1)!.id
    const api = byTicket(d, 2)
    d = ok(updateTask(d, api.id, { deps: [...api.deps, review] }, 'cond'))
    const r = run([FILES[0], ticket('02', 'API', 'None (can start immediately)', 'changed'), FILES[2]], d)
    expect(byTicket(r.data, 2).deps).toEqual([review])
  })

  it('a full ledger refuses with nothing created', () => {
    let d = emptyLedger()
    for (let i = 0; i < 499; i++) d = ok(createTask(d, { title: `t${i}` }, 'cond'))
    const r = importTickets(d, { feature: 'f', where: WHERE, files: FILES }, 'cond')
    expect(r.ok ? '' : r.error).toMatch(/at most 500/)
  })
})

describe('importTickets: what an imported task carries', () => {
  it('never the owner mark, whoever starts the import', () => {
    for (const by of [OWNER, '', '  ']) {
      const r = run([ticket('01', 'Schema')], emptyLedger(), by)
      expect(r.created[0]).toMatchObject({ createdBy: TICKET_ACTOR, updatedBy: TICKET_ACTOR })
      expect(formatTasks(r.data.tasks, r.data.tasks, new Map())).not.toContain('by owner')
    }
    // an update of a task the owner edited last is the file's text, not the owner's
    let d = run([ticket('01', 'Schema')]).data
    d = ok(updateTask(d, 'T1', { reason: 'owner note' }, OWNER))
    const r = run([ticket('01', 'Schema', 'None', 'changed')], d, OWNER)
    expect(byTicket(r.data, 1).updatedBy).toBe(TICKET_ACTOR)
  })

  it('a pointer to the file as the last detail line; a long title and a long body are cut and reported', () => {
    const r = run([ticket('01', 'x'.repeat(200), 'None', 'y'.repeat(3000)), ticket('02', 'Short')])
    const long = byTicket(r.data, 1)
    expect(long.title).toHaveLength(120)
    expect(long.detail!.length).toBeLessThanOrEqual(2000)
    const lines = long.detail!.split('\n')
    expect(lines.at(-1)).toBe(`Ticket: ${WHERE}/01-${'x'.repeat(200)}.md`)
    expect(lines.at(-2)).toMatch(/cut/)
    expect(r.warnings.join('\n')).toMatch(/01-x+\.md: title cut to 120/)
    expect(r.warnings.join('\n')).toMatch(/01-x+\.md: .*cut/)
    expect(byTicket(r.data, 2).detail).toBe(`**What to build:** A user can do the thing.\n\n- [ ] it works\n- [ ] it is tested\n\nTicket: ${WHERE}/02-short.md`)
  })

  it('the ticket fields survive sanitizeLedger; malformed ones are dropped', () => {
    const d = run([ticket('01', 'Schema'), ticket('02', 'API')]).data
    expect(sanitizeLedger(JSON.parse(JSON.stringify(d)))).toEqual(d)
    const base = { title: 't', state: 'todo', deps: [], createdBy: 'c', createdAt: 1, updatedAt: 1 }
    const back = sanitizeLedger({
      tasks: [
        { ...base, id: 'T1', ticket: 'feat-1.x_y#3', ticketHash: '0a1b2c3d' },
        { ...base, id: 'T2', ticket: 'feat-1.x_y#3', ticketHash: '0a1b2c3d' }, // the same ticket twice: the first keeps it
        { ...base, id: 'T3', ticket: '../up#1', ticketHash: '0a1b2c3d' },
        { ...base, id: 'T4', ticket: 'a b#1' },
        { ...base, id: 'T5', ticket: 'f#x' },
        { ...base, id: 'T6', ticket: 'f#2', ticketHash: 'not-a-hash' },
        { ...base, id: 'T7', ticketHash: '0a1b2c3d' },
        { ...base, id: 'T8', ticket: '..#1' }
      ],
      nextTaskId: 9
    })
    expect(back.tasks.map((t) => [t.id, t.ticket, t.ticketHash])).toEqual([
      ['T1', 'feat-1.x_y#3', '0a1b2c3d'],
      ['T2', undefined, undefined],
      ['T3', undefined, undefined],
      ['T4', undefined, undefined],
      ['T5', undefined, undefined],
      ['T6', 'f#2', undefined],
      ['T7', undefined, undefined],
      ['T8', undefined, undefined]
    ])
  })
})

describe('formatImport and taskOrigin', () => {
  it('says what was created with ids and titles, the counts, skipped files and warnings', () => {
    const first = run([ticket('01', 'Schema'), ticket('02', 'API', '01')])
    const r = run([ticket('01', 'Schema'), ticket('02', 'API', '01, 09', 'changed'), ticket('03', 'UI', '02'), { name: 'notes.md', text: '# Notes' }], first.data)
    const text = formatImport('f', r)
    expect(text.split('\n')[0]).toBe('Tickets from f: 1 created, 1 updated, 1 unchanged.')
    expect(text).toContain('T3 03: UI (after T2)')
    expect(text).toMatch(/notes\.md: .*number/)
    expect(text).toMatch(/02-api\.md.*09/)
  })

  it('stays short however many tickets there are', () => {
    const files = Array.from({ length: 150 }, (_, i) => ticket(String(i + 1).padStart(3, '0'), `Ticket number ${i + 1} with a longer title to fill the reply`))
    const text = formatImport('f', run(files))
    expect(text.length).toBeLessThanOrEqual(4000)
    expect(text).toMatch(/more/)
  })

  it('the details line names the ticket a task came from', () => {
    const titles = new Map([['c1', 'Conductor']])
    const r = run([ticket('01', 'Schema')], emptyLedger(), TICKET_ACTOR)
    expect(taskOrigin(r.created[0], titles)).toBe('From ticket f#1')
    expect(taskOrigin(run([ticket('01', 'Schema')], emptyLedger(), 'c1').created[0], titles)).toBe('From ticket f#1, imported by Conductor')
    const plain = ok(createTask(emptyLedger(), { title: 'mine' }, OWNER)).tasks[0]
    expect(taskOrigin(plain, titles)).toBe('Added by you')
    expect(taskOrigin({ ...plain, createdBy: 'c9' }, titles)).toBe('Added by card c9')
  })
})
