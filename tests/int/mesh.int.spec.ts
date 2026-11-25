/**
 * OBJ / STL / PLY gate, end to end (v1 completion wave): fixtures from tests/helpers/fixturesMesh.ts are written to a
 * temp root, a folder-sources doc is created, the indexer runs, `analyzePending` runs, and the assertions read
 * `file-metadata` rows and `effectiveTags`. Exact counts per fixture, taken from the fixtures' own facts (computed from the
 * bytes that were written, not from the analyzer). Needs obj/stl/ply analyzers registered in `defaultAnalyzers`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { createIndexer } from '@/indexer'
import { effectiveTags, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'
import { buildMeshFixtures, type MeshFixtureSet } from '../helpers/fixturesMesh'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let cacheDir: string
let sourceId: string
let set: MeshFixtureSet
let stopAccess: () => Promise<void>
const outsideFiles: string[] = []

const fileId = async (rel: string) => {
  const r = (await L.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })).docs[0]
  if (!r) throw new Error(`no files record for ${rel}`)
  return r.id
}
const rowsFor = async (id: string | number) =>
  (await L.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true }))
    .docs as MetaRow[]
const tagsOf = async (id: string | number) => (await effectiveTags(payload, { relationTo: 'files', value: id })).map((t) => t.name).sort()
const rowOf = async (key: string, analyzer: 'obj' | 'stl' | 'ply') => {
  const f = set.files[key]!
  const id = await fileId(f.file)
  return { f, id, row: (await rowsFor(id)).find((r) => r.analyzer === analyzer) }
}

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close

  set = await buildMeshFixtures()
  env = makeEnv('mesh')
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-mesh-cache-'))
  for (const f of Object.values(set.files)) {
    const abs = path.join(env.root, ...f.file.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, f.bytes)
  }
  for (const o of set.outside) {
    const abs = path.resolve(env.root, o.rel)
    fs.writeFileSync(abs, o.bytes)
    outsideFiles.push(abs)
  }
  const doc = await L.create({ collection: 'folder-sources', data: { name: 'mesh-fixtures', mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })
  sourceId = String(doc.id)
  await createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' }).reconcile()
  const access = createFileAccess({ payload, adapter: localAdapter })
  stopAccess = () => access.close()
  await analyzePending({ payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers: defaultAnalyzers }, { sourceId })
})

afterAll(async () => {
  await stopAccess?.()
  await closePayload?.()
  env?.cleanup()
  for (const f of outsideFiles) fs.rmSync(f, { force: true })
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('registration', () => {
  it('the obj, stl and ply analyzers are registered', () => {
    expect(defaultAnalyzers.map((a) => a.id)).toEqual(expect.arrayContaining(['obj', 'stl', 'ply']))
  })
})

describe('OBJ', () => {
  it('cube: 6 quads are 12 triangles; 2 materials; the MTL texture that exists resolves, the missing one is reported', async () => {
    const { f, id, row } = await rowOf('objCube', 'obj')
    expect(row, 'an obj row').toBeTruthy()
    expect(row!.error ?? null).toBeNull()
    const d = row!.data!
    expect(d.triangles).toBe(f.facts.triangles)
    expect(d.faces).toBe(6)
    expect(d.vertices).toBe(f.facts.vertices)
    expect(d.materials).toBe(f.facts.materials)
    expect(d.mtlMaterials).toBe(f.facts.materials)
    expect(d.bounds).toEqual(f.facts.bounds)
    const textures = d.textures as { ref: string; fileRecordId: unknown }[]
    expect(textures).toHaveLength(f.facts.textureRefs!)
    expect(textures.find((t) => t.ref === 'tex.png')?.fileRecordId, 'tex.png resolves to its file record').not.toBeNull()
    expect(textures.find((t) => t.ref === 'missing_bump.png')?.fileRecordId ?? null, 'the missing map does not resolve').toBeNull()
    expect(await tagsOf(id)).toEqual(['missing-textures', 'obj', 'textured'])
  })

  it('quads, pentagons, hexagons and a negative-index face: k - 2 triangles each, points and lines ignored', async () => {
    const { f, id, row } = await rowOf('objPolygons', 'obj')
    expect(row!.error ?? null).toBeNull()
    expect(row!.data!.triangles).toBe(f.facts.triangles)
    expect(row!.data!.faces).toBe(5)
    expect(row!.data!.vertices).toBe(f.facts.vertices)
    expect(row!.data!.bounds).toEqual(f.facts.bounds)
    expect(await tagsOf(id)).toEqual(['obj'])
  })

  it('mtllib ../escape.mtl is recorded as unresolved and the file outside the folder is never read', async () => {
    const { f, id, row } = await rowOf('objEscape', 'obj')
    expect(row!.error ?? null).toBeNull()
    const d = row!.data!
    expect(d.triangles).toBe(f.facts.triangles)
    expect(d.mtlLibs).toEqual([{ ref: '../escape.mtl', fileRecordId: null }])
    expect(d.mtlMaterials, 'nothing from the outside MTL').toBe(0)
    const dump = JSON.stringify(d)
    expect(dump).not.toContain('SECRET_2')
    expect(dump).not.toContain('SECRET_3')
    expect(dump).not.toContain('secret.png')
    expect(await tagsOf(id)).toEqual(['obj'])
  })
})

describe('STL', () => {
  it.each([
    ['stlBinary', 'binary'],
    ['stlBinarySolid', 'binary'],
    ['stlAscii', 'ascii'],
  ])('%s is read as %s with exact counts and bounds', async (key, format) => {
    const { f, id, row } = await rowOf(key, 'stl')
    expect(row, 'an stl row').toBeTruthy()
    expect(row!.error ?? null).toBeNull()
    expect(row!.data).toMatchObject({ format, triangles: f.facts.triangles, vertices: f.facts.vertices, bounds: f.facts.bounds })
    expect(await tagsOf(id)).toEqual(['stl'])
  })

  it.each(['stlLieBig', 'stlLieHuge', 'stlLieSmall'])('%s (the count lies about the file size) records an error and no tags', async (key) => {
    const { id, row } = await rowOf(key, 'stl')
    expect(row, 'an error row').toBeTruthy()
    expect(String(row!.error ?? '')).not.toBe('')
    expect(await tagsOf(id)).toEqual([])
  })
})

describe('PLY', () => {
  it.each(['plyAscii', 'plyLe', 'plyBe'])('%s: 5 vertices, a quad and a triangle = 3 triangles, colours, bounds', async (key) => {
    const { f, id, row } = await rowOf(key, 'ply')
    expect(row, 'a ply row').toBeTruthy()
    expect(row!.error ?? null).toBeNull()
    expect(row!.data).toMatchObject({ vertices: f.facts.vertices, faces: 2, triangles: f.facts.triangles, hasColors: true, bounds: f.facts.bounds })
    expect(await tagsOf(id)).toEqual(['ply'])
  })

  it('a PLY without colour properties has hasColors false', async () => {
    const { row } = await rowOf('plyAsciiPlain', 'ply')
    expect(row!.data).toMatchObject({ hasColors: false, triangles: 3 })
  })

  it('the three encodings agree with each other, number for number', async () => {
    const [a, b, c] = await Promise.all(['plyAscii', 'plyLe', 'plyBe'].map(async (k) => (await rowOf(k, 'ply')).row!.data!))
    for (const key of ['vertices', 'faces', 'triangles', 'bounds', 'hasColors']) {
      expect(b![key], key).toEqual(a![key])
      expect(c![key], key).toEqual(a![key])
    }
  })

  it.each(['plyLieVertices', 'plyLieHuge', 'plyLieFaces'])('%s (a count larger than the file can hold) records an error and no tags', async (key) => {
    const { id, row } = await rowOf(key, 'ply')
    expect(row, 'an error row').toBeTruthy()
    expect(String(row!.error ?? '')).not.toBe('')
    expect(await tagsOf(id)).toEqual([])
  })

  it('a count that is too small leaves unread data: no crash, a row exists either way', async () => {
    const { row } = await rowOf('plyLieSmall', 'ply')
    expect(row, 'a row').toBeTruthy()
  })
})
