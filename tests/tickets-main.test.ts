import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Board } from '../src/main/board'
import { HookServer, type ApiHandlers } from '../src/main/hook-server'
import { Ledger } from '../src/main/ledger'
import { findTicketSets, importTicketsFor, readTicketFiles, ticketSetsOn } from '../src/main/tickets'
import type { Task } from '@shared/ledger'
import { TICKET_ACTOR } from '@shared/tickets'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ouro-tickets-'))
  dirs.push(d)
  return d
}
const file = (p: string, text: string): void => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text)
}
const ticket = (n: string, title: string, blocked = 'None (can start immediately)'): string => `# ${n}: ${title}\n\n**What to build:** ${title}.\n\n**Blocked by:** ${blocked}\n\n**Status:** ready-for-agent\n\n- [ ] works\n`

describe('findTicketSets / readTicketFiles', () => {
  it('lists .scratch/<feature>/issues folders that hold ticket files, and reads regular .md files only', () => {
    const base = tmp()
    const issues = join(base, '.scratch', 'drafts', 'issues')
    file(join(issues, '02-api.md'), ticket('02', 'API', '01'))
    file(join(issues, '01-schema.md'), ticket('01', 'Schema'))
    file(join(issues, 'notes.txt'), 'not a ticket')
    mkdirSync(join(issues, '03-folder.md'))
    file(join(issues, '04-huge.md'), `# 04: Huge\n\n${'x'.repeat(70 * 1024)}`)
    let linked = false
    try {
      symlinkSync(join(issues, '01-schema.md'), join(issues, '05-link.md'), 'file')
      linked = true
    } catch {
      // creating a symlink needs developer mode or admin on Windows: that case is then not exercised
    }
    file(join(base, '.scratch', 'empty', 'issues', 'readme.txt'), 'no tickets')
    file(join(base, '.scratch', 'bad name', 'issues', '01-x.md'), ticket('01', 'X'))
    file(join(base, '.scratch', 'loose.md'), ticket('01', 'Loose'))
    expect(findTicketSets(base)).toEqual([{ feature: 'drafts', dir: issues, count: 3 }])
    expect(findTicketSets(join(base, 'nowhere'))).toEqual([])
    expect(findTicketSets('')).toEqual([])
    const read = readTicketFiles(issues)
    expect(read.files.map((f) => f.name)).toEqual(['01-schema.md', '02-api.md'])
    expect(read.files[0].text).toBe(ticket('01', 'Schema'))
    expect(read.skipped).toEqual([{ file: '04-huge.md', why: 'larger than 64 KB' }])
    if (linked) expect(read.files.some((f) => f.name === '05-link.md')).toBe(false)
  })

  it('a .scratch or issues folder that links out of the base is no set; a link that stays inside it is', () => {
    const outside = tmp()
    file(join(outside, 'feat', 'issues', '01-x.md'), ticket('01', 'X'))
    // a junction needs no rights on Windows (elsewhere the type is ignored and it is a plain symlink)
    const atScratch = tmp()
    symlinkSync(outside, join(atScratch, '.scratch'), 'junction')
    expect(findTicketSets(atScratch)).toEqual([])
    const atIssues = tmp()
    mkdirSync(join(atIssues, '.scratch', 'feat'), { recursive: true })
    symlinkSync(join(outside, 'feat', 'issues'), join(atIssues, '.scratch', 'feat', 'issues'), 'junction')
    expect(findTicketSets(atIssues)).toEqual([])
    const inside = tmp()
    file(join(inside, 'kept', 'feat', 'issues', '01-y.md'), ticket('01', 'Y'))
    symlinkSync(join(inside, 'kept'), join(inside, '.scratch'), 'junction')
    expect(findTicketSets(inside)).toEqual([{ feature: 'feat', dir: join(inside, '.scratch', 'feat', 'issues'), count: 1 }])
  })

  it('reads at most 200 files and says how many it left', () => {
    const issues = join(tmp(), '.scratch', 'many', 'issues')
    for (let i = 1; i <= 203; i++) file(join(issues, `${String(i).padStart(3, '0')}-t.md`), ticket(String(i), `T${i}`))
    const read = readTicketFiles(issues)
    expect(read.files).toHaveLength(200)
    expect(read.files.at(-1)?.name).toBe('200-t.md')
    expect(read.skipped).toEqual([{ file: '3 more files', why: 'only the first 200 are read' }])
  })
})

