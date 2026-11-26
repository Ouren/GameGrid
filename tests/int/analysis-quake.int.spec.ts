/**
 * Quake analyzers end to end: a temp folder of files we write, the real indexer, `analyzePending` with
 * the default analyzers, and the stored rows and tags. Covers the runner's "not applicable" result,
 * including a map that is later overwritten by a web source map.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers, runAnalysis } from '@/analysis'
import { createQuakeMapAnalyzer } from '@/analysis/quakeMap'
import type { AnalysisDeps, Analyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { closeWorkers } from '@/jobs/offload'
import { effectiveTags, setTagOverride, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { concatBytes, sampleWad, simpleMap, wadHeaderBytes } from '../helpers/fixturesQuake'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Row extends Doc {
  fileRecordId: string
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let closePayload: () => Promise<void>
let env: Env
let sourceId: string
let access: FileAccess
let deps: AnalysisDeps
const opened: string[] = []

const SOURCE_MAP = JSON.stringify({ version: 3, sources: ['app.src'], sourcesContent: ['x'], mappings: 'AAAA' })
const ABSOLUTE = 'C:\\\\Users\\\\SecretPerson\\\\wads\\\\one.wad'

const FILES: Record<string, Uint8Array | string> = {
  'maps/level.map': simpleMap().replace('"wad" "one.wad;two.wad"', `"wad" "${ABSOLUTE}"`),
  'maps/overwritten.map': simpleMap(),
  'maps/doom3.map': 'Version 2\n{\n"classname" "worldspawn"\n}\n',
  'maps/broken.map': '{\n"classname" "worldspawn"\n"wad" "C:/Users/SecretPerson/x.wad"\n{\n( 1 2',
  'wads/base.wad': sampleWad('WAD2'),
  'wads/doom.wad': concatBytes(wadHeaderBytes('IWAD', 1, 12), new Uint8Array(16)),
  'web/app.js.map': SOURCE_MAP,
  'web/bundle.map': SOURCE_MAP,
  'web/site.css.map': SOURCE_MAP,
}

async function scan() {
  const doc = await (payload as unknown as { findByID(a: unknown): Promise<Doc> }).findByID({ collection: 'folder-sources', id: sourceId, depth: 0 })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  await indexer.stop()
}

const records = async () =>
  (await payload.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, limit: 0, pagination: false, depth: 0 })).docs as unknown as (Doc & { relPath: string; assetType: string; class: string })[]
const fileOf = async (relPath: string) => {
  const found = (await records()).find((f) => f.relPath === relPath)
  if (!found) throw new Error(`no record for ${relPath}`)
  return found
}
const rowsOf = async (relPath: string) => {
  const file = await fileOf(relPath)
  return (await payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(file.id) } }, limit: 0, pagination: false, depth: 0 })).docs as unknown as Row[]
}
const tagsOf = async (relPath: string) => (await effectiveTags(payload, { relationTo: 'files', value: (await fileOf(relPath)).id })).map((t) => t.name).sort()

const previousDir = process.env.GG_WORKER_DIR

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
  env = makeEnv()
  for (const [rel, bytes] of Object.entries(FILES)) {
    const abs = path.join(env.root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
  }
  const source = await (payload as unknown as { create(a: unknown): Promise<Doc> }).create({
    collection: 'folder-sources',
    data: { name: `quake-${env.sourceId}`, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' },
  })
  sourceId = String(source.id)
  await scan()
  const real = createFileAccess({ payload, adapter: localAdapter })
  access = {
    ...real,
    openRead: async (id, range) => {
      opened.push(String(id))
      return real.openRead(id, range)
    },
    readBytes: async (id, max) => {
      opened.push(String(id))
      return real.readBytes(id, max)
    },
  }
  deps = { payload, access, cache: createCacheStore({ dir: path.join(env.root, '..', `quake-cache-${env.sourceId}`) }), analyzers: defaultAnalyzers }
  await analyzePending(deps, { sourceId })
})

afterAll(async () => {
  await access?.close()
  env?.cleanup()
  await closePayload?.()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('classification', () => {
  it('gives .map and .wad their own types and leaves them assets', async () => {
    expect(await fileOf('maps/level.map')).toMatchObject({ class: 'asset', assetType: 'map' })
    expect(await fileOf('wads/base.wad')).toMatchObject({ class: 'asset', assetType: 'wad' })
  })
})

describe('stored rows and tags', () => {
  it('registers both analyzers once', () => {
    for (const id of ['quake-map', 'quake-wad']) expect(defaultAnalyzers.filter((a) => a.id === id)).toHaveLength(1)
  })

  it('a map has one row and its tags, with wad file names only', async () => {
    const rows = await rowsOf('maps/level.map')
    expect(rows.map((r) => r.analyzer)).toEqual(['quake-map'])
    expect(rows[0]!.error ?? null).toBeNull()
    expect(rows[0]!.data).toMatchObject({ kind: 'quake-map', format: 'valve220', brushes: 2, wads: ['one.wad'], ranIn: 'inline' })
    expect(JSON.stringify(rows)).not.toContain('SecretPerson')
    expect(await tagsOf('maps/level.map')).toEqual(['has-brush-entities', 'has-player-start', 'quake', 'quake-map', 'uses-wad', 'valve220'])
  })

  it('a WAD has its row and tags', async () => {
    const rows = await rowsOf('wads/base.wad')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.data).toMatchObject({ kind: 'quake-wad', flavour: 'WAD2', entries: 4 })
    expect(await tagsOf('wads/base.wad')).toEqual(['quake', 'quake-wad', 'wad2'])
  })

  it.each(['web/app.js.map', 'web/bundle.map', 'web/site.css.map', 'wads/doom.wad'])('%s gets no row, no tag and no error', async (rel) => {
    expect(await rowsOf(rel)).toEqual([])
    expect(await tagsOf(rel)).toEqual([])
  })

  it('never opens the map of a code file', async () => {
    expect(opened).not.toContain(String((await fileOf('web/app.js.map')).id))
    expect(opened).toContain(String((await fileOf('web/bundle.map')).id))
  })

  it('reports a not-applicable file as skipped, every time, and writes nothing', async () => {
    const file = await fileOf('web/bundle.map')
    for (let i = 0; i < 2; i++) {
      const report = await runAnalysis(deps, file.id)
      expect(report.skipped).toContain('quake-map')
      expect(report).toMatchObject({ ran: [], failed: [] })
    }
    expect(await rowsOf('web/bundle.map')).toEqual([])
  })

  it('a Doom 3 map and a broken map are error rows without tags or paths', async () => {
    const doom = await rowsOf('maps/doom3.map')
    expect(doom[0]!.error).toContain('unsupported map dialect')
    const broken = await rowsOf('maps/broken.map')
    expect(broken[0]!.error).toMatch(/^quake: /)
    expect(JSON.stringify(broken)).not.toContain('SecretPerson')
    expect(await tagsOf('maps/doom3.map')).toEqual([])
    expect(await tagsOf('maps/broken.map')).toEqual([])
  })

  it('a stored tooComplex row is not run again until the file or analyzer version changes', async () => {
    let calls = 0
    const stub: Analyzer = {
      id: 'quake-stub',
      version: 1,
      accepts: (f) => f.name === 'level.map',
      analyze: async () => {
        calls++
        return { tags: ['quake'], metadata: { kind: 'quake-map', tooComplex: true } }
      },
    }
    const file = await fileOf('maps/level.map')
    await runAnalysis({ ...deps, analyzers: [stub] }, file.id)
    await runAnalysis({ ...deps, analyzers: [stub] }, file.id)
    expect(calls).toBe(1)
    await runAnalysis({ ...deps, analyzers: [{ ...stub, version: 2 }] }, file.id)
    expect(calls).toBe(2)
  })
})

describe('a map overwritten by a web source map', () => {
  it('loses its row and the analyzer tags, keeping other analyzers and the user tags', async () => {
    const other: Analyzer = { id: 'other', version: 1, accepts: (f) => f.name === 'overwritten.map', analyze: async () => ({ tags: ['keep-me', 'quake'], metadata: { n: 1 } }) }
    const file = await fileOf('maps/overwritten.map')
    await runAnalysis({ ...deps, analyzers: [other] }, file.id)
    expect(await tagsOf('maps/overwritten.map')).toContain('valve220')
    const target = { relationTo: 'files' as const, value: file.id }
    await setTagOverride(payload, target, 'my-own-tag', 'add')
    await setTagOverride(payload, target, 'valve220', 'add')

    const abs = path.join(env.root, 'maps', 'overwritten.map')
    fs.writeFileSync(abs, SOURCE_MAP)
    await scan()

    // A cancel before storing leaves the row and tags alone.
    const ctrl = new AbortController()
    const late: Analyzer = {
      ...defaultAnalyzers.find((a) => a.id === 'quake-map')!,
      analyze: async () => {
        ctrl.abort()
        return { notApplicable: true, tags: [], metadata: {} }
      },
    }
    await runAnalysis({ ...deps, analyzers: [late] }, file.id, { signal: ctrl.signal })
    expect((await rowsOf('maps/overwritten.map')).map((r) => r.analyzer).sort()).toEqual(['other', 'quake-map'])
    expect(await tagsOf('maps/overwritten.map')).toContain('valve220')

    const report = await runAnalysis(deps, file.id)
    expect(report.skipped).toContain('quake-map')
    expect(report.failed).toEqual([])
    expect((await rowsOf('maps/overwritten.map')).map((r) => r.analyzer)).toEqual(['other'])
    // The user's own tags stay, the one that shares a name with a Quake tag too.
    expect(await tagsOf('maps/overwritten.map')).toEqual(['keep-me', 'my-own-tag', 'quake', 'valve220'])
  })
})

describe('a map worker that has to be stopped', () => {
  const hung = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-hung-'))
  fs.writeFileSync(path.join(hung, 'quakeMap.worker.cjs'), "require('node:worker_threads').parentPort.on('message', () => {})\n")
  const short = createQuakeMapAnalyzer({ timeoutMs: 700 })

  afterAll(async () => {
    delete process.env.GG_WORKER_DIR
    await closeWorkers()
    fs.rmSync(hung, { recursive: true, force: true })
  })

  const only = (analyzer: Analyzer) => ({ ...deps, analyzers: [analyzer] })
  const mapRow = async (relPath: string) => (await rowsOf(relPath)).find((r) => r.analyzer === 'quake-map')!

  it('one timeout is a retryable error; a second one in a later run stores tooComplex, once', async () => {
    fs.writeFileSync(path.join(env.root, 'maps', 'slow.map'), simpleMap())
    await scan()
    const file = await fileOf('maps/slow.map')
    process.env.GG_WORKER_DIR = hung

    const first = await runAnalysis(only(short), file.id)
    expect(first.failed).toHaveLength(1)
    expect((await mapRow('maps/slow.map')).error).toMatch(/time limit/)
    expect((await mapRow('maps/slow.map')).data ?? null).toBeNull()
    expect(await tagsOf('maps/slow.map')).toEqual([])

    const second = await runAnalysis(only(short), file.id)
    expect(second.ran).toEqual(['quake-map'])
    expect(await mapRow('maps/slow.map')).toMatchObject({ error: null, data: { kind: 'quake-map', tooComplex: true } })

    expect((await runAnalysis(only(short), file.id)).skipped).toEqual(['quake-map'])
  }, 60_000)

  it('running out of memory once is a retryable error too; the second time stores tooComplex', async () => {
    const hog = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-hog-'))
    fs.writeFileSync(
      path.join(hog, 'quakeMap.worker.cjs'),
      "require('node:worker_threads').parentPort.on('message', () => { const keep = []; for (;;) keep.push(new Array(100000).fill(keep.length + 0.5)) })",
    )
    fs.writeFileSync(path.join(env.root, 'maps', 'big.map'), simpleMap())
    await scan()
    const file = await fileOf('maps/big.map')
    await closeWorkers() // the heap cap is set when the pool is made
    process.env.GG_WORKER_DIR = hog
    const small = createQuakeMapAnalyzer({ heapMb: 32 })
    try {
      expect((await runAnalysis(only(small), file.id)).failed).toHaveLength(1)
      expect((await mapRow('maps/big.map')).error).toMatch(/ran out of memory/)
      expect((await mapRow('maps/big.map')).data ?? null).toBeNull()
      expect((await runAnalysis(only(small), file.id)).ran).toEqual(['quake-map'])
      expect(await mapRow('maps/big.map')).toMatchObject({ error: null, data: { kind: 'quake-map', tooComplex: true } })
    } finally {
      await closeWorkers()
      fs.rmSync(hog, { recursive: true, force: true })
    }
  }, 60_000)

  it('a timeout of an older version of the file does not count against the new one', async () => {
    fs.writeFileSync(path.join(env.root, 'maps', 'changed.map'), simpleMap())
    await scan()
    const file = await fileOf('maps/changed.map')
    process.env.GG_WORKER_DIR = hung
    expect((await runAnalysis(only(short), file.id)).failed).toHaveLength(1)

    fs.writeFileSync(path.join(env.root, 'maps', 'changed.map'), simpleMap() + '// edited\n')
    await scan()
    const again = await runAnalysis(only(short), file.id)
    expect(again.failed).toHaveLength(1)
    expect((await mapRow('maps/changed.map')).data ?? null).toBeNull()
  }, 60_000)
})

describe('a file that cannot be read', () => {
  const leak = () => Promise.reject(new Error("ENOENT: no such file, open 'C:" + String.fromCharCode(92) + "Users" + String.fromCharCode(92) + "SecretPerson" + String.fromCharCode(92) + "a.map'"))

  it.each(['maps/level.map', 'wads/base.wad', 'web/bundle.map'])('before %s is identified: nothing is stored and the run reports a failure', async (relPath) => {
    const file = await fileOf(relPath)
    const before = await rowsOf(relPath)
    const broken = { ...access, openRead: leak, readBytes: leak } as unknown as FileAccess
    // A bumped version, so that an existing row does not make the run skip.
    const bumped = defaultAnalyzers.filter((a) => a.id.startsWith('quake-')).map((a) => ({ ...a, version: 99 }))
    const report = await runAnalysis({ ...deps, access: broken, analyzers: bumped }, file.id)
    expect(report.failed).toHaveLength(1)
    expect(JSON.stringify(report)).not.toContain('SecretPerson')
    expect(await rowsOf(relPath)).toEqual(before)
  })

  it('after it is identified as a map: the error is stored without any path', async () => {
    fs.writeFileSync(path.join(env.root, 'maps', 'gone.map'), simpleMap())
    await scan()
    const file = await fileOf('maps/gone.map')
    const broken = { ...access, readBytes: leak } as unknown as FileAccess
    const report = await runAnalysis({ ...deps, access: broken, analyzers: defaultAnalyzers.filter((a) => a.id === 'quake-map') }, file.id)
    expect(report.failed).toHaveLength(1)
    const [row] = await rowsOf('maps/gone.map')
    expect(row!.error).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain('SecretPerson')
  })
})
