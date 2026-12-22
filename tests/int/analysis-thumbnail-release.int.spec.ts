/**
 * The runner's one rule for deleting a cached thumbnail. Cache keys come from the checksum, so rows
 * share them: a thumbnail goes only when this analyzer's row for this file owned the key, the newly
 * stored outcome has none, and no other metadata row refers to the key. Real indexer, real Payload and
 * a real cache folder; the maps are files we write.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { quakeMapAnalyzer, runAnalysis } from '@/analysis'
import { createQuakeMapAnalyzer } from '@/analysis/quakeMap'
import type { AnalysisDeps, Analyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { thumbnailKeyFor } from '@/runtime/fileResponse'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import type { CacheStore } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { boxBrush, mapText, simpleMap, worldspawn } from '../helpers/fixturesQuake'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Row extends Doc {
  analyzer: string
  analyzerVersion: number
  checksum: string
  thumbnailKey?: string | null
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let closePayload: () => Promise<void>
let env: Env
let sourceId: string
let access: FileAccess
let cache: CacheStore
const previousDir = process.env.GG_WORKER_DIR

const SOURCE_MAP = JSON.stringify({ version: 3, sources: ['app.src'], sourcesContent: ['x'], mappings: 'AAAA' })
/** A map with a face to draw, different bytes for every `tag`. */
const drawable = (tag: string) => `${simpleMap()}// ${tag}\n`
/** A real map with nothing to draw. */
const undrawable = (tag: string) => `${mapText([worldspawn([boxBrush({ texture: 'clip' })])])}// ${tag}\n`

async function scan() {
  const doc = await (payload as unknown as { findByID(a: unknown): Promise<Doc> }).findByID({ collection: 'folder-sources', id: sourceId, depth: 0 })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  await indexer.stop()
}

/** Writes files into the source, rescans and gives their records. */
async function write(files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(env.root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text)
  }
  await scan()
  const records = (await payload.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, limit: 0, pagination: false, depth: 0 })).docs as unknown as (Doc & { relPath: string; checksum: string })[]
  return Object.keys(files).map((rel) => {
    const found = records.find((r) => r.relPath === rel)
    if (!found) throw new Error(`no record for ${rel}`)
    return found
  })
}

const rowOf = async (fileId: string | number, analyzer = 'quake-map') =>
  (
    await payload.find({
      collection: 'file-metadata',
      where: { and: [{ fileRecordId: { equals: String(fileId) } }, { analyzer: { equals: analyzer } }] },
      limit: 1,
      depth: 0,
    })
  ).docs[0] as unknown as Row | undefined

const deps = (analyzer: Analyzer = quakeMapAnalyzer, over: Partial<AnalysisDeps> = {}): AnalysisDeps => ({ payload, access, cache, analyzers: [analyzer], ...over })

/** Analyses one file and expects no failure. */
async function run(fileId: string | number, analyzer: Analyzer = quakeMapAnalyzer, over: Partial<AnalysisDeps> = {}) {
  const report = await runAnalysis(deps(analyzer, over), fileId)
  expect(report.failed).toEqual([])
  return report
}

/** A version newer than the real map analyzer's, so that a stand-in with it runs again. */
const NEXT = quakeMapAnalyzer.version + 1

/** A stand-in analyzer; bump `version` to make it run again. */
const stub = (id: string, version: number, thumbnail: boolean, extra: Partial<Analyzer> = {}): Analyzer => ({
  id,
  version,
  accepts: () => true,
  analyze: async () => ({ tags: [`${id}-v${version}`], metadata: { version }, ...(thumbnail ? { thumbnail: new Uint8Array([1, 2, 3, version]) } : {}) }),
  ...extra,
})

/** A map drawn and stored: its record, its thumbnail key. */
async function drawn(rel: string, text = drawable(rel)) {
  const [file] = await write({ [rel]: text })
  await run(file!.id)
  const row = (await rowOf(file!.id))!
  expect(row.thumbnailKey).toBeTruthy()
  expect(await cache.has(row.thumbnailKey!)).toBe(true)
  return { file: file!, key: row.thumbnailKey! }
}

/** Calls through to `real`, except where `over` says otherwise. */
function wrapPayload(over: Partial<Record<'find' | 'create' | 'update' | 'delete', (args: Record<string, unknown>, real: () => Promise<unknown>) => Promise<unknown>>>): Payload {
  return new Proxy(payload, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown
      if (typeof value !== 'function') return value
      const own = over[name as 'find']
      const bound = (value as (...a: unknown[]) => Promise<unknown>).bind(target)
      return own ? (args: Record<string, unknown>) => own(args, () => bound(args)) : bound
    },
  })
}

