import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }))

import { memoryLine } from '../src/main/memory-log'
import { whisper, WHISPER_IDLE_MS } from '../src/main/stt'

const MB = 1_048_576

describe('memory log line', () => {
  it('gives the main process numbers, handles by kind and each process kind with its count and MB', () => {
    const line = memoryLine({
      usage: { rss: 300 * MB, heapUsed: 120 * MB, heapTotal: 150 * MB, external: 30 * MB, arrayBuffers: 12 * MB },
      resources: ['Timeout', 'PipeWrap', 'PipeWrap', 'PipeWrap', 'Timeout', 'TCPServerWrap'],
      processes: [
        { type: 'Browser', memory: { workingSetSize: 280 * 1024, privateBytes: 3198 * 1024 } },
        { type: 'Tab', memory: { workingSetSize: 400 * 1024, privateBytes: 600 * 1024 } },
        { type: 'Tab', memory: { workingSetSize: 100 * 1024, privateBytes: 100 * 1024 } },
        { type: 'GPU', memory: { workingSetSize: 140 * 1024 } }
      ]
    })
    expect(line).toBe('[memory] main rss=300 heap=120/150 external=30 buffers=12 MB | handles 6: PipeWrap=3 Timeout=2 TCPServerWrap=1 | processes (count:MB) Browser=1:3198 Tab=2:700 GPU=1:140')
  })

  it('says none when there is nothing to list', () => {
    const line = memoryLine({ usage: { rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 }, resources: [], processes: [] })
    expect(line).toContain('handles 0: none')
    expect(line).toContain('processes (count:MB) none')
  })
})

describe('whisper-server idle stop', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    whisper.stop()
  })

  it('stops the server ten minutes after the last take, counted from the newest one', () => {
    vi.useFakeTimers()
    const stop = vi.spyOn(whisper, 'stop')
    whisper.rest()
    vi.advanceTimersByTime(WHISPER_IDLE_MS - 1000)
    whisper.rest()
    vi.advanceTimersByTime(WHISPER_IDLE_MS - 1000)
    expect(stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('does not stop it while a take is being transcribed', () => {
    vi.useFakeTimers()
    const stop = vi.spyOn(whisper, 'stop')
    whisper.rest()
    whisper.busy()
    vi.advanceTimersByTime(WHISPER_IDLE_MS * 2)
    expect(stop).not.toHaveBeenCalled()
  })
})