describe('Ledger.importTickets', () => {
  it('one change and one save for an import; nothing for an unchanged one or a refused one', async () => {
    const saves: unknown[] = []
    const changes: Task[][] = []
    const l = new Ledger((d) => saves.push(d), 5)
    l.on('change', (t: Task[]) => changes.push(t))
    const files = [
      { name: '01-a.md', text: ticket('01', 'A') },
      { name: '02-b.md', text: ticket('02', 'B', '01') },
      { name: '03-c.md', text: ticket('03', 'C', '02') }
    ]
    const r = l.importTickets({ feature: 'f', where: '/w', files }, 'cond')
    expect(r.ok && r.created.length).toBe(3)
    expect(changes).toHaveLength(1)
    expect(changes[0].map((t) => t.ticket)).toEqual(['f#1', 'f#2', 'f#3'])
    await new Promise((res) => setTimeout(res, 30))
    expect(saves).toHaveLength(1)
    expect(l.importTickets({ feature: 'f', where: '/w', files }, 'cond').ok).toBe(true)
    const before = l.data
    const loop = l.importTickets({ feature: 'f', where: '/w', files: [{ name: '01-a.md', text: ticket('01', 'A', '02') }, { name: '02-b.md', text: ticket('02', 'B', '01') }] }, 'cond')
    expect(loop.ok).toBe(false)
    expect(l.data).toBe(before)
    await new Promise((res) => setTimeout(res, 30))
    expect(changes).toHaveLength(1)
    expect(saves).toHaveLength(1)
    l.dispose()
  })
})

