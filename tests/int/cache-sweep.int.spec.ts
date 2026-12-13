/** Cache size, orphan sweep and "Clear cache": links are never followed, and nothing outside the cache folder is touched. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { cacheStats, databaseSizes, sweepCache } from '@/storage/cacheStore'

let dir: string
let outside: string
const write = (p: string, size: number, ageMs = 0) => {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, Buffer.alloc(size, 1))
  if (ageMs) {
    const t = new Date(Date.now() - ageMs)
    fs.utimesSync(p, t, t)
  }
}
const HOUR = 3_600_000

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-cache-sweep-'))
  dir = path.join(base, 'cache')
  outside = path.join(base, 'outside')
  fs.mkdirSync(dir)
  fs.mkdirSync(outside)
})
afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }))

describe('cacheStats', () => {
  it('counts bytes and files, in nested folders', async () => {
    write(path.join(dir, 'thumbnails', 'a-256.webp'), 100)
    write(path.join(dir, 'thumbnails', 'b-256.webp'), 50)
    write(path.join(dir, 'posters', 'x', 'c.webp'), 7)
    expect(await cacheStats(dir)).toEqual({ bytes: 157, files: 3, skipped: 0 })
  })

  it('treats a missing folder as empty', async () => {
    expect(await cacheStats(path.join(dir, 'nope'))).toEqual({ bytes: 0, files: 0, skipped: 0 })
  })

  it('does not follow a junction or link to a folder outside the cache', async () => {
    write(path.join(outside, 'secret.bin'), 1000)
    write(path.join(dir, 'ok.webp'), 10)
    fs.symlinkSync(outside, path.join(dir, 'link'), 'junction')
    const s = await cacheStats(dir)
    expect(s.bytes).toBe(10)
    expect(s.files).toBe(1)
    expect(s.skipped).toBe(1)
  })

  it('does not walk a cache folder that is itself a link', async () => {
    write(path.join(outside, 'secret.bin'), 1000)
    const link = path.join(path.dirname(dir), 'cache-link')
    fs.symlinkSync(outside, link, 'junction')
    const s = await cacheStats(link)
    expect(s.files).toBe(0)
    expect(s.skipped).toBe(1)
  })
})

describe('sweepCache', () => {
  it('orphans: removes old temp files of interrupted writes and nothing else', async () => {
    const tmpOld = path.join(dir, 'thumbnails', 'a-256.webp.1234.k3j2h1.tmp')
    const tmpNew = path.join(dir, 'thumbnails', 'b-256.webp.1234.zzzz.tmp')
    const real = path.join(dir, 'thumbnails', 'a-256.webp')
    write(tmpOld, 20, 2 * HOUR)
    write(tmpNew, 20, 1000) // a write that may still be going on
    write(real, 30, 5 * HOUR)
    const r = await sweepCache(dir, { mode: 'orphans' })
    expect(r.removedFiles).toBe(1)
    expect(r.removedBytes).toBe(20)
    expect(fs.existsSync(tmpOld)).toBe(false)
    expect(fs.existsSync(tmpNew)).toBe(true)
    expect(fs.existsSync(real)).toBe(true)
  })

  it('all: removes files but keeps folders and files changed in the last minute', async () => {
    write(path.join(dir, 'thumbnails', 'old.webp'), 40, HOUR)
    write(path.join(dir, 'thumbnails', 'fresh.webp'), 40, 1000)
    const r = await sweepCache(dir, { mode: 'all' })
    expect(r.removedFiles).toBe(1)
    expect(r.removedBytes).toBe(40)
    expect(r.skipped).toBe(1)
    expect(fs.existsSync(path.join(dir, 'thumbnails', 'old.webp'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'thumbnails', 'fresh.webp'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'thumbnails'))).toBe(true)
  })

  it('all with minAgeMs 0 removes everything it can see', async () => {
    write(path.join(dir, 'a.webp'), 1)
    write(path.join(dir, 'deep', 'er', 'b.webp'), 1)
    const r = await sweepCache(dir, { mode: 'all', minAgeMs: 0 })
    expect(r.removedFiles).toBe(2)
    expect((await cacheStats(dir)).files).toBe(0)
  })

  it('never follows or removes through a link: files outside the cache survive', async () => {
    const secret = path.join(outside, 'secret.bin')
    write(secret, 1000, 5 * HOUR)
    write(path.join(dir, 'ok.webp'), 10, 5 * HOUR)
    fs.symlinkSync(outside, path.join(dir, 'link'), 'junction')
    const r = await sweepCache(dir, { mode: 'all', minAgeMs: 0 })
    expect(r.removedFiles).toBe(1)
    expect(fs.existsSync(secret)).toBe(true)
    // The link itself is left alone too.
    expect(fs.lstatSync(path.join(dir, 'link')).isSymbolicLink()).toBe(true)
  })

  it('a file symlink inside the cache is skipped, not removed, and its target survives', async (ctx) => {
    const target = path.join(outside, 'target.bin')
    write(target, 5, 5 * HOUR)
    try {
      fs.symlinkSync(target, path.join(dir, 'file-link'), 'file')
    } catch {
      return ctx.skip() // no permission to make file links on this machine
    }
    const r = await sweepCache(dir, { mode: 'all', minAgeMs: 0 })
    expect(r.removedFiles).toBe(0)
    expect(r.skipped).toBe(1)
    expect(fs.existsSync(target)).toBe(true)
    expect(fs.lstatSync(path.join(dir, 'file-link')).isSymbolicLink()).toBe(true)
  })

  it('does nothing for a missing folder', async () => {
    expect(await sweepCache(path.join(dir, 'nope'), { mode: 'all' })).toEqual({ removedFiles: 0, removedBytes: 0, skipped: 0 })
  })
})

describe('databaseSizes', () => {
  it('reads the database and its -wal and -shm sizes', async () => {
    const db = path.join(outside, 'gamegrid.db')
    write(db, 100)
    write(`${db}-wal`, 30)
    const url = `file:${db.replace(/\\/g, '/')}`
    expect(await databaseSizes(url)).toEqual({ dbBytes: 100, walBytes: 30, shmBytes: 0 })
  })

  it('is null for something that is not a local file database', async () => {
    expect(await databaseSizes(undefined)).toBeNull()
    expect(await databaseSizes('libsql://example')).toBeNull()
    expect(await databaseSizes('file::memory:')).toBeNull()
  })
})
