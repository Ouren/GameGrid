/** server.log rotation and the remembered, display-clamped window place (src/storage/logRotate.ts, src/desktop/windowBounds.ts). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createRotatingLog, rotateIfLarge, rotateLog } from '@/storage/logRotate'
import { DEFAULT_HEIGHT, DEFAULT_WIDTH, MIN_HEIGHT, MIN_WIDTH, parseSavedBounds, placeWindow, type Rect } from '@/desktop/windowBounds'

let dir: string
let log: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-log-'))
  log = path.join(dir, 'server.log')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const read = (p: string) => fs.readFileSync(p, 'utf8')
const finish = (w: NodeJS.WritableStream) => new Promise<void>((resolve) => w.end(resolve))

describe('server.log rotation', () => {
  it('shifts generations and drops the oldest', () => {
    fs.writeFileSync(log, 'current')
    fs.writeFileSync(`${log}.1`, 'one')
    fs.writeFileSync(`${log}.2`, 'two')
    rotateLog(log, 2)
    expect(fs.existsSync(log)).toBe(false)
    expect(read(`${log}.1`)).toBe('current')
    expect(read(`${log}.2`)).toBe('one')
    expect(fs.existsSync(`${log}.3`)).toBe(false)
  })

  it('rotates at startup only when the file is at the limit', () => {
    fs.writeFileSync(log, 'x'.repeat(10))
    expect(rotateIfLarge(log, 11)).toBe(false)
    expect(fs.existsSync(log)).toBe(true)
    expect(rotateIfLarge(log, 10)).toBe(true)
    expect(fs.existsSync(log)).toBe(false)
    expect(read(`${log}.1`)).toBe('x'.repeat(10))
    expect(rotateIfLarge(path.join(dir, 'missing.log'), 1)).toBe(false)
  })

  it('a rotating stream starts a new file before it would pass the limit, keeping every line', async () => {
    const w = createRotatingLog(log, { maxBytes: 30, keep: 2 })
    for (let i = 0; i < 12; i++) w.write(`line ${String(i).padStart(2, '0')}\n`) // 8 bytes each
    await finish(w)
    const files = [log, `${log}.1`, `${log}.2`].filter((f) => fs.existsSync(f))
    expect(files.length).toBeGreaterThan(1)
    for (const f of files) expect(fs.statSync(f).size).toBeLessThanOrEqual(30)
    expect(fs.existsSync(`${log}.3`)).toBe(false)
    // The newest line is in the live file, and nothing is cut in the middle.
    expect(read(log)).toContain('line 11\n')
    for (const f of files) expect(read(f).split('\n').filter(Boolean).every((l) => /^line \d\d$/.test(l))).toBe(true)
  })

  it('appends to an existing log within the limit', async () => {
    fs.writeFileSync(log, 'before\n')
    const w = createRotatingLog(log, { maxBytes: 1000 })
    w.write('after\n')
    await finish(w)
    expect(read(log)).toBe('before\nafter\n')
    expect(fs.existsSync(`${log}.1`)).toBe(false)
  })
})

describe('window bounds', () => {
  const main: Rect = { x: 0, y: 0, width: 1920, height: 1040 }
  const second: Rect = { x: 1920, y: 0, width: 1280, height: 1000 }

  it('parses only a complete numeric record', () => {
    expect(parseSavedBounds({ x: 10.4, y: 20, width: 900, height: 700, maximized: true })).toEqual({ x: 10, y: 20, width: 900, height: 700, maximized: true })
    expect(parseSavedBounds({ x: 10, y: 20, width: 900, height: 700 })?.maximized).toBe(false)
    for (const bad of [null, 'x', 5, {}, { x: 1, y: 1, width: 0, height: 5 }, { x: 'a', y: 1, width: 5, height: 5 }, { x: 1, y: 1, width: NaN, height: 5 }, { x: 1e9, y: 1, width: 5, height: 5 }]) {
      expect(parseSavedBounds(bad)).toBeNull()
    }
  })

  it('opens at the default size, centred, with nothing saved or no display', () => {
    expect(placeWindow(null, [main])).toEqual({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false })
    expect(placeWindow({ x: 0, y: 0, width: 900, height: 700, maximized: false }, [])).toEqual({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false })
  })

  it('restores a place that is on a display', () => {
    expect(placeWindow({ x: 100, y: 80, width: 1000, height: 700, maximized: false }, [main])).toEqual({ x: 100, y: 80, width: 1000, height: 700, maximized: false })
    expect(placeWindow({ x: 2000, y: 50, width: 1000, height: 700, maximized: true }, [main, second])).toEqual({ x: 2000, y: 50, width: 1000, height: 700, maximized: true })
  })

  it('falls back when its display is gone', () => {
    const p = placeWindow({ x: 2000, y: 50, width: 1000, height: 700, maximized: true }, [main])
    expect(p).toEqual({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false })
    // Barely on a display: its title bar cannot be reached.
    expect(placeWindow({ x: 1900, y: 1030, width: 1000, height: 700, maximized: false }, [main]).x).toBeUndefined()
  })

  it('pulls a partly off-screen window inside and keeps it between the minimum and the display', () => {
    expect(placeWindow({ x: -300, y: -40, width: 1000, height: 700, maximized: false }, [main])).toMatchObject({ x: 0, y: 0, width: 1000, height: 700 })
    expect(placeWindow({ x: 1500, y: 700, width: 1000, height: 700, maximized: false }, [main])).toMatchObject({ x: 920, y: 340 })
    const tiny = placeWindow({ x: 10, y: 10, width: 200, height: 100, maximized: false }, [main])
    expect([tiny.width, tiny.height]).toEqual([MIN_WIDTH, MIN_HEIGHT])
    const huge = placeWindow({ x: 0, y: 0, width: 5000, height: 4000, maximized: false }, [main])
    expect([huge.width, huge.height]).toEqual([1920, 1040])
  })

  it('never goes below the minimum even on a small display', () => {
    const small: Rect = { x: 0, y: 0, width: 700, height: 500 }
    const p = placeWindow({ x: 0, y: 0, width: 700, height: 500, maximized: false }, [small])
    expect(p.width).toBeGreaterThanOrEqual(MIN_WIDTH)
    expect(p.height).toBeGreaterThanOrEqual(MIN_HEIGHT)
  })
})
