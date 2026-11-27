/**
 * getPreviewSource for a .map (docs/engines/quake.md §2.8, §2.9, §2.5): which maps get a viewer, and
 * which loose images are their textures. End to end with the real indexer, the default analyzers,
 * the database and FileAccess, on files we write. Texture names and Godot settings are untrusted.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { loadMapScene } from '@/components/preview/quake/loadMapScene'
import { createWorkerSession } from '@/components/preview/quake/quakeViewer.worker'
import type { QuakeWorkerReply, WorkerLike } from '@/components/preview/quake/runQuakeWorker'
import { isPixelImage } from '@/components/preview/quake/wadImages'
import { placeholderPalette } from '@/engine/quake/palette'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { getFilePagePreview } from '@/preview/filePage'
import { getPreviewSource } from '@/preview'
import { QUAKE_TEXTURE_LOOKUP, quakeMapSource, relativeFolderRef, textureRefName } from '@/preview/quake'
import { isPosterable } from '@/preview/poster'
import type { PreviewSource } from '@/preview/types'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

import { boxBrush, mapText, worldspawn, type Vec3 } from '../helpers/fixturesQuake'
import { madeUpPaletteLmp, textureWad } from '../helpers/fixturesWad'
import { BARE_WAD2_FILE, BARE_WAD_MAP, WAD2_FILE, WAD_FLOOR_COLOUR, WAD_FLOOR_INDEX, WAD_MAP, WAD_PILLAR_COLOUR, writeQuakeRoom } from '../helpers/fixturesQuakeRoom'
import { rawRoute } from '../helpers/rawRoute'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
}

describe('textureRefName', () => {
  it('keeps ordinary names, with folders and with characters a URL would treat specially', () => {
    for (const name of ['wall', 'tech/floor_1', '{fence', '+0button', '100%', 'what?', '#1', 'a%2e%2e', 'Ünïcode']) {
      expect(textureRefName(name), name).toBe(name)
    }
  })

  it.each(['', '__TB_empty', '__tb_empty', '__gg_overflow', '..', '../x', 'a/../../b', 'a/./b', '.', '/etc/passwd', 'a//b', 'a/', 'C:/x', 'c:x', 'a\\b', '..\\x', 'a\u0000b', 'a\nb', 'a\u0085b', 'x'.repeat(2000), 'clip', 'special/trigger', 'sky1'])(
    'refuses %j',
    (name) => {
      expect(textureRefName(name)).toBeNull()
    },
  )

  it('refuses anything that is not a string', () => {
    for (const name of [null, undefined, 5, {}, ['a']]) expect(textureRefName(name)).toBeNull()
  })
})

describe('relativeFolderRef', () => {
  it('gives a reference from the map folder that FileAccess resolves to the folder, names taken literally', () => {
    for (const [map, folder, want] of [
      ['maps/a.map', 'textures', 'textures/'],
      ['game/maps/a.map', 'game/art 100%/#1?', 'game/art 100%/#1?/'],
      ['game/maps/a.map', 'game/maps', 'game/maps/'],
      ['game/maps/sub/a.map', 'game/maps', 'game/maps/'],
      ['a.map', '', ''],
      ['game/maps/a.map', 'game', 'game/'],
      ['game/maps/a.map', '', ''],
    ] as const) {
      expect(resolveRef(map, `${relativeFolderRef(map, folder)}x%25.png`), `${map} -> ${folder}`).toBe(`${want}x%.png`)
    }
  })
})

// ------------------------------------------------------------------ end to end

const cube = (at: number, texture: string) => boxBrush({ min: [at, 0, 0] as Vec3, max: [at + 64, 64, 64] as Vec3, texture })
const mapWith = (names: string[], extra: [string, string][] = []) => mapText([worldspawn(names.map((n, i) => cube(i * 128, n)), extra)])

const importText = (uid: string) => `[remap]\n\nimporter="func_godot.map"\nuid="${uid}"\n`
const settings = (dir: string | null) =>
  `[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\n${dir === null ? '' : `base_texture_dir = "${dir}"\n`}`
const scene = (nodes: [uid: string, settingsPath: string | null][]) =>
  `[gd_scene format=3]\n` +
  nodes.map(([, s], i) => (s === null ? '' : `[ext_resource type="Resource" path="${s}" id="${i}_s"]\n`)).join('') +
  nodes.map(([uid, s], i) => `[node name="n${i}" type="Node3D"]\nlocal_map_file = "${uid}"\n${s === null ? '' : `map_settings = ExtResource("${i}_s")\n`}`).join('')

const NAMES = ['brick', 'metal', 'only_fallback', '__TB_empty', 'nowhere']
const PNG = 'not really a png: bytes are never read here'

const tinyWad = (kind: 'WAD2' | 'WAD3') => textureWad(kind, [{ name: 'floor', width: 16, height: 16, index: 1 }])

const FILES: Record<string, string | Uint8Array> = {
  // ---- a Quake folder with WADs and a palette. Nothing here may be read for a map's source.
  'q/maps/level.map': mapWith(['floor', 'loose'], [['wad', 'C:/Users/someone/dev/first.wad;../gfx/second.wad;gone.wad;thing.pk3']]),
  'q/maps/nowad.map': mapWith(['floor']),
  'q/textures/first.wad': tinyWad('WAD2'),
  'q/maps/wads/second.wad': tinyWad('WAD3'),
  'q/gfx/palette.lmp': madeUpPaletteLmp(),
  'q/maps/textures/loose.png': 'png',
  'q/other/doom.wad': 'IWAD not ours at all, only the magic',
  'q/other/broken.wad': 'WAD2 broken, and the rest of these bytes make no sense as a header',
  // ---- a plain Quake folder: loose images only.
  'plain/maps/level.map': mapWith(['brick', 'sub/tile', 'Upper', 'up2', '100%', '#1', 'a%41', 'esc', '__TB_empty', 'script', 'deep', 'toofar', 'MixedCase'], [['wad', 'C:/x/one.wad']]),
  'plain/maps/textures/brick.jpg': PNG,
  'plain/textures/brick.png': PNG,
  'plain/maps/textures/sub/tile.webp': PNG,
  'plain/textures/Upper.bmp': PNG,
  'plain/textures/100%.png': PNG,
  'plain/textures/#1.jpeg': PNG,
  'plain/textures/a%41.png': PNG,
  'plain/textures/aA.png': PNG,
  'plain/textures/up2.png': PNG,
  'plain/textures/mixedcase.png': PNG,
  'plain/textures/script.gd': 'extends Node\n',
  'textures/deep.png': PNG,
  // Five folders above its map: out of reach.
  'plain/far/a/b/c/d/e/far.map': mapWith(['toofar', 'near4']),
  'plain/far/textures/toofar.png': PNG,
  'plain/far/a/textures/near4.png': PNG,
  // ---- not Quake maps.
  'web/app.js.map': '{"version":3}',
  'web/other.map': '{"version":3}',
  'bad/broken.map': '{\n"classname" "worldspawn"\n{\n( 0 0 0 ) ( broken\n',

  // ---- FuncGodot: one settings file named by the scene.
  'one/project.godot': 'config_version=5\n',
  'one/maps/level.map': mapWith(NAMES),
  'one/maps/level.map.import': importText('uid://one'),
  'one/art/main/brick.png': PNG,
  'one/art/main/metal.png': PNG,
  'one/art/other/brick.png': PNG,
  'one/textures/brick.png': PNG,
  'one/textures/only_fallback.png': PNG,
  'one/fg/main.tres': settings('res://art/main'),
  'one/fg/other.tres': settings('res://art/other'),
  'one/addons/func_godot/default.tres': settings('res://art/other'),
  'one/level.tscn': scene([['uid://one', 'res://fg/main.tres']]),
  'one/level2.tscn': scene([['uid://one', 'res://fg/main.tres'], ['uid://one', null]]),
}

/** A project whose scenes can be changed to try each settings rule. */
function project(dir: string, scenes: Record<string, string>, extra: Record<string, string> = {}): Record<string, string> {
  return {
    [`${dir}/project.godot`]: 'config_version=5\n',
    [`${dir}/maps/level.map`]: mapWith(['brick']),
    [`${dir}/maps/level.map.import`]: importText(`uid://${dir}`),
    [`${dir}/art/main/brick.png`]: PNG,
    [`${dir}/textures/brick.png`]: PNG,
    ...Object.fromEntries(Object.entries({ ...scenes, ...extra }).map(([k, v]) => [`${dir}/${k}`, v])),
  }
}

