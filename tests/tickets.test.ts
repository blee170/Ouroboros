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

  it('a list right under a field with an empty line is its value, blank lines between items too; a field, checkbox or heading ends it', () => {
    const { tickets } = parseTickets([{ name: '03-c.md', text: '# 03: C\n\n**Blocked by:**\n- 01: Add schema\n\n- 02: API\n**Status:** ready\nmore status\n\n- [ ] done when\n\n## Notes\nkept' }])
    expect(tickets[0].blockedText).toBe('- 01: Add schema\n\n- 02: API')
    expect(tickets[0].body).toBe('more status\n\n- [ ] done when\n\n## Notes\nkept')
  })

  it('a field whose own line holds a value ends with that line, unless a list item comes right under it', () => {
    for (const next of ['API keys come from the env.', '2 endpoints are added here.']) {
      const { tickets } = parseTickets([{ name: '04-e.md', text: `# 04: E\n\n**Blocked by:** None\n${next}\n\n**Status:** ready\n` }])
      expect(tickets[0]).toMatchObject({ blockedText: 'None', body: next })
    }
    const { tickets } = parseTickets([{ name: '04-e.md', text: '# 04: E\n\n**Blocked by:** 01\n- 02\n- 03\n\nbody line\n' }])
    expect(tickets[0]).toMatchObject({ blockedText: '01\n- 02\n- 03', body: 'body line' })
  })

  it('a field ends at a blank line: the prose after it is body, for Blocked by and Status alike', () => {
    const text = '# 03: C\n\n**Blocked by:** 01\n\nAcceptance criteria (3 of them):\n- [ ] a\n\n**Status:** ready\n\nNotes for the agent.\n'
    expect(parseTickets([{ name: '03-c.md', text }]).tickets[0]).toMatchObject({ blockedText: '01', body: 'Acceptance criteria (3 of them):\n- [ ] a\n\nNotes for the agent.' })
  })

  it.each([
    ['**Blocked by:** 01', '01'],
    ['**Blocked by**: 01', '01'],
    ['**Blocked by** 01', '01'],
    ['*Blocked by:* 01', '01'],
    ['Blocked by: 01', '01'],
    ['- blocked by: 01', '01'],
    ['**Blocked by:** 01\n- 02: API', '01\n- 02: API'],
    ['## Blocked by\n\n- 01\n- 02', '- 01\n- 02'],
    ['### Blocked by:\n01, 02', '01, 02']
  ])('reads the Blocked by field written as %j', (field, value) => {
    for (const status of ['**Status:** ready', 'Status: ready', '*Status:* ready', '## Status\n\nready']) {
      const { tickets } = parseTickets([{ name: '03-c.md', text: `# 03: C\n\n${field}\n\n${status}\n\nbody line\n` }])
      expect(tickets[0]).toMatchObject({ blockedText: value, body: 'body line' })
    }
  })

  it('a file with no Blocked by field has no value, which is not an empty one', () => {
    const [none, empty] = parseTickets([
      { name: '01-a.md', text: '# 01: A\n\nNo fields.\n' },
      { name: '02-b.md', text: '# 02: B\n\n**Blocked by:**\n' }
    ]).tickets
    expect([none.blockedText, empty.blockedText]).toEqual([undefined, ''])
  })

  it('a heading "# 01 Title" with no separator drops the number only when it is the file\'s', () => {
    const { tickets } = parseTickets([
      { name: '01-add-schema.md', text: '# 01 Add schema\n' },
      { name: '02-habits.md', text: '# 7 Habits\n' }
    ])
    expect(tickets.map((t) => [t.n, t.title])).toEqual([
      [1, 'Add schema'],
      [2, '7 Habits']
    ])
  })

  it('a title of only invisible characters is no title: that file is skipped and the rest import', () => {
    const files = [ticket('01', 'Schema'), { name: '02-zw.md', text: '# 02: ​‍⁠\n\n**Blocked by:** None\n' }]
    expect(parseTickets(files).skipped).toEqual([{ file: '02-zw.md', why: expect.stringMatching(/title/) }])
    const r = run(files)
    expect(r.created.map((t) => t.ticket)).toEqual(['f#1'])
    expect(r.skipped.map((s) => s.file)).toEqual(['02-zw.md'])
  })
})

