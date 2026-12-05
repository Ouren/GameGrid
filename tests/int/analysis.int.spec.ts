/**
 * Step-5 gate, end to end (docs/contracts/step-5-analysis.md §6): fixtures are written to a temp
 * root, a folder-sources doc is created, the step-3 indexer runs, `analyzePending` runs, and the
 * assertions read `file-metadata` rows and `effectiveTags`. Independent of the analyzers'
 * own unit tests: it only uses the public contract.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers, runAnalysis } from '@/analysis'
import type { Analyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { effectiveTags, setTagOverride, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { buildFixtures2d, pngBytes } from '../helpers/fixtures2d'
import { flacFile } from '../helpers/fixturesAudio'
import { buildFixtures3d } from '../helpers/fixtures3d'
import { bootPayload, makeEnv, waitFor, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  fileRecordId: string
  analyzer: string
  analyzerVersion: number
  checksum: string
  data?: Record<string, unknown> | null
  thumbnailKey?: string | null
  error?: string | null
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
const perTestCleanups: (() => void)[] = []
const cleanupAll = () => perTestCleanups.splice(0).forEach((c) => c())
/** The shared fixture world lives for a whole describe, so it must not be cleaned after each test. */
const sharedCleanups: (() => void)[] = []

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
})
afterAll(async () => {
  await closePayload?.()
})
afterEach(cleanupAll)

// ------------------------------------------------------------------ harness

type FileBytes = Record<string, Uint8Array | string>

async function mkWorld(files: FileBytes, opts: { outside?: Uint8Array; shared?: boolean } = {}) {
  const cleanups = opts.shared ? sharedCleanups : perTestCleanups
  const env: Env = makeEnv('analysis')
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-cache-'))
  cleanups.push(env.cleanup, () => fs.rmSync(cacheDir, { recursive: true, force: true }))
  put(env.root, files)
  if (opts.outside) fs.writeFileSync(path.join(env.base, 'outside.bin'), opts.outside)

  const doc = await L.create({
    collection: 'folder-sources',
    data: { name: `analysis-${env.sourceId}`, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' },
  })
  const source = toStorageSource(doc as never)
  const indexer = createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' })
  await indexer.reconcile()

  const access = createFileAccess({ payload, adapter: localAdapter })
  cleanups.push(() => void access.close())
  const reads: (string | number)[] = []
  const spiedAccess = new Proxy(access, {
    get(t, p) {
      const v = Reflect.get(t, p, t) as unknown
      if (p === 'readBytes' || p === 'openRead') {
        return (id: string | number, ...rest: unknown[]) => {
          reads.push(id)
          return (v as (...a: unknown[]) => unknown).call(t, id, ...rest)
        }
      }
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
    },
  })
  const cache = createCacheStore({ dir: cacheDir })

  const analyzed: { analyzer: string; fileId: string | number }[] = []
  const spyList = (list: Analyzer[]): Analyzer[] =>
    list.map((a) => ({
      ...a,
      analyze: async (ctx) => {
        analyzed.push({ analyzer: a.id, fileId: ctx.file.id })
        return a.analyze(ctx)
      },
    }))
  const deps = (list: Analyzer[] = defaultAnalyzers) => ({ payload, access: spiedAccess, cache, analyzers: spyList(list) })

  const sourceId = String(doc.id)
  const fileId = async (rel: string) => {
    const r = (
      await L.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })
    ).docs[0]
    if (!r) throw new Error(`no files record for ${rel}`)
    return r.id
  }
  return { env, doc, sourceId, indexer, access, spiedAccess, reads, cache, cacheDir, analyzed, deps, fileId }
}
type World = Awaited<ReturnType<typeof mkWorld>>

function put(root: string, files: FileBytes) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
}