const isReferenceLookup = (args: Record<string, unknown>) => args.collection === 'file-metadata' && JSON.stringify(args.where ?? {}).includes('thumbnailKey')

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
  env = makeEnv()
  fs.mkdirSync(env.root, { recursive: true })
  const source = await (payload as unknown as { create(a: unknown): Promise<Doc> }).create({
    collection: 'folder-sources',
    data: { name: `thumb-release-${env.sourceId}`, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' },
  })
  sourceId = String(source.id)
  access = createFileAccess({ payload, adapter: localAdapter })
  cache = createCacheStore({ dir: path.join(env.root, '..', `thumb-release-cache-${env.sourceId}`) })
})

afterAll(async () => {
  await access?.close()
  env?.cleanup()
  await closePayload?.()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('a map thumbnail', () => {
  it('is stored under the key the thumbnail route serves', async () => {
    const { file, key } = await drawn('route/level.map')
    expect(key).toBe(thumbnailKeyFor(file.checksum))
    expect((await rowOf(file.id))!.data).toMatchObject({ thumbnail: 'drawn' })
  })

  it('a version-1 row is analysed again and gains a thumbnail', async () => {
    const [file] = await write({ 'old/level.map': drawable('old') })
    const versionOne = stub('quake-map', 1, false)
    await run(file!.id, versionOne)
    expect(await rowOf(file!.id)).toMatchObject({ analyzerVersion: 1, thumbnailKey: null })

    expect((await run(file!.id)).ran).toEqual(['quake-map'])
    const row = (await rowOf(file!.id))!
    expect(row).toMatchObject({ analyzerVersion: quakeMapAnalyzer.version, data: { kind: 'quake-map', thumbnail: 'drawn' } })
    expect(row.thumbnailKey).toBe(thumbnailKeyFor(file!.checksum))
    expect(await cache.has(row.thumbnailKey!)).toBe(true)
    expect((await run(file!.id)).skipped).toEqual(['quake-map'])
  })
})

describe('removing one map thumbnail never removes another', () => {
  it('two byte-identical maps share a key, which stays until neither refers to it', async () => {
    const same = drawable('twins')
    const a = await drawn('twins/a.map', same)
    const b = await drawn('twins/b.map', same)
    const other = await drawn('twins/other.map')
    expect(b.key).toBe(a.key)
    expect(other.key).not.toBe(a.key)

    // One becomes a web source map: its row is removed.
    await write({ 'twins/a.map': SOURCE_MAP })
    expect((await run(a.file.id)).removed).toEqual(['quake-map'])
    expect(await rowOf(a.file.id)).toBeUndefined()
    expect(await cache.has(a.key)).toBe(true)
    expect((await rowOf(b.file.id))!.thumbnailKey).toBe(a.key)

    // The other changes to a map with nothing to draw: the last reference goes, and so does the file.
    await write({ 'twins/b.map': undrawable('twins') })
    await run(b.file.id)
    expect(await rowOf(b.file.id)).toMatchObject({ thumbnailKey: null, data: { thumbnail: 'nothing-to-draw' } })
    expect(await cache.has(a.key)).toBe(false)
    expect(await cache.has(other.key)).toBe(true)
    expect((await rowOf(other.file.id))!.thumbnailKey).toBe(other.key)
  })

  it('a byte-identical map that changed keeps the thumbnail of the one that did not', async () => {
    const same = drawable('changed-twin')
    const a = await drawn('twins2/a.map', same)
    const b = await drawn('twins2/b.map', same)
    await write({ 'twins2/a.map': undrawable('changed-twin') })
    await run(a.file.id)
    expect((await rowOf(a.file.id))!.thumbnailKey).toBeNull()
    expect(await cache.has(b.key)).toBe(true)
  })

  it('a removed result deletes a thumbnail nothing else refers to', async () => {
    const a = await drawn('gone/a.map')
    await write({ 'gone/a.map': SOURCE_MAP })
    await run(a.file.id)
    expect(await cache.has(a.key)).toBe(false)
  })

  it.each(['the same file', 'another file with the same bytes'])('a row of another analyzer for %s keeps it', async (which) => {
    const same = drawable(`unrelated ${which}`)
    const a = await drawn(`unrelated/${which.length}-a.map`, same)
    const [b] = which === 'the same file' ? [a.file] : await write({ [`unrelated/${which.length}-b.map`]: same })
    await run(b!.id, stub('other', 1, true))
    expect((await rowOf(b!.id, 'other'))!.thumbnailKey).toBe(a.key)

    await run(a.file.id, stub('quake-map', NEXT, false))
    expect((await rowOf(a.file.id))!.thumbnailKey).toBeNull()
    expect(await cache.has(a.key)).toBe(true)

    // The other analyzer gives up its thumbnail too: now nothing refers to the key.
    await run(b!.id, stub('other', 2, false))
    expect(await cache.has(a.key)).toBe(false)
  })

  it('a row that holds only an error still counts as a reference', async () => {
    const same = drawable('error reference')
    const a = await drawn('errref/a.map', same)
    const b = await drawn('errref/b.map', same)
    const broken = stub('quake-map', NEXT, false, { analyze: async () => Promise.reject(new Error('boom')) })
    await runAnalysis(deps(broken), b.file.id)
    await run(a.file.id, stub('quake-map', NEXT, false))
    expect(await cache.has(a.key)).toBe(true)
  })
})

describe('when the thumbnail is never deleted', () => {
  const kept = async (a: { file: Doc; key: string }) => {
    expect((await rowOf(a.file.id))!.thumbnailKey).toBe(a.key)
    expect(await cache.has(a.key)).toBe(true)
  }

  it('after an analysis error', async () => {
    const a = await drawn('never/error.map')
    const broken = stub('quake-map', NEXT, false, { analyze: async () => Promise.reject(new Error('boom')) })
    expect((await runAnalysis(deps(broken), a.file.id)).failed).toHaveLength(1)
    await kept(a)
  })

  it.each([false, true])('after a cancel (not applicable: %s)', async (notApplicable) => {
    const a = await drawn(`never/cancel-${notApplicable}.map`)
    const ctrl = new AbortController()
    const late = stub('quake-map', NEXT, false, {
      analyze: async () => {
        ctrl.abort()
        return { tags: [], metadata: {}, notApplicable }
      },
    })
    await runAnalysis(deps(late), a.file.id, { signal: ctrl.signal })
    await kept(a)
  })

  it('after a run cut by the clock', async () => {
    const a = await drawn('never/clock.map')
    const cut: Analyzer = { ...createQuakeMapAnalyzer({ deadlineMs: 0 }), version: NEXT }
    const report = await runAnalysis(deps(cut), a.file.id)
    expect(report.failed).toHaveLength(1)
    expect((await rowOf(a.file.id))!.error).toMatch(/time limit/)
    await kept(a)
  })

  it('when the row cannot be written', async () => {
    const a = await drawn('never/write.map')
    const failing = wrapPayload({
      update: async (args, real) => {
        const data = args.data as Record<string, unknown>
        if (args.collection === 'file-metadata' && data.thumbnailKey === null) throw new Error('disk full')
        return real()
      },
    })
    expect((await runAnalysis(deps(stub('quake-map', NEXT, false), { payload: failing }), a.file.id)).failed).toHaveLength(1)
    await kept(a)
  })

  it('when the row of a removed result cannot be deleted', async () => {
    const a = await drawn('never/remove.map')
    const failing = wrapPayload({
      delete: async (args, real) => {
        if (args.collection === 'file-metadata') throw new Error('locked')
        return real()
      },
    })
    const removed = stub('quake-map', NEXT, false, { analyze: async () => ({ notApplicable: true, tags: [], metadata: {} }) })
    expect((await runAnalysis(deps(removed, { payload: failing }), a.file.id)).failed).toHaveLength(1)
    await kept(a)
  })

  it('when the tags cannot be written after the row', async () => {
    const a = await drawn('never/tags.map')
    const failing = wrapPayload({
      create: async (args, real) => {
        if (args.collection === 'tag-assignments') throw new Error('locked')
        return real()
      },
    })
    expect((await runAnalysis(deps(stub('quake-map', NEXT, false), { payload: failing }), a.file.id)).failed).toHaveLength(1)
    expect(await cache.has(a.key)).toBe(true)
  })

  it('when the new result has a thumbnail under another key (the old file is left in the cache)', async () => {
    const a = await drawn('never/replaced.map')
    await write({ 'never/replaced.map': drawable('replaced, new bytes') })
    await run(a.file.id)
    expect((await rowOf(a.file.id))!.thumbnailKey).not.toBe(a.key)
    expect(await cache.has(a.key)).toBe(true)
  })

  it('when making the picture failed: the row keeps the old thumbnail', async () => {
    const a = await drawn('never/encode.map')
    const failed: Analyzer = { ...stub('quake-map', NEXT, false), analyze: async () => ({ tags: [], metadata: { thumbnail: 'error' }, thumbnailFailed: true }) }
    await run(a.file.id, failed)
    expect(await cache.has(a.key)).toBe(true)
    expect(await rowOf(a.file.id)).toMatchObject({ analyzerVersion: NEXT, thumbnailKey: a.key, data: { thumbnail: 'error' } })
  })

  it('when a cancel arrives while the new row is being written', async () => {
    const a = await drawn('never/cancel-write.map')
    const ctrl = new AbortController()
    const cancelling = wrapPayload({
      update: async (args, real) => {
        if (args.collection === 'file-metadata') ctrl.abort()
        return real()
      },
    })
    await runAnalysis(deps(stub('quake-map', NEXT, false), { payload: cancelling }), a.file.id, { signal: ctrl.signal })
    expect(await cache.has(a.key)).toBe(true)
  })

  it('when a cancel arrives while a removed row is being deleted', async () => {
    const a = await drawn('never/cancel-remove.map')
    const ctrl = new AbortController()
    const cancelling = wrapPayload({
      delete: async (args, real) => {
        if (args.collection === 'file-metadata') ctrl.abort()
        return real()
      },
    })
    const removed: Analyzer = { ...stub('quake-map', NEXT, false), analyze: async () => ({ notApplicable: true, tags: [], metadata: {} }) }
    await runAnalysis(deps(removed, { payload: cancelling }), a.file.id, { signal: ctrl.signal })
    expect(await cache.has(a.key)).toBe(true)
  })

  it('when the row never had one', async () => {
    const [file] = await write({ 'never/none.map': drawable('none') })
    const deleted: string[] = []
    const watched: CacheStore = { ...cache, delete: async (key) => void deleted.push(key) }
    await run(file!.id, stub('plain', 1, false), { cache: watched })
    await run(file!.id, stub('plain', 2, false), { cache: watched })
    expect(deleted).toEqual([])
  })
})

describe('a failing clean-up never fails the analysis', () => {
  it('a failed delete', async () => {
    const a = await drawn('cleanup/delete.map')
    const asked: string[] = []
    const failing: CacheStore = {
      ...cache,
      delete: async (key) => {
        asked.push(key)
        throw new Error('EPERM')
      },
    }
    expect((await run(a.file.id, stub('quake-map', NEXT, false), { cache: failing })).ran).toEqual(['quake-map'])
    expect(asked).toEqual([a.key])
    expect(await rowOf(a.file.id)).toMatchObject({ thumbnailKey: null, error: null })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['fails', async () => Promise.reject(new Error('database is busy'))],
    ['answers nonsense', async () => ({})],
  ])('a reference lookup that %s deletes nothing', async (_what, answer) => {
    const a = await drawn(`cleanup/lookup-${_what.length}.map`)
    let asked = 0
    const failing = wrapPayload({
      find: async (args, real) => {
        if (!isReferenceLookup(args)) return real()
        asked++
        return answer()
      },
    })
    expect((await run(a.file.id, stub('quake-map', NEXT, false), { payload: failing })).ran).toEqual(['quake-map'])
    expect(asked).toBe(1)
    expect(await rowOf(a.file.id)).toMatchObject({ thumbnailKey: null, error: null })
    expect(await cache.has(a.key)).toBe(true)
  })
})

describe('the order of writes', () => {
  it('the row stops referring to the key before the file is deleted', async () => {
    const a = await drawn('order/a.map')
    let referredAtDelete: unknown = 'not deleted'
    const watched: CacheStore = {
      ...cache,
      delete: async (key) => {
        referredAtDelete = (await rowOf(a.file.id))!.thumbnailKey
        await cache.delete(key)
      },
    }
    await run(a.file.id, stub('quake-map', NEXT, false), { cache: watched })
    expect(referredAtDelete).toBeNull()
  })

  it('a byte-identical map stored while the key is being released does not lose its thumbnail', async () => {
    const same = drawable('race')
    const a = await drawn('race/a.map', same)
    const [b] = await write({ 'race/b.map': same })

    let lookedUp!: () => void
    const reached = new Promise<void>((resolve) => (lookedUp = resolve))
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    // The release pauses after it has found no reference and before it deletes.
    const paused = wrapPayload({
      find: async (args, real) => {
        const answer = await real()
        if (isReferenceLookup(args)) {
          lookedUp()
          await gate
        }
        return answer
      },
    })

    const releasing = run(a.file.id, stub('quake-map', NEXT, false), { payload: paused })
    await reached
    const storing = run(b!.id)
    // Long enough for the second run to store, if nothing made it wait.
    await Promise.race([storing, new Promise((resolve) => setTimeout(resolve, 1500))])
    release()
    await Promise.all([releasing, storing])

    expect((await rowOf(b!.id))!.thumbnailKey).toBe(a.key)
    expect(await cache.has(a.key)).toBe(true)
  }, 30_000)

  it('regenerates a missing cached thumbnail instead of skipping an unchanged row', async () => {
    const a = await drawn('regen/a.map')
    await cache.delete(a.key)
    expect(await cache.has(a.key)).toBe(false)

    const report = await run(a.file.id)
    expect(report.ran).toContain('quake-map')
    expect(report.skipped).not.toContain('quake-map')
    expect(await cache.has(a.key)).toBe(true)
  })
})