const MAIN = settings('res://art/main')
Object.assign(
  FILES,
  project('disagree', { 'a.tscn': scene([['uid://disagree', 'res://s1.tres']]), 'b.tscn': scene([['uid://disagree', 'res://s2.tres']]) }, { 's1.tres': MAIN, 's2.tres': MAIN }),
  project('unresolved', { 'a.tscn': scene([['uid://unresolved', 'res://s1.tres']]), 'b.tscn': scene([['uid://unresolved', 'res://gone.tres']]) }, { 's1.tres': MAIN }),
  project('onlyone', { 'a.tscn': scene([['uid://onlyone', null]]) }, { 'cfg/s.tres': MAIN, 'addons/func_godot/default.tres': settings('res://textures'), 'inner/project.godot': 'config_version=5\n', 'inner/s.tres': MAIN, 'notsettings.tres': '[gd_resource type="Resource" format=3]\n[resource]\nbase_texture_dir = "res://textures"\n' }),
  project('noscene', {}, { 'cfg/s.tres': MAIN }),
  project('twosettings', {}, { 's1.tres': MAIN, 's2.tres': MAIN }),
  project('unset', { 'a.tscn': scene([['uid://unset', 'res://s.tres']]) }, { 's.tres': settings(null), 'x.tres': '[gd_resource type="Resource" format=3]\n' }),
  project('rejected', { 'a.tscn': scene([['uid://rejected', 'res://s.tres']]) }, { 's.tres': settings('C:/Users/someone/art') }),
  project('rootdir', { 'a.tscn': scene([['uid://rootdir', 'res://s.tres']]) }, { 's.tres': settings('res://'), 'brick.webp': PNG }),
  project('odd', { 'a.tscn': scene([['uid://odd', 'res://s.tres']]) }, { 's.tres': settings('res://art 50%41/#x'), 'art 50%41/#x/brick.png': PNG, 'art 50A/#x/brick.png': PNG }),
)

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let sourceId: string
let access: FileAccess
/** relPath of every file whose bytes were asked for. */
const read: string[] = []
const previousDir = process.env.GG_WORKER_DIR