async function rowsFor(id: string | number): Promise<MetaRow[]> {
  const res = await L.find({
    collection: 'file-metadata',
    where: { fileRecordId: { equals: String(id) } },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
  })
  return res.docs as MetaRow[]
}
const rowOf = async (id: string | number, analyzer: string) => (await rowsFor(id)).find((r) => r.analyzer === analyzer)
const tagsOf = async (id: string | number) =>
  (await effectiveTags(payload, { relationTo: 'files', value: id })).map((t) => t.name)

const entryPath = (e: fs.Dirent) => path.join((e as unknown as { parentPath?: string; path: string }).parentPath ?? (e as unknown as { path: string }).path, e.name)

/** A full listing of the root, files and folders, with sizes and mtimes. */
function listing(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .map((e) => {
      const abs = entryPath(e)
      const st = fs.statSync(abs)
      return `${path.relative(root, abs).replace(/\\/g, '/')}|${e.isDirectory() ? 'dir' : st.size}|${e.isDirectory() ? 0 : st.mtimeMs}`
    })
    .sort()
}
function cacheFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, entryPath(e)).replace(/\\/g, '/'))
    .sort()
}

// ------------------------------------------------------------------ the shared fixture world

describe('fixtures, end to end', () => {
  let w: World
  let f3: Awaited<ReturnType<typeof buildFixtures3d>>
  let f2: Awaited<ReturnType<typeof buildFixtures2d>>
  let before: string[]

  beforeAll(async () => {
    f3 = await buildFixtures3d()
    f2 = await buildFixtures2d()
    const files: FileBytes = {}
    for (const f of [...Object.values(f3), ...Object.values(f2)]) Object.assign(files, f.files)
    files['scripts/player.gd'] = 'extends Node\nvar secret = 1\n'
    files['shaders/water.hlsl'] = 'float4 main() : SV_Target { return 0; }\n'
    files['docs/readme.xyz'] = 'unknown type'
    w = await mkWorld(files, { outside: f3.escape!.outside, shared: true })
    before = listing(w.env.root)
    await analyzePending(w.deps(), { sourceId: w.sourceId })
  })
  afterAll(() => sharedCleanups.splice(0).forEach((c) => c()))

  describe.each([
    ['animated', () => f3.animated!],
    ['skinned', () => f3.skinned!],
    ['morph targets', () => f3.morph!],
    ['static indexed quad', () => f3.staticQuad!],
    ['triangle strip', () => f3.strip!],
    ['.gltf with an external .bin', () => f3.externalBin!],
  ])('3D: %s', (_name, get) => {
    it('has exactly the expected tags and metadata', async () => {
      const fx = get()
      const id = await w.fileId(fx.main)
      const row = (await rowOf(id, 'gltf'))!
      expect(row, 'a gltf row').toBeTruthy()
      expect(row.error ?? null).toBeNull()
      expect(row.data).toMatchObject(fx.expected.metadata)
      expect(await tagsOf(id)).toEqual([...fx.expected.tags].sort())
      expect(row.thumbnailKey ?? null).toBeNull() // no 3D posters in step 5
    })
  })

  it('3D: bounds are exact for the quad (mesh-local, transforms ignored)', async () => {
    const row = (await rowOf(await w.fileId('3d/static.glb'), 'gltf'))!
    expect((row.data as { bounds: unknown }).bounds).toEqual({ min: [-1, 0, -2], max: [1, 3, 2] })
  })

  describe.each([
    ['alpha PNG', () => f2.alpha!],
    ['power-of-two PNG', () => f2.powerOfTwo!],
    ['non-power-of-two PNG', () => f2.nonPowerOfTwo!],
    ['oversize PNG', () => f2.oversize!],
    ['animated WebP', () => f2.animated!],
  ])('2D: %s', (_name, get) => {
    it('has the expected tags and metadata, and a thumbnail', async () => {
      const fx = get()
      const id = await w.fileId(fx.main)
      const row = (await rowOf(id, 'image'))!
      expect(row, 'an image row').toBeTruthy()
      expect(row.error ?? null).toBeNull()
      expect(row.data).toMatchObject(fx.expected.metadata)
      const tags = await tagsOf(id)
      if (fx.expected.tags) expect(tags).toEqual([...fx.expected.tags].sort())
      for (const t of fx.expected.mustHave ?? []) expect(tags).toContain(t)
      for (const t of fx.expected.mustNotHave ?? []) expect(tags).not.toContain(t)
      expect(row.thumbnailKey, 'thumbnailKey').toBeTruthy()
    })
  })

  it('records an error, and no tags or thumbnail, for a corrupt PNG', async () => {
    const id = await w.fileId('2d/corrupt.png')
    const row = (await rowOf(id, 'image'))!
    expect(row.error).toBeTruthy()
    expect(row.thumbnailKey ?? null).toBeNull()
    expect(await tagsOf(id)).toEqual([])
  })

  it('records an error, and no tags, for a truncated GLB', async () => {
    const id = await w.fileId('3d/truncated.glb')
    const row = (await rowOf(id, 'gltf'))!
    expect(row.error).toBeTruthy()
    expect(await tagsOf(id)).toEqual([])
  })

  it('refuses a .gltf whose buffer uri leaves the root', async () => {
    const id = await w.fileId('escape.gltf')
    const row = (await rowOf(id, 'gltf'))!
    expect(row.error, 'an error row').toBeTruthy()
    expect(row.data ?? {}).not.toHaveProperty('triangles') // the outside bytes were never used
    expect(await tagsOf(id)).toEqual([])
  })

  it('resolveSibling refuses anything outside the root and accepts indexed siblings', async () => {
    const gltf = await w.fileId('ext/mesh.gltf')
    const sibling = await w.access.resolveSibling(gltf, 'mesh.bin')
    expect((sibling as { relPath?: string } | null)?.relPath).toBe('ext/mesh.bin')
    for (const bad of ['../../outside.bin', '../../../x.bin', '/etc/passwd', 'C:\\Windows\\win.ini', 'https://example.com/x.bin', 'file:///x', '..%2F..%2Foutside.bin']) {
      await expect(w.access.resolveSibling(gltf, bad), bad).rejects.toThrow()
    }
    // From ext/, '../x' stays inside the root, so it is not an escape: unindexed means null.
    expect(await w.access.resolveSibling(gltf, '../not-indexed.bin')).toBeNull()
    expect(await w.access.resolveSibling(gltf, 'missing.bin')).toBeNull()
  })

  it('never reads or analyzes code files', async () => {
    const codeIds = [await w.fileId('scripts/player.gd'), await w.fileId('shaders/water.hlsl')]
    expect(w.reads.filter((r) => codeIds.includes(r))).toEqual([])
    expect(w.analyzed.filter((a) => codeIds.includes(a.fileId))).toEqual([])
    for (const id of codeIds) expect(await rowsFor(id)).toEqual([])
    for (const id of codeIds) await expect(w.access.readBytes(id)).rejects.toThrow()
  })

  it('leaves unknown-type files alone (no analyzer accepts them)', async () => {
    const id = await w.fileId('docs/readme.xyz')
    expect((await rowsFor(id)).filter((r) => !r.error)).toEqual([])
    expect(await tagsOf(id)).toEqual([])
  })

  it('writes thumbnails under the cache dir and nothing inside the root', async () => {
    expect(listing(w.env.root)).toEqual(before)
    const files = cacheFiles(w.cacheDir)
    expect(files.length).toBeGreaterThanOrEqual(5)
    for (const fx of [f2.alpha!, f2.powerOfTwo!, f2.nonPowerOfTwo!, f2.oversize!, f2.animated!]) {
      const id = await w.fileId(fx.main)
      const row = (await rowOf(id, 'image'))!
      const rec = (await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0 })).docs[0]!
      const hex = String(rec.checksum).replace(/^sha256:/, '')
      expect(row.thumbnailKey).toBe(`thumbnails/${hex}-256.webp`)
      expect(files).toContain(row.thumbnailKey)
      const buf = fs.readFileSync(path.join(w.cacheDir, ...row.thumbnailKey!.split('/')))
      expect(buf.subarray(0, 4).toString('latin1')).toBe('RIFF')
      expect(buf.subarray(8, 12).toString('latin1')).toBe('WEBP')
      const meta = await sharp(buf).metadata()
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(256)
    }
  })
})