describe('importTickets: blocking edges', () => {
  const BASE = [ticket('01', 'Add schema'), ticket('02', 'API'), ticket('03', 'OAuth2 login'), ticket('05', 'Tests'), ticket('06', 'Search and filter')]
  /** The tickets the task of a fourth ticket waits for, given its file or its Blocked by text. */
  const blockersOf = (blocked: string | TicketFile) => {
    const r = run([...BASE, typeof blocked === 'string' ? ticket('04', 'Export', blocked) : blocked])
    const t4 = byTicket(r.data, 4)
    return { deps: t4.deps.map((id) => r.data.tasks.find((t) => t.id === id)!.ticket).sort(), warnings: r.warnings }
  }
  const file04 = (fields: string): TicketFile => ({ name: '04-export.md', text: `# 04: Export\n\n${fields}\n\n**Status:** ready\n` })

  // every input of the second fix round: an edge only from an unambiguous reference, and no ticket number or title of
  // the set left in the value without an edge or a warning that names it
  it.each<[string | TicketFile, string[], RegExp | null]>([
    // a line's leading 1. or 1) is a list marker, whatever the order and whatever comes first; 01. is a ticket
    ['in order\n1. 02: API\n2. 03: OAuth2 login', ['f#2', 'f#3'], null],
    ['the following:\n1. API\n2. Tests', ['f#2', 'f#5'], null],
    ['\n1. API\n1. Tests', ['f#2', 'f#5'], null],
    ['\n1. 02: API\n1. 05: Tests', ['f#2', 'f#5'], null],
    ['\n1. API\n3. Tests', ['f#2', 'f#5'], null],
    ['\n1) API\n2) 03', ['f#2', 'f#3'], null],
    ['1. the database work', [], /^04-export\.md: no blocker recognised in Blocked by "1\. the database work" \(no edge\)$/],
    ['01. needs the data first', ['f#1'], null],
    // a second reference after & / + or then 및, or after a space only
    ['01 & 02', ['f#1', 'f#2'], null],
    ['01/02', ['f#1', 'f#2'], null],
    ['01 + 02', ['f#1', 'f#2'], null],
    ['01 or 02', ['f#1', 'f#2'], null],
    ['01 then 02', ['f#1', 'f#2'], null],
    ['01 02', ['f#1', 'f#2'], null],
    ['01 및 02', ['f#1', 'f#2'], null],
    ['Ticket #1 & Ticket #2', ['f#1', 'f#2'], null],
    // a ticket number or title away from an item's start is no edge, and the warning names it
    ['Both 01 and 02', ['f#2'], /^04-export\.md: Blocked by mentions 01, but not as a blocker/],
    ['티켓 01, 02 이후', ['f#2'], /mentions 01, but not/],
    ['Blocked by 01 and 02', ['f#2'], /mentions 01, but not/],
    ['01 (needs the Node 2 upgrade)', ['f#1'], /mentions 02, but not/],
    ['02 and the tests it brings', ['f#2'], /mentions "Tests", but not/],
    ['01 02 must land first', ['f#1'], /mentions 02, but not/],
    // a slash splits only between numbers: a URL or a path is no list
    ['the fix in https://github.com/org/repo/pull/5', [], /no blocker recognised .*, which mentions 05 \(no edge\)$/],
    ['src/api/client.ts must exist', [], /no blocker recognised .*, which mentions "API" \(no edge\)$/],
    ['#1/#2', ['f#1', 'f#2'], null],
    ['01 / 02 / 03', ['f#1', 'f#2', 'f#3'], null],
    ['01/02a', ['f#1'], null],
    ['since 2024/05', [], /no blocker recognised .*, which mentions 05 \(no edge\)$/],
    ['02, see https://x.com/2024/05/post', ['f#2'], /mentions 05, but not/],
    // brackets after a reference are not split or read: what they mention is said; a link's target is not read at all
    ['01 (schema and API)', ['f#1'], /mentions "API", but not as a blocker/],
    ['01 (until the schema, API and tests land)', ['f#1'], /mentions "API", "Tests", but not as blockers/],
    ['01 (schema), 02 (API)', ['f#1', 'f#2'], null],
    ['[01, 02]', ['f#1', 'f#2'], null],
    ['[the API ticket](./02-api.md)', [], /no blocker recognised .*, which mentions "API"/],
    ['02, see [the notes](05-tests.md)', ['f#2'], null],
    // a value on the field's line ends with it: a body line right under "None" is body, and says nothing
    ['None\nAPI keys come from the env.', [], null],
    ['None\n2 endpoints are added here.', [], null],
    ['No blockers', [], null],
    ['Nothing', [], null],
    ['-', [], null],
    ['—', [], null],
    ['없음', [], null],
    ['N/A', [], null],
    // a line it does not take is still read for a ticket it names
    ['01\n02: API', ['f#1'], /^04-export\.md: Blocked by ends before a line that mentions 02, which is read as body \(no edge\)$/],
    ['01\n\n- 02', ['f#1'], /^04-export\.md: Blocked by ends before a line that mentions 02, which is read as body \(no edge\)$/],
    ['None\n\n- 02 reviews the export', [], null],
    // an empty value is said like a missing field, and the paragraph after it is not read
    ['', [], /^04-export\.md: empty Blocked by field \(no edge\)$/],
    ['\n\n01, 02', [], /^04-export\.md: empty Blocked by field \(no edge\)$/],
    // a list under an empty field line is its value, blank line or not; a bold label in one is no new field
    ['\n\n- 01\n- 02', ['f#1', 'f#2'], null],
    ['\n- **01**: Add schema\n- **02**: API', ['f#1', 'f#2'], null],
    [file04('## Blocked by\n- **01**: Add schema\n- **02**: API'), ['f#1', 'f#2'], null],
    [file04('## Blocked by\n\n- **01**: Add schema\n\n- **02**: API'), ['f#1', 'f#2'], null],
    // a dash makes a range only between numbers written alike: both zero-padded, or no space around it
    ['02 - 3 endpoints first', ['f#2'], /mentions 03, but not/],
    ['1 - 3', ['f#1'], /mentions 03, but not/],
    ['1-3', ['f#1', 'f#2', 'f#3'], null],
    ['01 - 03', ['f#1', 'f#2', 'f#3'], null],
    ['02 to 3', ['f#2', 'f#3'], null],
    // a number that is no ticket of the set stays silent away from an item's start: a date, "Node 20"
    ['01 (needs the Node 20 upgrade)', ['f#1'], null],
    ['01 (after the 2026-03-01 freeze)', ['f#1'], null],
    ['2026-03-01 freeze, then 02', ['f#2'], null],
    // shapes that worked before
    ['01 and 02', ['f#1', 'f#2'], null],
    ['Tickets 01, 02 and 03', ['f#1', 'f#2', 'f#3'], null],
    ['01, 02, and 03', ['f#1', 'f#2', 'f#3'], null],
    ['\n- 01: Add schema\n- 02: API', ['f#1', 'f#2'], null],
    ['#1', ['f#1'], null],
    ['#01, #02', ['f#1', 'f#2'], null],
    ['"API"', ['f#2'], null],
    ['`API`', ['f#2'], null],
    ['**API**', ['f#2'], null],
    ['API: the endpoints first', ['f#2'], null],
    ['API.', ['f#2'], null],
    ['01, 02 완료 후 시작', ['f#1', 'f#2'], null],
    ['[01](01-add-schema.md)', ['f#1'], null],
    ['01-add-schema.md, 02-api.md', ['f#1', 'f#2'], null]
  ])('%j', (blocked, deps, warning) => {
    const r = blockersOf(blocked)
    expect(r.deps).toEqual(deps)
    if (warning) {
      expect(r.warnings).toHaveLength(1)
      expect(r.warnings[0]).toMatch(warning)
    } else expect(r.warnings).toEqual([])
  })

  // an item (a line, split at , ; and "and") is a reference only by how it starts: a number, a range or a title
  it.each([
    ['None (can start immediately)', []],
    ['01', ['f#1']],
    ['01, 02', ['f#1', 'f#2']],
    ['#1 and #2', ['f#1', 'f#2']],
    ['Ticket 02: API', ['f#2']],
    ['issue #2; ticket 3', ['f#2', 'f#3']],
    ['01: Add schema, 02: API', ['f#1', 'f#2']],
    ['"API", (Tests) and [01]', ['f#1', 'f#2', 'f#5']],
    ['01-03', ['f#1', 'f#2', 'f#3']],
    ['01 – 03', ['f#1', 'f#2', 'f#3']],
    ['01..03', ['f#1', 'f#2', 'f#3']],
    ['01 through 03', ['f#1', 'f#2', 'f#3']],
    ['tickets 1 to 3', ['f#1', 'f#2', 'f#3']],
    ['add SCHEMA', ['f#1']],
    ['OAuth2 login work', ['f#3']],
    ['Search and filter', ['f#6']],
    // a ticket's file name is one reference
    ['03-phase-2-ui.md', ['f#3']],
    // "None" counts only when nothing else is named
    ['None yet; 02 must land first', ['f#2']],
    // an ordered list's own numbers 1, 2, 3 … are markers; a bare "NN." with its leading zero is a ticket
    ['\n1. 02: API\n2. 03', ['f#2', 'f#3']],
    ['\n1. API\n2. OAuth2 login', ['f#2', 'f#3']],
    ['02. after the API shape is agreed', ['f#2']]
  ])('%j', (blocked, deps) => {
    expect(blockersOf(blocked)).toEqual({ deps, warnings: [] })
  })

  it.each([
    'the OAuth2 login work',
    'see the API ticket',
    'no tests needed',
    'needs the Node 20 upgrade',
    'after the 2026-03-01 freeze'
  ])('%j names no blocker: no edge, and a warning that quotes it', (blocked) => {
    const r = blockersOf(blocked)
    expect(r.deps).toEqual([])
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toMatch(/^04-export\.md: .*no blocker/)
    expect(r.warnings[0]).toContain(`"${blocked}"`)
  })

  it('the warning quotes the first 80 characters of a long value', () => {
    const blocked = `waits on ${'the design team '.repeat(10)}`
    const [warning] = blockersOf(blocked).warnings
    expect(warning).toContain(`"${blocked.slice(0, 80)}"`)
  })

  it('reads the first 2000 characters of a long Blocked by and says so, and never a number cut in two', () => {
    const r = blockersOf(`\n01\n${'x\n'.repeat(1100)}02`)
    expect(r.deps).toEqual(['f#1'])
    expect(r.warnings).toEqual([expect.stringMatching(/^04-export\.md: Blocked by is longer than 2000 characters, and only the first 2000 were read$/)])
    // the cut falls inside 12, which read as 1 would be ticket 01
    const cut = `05${', y'.repeat(665)}, 12`
    expect(cut.indexOf('12')).toBe(1999)
    expect(blockersOf(cut).deps).toEqual(['f#5'])
  })

  it('a file with no Blocked by field is a warning, not an edge', () => {
    const r = run([...BASE, { name: '04-export.md', text: '# 04: Export\n\nNo fields here.\n' }])
    expect(byTicket(r.data, 4).deps).toEqual([])
    expect(r.warnings).toEqual([expect.stringMatching(/^04-export\.md: no Blocked by field/)])
  })

  it('reads a long Blocked by in time: 100 tickets with 60 KB of lines each', () => {
    const lines = 'x\n'.repeat(30_000)
    const files = Array.from({ length: 100 }, (_, i) => ticket(String(i + 1).padStart(3, '0'), `Ticket ${i + 1}`, `\n${i ? '001' : 'None'}\n${lines}`))
    const start = performance.now()
    const r = run(files)
    // 21 s before the rule read items from their start (tickets × lines × titles); about 0.5 s of linear parsing after
    expect(performance.now() - start).toBeLessThan(5000)
    expect(byTicket(r.data, 2).deps).toEqual([byTicket(r.data, 1).id])
  })

  it('an unknown number and a reference to itself are warnings, not edges', () => {
    const r = blockersOf('01, 07 and 04')
    expect(r.deps).toEqual(['f#1'])
    expect(r.warnings).toHaveLength(2)
    expect(r.warnings.join('\n')).toMatch(/04-export\.md.*07/)
    expect(r.warnings.join('\n')).toMatch(/04-export\.md.*itself/)
  })

  it('a slash after a number that is no ticket adds no edge: 2024/05 starts no list', () => {
    const r = blockersOf('02, 2024/05 release')
    expect(r.deps).toEqual(['f#2'])
    expect(r.warnings).toEqual([expect.stringMatching(/names 2024, which is no ticket/), expect.stringMatching(/mentions 05, but not/)])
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

  it('a done or dropped task whose ticket changed is left as it is, with a warning that names the file and the task', () => {
    let d = run(FILES).data
    d = ok(updateTask(d, byTicket(d, 1).id, { state: 'done', result: 'shipped' }, 'c1'))
    d = ok(updateTask(d, byTicket(d, 3).id, { state: 'dropped', reason: 'not needed' }, 'cond'))
    expect(run(FILES, d).warnings).toEqual([])
    const r = run([ticket('01', 'Schema', 'None', 'renumbered: now the export'), FILES[1], ticket('03', 'UI', '02', 'changed')], d)
    expect([byTicket(r.data, 1), byTicket(r.data, 3)]).toEqual([byTicket(d, 1), byTicket(d, 3)])
    expect(r.warnings).toEqual([expect.stringMatching(/^01-schema\.md: .*changed after .*T1 was done/), expect.stringMatching(/^03-ui\.md: .*changed after .*T3 was dropped/)])
  })

  it('a new or changed ticket does not wait for a dropped task: no edge, and a warning', () => {
    let d = run(FILES).data
    d = ok(updateTask(d, byTicket(d, 1).id, { state: 'dropped', reason: 'not needed' }, 'cond'))
    const r = run([FILES[0], ticket('02', 'API', '01', 'changed'), FILES[2], ticket('04', 'Docs', '01, 03')], d)
    expect(byTicket(r.data, 2).deps).toEqual([])
    expect(byTicket(r.data, 4).deps).toEqual([byTicket(d, 3).id])
    expect(r.warnings).toEqual([expect.stringMatching(/^02-api\.md: .*01.*T1.*dropped/), expect.stringMatching(/^04-docs\.md: .*01.*T1.*dropped/)])
  })

  it('refuses a set with the name of one imported from another folder, before changing anything', () => {
    const d = run(FILES).data
    const other = 'D:/q/.scratch/f/issues'
    const r = importTickets(d, { feature: 'f', where: other, files: [ticket('01', 'Other schema'), ticket('09', 'Other')] }, 'cond', 5)
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.error).toContain(WHERE)
    expect(r.ok ? '' : r.error).toContain(other)
    expect(r.ok ? '' : r.error).toMatch(/rename/i)
    // the same folder written with other capitals (a drive letter) is the same folder
    expect(importTickets(d, { feature: 'f', where: WHERE.toUpperCase(), files: FILES }, 'cond', 5).ok).toBe(true)
    // a task whose pointer line was edited away does not block
    let e = d
    for (const t of d.tasks) e = ok(updateTask(e, t.id, { detail: 'my own notes' }, OWNER))
    expect(importTickets(e, { feature: 'f', where: other, files: FILES }, 'cond', 5).ok).toBe(true)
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