function write(rel: string, text: string | Uint8Array) {
  const abs = path.join(env.root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

const record = async (relPath: string) => {
  const found = (await L.find({ collection: 'files', where: { and: [{ sourceId: { equals: sourceId } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]
  if (!found) throw new Error(`no record for ${relPath}`)
  return found
}
const relPathOf = async (url: string) => String((await L.findByID({ collection: 'files', id: Number(/^\/files\/(\d+)\/raw$/.exec(url)![1]), depth: 0 })).relPath)

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>
async function source(relPath: string, deps: Parameters<typeof getPreviewSource>[2] = { access }) {
  return getPreviewSource(payload, (await record(relPath)).id, deps)
}
async function mapSource(relPath: string): Promise<MapSource> {
  const s = await source(relPath)
  if (s.kind !== 'quake-map') throw new Error(`expected a map source for ${relPath}: ${JSON.stringify(s)}`)
  return s
}
/** Texture name to the relative path of the file chosen for it. */
async function chosen(s: MapSource): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(s.textures.map(async (t) => [t.name, await relPathOf(t.url)] as const)))
}
const brickOf = async (dir: string) => (await chosen(await mapSource(`${dir}/maps/level.map`)))['brick']!.slice(dir.length + 1)

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  env = makeEnv('quake-preview')
  for (const [rel, text] of Object.entries(FILES)) write(rel, text)
  // The packaged-app spec's own fixture, in a folder of its own.
  await writeQuakeRoom(path.join(env.root, 'packaged'))
  sourceId = String((await L.create({ collection: 'folder-sources', data: { name: env.sourceId, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })).id)
  const doc = await L.findByID({ collection: 'folder-sources', id: sourceId, depth: 0 })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  await indexer.stop()
  const real = createFileAccess({ payload, adapter: localAdapter })
  const note = async (id: string | number) => void read.push(String((await L.findByID({ collection: 'files', id, depth: 0 })).relPath))
  access = {
    ...real,
    openRead: async (id, range) => {
      await note(id)
      return real.openRead(id, range)
    },
    readBytes: async (id, max) => {
      await note(id)
      return real.readBytes(id, max)
    },
  }
  await analyzePending({ payload, access, cache: createCacheStore({ dir: path.join(env.base, 'cache') }), analyzers: defaultAnalyzers }, { sourceId })
}, 240_000)

afterAll(async () => {
  await access?.close()
  await closePayload?.()
  env?.cleanup()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('which .map files get the viewer', () => {
  it('gives an analyzed map the viewer, with app routes only, and no poster', async () => {
    const id = (await record('plain/maps/level.map')).id
    const s = await mapSource('plain/maps/level.map')
    expect(s).toMatchObject({ url: `/files/${id}/raw`, fileRecordId: id, wads: [], missingWads: ['one.wad'], unsearchedWads: [] })
    expect(s).not.toHaveProperty('texturesIncomplete')
    for (const t of s.textures) expect(t.url).toMatch(/^\/files\/\d+\/raw$/)
    expect(isPosterable(s)).toBe(false)
  })

  it('says why not', async () => {
    expect(await source('web/app.js.map')).toEqual({ kind: 'none', reason: 'not a Quake map' })
    expect(await source('web/other.map')).toEqual({ kind: 'none', reason: 'not analyzed yet' })
    const broken = await source('bad/broken.map')
    expect(broken).toEqual({ kind: 'none', reason: expect.stringMatching(/^could not analyse this file: quake: /) })
  })

  it('caps the analyzer reason, and reports too complex and too large', async () => {
    const id = (await record('noscene/maps/level.map')).id
    const row = (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: 'quake-map' } }] }, limit: 1, depth: 0 })).docs[0]!
    const original = { data: row.data, error: row.error ?? null }
    const set = (data: Record<string, unknown>) => L.update({ collection: 'file-metadata', id: row.id, data, depth: 0 })
    try {
      await set({ error: 'x'.repeat(900) })
      expect(await getPreviewSource(payload, id, { access })).toEqual({ kind: 'none', reason: `could not analyse this file: ${'x'.repeat(200)}` })
      await set({ error: null, data: { kind: 'quake-map', tooComplex: true } })
      expect(await getPreviewSource(payload, id, { access })).toEqual({ kind: 'none', reason: 'this map is too complex to preview' })
      await set({ data: { kind: 'quake-map', tooLarge: true } })
      expect(await getPreviewSource(payload, id, { access })).toEqual({ kind: 'none', reason: 'too large to preview (over 64 MB)' })
      await set({ data: { kind: 'something else' } })
      expect(await getPreviewSource(payload, id, { access })).toEqual({ kind: 'none', reason: 'not analyzed yet' })
      await set({ data: original.data })
      const file = await L.findByID({ collection: 'files', id, depth: 0 })
      await L.update({ collection: 'files', id, data: { size: 64 * 1024 * 1024 + 1 }, depth: 0 })
      expect(await getPreviewSource(payload, id, { access })).toEqual({ kind: 'none', reason: 'too large to preview (over 64 MB)' })
      await L.update({ collection: 'files', id, data: { size: file.size }, depth: 0 })
    } finally {
      await set(original)
    }
    expect((await getPreviewSource(payload, id, { access })).kind).toBe('quake-map')
  })

  it('says Compare has no maps yet, before any texture lookup', async () => {
    const never = () => {
      throw new Error('looked something up')
    }
    const closed = new Proxy({}, { get: () => never }) as FileAccess
    expect(await source('plain/maps/level.map', { access: closed, inCompare: true })).toEqual({ kind: 'none', reason: 'maps are not available in Compare yet' })
    expect(await source('plain/maps/level.map', { inCompare: true })).toEqual({ kind: 'none', reason: 'maps are not available in Compare yet' })
  })

  it('says preview unavailable without file access, or when the folder cannot be opened', async () => {
    expect(await source('plain/maps/level.map', {})).toEqual({ kind: 'none', reason: 'preview unavailable' })
    expect(await getPreviewSource(payload, (await record('plain/maps/level.map')).id)).toEqual({ kind: 'none', reason: 'preview unavailable' })
    const gone = createFileAccess({
      payload,
      adapter: {
        ...localAdapter,
        mount: async () => {
          throw new Error('the folder is not there')
        },
      },
    })
    expect(await source('plain/maps/level.map', { access: gone })).toEqual({ kind: 'none', reason: 'preview unavailable' })
  })
})

