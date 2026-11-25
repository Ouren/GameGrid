/**
 * Real-model check. Skipped unless GG_SAMPLES_DIR points at a folder of models (the owner's
 * `samples/Meshes`), so no assets live in the repo or in CI. It runs the real pipeline: a folder
 * source, the step-3 indexer, the default analyzers (per file with `runAnalysis` for timing, then
 * `analyzePending` for the rest), and `getPreviewSource`, on a temp DB and temp cache.
 *
 * The samples folder is only ever read: the indexer runs with watching off, nothing is copied,
 * uploaded or written there. The glTF numbers are cross-checked against an independent pass that
 * scans the raw vertex data with glTF-Transform, not the analyzer's own JSON-based counts.
 */
import { Document, WebIO, type Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BufferGeometry, Object3D } from 'three'

import { analyzePending, defaultAnalyzers, runAnalysis } from '@/analysis'
import { fbxAnalyzer } from '@/analysis/fbx'
import { scanObj } from '@/engine/mesh'
import { createIndexer } from '@/indexer'
import { effectiveTags, toStorageSource } from '@/model'
import { getPreviewSource } from '@/preview'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { bootPayload } from '../helpers/indexMatchesDisk'

const SAMPLES = process.env.GG_SAMPLES_DIR
const d = SAMPLES ? describe : describe.skip

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface FileRow extends Doc {
  relPath: string
  ext: string
  class: string
  assetType: string
  status: string
  size: number
}
interface MetaRow extends Doc {
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MiB`

/** Independent triangle / vertex / bounds count from the actual vertex data. */
async function reference(abs: string) {
  const bytes = new Uint8Array(fs.readFileSync(abs))
  const io = new WebIO().registerExtensions(ALL_EXTENSIONS)
  let doc: Document
  try {
    doc = await io.readBinary(bytes)
  } catch (e) {
    return { unverified: `glTF-Transform could not read it (${(e as Error).message})` }
  }
  let triangles = 0
  let vertices = 0
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  const tris = (p: Primitive, n: number) => {
    const mode = p.getMode()
    return mode === 4 ? Math.floor(n / 3) : mode === 5 || mode === 6 ? Math.max(n - 2, 0) : 0
  }
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION')
      if (!pos) continue
      vertices += pos.getCount()
      const idx = prim.getIndices()
      triangles += tris(prim, idx ? idx.getCount() : pos.getCount())
      const v = [0, 0, 0]
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, v)
        for (let c = 0; c < 3; c++) {
          if (!Number.isFinite(v[c])) continue
          if (v[c] < lo[c]) lo[c] = v[c]
          if (v[c] > hi[c]) hi[c] = v[c]
        }
      }
    }
  }
  const root = doc.getRoot()
  return {
    triangles,
    vertices,
    bounds: { min: lo, max: hi },
    animations: root.listAnimations().length,
    skins: root.listSkins().length,
    materials: root.listMaterials().length,
    textures: root.listTextures().length,
    meshes: root.listMeshes().length,
  }
}

d('real samples (GG_SAMPLES_DIR)', () => {
  let payload: Payload
  let L: Loose
  let closePayload: () => Promise<void>
  let cacheDir: string
  let sourceId: string
  let files: FileRow[] = []
  let indexMs = 0
  const timings = new Map<string | number, { ms: number; maxRssKb: number }>()

  beforeAll(async () => {
    const booted = await bootPayload()
    payload = booted.payload
    closePayload = booted.close
    L = payload as unknown as Loose
    cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-samples-cache-'))

    const doc = await L.create({
      collection: 'folder-sources',
      data: { name: 'samples', mappings: { [process.platform]: SAMPLES }, caseSensitive: 'auto' },
    })
    sourceId = String(doc.id)
    const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
    const t0 = Date.now()
    await indexer.reconcile()
    indexMs = Date.now() - t0

    files = (
      await L.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
    ).docs as FileRow[]

    const access = createFileAccess({ payload, adapter: localAdapter })
    const cache = createCacheStore({ dir: cacheDir })
    const analyzers = defaultAnalyzers.some((x) => x.id === 'fbx') ? defaultAnalyzers : [...defaultAnalyzers, fbxAnalyzer]
    const deps = { payload, access, cache, analyzers }
    try {
      // smallest first, so the process-wide peak RSS read after each file belongs to that file
      for (const f of files.filter((x) => /^(glb|fbx)$/i.test(x.ext)).sort((x, y) => x.size - y.size)) {
        const s0 = Date.now()
        await runAnalysis(deps, f.id)
        timings.set(f.id, { ms: Date.now() - s0, maxRssKb: process.resourceUsage().maxRSS })
      }
      await analyzePending(deps, { sourceId, concurrency: 1 }) // everything else; GLBs are cache hits
    } finally {
      await access.close()
    }
  }, 600_000)

  afterAll(async () => {
    await closePayload?.()
    if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const metaOf = async (id: string | number) =>
    (await L.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true }))
      .docs as MetaRow[]
  const tagsOf = async (id: string | number) => (await effectiveTags(payload, { relationTo: 'files', value: id })).map((t) => t.name)

  it('indexes every model as a present asset', () => {
    const lines = files.map((f) => `${f.relPath}  class=${f.class} type=${f.assetType} status=${f.status} size=${mb(f.size)}`)
    console.log(`[samples] indexed ${files.length} files in ${indexMs} ms\n  ${lines.join('\n  ')}`)
    for (const f of files.filter((x) => /^(glb|fbx)$/i.test(x.ext))) {
      expect(f.class).toBe('asset')
      expect(f.status).toBe('present')
    }
  })

  it('analyzes each GLB: tags, metadata, timing, preview, and an independent cross-check', async () => {
    const glbs = files.filter((f) => f.ext.toLowerCase() === 'glb')
    expect(glbs.length).toBeGreaterThan(0)
    for (const f of glbs) {
      const rows = await metaOf(f.id)
      const row = rows.find((r) => r.analyzer === 'gltf')
      const preview = await getPreviewSource(payload, f.id)
      const t = timings.get(f.id)
      console.log(
        `[samples] ${f.relPath} (${mb(f.size)})\n  analysis: ${t?.ms} ms, process peak rss so far ${t ? mb(t.maxRssKb * 1024) : '?'}\n  analyzers with rows: ${rows.map((r) => r.analyzer).join(', ') || 'none'}\n  error: ${row?.error ?? 'none'}\n  tags: ${(await tagsOf(f.id)).join(', ')}\n  metadata: ${JSON.stringify(row?.data)}\n  preview: ${preview.kind}`,
      )
      expect(row, `${f.relPath} has a gltf row`).toBeDefined()
      expect(row!.error ?? null).toBeNull()
      expect(preview.kind).toBe('mesh')

      const ref = await reference(path.join(SAMPLES!, ...f.relPath.split('/')))
      if ('unverified' in ref) {
        console.log(`[samples]   cross-check UNVERIFIED: ${ref.unverified}`)
        continue
      }
      console.log(`[samples]   independent: ${JSON.stringify(ref)}`)
      const data = row!.data as Record<string, unknown>
      expect(data.triangles).toBe(ref.triangles)
      expect(data.vertices).toBe(ref.vertices)
      // Both count only stacks that reach animation curves with keys.
      expect(data.animations).toBe(ref.animations)
      expect(data.skins).toBe(ref.skins)
      expect(data.materials).toBe(ref.materials)
      expect(data.textures).toBe(ref.textures)
      expect(data.meshes).toBe(ref.meshes)
      const b = data.bounds as { min: number[]; max: number[] } | null
      expect(b).not.toBeNull()
      for (let i = 0; i < 3; i++) {
        expect(b!.min[i]).toBeCloseTo(ref.bounds.min[i], 4)
        expect(b!.max[i]).toBeCloseTo(ref.bounds.max[i], 4)
      }
    }
  })

  it('analyzes each FBX: tags, metadata, timing, and a cross-check against FBXLoader', async () => {
    const fbx = files.filter((f) => f.ext.toLowerCase() === 'fbx').sort((x, y) => x.size - y.size)
    expect(fbx.length).toBeGreaterThan(0)
    for (const f of fbx) {
      const row = (await metaOf(f.id)).find((r) => r.analyzer === 'fbx')
      const preview = await getPreviewSource(payload, f.id)
      const t = timings.get(f.id)
      console.log(
        `[samples] ${f.relPath} (${mb(f.size)}): class=${f.class}
  analysis: ${t?.ms} ms, process peak rss so far ${t ? mb(t.maxRssKb * 1024) : '?'}
  error: ${row?.error ?? 'none'}
  tags: ${(await tagsOf(f.id)).join(', ')}
  metadata: ${JSON.stringify(row?.data)}
  preview: ${JSON.stringify(preview)}`,
      )
      expect(f.class).toBe('asset')
      expect(row, `${f.relPath} has an fbx row`).toBeDefined()
      expect(row!.error ?? null).toBeNull()
      expect(t!.ms).toBeLessThan(60_000)
      expect(await tagsOf(f.id)).toContain('fbx')

      // Independent route: Three's FBXLoader, run in the test (small files only; it needs GBs for the big one).
      if (f.size > 64 * 1024 * 1024) {
        console.log('[samples]   FBXLoader cross-check skipped (file over 64 MiB)')
        continue
      }
      const ref = await fbxLoaderReference(path.join(SAMPLES!, ...f.relPath.split('/')))
      console.log(`[samples]   FBXLoader: ${JSON.stringify(ref)}`)
      const data = row!.data as Record<string, unknown>
      // Our count is topological (a polygon of k vertices gives k-2). FBXLoader triangulates n-gons with
      // earcut, which drops triangles from twisted (self-intersecting) quads and some 5-gons. The
      // loader's own drops are measured, so the comparison stays exact: scan = loader + drops.
      expect(data.triangles).toBe(ref.triangles + ref.earcutDroppedTriangles)
      if (ref.earcutDroppedTriangles) console.log(`[samples]   FBXLoader earcut dropped ${ref.earcutDroppedTriangles} triangle(s) from twisted polygons`)
      // Both count only stacks that reach animation curves with keys.
      expect(data.animations).toBe(ref.animations)
      expect(data.meshes).toBe(ref.geometries)
      const b = data.bounds as { min: number[]; max: number[] } | null
      expect(b).not.toBeNull()
      // FBXLoader bakes model transforms into geometry; report any difference rather than failing on it.
      const same = b!.min.every((v, i) => Math.abs(v - ref.bounds.min[i]) < 1e-3 * Math.max(1, Math.abs(v))) && b!.max.every((v, i) => Math.abs(v - ref.bounds.max[i]) < 1e-3 * Math.max(1, Math.abs(v)))
      console.log(`[samples]   bounds match FBXLoader geometry bounds: ${same}`)
    }
  })

  it('analyzes each OBJ and cross-checks the triangle count against three OBJLoader', async () => {
    const objs = files.filter((f) => f.ext.toLowerCase() === 'obj')
    if (!objs.length) return
    let equal = 0
    const mismatches: string[] = []
    let withTextures = 0
    let missingTextures = 0
    for (const f of objs) {
      const row = (await metaOf(f.id)).find((r) => r.analyzer === 'obj')
      expect(row, `${f.relPath} has an obj row`).toBeDefined()
      expect(row!.error ?? null, f.relPath).toBeNull()
      const data = row!.data as Record<string, unknown>
      const tags = await tagsOf(f.id)
      expect(tags).toContain('obj')
      if (tags.includes('textured')) withTextures++
      if (tags.includes('missing-textures')) missingTextures++
      if (f.size > 64 * 1024 * 1024) {
        console.log(`[samples] ${f.relPath} (${mb(f.size)}): cross-check skipped (over 64 MiB)`)
        continue
      }
      const ref = await objLoaderReference(path.join(SAMPLES!, ...f.relPath.split('/')))
      if (ref.triangles === data.triangles) equal++
      else mismatches.push(`${f.relPath}: scan=${String(data.triangles)} OBJLoader=${ref.triangles} (v=${String(data.vertices)} f=${String(data.faces)})`)
      // OBJLoader only keeps vertices that faces reference; report, never fail, on bounds and materials.
      const b = data.bounds as { min: number[]; max: number[] } | null
      const sameBounds = !!b && b.min.every((v, i) => Math.abs(v - ref.bounds.min[i]) <= 1e-4 * Math.max(1, Math.abs(v))) && b.max.every((v, i) => Math.abs(v - ref.bounds.max[i]) <= 1e-4 * Math.max(1, Math.abs(v)))
      if (!sameBounds) console.log(`[samples]   ${f.relPath}: bounds differ from OBJLoader (referenced-vertices-only): scan=${JSON.stringify(b)} loader=${JSON.stringify(ref.bounds)}`)
    }
    console.log(`[samples] OBJ files=${objs.length} triangle counts equal=${equal} mismatched=${mismatches.length} textured=${withTextures} missing-textures=${missingTextures}`)
    if (mismatches.length) console.log(['[samples] OBJ mismatches:', ...mismatches].join('\n  '))
    expect(mismatches).toEqual([])
  }, 600_000)

  it('every OBJ on disk (also those the indexer skips) matches OBJLoader triangle counts', async () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name)
        if (e.isDirectory()) walk(abs)
        else if (/\.obj$/i.test(e.name)) found.push(abs)
      }
    }
    walk(SAMPLES!)
    const indexed = new Set(files.filter((f) => f.ext.toLowerCase() === 'obj').map((f) => path.join(SAMPLES!, ...f.relPath.split('/'))))
    const notIndexed = found.filter((f) => !indexed.has(f))
    const mismatches: string[] = []
    for (const abs of found) {
      if (fs.statSync(abs).size > 64 * 1024 * 1024) continue
      const scan = scanObj(new Uint8Array(fs.readFileSync(abs)))
      const ref = await objLoaderReference(abs)
      if (scan.triangles !== ref.triangles) mismatches.push(`${path.relative(SAMPLES!, abs)}: scan=${scan.triangles} OBJLoader=${ref.triangles}`)
    }
    console.log(`[samples] OBJ on disk=${found.length} indexed=${indexed.size} not indexed=${notIndexed.length} mismatched=${mismatches.length}`)
    if (notIndexed.length) console.log(`[samples] not indexed (first 3): ${notIndexed.slice(0, 3).map((f) => path.relative(SAMPLES!, f)).join(' | ')}`)
    if (mismatches.length) console.log(['[samples] OBJ disk mismatches:', ...mismatches].join('\n  '))
    expect(mismatches).toEqual([])
  }, 600_000)

  it('alien_HP.fbx is too big to preview but analyses', async () => {
    const hp = files.find((f) => f.relPath.endsWith('alien_HP.fbx'))
    if (!hp) return
    const preview = await getPreviewSource(payload, hp.id)
    console.log(`[samples] alien_HP preview: ${JSON.stringify(preview)}`)
    expect(preview.kind).toBe('none')
  })
})

/** Counts from Three's FBXLoader. Node has no DOM, so image loading is stubbed out. */
async function fbxLoaderReference(abs: string) {
  const g = globalThis as Record<string, unknown>
  const hadDocument = 'document' in g
  if (!hadDocument) {
    g.document = {
      createElementNS: () => ({ addEventListener() {}, removeEventListener() {}, set src(_v: string) {} }),
    }
  }
  const { ShapeUtils } = await import('three')
  const triangulate = ShapeUtils.triangulateShape
  let earcutDroppedTriangles = 0
  ;(ShapeUtils as unknown as { triangulateShape: unknown }).triangulateShape = (contour: unknown[], holes: unknown[]) => {
    const r = triangulate.call(ShapeUtils, contour as never, holes as never)
    if (contour.length > 3) earcutDroppedTriangles += Math.max(contour.length - 2 - r.length, 0)
    return r
  }
  try {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    const buf = fs.readFileSync(abs)
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
    const group = new FBXLoader().parse(ab, '') as Object3D & { animations: unknown[] }
    const geos = new Set<BufferGeometry>()
    group.traverse((o) => {
      const geo = (o as unknown as { geometry?: BufferGeometry; isMesh?: boolean }).geometry
      if (geo && (o as unknown as { isMesh?: boolean }).isMesh) geos.add(geo)
    })
    let triangles = 0
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const geo of geos) {
      triangles += (geo.index ? geo.index.count : geo.getAttribute('position').count) / 3
      geo.computeBoundingBox()
      const bb = geo.boundingBox!
      for (const [i, k] of (['x', 'y', 'z'] as const).entries()) {
        lo[i] = Math.min(lo[i], bb.min[k])
        hi[i] = Math.max(hi[i], bb.max[k])
      }
    }
    return { triangles, earcutDroppedTriangles, geometries: geos.size, animations: group.animations.length, bounds: { min: lo, max: hi } }
  } finally {
    ;(ShapeUtils as unknown as { triangulateShape: unknown }).triangulateShape = triangulate
    if (!hadDocument) delete g.document
  }
}

/** Triangle count and referenced-vertex bounds from three's OBJLoader (text only; materials are not loaded). */
async function objLoaderReference(abs: string) {
  const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js')
  const text = fs.readFileSync(abs, 'utf8')
  const group = new OBJLoader().parse(text)
  let triangles = 0
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  group.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean; geometry?: BufferGeometry }
    if (!m.isMesh || !m.geometry) return
    const pos = m.geometry.getAttribute('position')
    triangles += pos.count / 3
    for (let i = 0; i < pos.count; i++) {
      for (let c = 0; c < 3; c++) {
        const v = c === 0 ? pos.getX(i) : c === 1 ? pos.getY(i) : pos.getZ(i)
        if (v < lo[c]) lo[c] = v
        if (v > hi[c]) hi[c] = v
      }
    }
  })
  return { triangles, bounds: { min: lo, max: hi } }
}
