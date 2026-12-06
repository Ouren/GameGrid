import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { cancelDeferredAutoStart, notifyFirstPageRendered, scheduleDeferredAutoStart } from '@/desktop/bootSignals'
import { consumePrewarmedWriter, prewarmWriter } from '@/lib/writerPrewarm'

describe('writer prewarm and deferred autostart', () => {
  const dirs: string[] = []
  afterEach(() => {
    cancelDeferredAutoStart()
    delete process.env.GG_WRITER_THREAD
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  it('skips :memory: databases, missing DB files, and GG_WRITER_THREAD=off', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-prewarm-miss-'))
    dirs.push(dir)
    const missingUrl = pathToFileURL(path.join(dir, 'does-not-exist.db')).href
    expect(prewarmWriter('file::memory:', 5000)).toBe(false)
    expect(prewarmWriter(missingUrl, 5000)).toBe(false)
    fs.writeFileSync(path.join(dir, 'exists.db'), '')
    process.env.GG_WRITER_THREAD = 'off'
    expect(prewarmWriter(pathToFileURL(path.join(dir, 'exists.db')).href, 5000)).toBe(false)
  })

  it('reuses a matching prewarmed writer once and discards mismatched ones', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-prewarm-'))
    dirs.push(dir)
    const dbFile = path.join(dir, 'test.db')
    fs.writeFileSync(dbFile, '')
    const dbUrl = pathToFileURL(dbFile).href
    expect(prewarmWriter(dbUrl, 5000)).toBe(true)
    // Duplicate call with same args is a no-op
    expect(prewarmWriter(dbUrl, 5000)).toBe(false)
    const consumed = consumePrewarmedWriter(dbUrl, 5000)
    expect(consumed).toBeDefined()
    await consumed!.close()
    // Second consume returns undefined
    expect(consumePrewarmedWriter(dbUrl, 5000)).toBeUndefined()

    // Mismatched URL closes old backend and returns undefined
    expect(prewarmWriter(dbUrl, 5000)).toBe(true)
    expect(consumePrewarmedWriter(`${dbUrl}-other`, 5000)).toBeUndefined()
  })

  it('runs deferred autostart 300ms after notifyFirstPageRendered and cancels cleanly', async () => {
    vi.useFakeTimers()
    try {
      const fn = vi.fn(async () => undefined)
      scheduleDeferredAutoStart(fn, 5000)
      expect(fn).not.toHaveBeenCalled()
      notifyFirstPageRendered()
      await vi.advanceTimersByTimeAsync(250)
      expect(fn).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60)
      expect(fn).toHaveBeenCalledTimes(1)

      const cancelledFn = vi.fn(async () => undefined)
      scheduleDeferredAutoStart(cancelledFn, 20)
      cancelDeferredAutoStart()
      await vi.advanceTimersByTimeAsync(40)
      expect(cancelledFn).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