describe('loose images', () => {
  it('looks in textures/ beside the map, then upward, nearest first, taking names literally', async () => {
    const got = await chosen(await mapSource('plain/maps/level.map'))
    expect(got).toEqual({
      brick: 'plain/maps/textures/brick.jpg',
      'sub/tile': 'plain/maps/textures/sub/tile.webp',
      Upper: 'plain/textures/Upper.bmp',
      '100%': 'plain/textures/100%.png',
      '#1': 'plain/textures/#1.jpeg',
      'a%41': 'plain/textures/a%41.png',
      up2: 'plain/textures/up2.png',
      deep: 'textures/deep.png',
      ...(got['MixedCase'] ? { MixedCase: 'plain/textures/mixedcase.png' } : {}),
    })
  })

  it('goes four folders up and no further', async () => {
    expect(Object.keys(await chosen(await mapSource('plain/far/a/b/c/d/e/far.map')))).toEqual(['near4'])
  })

  it('opens no file at all for a map outside Godot, and never a code file', async () => {
    read.length = 0
    await mapSource('plain/maps/level.map')
    expect(read).toEqual([])
    await mapSource('one/maps/level.map')
    expect(read).toEqual(['one/maps/level.map.import'])
  })

  it('asks for a bounded number of references, and says when it stopped early', async () => {
    const real = access.resolveSiblings.bind(access)
    const asked: string[] = []
    const spy = vi.spyOn(access, 'resolveSiblings').mockImplementation((id, refs) => {
      asked.push(...refs)
      return real(id, refs)
    })
    try {
      const file = await record('plain/maps/level.map')
      const full = await quakeMapSource(payload, file as never, { access })
      // The search for the map's one WAD and a palette has a cap of its own (quake-wad-lookup).
      const images = () => asked.filter((r) => /\.(png|jpe?g|webp|bmp)$/.test(r))
      expect(images().length).toBeLessThanOrEqual(13 * 5 * 6)
      expect(asked.length - images().length).toBeLessThanOrEqual(10 + 15)
      asked.length = 0
      const cut = await quakeMapSource(payload, file as never, { access }, { refs: 10 })
      expect(images().length).toBeLessThanOrEqual(10)
      expect(cut).toMatchObject({ kind: 'quake-map', texturesIncomplete: true })
      expect(full).not.toHaveProperty('texturesIncomplete')
    } finally {
      spy.mockRestore()
    }
    expect(QUAKE_TEXTURE_LOOKUP.refs).toBe(2048 * 5 * 6)
  })

  it('uses at most 2048 stored names and ignores hostile ones', async () => {
    const id = (await record('noscene/maps/level.map')).id
    const row = (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: 'quake-map' } }] }, limit: 1, depth: 0 })).docs[0]!
    const data = row.data as Record<string, unknown>
    const asked: string[] = []
    const real = access.resolveSiblings.bind(access)
    const spy = vi.spyOn(access, 'resolveSiblings').mockImplementation((file, refs) => {
      asked.push(...refs)
      return real(file, refs)
    })
    try {
      const hostile = [null, 5, {}, { name: 5 }, { name: '../../../etc/passwd' }, { name: '/abs' }, { name: 'a\\..\\b' }, { name: 'file:///x' }, { name: '%2e%2e/%2e%2e/x' }, { name: '__proto__' }]
      await L.update({ collection: 'file-metadata', id: row.id, data: { data: { ...data, textures: [...hostile, ...Array.from({ length: 4000 }, (_, i) => ({ name: `n${i}` }))], wads: 'no' } }, depth: 0 })
      const s = await mapSource('noscene/maps/level.map')
      expect(s.textures).toEqual([])
      expect([s.wads, s.missingWads, s.unsearchedWads]).toEqual([[], [], []])
      expect(asked.length).toBeLessThanOrEqual(2048 * 5 * 6)
      expect(asked.some((r) => r.endsWith('/n3000.png'))).toBe(false)
      // Whatever was asked stays literal: decoding it once must give no new '..' segment.
      for (const ref of asked.filter((r) => r.includes('2e'))) expect(decodeURIComponent(ref)).toContain('%2e%2e/%2e%2e/x')
    } finally {
      spy.mockRestore()
      await L.update({ collection: 'file-metadata', id: row.id, data: { data }, depth: 0 })
    }
  })

})