// ------------------------------------------------------------------ behaviour that mutates files

describe('cache hit, change, version bump', () => {
  it('a cache hit skips the analyzer', async () => {
    const w = await mkWorld({ 'a/pic.png': await pngBytes(64, 64, 4, 0.5), 'a/other.png': await pngBytes(8, 8) })
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    const first = w.analyzed.length
    expect(first).toBeGreaterThanOrEqual(2)
    const id = await w.fileId('a/pic.png')

    const report = await runAnalysis(w.deps(), id)
    expect(report.ran).toEqual([])
    expect(report.skipped).toContain('image')
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    expect(w.analyzed.length).toBe(first) // the analyzer was not called again
  })

  it('a changed file re-analyzes', async () => {
    const w = await mkWorld({ 'a/pic.png': await pngBytes(64, 64, 4, 0.5), 'a/other.png': await pngBytes(8, 8) })
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    const id = await w.fileId('a/pic.png')
    const old = (await rowOf(id, 'image'))!
    expect(old.data).toMatchObject({ width: 64 })

    fs.writeFileSync(path.join(w.env.root, 'a', 'pic.png'), await pngBytes(32, 32, 4, 0.25))
    await w.indexer.reconcile()
    const report = await runAnalysis(w.deps(), id)
    expect(report.ran).toEqual(['image'])
    const fresh = (await rowOf(id, 'image'))!
    expect(fresh.checksum).not.toBe(old.checksum)
    expect(fresh.data).toMatchObject({ width: 32, height: 32 })
    expect(await rowsFor(id)).toHaveLength(1) // upserted, not duplicated
    expect(await tagsOf(id)).toEqual(['alpha', 'image', 'power-of-two'])
  })

  it('a bumped analyzer version re-analyzes an unchanged file', async () => {
    const w = await mkWorld({ 'a/pic.png': await pngBytes(64, 64, 3), 'a/other.png': await pngBytes(8, 8) })
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    const id = await w.fileId('a/pic.png')
    const bumped = defaultAnalyzers.map((a) => ({ ...a, version: a.version + 1 }))
    const report = await runAnalysis(w.deps(bumped), id)
    expect(report.ran).toContain('image')
    expect((await rowOf(id, 'image'))!.analyzerVersion).toBe(defaultAnalyzers.find((a) => a.id === 'image')!.version + 1)
  })
})

