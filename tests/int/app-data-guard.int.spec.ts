import fs from 'fs'
import os from 'os'
import path from 'path'
import { getPayload, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import { APP_DATA_MESSAGE, currentOs, localAdapter, RootUnavailableError } from '@/storage'
import type { FolderSource } from '@/storage'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-appdata-'))
// A "home folder": it holds the user's art, and the app's own data folders live inside it.
const home = path.join(tmp, 'home')
const userData = path.join(home, 'AppData', 'GameGrid')
const cacheDir = path.join(userData, 'cache')
const logsDir = path.join(home, 'logs-elsewhere')
const dbFile = path.join(userData, 'gamegrid.db')
process.env.DATABASE_URL = `file:${dbFile.replaceAll(path.sep, '/')}`
process.env.PAYLOAD_SECRET ||= 'test-secret'
process.env.GG_USER_DATA_DIR = userData
process.env.GG_CACHE_DIR = cacheDir
process.env.GG_LOG_DIR = logsDir

let payload: Payload
const sourceFor = (id: string, dir: string): FolderSource => ({ id, name: id, caseSensitive: 'auto', mappings: { [currentOs()]: dir } })
const filesOf = async (sourceId: string) => (await payload.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, limit: 0, pagination: false, depth: 0 })).docs
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

beforeAll(async () => {
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.mkdirSync(logsDir, { recursive: true })
  fs.mkdirSync(path.join(home, 'Art'), { recursive: true })
  fs.writeFileSync(path.join(home, 'Art', 'hero.png'), 'PNG')
  fs.writeFileSync(path.join(home, 'notes.png'), 'PNG2')
  fs.writeFileSync(path.join(userData, 'settings.png'), 'not an asset of the user')
  fs.writeFileSync(path.join(cacheDir, 'thumb.webp'), 'W')
  fs.writeFileSync(path.join(logsDir, 'server.png'), 'L')
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('a source that contains the app data folders', () => {
  it('finishes a reconcile and indexes nothing from them, even while the database changes', async () => {
    // The real database is already inside this root and busy: payload is writing it as we scan.
    const writer = setInterval(() => void payload.count({ collection: 'files' }).catch(() => undefined), 5)
    const noise = setInterval(() => {
      fs.appendFileSync(path.join(userData, 'gamegrid.db-wal'), 'x')
      fs.appendFileSync(path.join(userData, 'extra.db'), 'y')
      fs.writeFileSync(path.join(cacheDir, `t${Date.now() % 7}.webp`), 'z')
      fs.writeFileSync(path.join(logsDir, 'server.log'), String(Date.now()))
    }, 5)
    try {
      const ix = createIndexer({ payload, adapter: localAdapter, source: sourceFor('home', home), watchMode: 'off' })
      const report = await ix.reconcile()
      expect(report.errors).toBe(0)
      expect(report.guarded).toBe(false)
      const rels = (await filesOf('home')).map((f) => f.relPath).sort()
      expect(rels).toEqual(['Art/hero.png', 'notes.png'])
      for (const r of rels) {
        expect(r.toLowerCase().startsWith('appdata')).toBe(false)
        expect(r.toLowerCase()).not.toContain('logs-elsewhere')
      }
    } finally {
      clearInterval(writer)
      clearInterval(noise)
    }
  }, 60000)

  it('does not loop while watching: the app data changing triggers no scans', async () => {
    const ix = createIndexer({
      payload,
      adapter: localAdapter,
      source: sourceFor('home', home),
      watchMode: 'native',
      debounceMs: 50,
      writeFinishMs: 0,
      healthIntervalMs: 60000,
    })
    let reconciles = 0
    ix.on('reconciled', () => reconciles++)
    await ix.start()
    const baseline = reconciles
    const noise = setInterval(() => {
      fs.appendFileSync(path.join(userData, 'gamegrid.db'), 'x')
      fs.appendFileSync(path.join(userData, 'gamegrid.db-wal'), 'x')
      fs.writeFileSync(path.join(cacheDir, 'thumb.webp'), String(Date.now()))
      fs.writeFileSync(path.join(logsDir, 'server.log'), String(Date.now()))
    }, 10)
    await sleep(2500)
    clearInterval(noise)
    await sleep(500)
    await ix.stop()
    expect(reconciles - baseline).toBe(0) // the watcher never even noticed them
    expect((await filesOf('home')).map((f) => f.relPath).sort()).toEqual(['Art/hero.png', 'notes.png'])
  }, 60000)

  it('a user file added elsewhere in the same root is still picked up while the app data churns', async () => {
    const ix = createIndexer({ payload, adapter: localAdapter, source: sourceFor('home', home), watchMode: 'native', debounceMs: 50, writeFinishMs: 0, healthIntervalMs: 60000 })
    await ix.start()
    fs.writeFileSync(path.join(home, 'Art', 'new.png'), 'NEW')
    const t = Date.now()
    while (Date.now() - t < 20000 && !(await filesOf('home')).some((f) => f.relPath === 'Art/new.png')) await sleep(100)
    await ix.stop()
    expect((await filesOf('home')).some((f) => f.relPath === 'Art/new.png')).toBe(true)
  }, 60000)

  it('compares paths ignoring case where the filesystem does', async () => {
    if (process.platform === 'linux') return
    const spelled = path.join(home, 'APPDATA', 'GAMEGRID') // same folder, different spelling
    process.env.GG_USER_DATA_DIR = spelled
    try {
      const ix = createIndexer({ payload, adapter: localAdapter, source: sourceFor('home-ci', home), watchMode: 'off' })
      await ix.reconcile()
      expect((await filesOf('home-ci')).map((f) => f.relPath).sort()).toEqual(['Art/hero.png', 'Art/new.png', 'notes.png'])
    } finally {
      process.env.GG_USER_DATA_DIR = userData
    }
  })
})

describe('a source that IS, or sits inside, the app data', () => {
  it.each([
    ['the userData folder itself', () => userData],
    ['a folder inside userData', () => path.join(userData, 'projects')],
    ['the cache folder', () => cacheDir],
    ['the logs folder', () => logsDir],
  ])('mount refuses %s', async (_name, dir) => {
    fs.mkdirSync(dir(), { recursive: true })
    await expect(localAdapter.mount(sourceFor('bad', dir()))).rejects.toBeInstanceOf(RootUnavailableError)
    await expect(localAdapter.mount(sourceFor('bad', dir()))).rejects.toThrow(/GameGrid's own data/)
  })

  it('saving such a folder source is rejected with the clear message', async () => {
    for (const dir of [userData, path.join(userData, 'projects'), cacheDir]) {
      fs.mkdirSync(dir, { recursive: true })
      await expect(
        payload.create({ collection: 'folder-sources', data: { name: 'bad', mappings: { [currentOs()]: dir }, caseSensitive: 'auto' } }),
      ).rejects.toMatchObject({ data: { errors: [{ message: APP_DATA_MESSAGE }] } })
    }
    // editing a good source to point at app data is refused too
    const good = await payload.create({ collection: 'folder-sources', data: { name: 'ok', mappings: { [currentOs()]: path.join(home, 'Art') }, caseSensitive: 'auto' } })
    await expect(
      payload.update({ collection: 'folder-sources', id: good.id, data: { mappings: { [currentOs()]: userData } } }),
    ).rejects.toBeTruthy()
  })

  it('saving a folder that merely CONTAINS the app data is allowed', async () => {
    const doc = await payload.create({ collection: 'folder-sources', data: { name: 'home', mappings: { [currentOs()]: home }, caseSensitive: 'auto' } })
    expect(doc.id).toBeTruthy()
  })

  it('a mapping for another OS is not checked against this machine', async () => {
    const other = currentOs() === 'win32' ? 'linux' : 'win32'
    const doc = await payload.create({
      collection: 'folder-sources',
      data: { name: 'elsewhere', mappings: { [currentOs()]: path.join(home, 'Art'), [other]: other === 'win32' ? 'D:\\Art' : '/mnt/art' }, caseSensitive: 'auto' },
    })
    expect(doc.id).toBeTruthy()
  })
})