describe('the file page', () => {
  /**
   * In the built app a page and a download route can hold different copies of the storage error
   * classes. A FileAccess that a page created and shared would throw errors the routes do not
   * recognise: a refused code file would answer 500 instead of 403.
   */
  it('never creates or uses the process-wide FileAccess, and still finds textures', async () => {
    const G = globalThis as { __ggFileAccess?: unknown }
    const before = G.__ggFileAccess
    G.__ggFileAccess = undefined
    try {
      const s = await getFilePagePreview(payload, (await record('plain/maps/level.map')).id)
      expect(s.kind).toBe('quake-map')
      expect((s as MapSource).textures.length).toBeGreaterThan(0)
      expect(G.__ggFileAccess).toBeUndefined()
    } finally {
      G.__ggFileAccess = before
    }
  })

  it('is what the file page calls', () => {
    const page = fs.readFileSync(path.resolve('src/app/(frontend)/files/[id]/page.tsx'), 'utf8')
    expect(page).toContain('getFilePageWithLinks(payload, file)')
    expect(fs.readFileSync(path.resolve('src/preview/filePage.ts'), 'utf8')).toContain('getFilePagePreview(payload, file.id,')
    expect(page).not.toContain('sharedFileAccess')
  })
})

describe('loose images: case', () => {
  it('follows the case rule of the folder', async () => {
    // The file is mixedcase.png and the map says MixedCase: only a folder that ignores case matches.
    const ignoresCase = fs.existsSync(path.join(env.root, 'PLAIN'))
    expect((await chosen(await mapSource('plain/maps/level.map')))['MixedCase']).toBe(ignoresCase ? 'plain/textures/mixedcase.png' : undefined)
  })
})