describe('overrides and failures keep user data', () => {
  it('a user override survives re-analysis', async () => {
    const w = await mkWorld({ 'a/pic.png': await pngBytes(64, 64, 4, 0.5), 'a/other.png': await pngBytes(8, 8) })
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    const id = await w.fileId('a/pic.png')
    const target = { relationTo: 'files' as const, value: id }
    expect(await tagsOf(id)).toEqual(['alpha', 'image', 'power-of-two'])
    await setTagOverride(payload, target, 'alpha', 'remove')
    await setTagOverride(payload, target, 'hero', 'add')
    expect(await tagsOf(id)).toEqual(['hero', 'image', 'power-of-two'])
    const overrides = async () =>
      (await L.find({ collection: 'tag-overrides', depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs
        .filter((d) => String((d.target as { value: unknown }).value) === String(id))
        .map((d) => `${d.id}:${d.action}`)
        .sort()
    const overridesBefore = await overrides()

    // New content that still derives `alpha`, so the "remove" override has something to hold back.
    fs.writeFileSync(path.join(w.env.root, 'a', 'pic.png'), await pngBytes(128, 128, 4, 0.25))
    await w.indexer.reconcile()
    expect((await runAnalysis(w.deps(), id)).ran).toEqual(['image'])
    expect((await rowOf(id, 'image'))!.data).toMatchObject({ width: 128 })
    expect(await tagsOf(id)).toEqual(['hero', 'image', 'power-of-two'])
    expect(await overrides()).toEqual(overridesBefore)
  })

  it('a malformed file records an error and keeps the previous tags and data', async () => {
    const f3 = await buildFixtures3d()
    const good = f3.animated!.files['3d/animated.glb']!
    const w = await mkWorld({ 'm/x.glb': good, 'm/y.png': await pngBytes(8, 8) })
    await analyzePending(w.deps(), { sourceId: w.sourceId })
    const id = await w.fileId('m/x.glb')
    expect(await tagsOf(id)).toEqual(['animated', 'gltf'])
    expect((await rowOf(id, 'gltf'))!.data).toMatchObject({ animations: 1 })

    fs.writeFileSync(path.join(w.env.root, 'm', 'x.glb'), good.slice(0, Math.floor(good.length / 2)))
    await w.indexer.reconcile()
    const report = await runAnalysis(w.deps(), id) // must not throw
    expect(report.failed).toHaveLength(1)
    expect(report.failed[0]!.analyzer).toBe('gltf')

    const after = (await rowOf(id, 'gltf'))!
    expect(after.error).toBeTruthy()
    expect(after.data).toMatchObject({ animations: 1 }) // data from the last success is untouched
    expect(await tagsOf(id)).toEqual(['animated', 'gltf'])
    expect(await rowsFor(id)).toHaveLength(1)
  })

  it('a missing file is skipped without throwing', async () => {
    const w = await mkWorld({ 'a/pic.png': await pngBytes(8, 8), 'a/b.png': await pngBytes(9, 9), 'a/c.png': await pngBytes(10, 10) })
    const id = await w.fileId('a/pic.png')
    fs.rmSync(path.join(w.env.root, 'a', 'pic.png'))
    await w.indexer.reconcile()
    const report = await runAnalysis(w.deps(), id)
    expect(report.ran).toEqual([])
    expect(w.analyzed.filter((a) => a.fileId === id)).toEqual([])
    await waitFor(async () => (await rowsFor(id)).length === 0, { description: 'no row for a missing file' })
  })
})

describe('a newer classifier table (audio, 1.1.1)', () => {
  it('reclassifies an unchanged .flac stored as "other" on the next reconcile, with no change event, and the audio analyzer reads it', async () => {
    const w = await mkWorld({ 'sfx/hit.flac': flacFile({ comments: ['LOOPSTART=0', 'LOOPEND=4800'] }) })
    const id = await w.fileId('sfx/hit.flac')
    // As an index from before 1.1.1 stored it: flac was not in the table.
    await payload.update({ collection: 'files', id, data: { class: 'asset', assetType: 'other' }, overrideAccess: true })
    const events = async () => (await L.find({ collection: 'file-events', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs.length
    const before = await events()

    const result = await w.indexer.reconcile()
    const changed = Array.isArray(result.changed) ? result.changed.length : result.changed
    expect(changed).toBe(0)
    const row = (await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1 })).docs[0] as Doc & { class: string; assetType: string }
    expect(row).toMatchObject({ class: 'asset', assetType: 'audio' })
    expect(await events()).toBe(before)

    const report = await runAnalysis(w.deps(), id)
    expect(report.ran).toContain('audio')
    const audio = (await rowsFor(id)).find((r) => r.analyzer === 'audio')
    expect(audio?.error ?? null).toBeNull()
    expect(audio?.data).toMatchObject({ container: 'flac', loop: { startSample: 0, endSample: 4800 } })
  })
})
