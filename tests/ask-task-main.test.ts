import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' }, ipcMain: {}, BrowserWindow: class {}, Notification: class {}, clipboard: {}, dialog: {}, globalShortcut: {}, powerSaveBlocker: {}, ClipboardItem: class {}, shell: {}, safeStorage: {}, nativeImage: {}, Menu: {}, screen: {} }))
vi.mock('../src/main/diagnostics', async (importOriginal) => ({ ...(await importOriginal<object>()), log: vi.fn() }))

const { createApiHandlers, installDecisionMail, phoneHandlers } = await import('../src/main/ipc')
const { Board } = await import('../src/main/board')
const { DecisionDesk } = await import('../src/main/decisions')
const { DECISION_LIMITS } = await import('../src/shared/decisions')

/** One window: a Conductor c1 and a worker w2, a real decision desk, and the board mail each card was sent. */
function setup(autonomous = false) {
  const board = new Board()
  board.sync({
    projectRoot: 'C:/p',
    nodes: [
      { id: 'c1', data: { kind: 'conductor', title: 'Chief', status: 'working' } },
      { id: 'w2', data: { kind: 'claude', title: 'Worker', status: 'working' } }
    ],
    edges: []
  } as never)
  const mail: Array<{ to: string; body: string }> = []
  const s = {
    id: 1,
    board,
    decisions: new DecisionDesk(),
    mail: { send: (m: { to: string; body: string }) => (mail.push({ to: m.to, body: m.body }), { ok: true, mail: { id: `M${mail.length}` } }) },
    autonomy: { on: autonomous, noteDecision: vi.fn() },
    win: { isDestroyed: () => true }
  }
  const ctx = { windows: { all: () => [s], current: () => s } }
  installDecisionMail(s as never)
  const api = createApiHandlers(ctx as never, s as never)
  // the owner answers from the phone (ids are scoped to the window)
  const answer = (id: string, value: string) => phoneHandlers(ctx as never).answerDecision(`1-${id}`, value, undefined, 'Pixel')
  return { s, api, answer, mail }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('ask_owner asked as a task (a Claude card runs the call in the background)', () => {
  it('returns at once; the answer is not mailed, the poll collects it, and nothing is mailed after the grace', async () => {
    const { api, answer, mail } = setup()
    expect(await api.askOwner('c1', { question: 'Ship it?', task: true })).toEqual({ ok: true, id: 'D1', task: true })
    expect(api.askState('c1', 'D1')).toEqual({ ok: true, state: 'pending', text: '' })
    expect(answer('D1', 'Approve')).toEqual({ ok: true })
    expect(mail).toEqual([])
    expect(api.askState('c1', 'D1')).toEqual({ ok: true, state: 'answered', text: '[owner decision D1] Your question: Ship it?\nAnswer: Approve' })
    vi.advanceTimersByTime(DECISION_LIMITS.taskGraceMs * 2)
    expect(mail).toEqual([])
  })

  it('an answer no poll collects goes by board mail once the grace is over', async () => {
    const { api, answer, mail } = setup()
    await api.askOwner('c1', { question: 'Ship it?', task: true })
    answer('D1', 'Deny')
    vi.advanceTimersByTime(DECISION_LIMITS.taskGraceMs - 1)
    expect(mail).toEqual([])
    vi.advanceTimersByTime(1)
    expect(mail).toEqual([{ to: 'c1', body: '[owner decision D1] Your question: Ship it?\nAnswer: Deny' }])
    // a poll after that (the PC slept, the process stalled) gets a pointer to the mail, not the answer a second time
    const late = api.askState('c1', 'D1') as { ok: boolean; text: string }
    expect(late).toMatchObject({ ok: true, state: 'answered' })
    expect(late.text).toContain('sent to you as a board message')
    expect(late.text).not.toContain('Answer: Deny')
  })

  it('the card asked for (for_card) hears the answer from the owner at once', async () => {
    const { api, answer, mail } = setup()
    await api.askOwner('c1', { question: 'May the worker deploy?', for_card: 'w2', task: true })
    answer('D1', 'Approve')
    expect(mail.map((m) => m.to)).toEqual(['w2'])
    expect(api.askState('c1', 'D1')).toMatchObject({ state: 'answered' })
  })

  it("is read only by the card that asked it", async () => {
    const { api } = setup()
    await api.askOwner('c1', { question: 'Ship it?', task: true })
    expect(api.askState('w2', 'D1')).toMatchObject({ ok: false })
    expect(api.askState('c1', 'D9')).toMatchObject({ ok: false })
    expect(api.askState('c1', 'D1')).toMatchObject({ ok: true, state: 'pending' })
  })

  it('an expired question is collected by the poll instead of mailed', async () => {
    const { s, api, mail } = setup()
    await api.askOwner('c1', { question: 'Ship it?', task: true })
    s.decisions.sweep(Date.now() + DECISION_LIMITS.expiryMs)
    expect(mail).toEqual([])
    expect(api.askState('c1', 'D1')).toMatchObject({ state: 'expired', text: expect.stringContaining('expired') })
    vi.advanceTimersByTime(DECISION_LIMITS.taskGraceMs)
    expect(mail).toEqual([])
  })

  it('during an Autonomous run it is asked as before: pending at once, the answer by mail', async () => {
    const { api, answer, mail } = setup(true)
    expect(await api.askOwner('c1', { question: 'Ship it?', task: true })).toMatchObject({ ok: true, id: 'D1', answered: false, text: expect.stringContaining('pending D1') })
    answer('D1', 'Approve')
    expect(mail).toEqual([{ to: 'c1', body: '[owner decision D1] Your question: Ship it?\nAnswer: Approve' }])
  })

  it('without task the call waits for the answer as before', async () => {
    const { api, answer, mail } = setup()
    const asking = api.askOwner('c1', { question: 'Ship it?' })
    answer('D1', 'Approve')
    expect(await asking).toEqual({ ok: true, id: 'D1', answered: true, text: '[owner decision D1] Your question: Ship it?\nAnswer: Approve' })
    expect(mail).toEqual([])
  })
})
