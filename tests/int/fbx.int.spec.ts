/**
 * FBX gate, end to end (docs/contracts/fbx-support.md §4): byte-built fixtures are written to a
 * temp root, a folder-sources doc is created, the step-3 indexer runs, `analyzePending` runs, and
 * the assertions read `file-metadata` rows and `effectiveTags`. Exact tags and counts per fixture.
 * Needs `fbxAnalyzer` registered in `defaultAnalyzers`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { fbxAnalyzer } from '@/analysis/fbx'
import { createIndexer } from '@/indexer'
import { effectiveTags, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { buildFbxFixtures, type FbxFixture } from '../helpers/fixturesFbx'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
  thumbnailKey?: string | null
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let cacheDir: string
let sourceId: string
let fixtures: Record<string, FbxFixture>
let stopAccess: () => Promise<void>

const fileId = async (rel: string) => {
  const r = (await L.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })).docs[0]
  if (!r) throw new Error(`no files record for ${rel}`)
  return r.id
}
const rowsFor = async (id: string | number) =>
  (await L.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true }))
    .docs as MetaRow[]
const tagsOf = async (id: string | number) => (await effectiveTags(payload, { relationTo: 'files', value: id })).map((t) => t.name)

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close

  fixtures = buildFbxFixtures()
  env = makeEnv('fbx')
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-fbx-cache-'))
  for (const f of Object.values(fixtures)) {
    const abs = path.join(env.root, ...f.file.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, f.bytes)
  }
  const doc = await L.create({ collection: 'folder-sources', data: { name: 'fbx-fixtures', mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })
  sourceId = String(doc.id)
  await createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' }).reconcile()
  const access = createFileAccess({ payload, adapter: localAdapter })
  stopAccess = () => access.close()
  // Use the registered list; if the lead has not registered fbx yet, add it so the fixtures are still checked
  // (the 'registered' test below fails on its own until it is).
  const analyzers = defaultAnalyzers.some((x) => x.id === 'fbx') ? defaultAnalyzers : [...defaultAnalyzers, fbxAnalyzer]
  await analyzePending({ payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers }, { sourceId })
})

afterAll(async () => {
  await stopAccess?.()
  await closePayload?.()
  env?.cleanup()
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('registration', () => {
  it('the fbx analyzer is registered', () => {
    expect(defaultAnalyzers.map((a) => a.id)).toContain('fbx')
  })
})

const GOOD = ['triangle', 'quadCompressed', 'pentagon', 'twoMeshes', 'skinned', 'limbsOnly', 'blendShapes', 'animated', 'emptyTake', 'textured', 'units', 'highPoly']

describe.each(GOOD)('fixture %s', (key) => {
  it('has exactly the expected tags and counts', async () => {
    const fx = fixtures[key]!
    const id = await fileId(fx.file)
    const row = (await rowsFor(id)).find((r) => r.analyzer === 'fbx')
    expect(row, 'an fbx row').toBeTruthy()
    expect(row!.error ?? null).toBeNull()
    expect(row!.data).toMatchObject(fx.expected.metadata ?? {})
    expect(await tagsOf(id)).toEqual([...fx.expected.tags].sort())
    expect(row!.thumbnailKey ?? null).toBeNull() // no FBX thumbnail in v1
  })
})

describe('fixture details', () => {
  const data = async (key: string) => (await rowsFor(await fileId(fixtures[key]!.file))).find((r) => r.analyzer === 'fbx')!.data as Record<string, unknown>

  it('32-bit (7400) and 64-bit (7500, 7700) headers give the right counts for each polygon size', async () => {
    const a = await data('triangle') // 7400, raw
    const b = await data('quadCompressed') // 7500, zlib
    const c = await data('pentagon') // 7700, raw
    expect([a.fbxVersion, b.fbxVersion, c.fbxVersion]).toEqual([7400, 7500, 7700])
    expect([a.triangles, b.triangles, c.triangles]).toEqual([1, 2, 3]) // k - 2 per polygon
  })

  it('bones come from cluster links, and a skeleton without clusters falls back to LimbNodes', async () => {
    const skinned = await data('skinned')
    expect(skinned.bones).toBe(3)
    expect(skinned.boneMethod).toBe('skin-clusters')
    expect((await data('limbsOnly')).boneMethod).toBe('limb-nodes')
  })

  it('names are plain data, without the object-name separator', async () => {
    const names = (await data('animated')).animationNames as string[]
    expect(names).toEqual(['Take 001', 'Take 002'])
    for (const n of names) expect(n).not.toMatch(/[\u0000\u0001]/)
  })
})

describe('files the analyzer must refuse', () => {
  it.each(['ascii', 'truncated', 'notFbx'])('%s records an error and no tags', async (key) => {
    const fx = fixtures[key]!
    const id = await fileId(fx.file)
    const row = (await rowsFor(id)).find((r) => r.analyzer === 'fbx')
    expect(row, 'an error row').toBeTruthy()
    expect(String(row!.error)).toMatch(fx.expected.error!)
    expect(await tagsOf(id)).toEqual([])
  })

  it('an ASCII FBX is tracked as a file but not analysed', async () => {
    const id = await fileId(fixtures.ascii!.file)
    expect((await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0 })).docs[0]).toMatchObject({ status: 'present', ext: 'fbx' })
  })
})
