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

import { analyzePending, defaultAnalyzers, runAnalysis } from '@/analysis'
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
  const timings = new Map<string | number, { ms: number; rssPeak: number }>()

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
    const deps = { payload, access, cache, analyzers: defaultAnalyzers }
    try {
      for (const f of files.filter((x) => x.ext.toLowerCase() === 'glb')) {
        let rssPeak = 0
        const sampler = setInterval(() => (rssPeak = Math.max(rssPeak, process.memoryUsage().rss)), 20)
        const s = Date.now()
        try {
          await runAnalysis(deps, f.id)
        } finally {
          clearInterval(sampler)
        }
        timings.set(f.id, { ms: Date.now() - s, rssPeak })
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
        `[samples] ${f.relPath} (${mb(f.size)})\n  analysis: ${t?.ms} ms, peak rss ${t ? mb(t.rssPeak) : '?'}\n  analyzers with rows: ${rows.map((r) => r.analyzer).join(', ') || 'none'}\n  error: ${row?.error ?? 'none'}\n  tags: ${(await tagsOf(f.id)).join(', ')}\n  metadata: ${JSON.stringify(row?.data)}\n  preview: ${preview.kind}`,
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

  it('FBX files: indexed as assets, no analyzer row, no preview', async () => {
    const fbx = files.filter((f) => f.ext.toLowerCase() === 'fbx')
    expect(fbx.length).toBeGreaterThan(0)
    for (const f of fbx) {
      const rows = await metaOf(f.id)
      const preview = await getPreviewSource(payload, f.id)
      console.log(`[samples] ${f.relPath} (${mb(f.size)}): class=${f.class} type=${f.assetType} rows=${rows.length} tags=[${(await tagsOf(f.id)).join(', ')}] preview=${JSON.stringify(preview)}`)
      expect(f.class).toBe('asset')
      expect(rows).toHaveLength(0)
      expect(preview.kind).toBe('none')
    }
  })
})
