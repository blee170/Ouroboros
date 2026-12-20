/**
 * A line in main.log every ten minutes with what the main process holds (JS heap, memory outside the heap, open
 * handles by kind) and what each kind of app process commits. A main process that grows over days shows here which
 * number grows with it.
 */
import { log } from './diagnostics'

const FIRST_MS = 60_000
const EVERY_MS = 10 * 60_000

export interface MemorySample {
  usage: { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number }
  /** process.getActiveResourcesInfo(): one name per open handle or pending request */
  resources: string[]
  /** app.getAppMetrics(): memory in KB; privateBytes is Windows only */
  processes: { type: string; memory: { workingSetSize: number; privateBytes?: number } }[]
}

const mb = (bytes: number): number => Math.round(bytes / 1_048_576)

export function memoryLine(s: MemorySample): string {
  const u = s.usage
  const kinds = new Map<string, number>()
  for (const r of s.resources) kinds.set(r, (kinds.get(r) ?? 0) + 1)
  const handles = [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k}=${n}`).join(' ')
  const types = new Map<string, { n: number; kb: number }>()
  for (const p of s.processes) {
    const t = types.get(p.type) ?? { n: 0, kb: 0 }
    t.n++
    t.kb += p.memory.privateBytes ?? p.memory.workingSetSize
    types.set(p.type, t)
  }
  const procs = [...types].sort((a, b) => b[1].kb - a[1].kb).map(([k, t]) => `${k}=${t.n}:${Math.round(t.kb / 1024)}`).join(' ')
  return `[memory] main rss=${mb(u.rss)} heap=${mb(u.heapUsed)}/${mb(u.heapTotal)} external=${mb(u.external)} buffers=${mb(u.arrayBuffers)} MB | handles ${s.resources.length}: ${handles || 'none'} | processes (count:MB) ${procs || 'none'}`
}

/** Starts the log; `processes` is app.getAppMetrics, passed in so this file needs no Electron. */
export function startMemoryLog(processes: () => MemorySample['processes']): void {
  const write = (): void => {
    try {
      log(memoryLine({ usage: process.memoryUsage(), resources: process.getActiveResourcesInfo(), processes: processes() }))
    } catch (err) {
      log(`[memory] not read: ${(err as Error).message}`)
    }
  }
  setTimeout(write, FIRST_MS).unref()
  setInterval(write, EVERY_MS).unref()
}