describe('FuncGodot texture folder', () => {
  it('uses the folder of the settings that the linked scenes name, before textures/', async () => {
    expect(await chosen(await mapSource('one/maps/level.map'))).toEqual({
      brick: 'one/art/main/brick.png',
      metal: 'one/art/main/metal.png',
      only_fallback: 'one/textures/only_fallback.png',
    })
  })

  it.each([
    ['scenes name different settings', 'disagree', 'textures/brick.png'],
    ['a node names settings that cannot be had', 'unresolved', 'textures/brick.png'],
    ['no node names settings: the only project-owned ones', 'onlyone', 'art/main/brick.png'],
    ['no scene at all: the only project-owned ones', 'noscene', 'art/main/brick.png'],
    ['no node names settings and there are two', 'twosettings', 'textures/brick.png'],
    ['the folder is unset', 'unset', 'textures/brick.png'],
    ['the folder was rejected by the analyzer', 'rejected', 'textures/brick.png'],
    ['the folder is the project folder', 'rootdir', 'brick.webp'],
    ['the folder name has % and # in it', 'odd', 'art 50%41/#x/brick.png'],
  ])('%s', async (_label, dir, want) => {
    expect(await brickOf(dir)).toBe(want)
  })

  it('marks the images that come from the configured folder, and no others', async () => {
    const s = await mapSource('one/maps/level.map')
    const marked = s.textures.map((t) => [t.name, t.configured ?? false] as const)
    expect(Object.fromEntries(marked)).toEqual({ brick: true, metal: true, only_fallback: false })
    // A map outside Godot has no configured folder.
    expect((await mapSource('plain/maps/level.map')).textures.some((t) => t.configured)).toBe(false)
  })

  it('falls back to textures/ when the scene search fails or takes too long, and still previews', async () => {
    const file = await record('one/maps/level.map')
    const brick = async (s: PreviewSource) => (await chosen(s as MapSource))['brick']
    const failing: FileAccess = { ...access, resolveSibling: async () => Promise.reject(new Error('boom')) }
    const fellBack = await quakeMapSource(payload, file as never, { access: failing })
    expect(await brick(fellBack)).toBe('one/textures/brick.png')
    // The configured folder, the most important one, was never searched.
    expect(fellBack).toMatchObject({ texturesIncomplete: true })
    const hanging: FileAccess = { ...access, resolveSibling: () => new Promise(() => {}) }
    const started = Date.now()
    expect(await brick(await quakeMapSource(payload, file as never, { access: hanging }, { joinMs: 50 }))).toBe('one/textures/brick.png')
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('hands out its scene search for this request only when the search ran to its end', async () => {
    const run = async (deps: Partial<Parameters<typeof quakeMapSource>[2]> = {}, limits = {}, rel = 'one/maps/level.map') => {
      const joins: unknown[] = []
      await quakeMapSource(payload, (await record(rel)) as never, { access, onSceneJoin: (join) => void joins.push(join), ...deps }, limits)
      return joins
    }
    const done = await run()
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ kind: 'func-godot', inProject: true })
    // A map outside Godot: the search ran, and its answer is that there is nothing to link.
    expect(await run({}, {}, 'plain/maps/level.map')).toEqual([{ kind: 'not-func-godot' }])
    // Failed, or stopped at its limit: there is no result to reuse.
    expect(await run({ access: { ...access, resolveSibling: async () => Promise.reject(new Error('boom')) } })).toEqual([])
    expect(await run({ access: { ...access, resolveSibling: () => new Promise(() => {}) } }, { joinMs: 50 })).toEqual([])
  })

  it('keeps its time limit when queries answer without ever letting a timer run', async () => {
    const file = await record('one/maps/level.map')
    // Each scene query costs real time and settles in microtasks, as a long chain of database queries
    // does: a timer cannot fire in between, so only a look at the clock can stop the search.
    const slow = new Proxy(payload, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (typeof value !== 'function') return value
        const bound = (value as (a: unknown) => Promise<unknown>).bind(target)
        if (name !== 'find') return bound
        return async (args: { collection: string; where?: unknown }) => {
          const found = await bound(args)
          if (args.collection === 'files' && JSON.stringify(args.where).includes('tscn')) {
            const until = performance.now() + 150
            while (performance.now() < until) {
              /* busy */
            }
          }
          return found
        }
      },
    })
    const s = (await quakeMapSource(slow, file as never, { access }, { joinMs: 100 })) as MapSource
    expect((await chosen(s))['brick']).toBe('one/textures/brick.png')
    expect(s.texturesIncomplete).toBe(true)
  })

  it('does not hang when the texture lookup itself never answers', async () => {
    const file = await record('plain/maps/level.map')
    let calls = 0
    // The first call, with no references, is the check that the folder can be opened.
    const hanging: FileAccess = { ...access, resolveSiblings: (id, refs) => (calls++ === 0 ? access.resolveSiblings(id, refs) : new Promise(() => {})) }
    const started = Date.now()
    const s = await quakeMapSource(payload, file as never, { access: hanging }, { joinMs: 50, totalMs: 100 })
    expect(s).toMatchObject({ kind: 'quake-map', textures: [], texturesIncomplete: true })
    expect(Date.now() - started).toBeLessThan(3000)
  })
})

