/**
 * Step-6 gate, end to end (docs/contracts/step-6-engine.md §5): synthetic Godot, GameMaker and
 * Unreal fixtures are written to a temp root, a folder-sources doc is created, the step-3 indexer
 * runs, `analyzePending` runs, and the assertions read `file-metadata` rows and `effectiveTags`.
 * Needs the three engine analyzers registered in `defaultAnalyzers`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import type { Analyzer } from '@/analysis'
import { createIndexer } from '@/indexer'
import { effectiveTags, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { allFiles, buildEngineFixtures, MARKERS, type EngineFixture } from '../helpers/fixturesEngine'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}
interface MetaRow extends Doc {
  fileRecordId: string
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let cacheDir: string
let fixtures: Record<string, EngineFixture>
let sourceId: string
const reads: (string | number)[] = []
const analyzed: { analyzer: string; fileId: string | number }[] = []
const stops: (() => unknown)[] = []

const fileId = async (rel: string) => {
  const r = (await L.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })).docs[0]
  if (!r) throw new Error(`no files record for ${rel}`)
  return r.id
}
const relOf = async (id: string | number) =>
  (await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0, limit: 1 })).docs[0]?.relPath as string | undefined

async function rowsFor(id: string | number): Promise<MetaRow[]> {
  return (
    await L.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
  ).docs as MetaRow[]
}
const tagsOf = async (id: string | number) => (await effectiveTags(payload, { relationTo: 'files', value: id })).map((t) => t.name)
const analyzerFor = (key: string) => (key.startsWith('godot') ? 'godot' : key.startsWith('gm') ? 'gamemaker' : 'unreal')

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close

  fixtures = await buildEngineFixtures()
  env = makeEnv('engine')
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-engine-cache-'))
  for (const [rel, content] of Object.entries(allFiles(fixtures))) {
    const abs = path.join(env.root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }

  const doc = await L.create({
    collection: 'folder-sources',
    data: { name: 'engine-fixtures', mappings: { [process.platform]: env.root }, caseSensitive: 'auto' },
  })
  sourceId = String(doc.id)
  await createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' }).reconcile()

  const access = createFileAccess({ payload, adapter: localAdapter })
  stops.push(() => access.close())
  const spied = new Proxy(access, {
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
  const analyzers: Analyzer[] = defaultAnalyzers.map((a) => ({
    ...a,
    analyze: async (ctx) => {
      analyzed.push({ analyzer: a.id, fileId: ctx.file.id })
      return a.analyze(ctx)
    },
  }))
  await analyzePending({ payload, access: spied, cache: createCacheStore({ dir: cacheDir }), analyzers }, { sourceId })
})

afterAll(async () => {
  for (const s of stops) await s()
  await closePayload?.()
  env?.cleanup()
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('registration', () => {
  it('the three engine analyzers are registered', () => {
    const ids = defaultAnalyzers.map((a) => a.id)
    expect(ids).toEqual(expect.arrayContaining(['godot', 'gamemaker', 'unreal']))
  })
})

describe.each([
  'godotMesh', 'godotSprite', 'godotFrames', 'godotMaterial', 'godotScript', 'godotEscape',
  'gmSpriteNew', 'gmSpriteOld', 'gmRoom', 'gmObject', 'gmProject',
  'ueStaticMesh', 'ueTexture', 'ueMaterial', 'ueBlueprint', 'ueUnknownVersion',
  'ueExportWins', 'ueEditorSaved', 'ueBlueprintTwoExports', 'ueFuture',
  'godotTyped', 'godotHugePath', 'gmBigName',
])('fixture %s', (key) => {
  it('has the expected tags and metadata', async () => {
    const fx = fixtures[key]!
    const id = await fileId(fx.main)
    const row = (await rowsFor(id)).find((r) => r.analyzer === analyzerFor(key))
    expect(row, `${analyzerFor(key)} row`).toBeTruthy()
    expect(row!.error ?? null).toBeNull()
    expect(row!.data).toMatchObject(fx.expected.metadata)
    expect(await tagsOf(id)).toEqual([...fx.expected.tags].sort())
  })
})

describe('malformed engine files fail safely', () => {
  it.each(['godotBroken', 'gmBroken', 'ueTruncated'])('%s records an error and no tags', async (key) => {
    const id = await fileId(fixtures[key]!.main)
    const row = (await rowsFor(id)).find((r) => r.analyzer === analyzerFor(key))
    expect(row, 'an error row').toBeTruthy()
    expect(row!.error).toBeTruthy()
    expect(await tagsOf(id)).toEqual([])
  })
})

describe('embedded and referenced code', () => {
  it('the embedded GDScript is skipped: its marker is in no stored row', async () => {
    const id = await fileId(fixtures.godotScript!.main)
    const row = (await rowsFor(id)).find((r) => r.analyzer === 'godot')!
    expect(row.data).toMatchObject({ embeddedCodeSkipped: 1 })
    const all = (await L.find({ collection: 'file-metadata', depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs
    const blob = JSON.stringify(all)
    expect(blob).not.toContain(MARKERS.gdEmbedded)
    expect(blob).not.toContain('extends Node')
    expect(blob).not.toContain('_ready')
    expect(blob).not.toContain(MARKERS.gml)
    expect(blob).not.toContain(MARKERS.gdFile)
    expect(blob).not.toContain(MARKERS.shader)
    const tags = (await L.find({ collection: 'tags', depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs
    expect(JSON.stringify(tags)).not.toContain('GG_')
  })

  it('.gd, .gml and shader files are never read, analyzed or given a row', async () => {
    const codeIds = [
      await fileId('godot/scripts/player.gd'),
      await fileId('godot/shaders/water.gdshader'),
      await fileId('gm/objects/obj_player/Create_0.gml'),
    ]
    for (const id of codeIds) {
      expect((await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0 })).docs[0]).toMatchObject({ class: 'code' })
      expect(await rowsFor(id)).toEqual([])
    }
    expect(reads.filter((r) => codeIds.includes(r))).toEqual([])
    expect(analyzed.filter((a) => codeIds.includes(a.fileId))).toEqual([])
  })
})

describe('references resolve only inside their boundary', () => {
  const ext = async (key: string) => {
    const id = await fileId(fixtures[key]!.main)
    const row = (await rowsFor(id)).find((r) => r.analyzer === 'godot')!
    return (row.data as { extResources: { type: string; path: string; fileRecordId: string | number | null }[] }).extResources
  }

  it('res:// refs resolve to the indexed file record', async () => {
    const [crate] = await ext('godotMesh')
    expect(crate!.path).toBe('res://models/crate.glb')
    expect(String(crate!.fileRecordId)).toBe(String(await fileId('godot/models/crate.glb')))
    const [hero] = await ext('godotSprite')
    expect(String(hero!.fileRecordId)).toBe(String(await fileId('godot/art/hero.png')))
  })

  it('a res:// path with .. does not resolve, even when the target exists in the source root', async () => {
    const refs = await ext('godotEscape')
    const byPath = Object.fromEntries(refs.map((r) => [r.path, r.fileRecordId ?? null]))
    expect(String(byPath['res://models/crate.glb'])).toBe(String(await fileId('godot/models/crate.glb')))
    expect(byPath['res://../escape/secret.png']).toBeNull()
    expect(byPath['res://../../outside.png']).toBeNull()
    // and the scene itself analyzed without an error: unresolved is not a failure
    const row = (await rowsFor(await fileId(fixtures.godotEscape!.main))).find((r) => r.analyzer === 'godot')!
    expect(row.error ?? null).toBeNull()
  })

  it.each(['gmSpriteNew', 'gmSpriteOld'])('%s: three frames resolve to PNG records next to the .yy', async (key) => {
    const row = (await rowsFor(await fileId(fixtures[key]!.main))).find((r) => r.analyzer === 'gamemaker')!
    const frames = (row.data as { frameFiles: { ref: string; fileRecordId: string | number | null }[] }).frameFiles
    expect(frames).toHaveLength(3)
    const dir = path.posix.dirname(fixtures[key]!.main)
    for (const f of frames) {
      expect(f.fileRecordId, f.ref).not.toBeNull()
      const rel = await relOf(f.fileRecordId!)
      expect(rel!.startsWith(`${dir}/`) && rel!.endsWith('.png')).toBe(true)
    }
  })
})

describe('.umap', () => {
  it('has no analyzer, so no file-metadata row, and no tags', async () => {
    const id = await fileId(fixtures.ueMap!.main)
    expect(await rowsFor(id)).toEqual([])
    expect(await tagsOf(id)).toEqual([])
    expect(analyzed.filter((a) => a.fileId === id)).toEqual([])
    // it is still tracked as a file record, by metadata only
    expect((await L.find({ collection: 'files', where: { id: { equals: id } }, depth: 0 })).docs[0]).toMatchObject({ class: 'engine-binary', status: 'present' })
  })
})

describe('review cases: Unreal class detection', () => {
  const dataOf = async (key: string) =>
    (await rowsFor(await fileId(fixtures[key]!.main))).find((r) => r.analyzer === 'unreal')!.data as Record<string, unknown>

  it('the export class wins over a more common import class (two Material imports, one StaticMesh export)', async () => {
    expect(await dataOf('ueExportWins')).toMatchObject({ assetClass: 'StaticMesh' })
    expect(await tagsOf(await fileId(fixtures.ueExportWins!.main))).toEqual(['ue-static-mesh', 'unreal'])
  })

  it('an editor-saved file (FilterEditorOnly cleared) still finds its class', async () => {
    expect(await dataOf('ueEditorSaved')).toMatchObject({ assetClass: 'Texture2D', supported: true })
  })

  it('with two exports, the one flagged bIsAsset wins', async () => {
    expect(await dataOf('ueBlueprintTwoExports')).toMatchObject({ assetClass: 'Blueprint' })
  })

  it('FileVersionUE5 1013 is reported as unsupported, not guessed', async () => {
    expect(await dataOf('ueFuture')).toMatchObject({ supported: false })
    expect(await tagsOf(await fileId(fixtures.ueFuture!.main))).toEqual(['unreal', 'unreal-unsupported-version'])
  })
})

describe('review cases: Godot', () => {
  it('typed arrays parse, and a node type named "constructor" is counted as its own key', async () => {
    const row = (await rowsFor(await fileId(fixtures.godotTyped!.main))).find((r) => r.analyzer === 'godot')!
    expect(row.error ?? null).toBeNull()
    const nodeTypes = (row.data as { nodeTypes: Record<string, number> }).nodeTypes
    expect(Object.prototype.hasOwnProperty.call(nodeTypes, 'constructor')).toBe(true)
    expect(nodeTypes['constructor']).toBe(1)
    expect(nodeTypes['Node']).toBe(1)
  })

  it('a 900k-character ext_resource path does not bloat the stored row', async () => {
    const row = (await rowsFor(await fileId(fixtures.godotHugePath!.main))).find((r) => r.analyzer === 'godot')!
    expect(row.error ?? null).toBeNull()
    expect(JSON.stringify(row).length).toBeLessThan(64 * 1024)
  })

  it('a parse error never echoes file content into the stored error', async () => {
    const id = await fileId(fixtures.godotSecretError!.main)
    const row = (await rowsFor(id)).find((r) => r.analyzer === 'godot')!
    expect(row.error, 'an error row').toBeTruthy()
    expect(String(row.error)).not.toContain('SECRET_MARKER')
    expect(JSON.stringify(row)).not.toContain('SECRET_MARKER')
    expect(await tagsOf(id)).toEqual([])
  })
})

describe('review cases: GameMaker', () => {
  it('a sprite with a 5 MB name and one bad frame still analyzes; the bad frame is skipped and the row stays small', async () => {
    const row = (await rowsFor(await fileId(fixtures.gmBigName!.main))).find((r) => r.analyzer === 'gamemaker')!
    expect(row.error ?? null).toBeNull()
    const frames = (row.data as { frameFiles: { fileRecordId: string | number | null }[] }).frameFiles
    expect(frames).toHaveLength(2)
    for (const f of frames) expect(f.fileRecordId).not.toBeNull()
    expect(JSON.stringify(row).length).toBeLessThan(64 * 1024)
  })

  it('a .yy that is a Bison grammar is never parsed as JSON: no GameMaker tags, no data', async () => {
    const id = await fileId(fixtures.gmBison!.main)
    const rows = (await rowsFor(id)).filter((r) => r.analyzer === 'gamemaker')
    for (const r of rows) {
      // Either an error row or an empty result is fine; what matters is that no JSON-derived data exists.
      // The analyzer may note that it skipped the file, but must store nothing derived from content.
      expect(Object.keys(r.data ?? {}).filter((k) => k !== 'skipped')).toEqual([])
    }
    expect(await tagsOf(id)).toEqual([])
  })
})