describe('POST /api/tickets/import through the real server', () => {
  const root = tmp()
  const wt1 = tmp()
  const wt2 = tmp()
  const empty = tmp()
  const noteDir = tmp()
  file(join(noteDir, '.scratch', 'zeta', 'issues', '01-z.md'), ticket('01', 'Z'))
  file(join(root, '.scratch', 'alpha', 'issues', '01-schema.md'), ticket('01', 'Schema'))
  file(join(root, '.scratch', 'alpha', 'issues', '02-api.md'), ticket('02', 'API', '01'))
  file(join(wt1, '.scratch', 'beta', 'issues', '01-x.md'), ticket('01', 'X'))
  file(join(wt1, '.scratch', 'gamma', 'issues', '01-y.md'), ticket('01', 'Y'))
  const board = new Board()
  board.sync({
    projectRoot: root,
    nodes: [
      { id: 'cond', data: { kind: 'conductor', title: 'Conductor', cwd: root } },
      { id: 'c1', data: { kind: 'claude', title: 'Worker one', cwd: root, worktree: { path: wt1, branch: 'wt/one' } } },
      { id: 'c2', data: { kind: 'claude', title: 'Worker two', cwd: wt2 } },
      { id: 'n1', data: { kind: 'note', title: 'Note', cwd: noteDir } }
    ],
    edges: []
  } as never)
  const ledger = new Ledger(() => {}, 5)
  const api = { ticketsImport: (input, self) => importTicketsFor(board, ledger, input, self) } as Pick<ApiHandlers, 'ticketsImport'> as ApiHandlers
  const server = new HookServer({ onHook: () => {}, onExternalHook: () => {}, resolveApi: () => api })
  beforeAll(async () => {
    await server.start(0)
  })
  afterAll(() => {
    server.stop()
    ledger.dispose()
  })

  const post = (as: string, body: unknown, token = server.apiToken(as)): Promise<{ status: number; json: { ok?: boolean; text?: string; error?: string } }> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: server.port, path: '/api/tickets/import', method: 'POST', headers: { 'content-type': 'application/json', 'x-ouroboros-token': token, 'x-ouroboros-self': as } },
        (res) => {
          let text = ''
          res.on('data', (c) => (text += c))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(text || '{}') }))
        }
      )
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })

  it("imports from the caller's folder, attributed to the caller", async () => {
    const r = await post('cond', {})
    expect(r.status).toBe(200)
    expect(r.json.text).toMatch(/^Tickets from alpha: 2 created, 0 updated, 0 unchanged\./)
    expect(ledger.data.tasks.map((t) => [t.ticket, t.createdBy])).toEqual([
      ['alpha#1', 'cond'],
      ['alpha#2', 'cond']
    ])
    expect(ledger.data.tasks[1].detail).toContain(`Ticket: ${join(root, '.scratch', 'alpha', 'issues').replace(/\\/g, '/')}/02-api.md`)
  })

  it('falls back to the project when the caller has none; a second import changes nothing', async () => {
    const r = await post('c2', {})
    expect(r.status).toBe(200)
    expect(r.json.text).toMatch(/^Tickets from alpha: 0 created, 0 updated, 2 unchanged\./)
  })

  it("agent_id looks in that card's worktree; several sets there ask for a feature", async () => {
    const several = await post('cond', { agent_id: 'c1' })
    expect(several.status).toBe(400)
    expect(several.json.error).toMatch(/2 ticket sets in .*: beta \(1\), gamma \(1\)/)
    const r = await post('cond', { agent_id: 'c1', feature: 'gamma' })
    expect(r.status).toBe(200)
    expect(r.json.text).toMatch(/^Tickets from gamma: 1 created/)
    expect(ledger.data.tasks.find((t) => t.ticket === 'gamma#1')?.createdBy).toBe('cond')
  })

  it('refuses an unknown card, a feature with path characters, and a feature that is nowhere (naming the folders)', async () => {
    const unknown = await post('cond', { agent_id: 'nope' })
    expect([unknown.status, unknown.json.error]).toEqual([400, 'no card nope on this board'])
    for (const feature of ['../alpha', 'alpha/issues', '..', 'a\\b']) {
      const r = await post('cond', { feature })
      expect(r.status).toBe(400)
      expect(r.json.error).toMatch(/one folder name/)
    }
    const typed = await post('cond', { feature: 7 })
    expect(typed.status).toBe(400)
    const missing = await post('c2', { feature: 'delta' })
    expect(missing.status).toBe(400)
    expect(missing.json.error).toContain('no ticket set "delta"')
    expect(missing.json.error).toContain(wt2)
    expect(missing.json.error).toContain(root)
  })

  it('says where it looked when there is no set at all', async () => {
    board.projectRoot = empty
    try {
      const r = await post('c2', {})
      expect(r.status).toBe(400)
      expect(r.json.error).toContain('no /to-tickets files')
      expect(r.json.error).toContain(wt2)
      expect(r.json.error).toContain(empty)
    } finally {
      board.projectRoot = root
    }
  })

  it('needs a card API token: no token, or a mail token, is refused', async () => {
    expect((await post('cond', {}, '')).status).toBe(401)
    expect((await post('cond', {}, server.mailToken('cond'))).status).toBe(401)
  })

  it('the Tasks tab lists the sets of the project and of every agent card, once per folder', () => {
    expect(ticketSetsOn(board)).toEqual([
      { feature: 'alpha', count: 2, where: 'project' },
      { feature: 'beta', count: 1, where: 'Worker one', cardId: 'c1' },
      { feature: 'gamma', count: 1, where: 'Worker one', cardId: 'c1' }
    ])
    // an import the owner starts from the Tasks tab is the tickets', not the owner's
    const r = importTicketsFor(board, ledger, { feature: 'beta', agent_id: 'c1' }, undefined)
    expect(r.ok).toBe(true)
    expect(ledger.data.tasks.find((t) => t.ticket === 'beta#1')).toMatchObject({ createdBy: TICKET_ACTOR, updatedBy: TICKET_ACTOR })
  })
})