describe('WADs and the palette of a map', () => {
  const urlOf = async (rel: string) => `/files/${(await record(rel)).id}/raw`

  it('names the WADs found, in list order, the palette file and the WADs that are not there', async () => {
    const got = await mapSource('q/maps/level.map')
    expect(got.wads).toEqual([
      { name: 'first.wad', url: await urlOf('q/textures/first.wad') },
      { name: 'second.wad', url: await urlOf('q/maps/wads/second.wad') },
    ])
    expect(got.paletteUrl).toBe(await urlOf('q/gfx/palette.lmp'))
    expect(got.missingWads).toEqual(['gone.wad'])
    // Not a .wad file name: never looked for.
    expect(got.unsearchedWads).toEqual(['thing.pk3'])
    expect(got).not.toHaveProperty('wadSearchStopped')
    expect(got).not.toHaveProperty('paletteUnsearched')
    // Loose images are still listed: they come after the WADs, in the browser.
    expect(got.textures.map((t) => t.name)).toEqual(['loose'])
    // App routes only, and no folder from the map file.
    expect(JSON.stringify(got)).not.toContain('someone')
    for (const url of [got.paletteUrl!, ...got.wads.map((w) => w.url)]) expect(url).toMatch(/^\/files\/\d+\/raw$/)
  })

  it('reads no byte of any file', async () => {
    read.length = 0
    await mapSource('q/maps/level.map')
    expect(read).toEqual([])
  })

  const isWadSearch = (refs: readonly string[]) => refs.some((r) => /\.(wad|lmp)$/.test(r))

  it('looks for no WAD and no palette for a map that lists none', async () => {
    const spy = vi.spyOn(access, 'resolveSiblings')
    try {
      const got = await mapSource('q/maps/nowad.map')
      expect(got).toMatchObject({ wads: [], missingWads: [], unsearchedWads: [] })
      expect(got).not.toHaveProperty('paletteUrl')
      expect(spy.mock.calls.filter(([, refs]) => isWadSearch(refs))).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps the preview and its loose images when the WAD search fails', async () => {
    const failing: FileAccess = { ...access, resolveSiblings: (id, refs) => (isWadSearch(refs) ? Promise.reject(new Error('boom')) : access.resolveSiblings(id, refs)) }
    const got = (await source('q/maps/level.map', { access: failing })) as MapSource
    expect(got).toMatchObject({ kind: 'quake-map', wads: [], missingWads: [], wadSearchStopped: true, paletteUnsearched: true })
    expect(got.unsearchedWads).toEqual(['first.wad', 'second.wad', 'gone.wad', 'thing.pk3'])
    expect(got.textures.map((t) => t.name)).toEqual(['loose'])
  })

  it('gives the WAD search a part of the time of the request, so that one that hangs leaves loose images theirs', async () => {
    const hanging: FileAccess = { ...access, resolveSiblings: (id, refs) => (isWadSearch(refs) ? new Promise(() => {}) : access.resolveSiblings(id, refs)) }
    const file = await record('q/maps/level.map')
    const started = Date.now()
    const got = (await quakeMapSource(payload, file as never, { access: hanging }, { totalMs: 2000 })) as MapSource
    expect(Date.now() - started).toBeLessThan(3000)
    expect(got).toMatchObject({ kind: 'quake-map', wadSearchStopped: true })
    expect(got.textures.map((t) => t.name)).toEqual(['loose'])
  })

  it('searches for WADs inside the time of the request, also when the folder never answers at all', async () => {
    const dead: FileAccess = { ...access, resolveSiblings: () => new Promise(() => {}) }
    const file = await record('q/maps/level.map')
    const started = Date.now()
    const got = await quakeMapSource(payload, file as never, { access: dead }, { totalMs: 1200 })
    // Once the request's own time is spent, no second clock may start.
    expect(Date.now() - started).toBeLessThan(1650)
    expect(got).toMatchObject({ kind: 'quake-map', wads: [], wadSearchStopped: true })
  })

  it('flags a WAD that comes after one that was not searched', async () => {
    const id = (await record('q/maps/level.map')).id
    const row = (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String(id) } }, { analyzer: { equals: 'quake-map' } }] }, limit: 1, depth: 0 })).docs[0]!
    const data = row.data as Record<string, unknown>
    try {
      await L.update({ collection: 'file-metadata', id: row.id, data: { data: { ...data, wads: ['first.wad', 'thing.pk3', 'second.wad'] } }, depth: 0 })
      const got = await mapSource('q/maps/level.map')
      expect(got.wads.map((w) => [w.name, w.afterUnsearched ?? false])).toEqual([
        ['first.wad', false],
        ['second.wad', true],
      ])
    } finally {
      await L.update({ collection: 'file-metadata', id: row.id, data: { data }, depth: 0 })
    }
  })
})

