import { EventEmitter } from 'node:events'
import { answersOf, DECISION_LIMITS, expireDecisions, trimDecisions, type Decision } from '@shared/decisions'

/** How a settled question reaches its card: the ask_owner call waiting on it, the card's task poll, or a board message. */
export type Delivery = 'call' | 'task' | 'mail'

/**
 * The owner's questions from the cards of one window (ask_owner), in memory: one pending question per card. A card's
 * ask_owner call waits on its question for a while (wait); an answer given while it waits goes back as the tool
 * result, a later one as a board message. A question asked as a task (asTask: the card's Claude Code runs the call in
 * the background) has no waiting call: the card's poll collects it, and one no poll collects within the grace is
 * emitted as 'uncollected' to be mailed. Emits 'change' (the list), 'asked' (a new question), 'expired' (with its
 * Delivery) and 'uncollected'.
 */
export class DecisionDesk extends EventEmitter {
  decisions: Decision[] = []
  private next = 1
  private waiters = new Map<string, (d: Decision | undefined) => void>()
  /** questions asked as a task; once settled, held here for the card's poll until it collects them or the grace ends */
  private tasks = new Map<string, { settled?: Decision; grace?: NodeJS.Timeout }>()
  /** questions asked as a task whose answer no poll took in time and went by mail instead */
  private mailed = new Set<string>()

  /** The answer to this task question already went as a board message (no poll took it within the grace). */
  wasMailed(id: string): boolean {
    return this.mailed.has(id)
  }

  /** A project switch: questions belong to the board they were asked on. Returns the pending ones withdrawn (a waiting call gets that). */
  load(now = Date.now()): Decision[] {
    const dropped = this.pending().map((d) => {
      const w = this.settle(d, { state: 'withdrawn', decidedAt: now })
      this.deliver(d.id)
      return w
    })
    this.decisions = []
    this.emit('change', this.decisions)
    return dropped
  }

  ask(card: { id: string; title: string }, question: string, choices: string[] | undefined, now = Date.now(), forCard?: { id: string; title: string }): { ok: true; decision: Decision } | { ok: false; error: string } {
    this.sweep(now)
    const open = this.decisions.find((d) => d.card === card.id && d.state === 'pending')
    if (open) return { ok: false, error: `you already asked the owner ${open.id} and it is not answered yet: one question at a time. Its answer comes as a board message headed [owner decision ${open.id}].` }
    const decision: Decision = { id: `D${this.next++}`, card: card.id, title: card.title, question, ...(choices ? { choices } : {}), createdAt: now, state: 'pending', ...(forCard ? { forCard: forCard.id, forTitle: forCard.title } : {}) }
    this.decisions = trimDecisions([...this.decisions, decision])
    this.emit('change', this.decisions)
    this.emit('asked', decision)
    return { ok: true, decision }
  }

  /** The card's ask_owner runs in the background (an MCP task): no call waits on the question, the card's poll collects it. */
  asTask(id: string): void {
    this.tasks.set(id, {})
  }

  /**
   * The card's poll for a question it asked as a task: the question as it stands, or undefined when it is not that
   * card's. A settled one is taken, so it is not mailed as well.
   */
  collect(id: string, card: string, now = Date.now()): Decision | undefined {
    this.sweep(now)
    const task = this.tasks.get(id)
    const d = task?.settled ?? this.decisions.find((x) => x.id === id)
    if (!d || d.card !== card) return undefined
    if (task?.settled) {
      clearTimeout(task.grace)
      this.tasks.delete(id)
    }
    return d
  }

  /**
   * The question once it is settled, or undefined when ms pass first, the caller went away (`signal`), or it is gone.
   * One waiter per question; a caller that went away no longer counts as waiting, so a later answer is sent as mail.
   */
  wait(id: string, ms: number, signal?: AbortSignal): Promise<Decision | undefined> {
    const d = this.decisions.find((x) => x.id === id)
    if (!d) return Promise.resolve(undefined)
    if (d.state !== 'pending' || signal?.aborted) return Promise.resolve(d.state !== 'pending' ? d : undefined)
    this.waiters.get(id)?.(undefined)
    return new Promise((resolve) => {
      const giveUp = (): void => {
        if (this.waiters.get(id) === done) this.waiters.delete(id)
        done(undefined)
      }
      const timer = setTimeout(giveUp, ms)
      const done = (x: Decision | undefined): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', giveUp)
        resolve(x)
      }
      signal?.addEventListener('abort', giveUp, { once: true })
      this.waiters.set(id, done)
    })
  }

  /** The owner's answer. `delivery` says how it reaches the card ('mail': nobody takes it, the caller sends it). */
  answer(id: string, answer: string, note: string | undefined, by: string, now = Date.now()): { ok: true; decision: Decision; delivery: Delivery } | { ok: false; error: string } {
    this.sweep(now)
    const d = this.decisions.find((x) => x.id === id)
    if (!d) return { ok: false, error: `no question ${id}` }
    if (d.state !== 'pending') return { ok: false, error: `${id} is already ${d.state}` }
    if (!answersOf(d).includes(answer)) return { ok: false, error: `answer with one of: ${answersOf(d).join(', ')}` }
    const text = (note ?? '').trim()
    if (text.length > DECISION_LIMITS.noteChars) return { ok: false, error: `the note is longer than ${DECISION_LIMITS.noteChars} characters` }
    return { ok: true, decision: this.settle(d, { state: 'answered', answer, ...(text ? { note: text } : {}), decidedAt: now, by }), delivery: this.deliver(id) }
  }

  /** A card that leaves the board takes its question with it; returns what was withdrawn. */
  withdraw(card: string, now = Date.now()): Decision[] {
    return this.decisions
      .filter((x) => x.card === card && x.state === 'pending')
      .map((d) => {
        const w = this.settle(d, { state: 'withdrawn', decidedAt: now })
        this.deliver(d.id)
        return w
      })
  }

  /** Expire day-old questions; each one that expires now is emitted as 'expired' with its Delivery (its card is told). */
  sweep(now = Date.now()): Decision[] {
    const before = this.decisions
    const after = expireDecisions(before, now)
    if (after === before) return []
    this.decisions = after
    const expired = after.filter((d, i) => d.state === 'expired' && before[i].state === 'pending')
    for (const d of expired) this.emit('expired', d, this.deliver(d.id))
    this.emit('change', this.decisions)
    return expired
  }

  pending(): Decision[] {
    return this.decisions.filter((d) => d.state === 'pending')
  }

  private settle(d: Decision, patch: Partial<Decision>): Decision {
    const next = { ...d, ...patch }
    this.decisions = this.decisions.map((x) => (x.id === d.id ? next : x))
    this.emit('change', this.decisions)
    return next
  }

  /** Hand the settled question on: to a waiting ask_owner call, else to the card's task poll, else to nobody ('mail'). */
  private deliver(id: string): Delivery {
    const d = this.decisions.find((x) => x.id === id)
    const resolve = this.waiters.get(id)
    if (resolve) {
      this.waiters.delete(id)
      resolve(d)
      return 'call'
    }
    const task = this.tasks.get(id)
    if (!task || !d) return 'mail'
    task.settled = d
    task.grace = setTimeout(() => {
      this.tasks.delete(id)
      // a withdrawn question is never mailed: its card left the board, or another project was opened
      if (d.state !== 'withdrawn') {
        // a poll that comes after this (the PC slept, the process stalled) must not hand the answer over a second time
        this.mailed.add(id)
        this.emit('uncollected', d)
      }
    }, DECISION_LIMITS.taskGraceMs)
    task.grace.unref?.()
    return 'task'
  }
}