describe('the texture sheet of a .wad file', () => {
  it('gives an analyzed WAD its own kind, with the palette found from its own folder, and no poster', async () => {
    const id = (await record('q/textures/first.wad')).id
    read.length = 0
    const got = await source('q/textures/first.wad')
    // This folder belongs to no project, which the source says.
    expect(got).toEqual({ kind: 'quake-wad', name: 'first.wad', url: `/files/${id}/raw`, fileRecordId: id, paletteUrl: `/files/${(await record('q/gfx/palette.lmp')).id}/raw`, paletteProject: null })
    expect(isPosterable(got)).toBe(false)
    expect(read).toEqual([])
  })

  it('says why not', async () => {
    expect(await source('q/other/doom.wad')).toEqual({ kind: 'none', reason: 'not analyzed yet, or not a Quake or Half-Life WAD' })
    expect(await source('q/other/broken.wad')).toEqual({ kind: 'none', reason: expect.stringMatching(/^could not analyse this file: /) })
    expect(await source('q/textures/first.wad', { access, inCompare: true })).toEqual({ kind: 'none', reason: 'WAD texture sheets are not available in Compare yet' })
    expect(await source('q/textures/first.wad', {})).toEqual({ kind: 'none', reason: 'preview unavailable' })
  })

  it('gives no palette when none is found, and says so when the search failed', async () => {
    const none: FileAccess = { ...access, resolveSiblings: async (_, refs) => refs.map(() => null) }
    const bare = await source('q/textures/first.wad', { access: none })
    expect(bare.kind).toBe('quake-wad')
    expect(bare).not.toHaveProperty('paletteUrl')
    expect(bare).not.toHaveProperty('paletteUnsearched')
    const failing: FileAccess = { ...access, resolveSiblings: (id, refs) => (refs.length ? Promise.reject(new Error('boom')) : access.resolveSiblings(id, refs)) }
    expect(await source('q/textures/first.wad', { access: failing })).toMatchObject({ kind: 'quake-wad', paletteUnsearched: true })
  })

  it('is given by the file page with file access of its own', async () => {
    const got = await getFilePagePreview(payload, (await record('q/maps/wads/second.wad')).id)
    expect(got.kind).toBe('quake-wad')
  })
})

/**
 * The WAD rooms of the packaged-app spec, without a browser: the real source, the real worker session
 * and the real raw-route answer over the files on disk. Only WebGL and the browser's Worker are not.
 */
describe('from the preview source to the textures (the packaged spec’s WAD rooms)', () => {
  async function loaded(rel: string) {
    const got = await mapSource(`packaged/${rel}`)
    const files: Record<string, { bytes: Uint8Array }> = {}
    for (const url of [...got.wads.map((w) => w.url), ...(got.paletteUrl ? [got.paletteUrl] : [])]) {
      files[`http://127.0.0.1:9${url}`] = { bytes: fs.readFileSync(path.join(env.root, ...(await relPathOf(url)).split('/'))) }
    }
    const route = rawRoute(files)
    const createWorker = (): WorkerLike => {
      const worker: WorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        terminate() {},
        postMessage: (message) => void session(message),
      }
      const session = createWorkerSession((data) => queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent<QuakeWorkerReply>)), { fetchImpl: route.fetchImpl })
      return worker
    }
    const bytes = new Uint8Array(fs.readFileSync(path.join(env.root, 'packaged', ...rel.split('/'))))
    const result = await loadMapScene(got, bytes, { signal: new AbortController().signal, baseUrl: 'http://127.0.0.1:9/files/1', createWorker })
    const colourOf = (name: string) => {
      const image = result.images.get(result.scene.textures.find((t) => t.name === name)!.source ?? '')
      return image && isPixelImage(image) ? [...image.pixels.subarray(0, 3)] : null
    }
    return { got, result, colourOf }
  }

  it('finds both WADs and the palette, and gives the colours the packaged spec looks for', async () => {
    const { got, result, colourOf } = await loaded(WAD_MAP)
    expect(got.wads.map((w) => w.name)).toEqual(['floors.wad', 'pillars.wad'])
    expect(got.missingWads).toEqual(['absent.wad'])
    expect(colourOf('wadfloor')).toEqual(WAD_FLOOR_COLOUR)
    expect(colourOf('WadPillar')).toEqual(WAD_PILLAR_COLOUR)
    expect(result.wad!.palette).toBe('used')
    expect(result.scene.missingTextures).toEqual([])
    expect([...result.origins.values()].sort()).toEqual(['floors.wad', 'pillars.wad'])
  })

  it('has no palette in the bare folder, and placeholder colours far from the palette’s', async () => {
    const { got, result, colourOf } = await loaded(BARE_WAD_MAP)
    expect(got).not.toHaveProperty('paletteUrl')
    expect(result.wad!.palette).toBe('none')
    const placeholder = [...placeholderPalette('wadfloor').rgb.subarray(WAD_FLOOR_INDEX * 3, WAD_FLOOR_INDEX * 3 + 3)]
    expect(colourOf('wadfloor')).toEqual(placeholder)
    // The packaged spec tells colours apart with a tolerance of 40 a channel.
    expect(Math.max(...placeholder.map((v, i) => Math.abs(v - WAD_FLOOR_COLOUR[i]!)))).toBeGreaterThan(80)
    expect(colourOf('WadPillar'), 'a WAD3 keeps its own colours').toEqual(WAD_PILLAR_COLOUR)
  })

  it('gives the two floor WADs their sheets, with and without a palette', async () => {
    expect(await source(`packaged/${WAD2_FILE}`)).toMatchObject({ kind: 'quake-wad', paletteUrl: expect.any(String) })
    const bare = await source(`packaged/${BARE_WAD2_FILE}`)
    expect(bare.kind).toBe('quake-wad')
    expect(bare).not.toHaveProperty('paletteUrl')
  })
})
