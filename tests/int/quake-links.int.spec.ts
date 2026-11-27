/**
 * The links a file page shows between a FuncGodot map and the Godot scenes built from it
 * (docs/engines/quake.md §2.9): the reverse lookup (scene to maps), that both directions say the
 * same, what is said when the answer is unknown, and the page's time limit. With the real indexer,
 * the default analyzers and FileAccess on files we write.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { findFuncGodotScenes } from '@/analysis/quakeFuncGodot'
import { findFuncGodotMaps, REVERSE_LIMITS, type FuncGodotMaps, type UnlinkedReason } from '@/analysis/quakeFuncGodotReverse'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { filePageQuakeLinks, getFilePageQuakeLinks, handleQuakeLinks, mapLinksView, QUAKE_LINKS, quakeLinks, sceneLinksView, type QuakeLinksView } from '@/preview/quakeLinks'
import { getFilePageWithLinks } from '@/preview/filePage'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { simpleMap } from '../helpers/fixturesQuake'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

const importText = (uid: string | null, importer = 'func_godot.map') => `[remap]\n\nimporter="${importer}"\ntype="Resource"\n${uid === null ? '' : `uid="${uid}"\n`}`
const scene = (...nodes: string[][]) =>
  '[gd_scene format=3]\n[ext_resource type="Script" path="res://addons/func_godot/map.gd" id="1_s"]\n' +
  nodes.map((lines, i) => `[node name="Map${i}" type="Node3D"${i ? ' parent="."' : ''}]\nscript = ExtResource("1_s")\n${lines.join('\n')}\n`).join('')
const local = (ref: string) => [`local_map_file = "${ref}"`]

const FILES: Record<string, string> = {
  'game/project.godot': 'config_version=5\n',
  'game/addons/func_godot/map.gd': 'extends Node3D\n',
  'game/maps/level 100%.map': simpleMap(),
  'game/maps/level 100%.map.import': importText('uid://lvl'),
  'game/maps/copy_a.map': simpleMap(),
  'game/maps/copy_a.map.import': importText('uid://dup'),
  'game/maps/copy_b.map': simpleMap(),
  'game/maps/copy_b.map.import': importText('uid://dup'),
  'game/maps/plain.map': simpleMap(),
  'game/maps/Cased.map': simpleMap(),
  'game/maps/cased.map.import': importText('uid://cased'),
  'game/maps/Cafe\u0301/niv\u00e9.map': simpleMap(),
  'game/maps/Cafe\u0301/niv\u00e9.map.import': importText('uid://nive'),
  'game/scenes/to-cased.tscn': scene(local('res://maps/Cased.map')),
  'game/scenes/to-nive.tscn': scene(local('res://maps/Caf\u00e9/niv\u00e9.map')),
  'game/maps/other.map': simpleMap(),
  'game/maps/other.map.import': importText('uid://oth', 'something.else'),
  'game/web/app.js.map': simpleMap(),
  'game/web/app.js.map.import': importText('uid://js'),
  'game/scenes/by-uid.tscn': scene(local('uid://lvl')),
  'game/scenes/by-path.tscn': scene(local('res://maps//./level 100%.map')),
  'game/scenes/by-global.tscn': scene(['local_map_file = "uid://zzz"', 'global_map_file = "res://maps/level 100%.map"']),
  'game/scenes/dup.tscn': scene(local('uid://dup')),
  'game/scenes/two.tscn': scene(local('uid://lvl'), local('res://maps/copy_a.map')),
  'game/scenes/missing.tscn': scene(local('res://maps/gone.map')),
  'game/scenes/unknown-uid.tscn': scene(local('uid://nowhere')),
  'game/scenes/to-plain.tscn': scene(local('res://maps/plain.map')),
  'game/scenes/to-other.tscn': scene(local('res://maps/other.map')),
  'game/scenes/to-code.tscn': scene(local('res://web/app.js.map'), local('uid://js')),
  'game/scenes/overridden.tscn': scene(['local_map_file = "uid://lvl"', 'global_map_file = "C:/Users/nobody/x.map"']),
  'game/scenes/no-node.tscn': '[gd_scene format=3]\n[node name="a" type="Node"]\n',
  'game/res.tres': '[gd_resource type="Resource" format=3]\n[resource]\n',
  'game/sub/project.godot': 'config_version=5\n',
  'game/sub/maps/sub.map': simpleMap(),
  'game/sub/maps/sub.map.import': importText('uid://sub'),
  'game/sub/scenes/foreign.tscn': scene(local('uid://lvl')),
  'game/sub/scenes/own.tscn': scene(local('uid://sub')),
  'game/scenes/to-sub.tscn': scene(local('uid://sub'), local('res://sub/maps/sub.map')),
  'loose/loose.map': simpleMap(),
  'loose/loose.map.import': importText('uid://loose'),
  'loose/loose.tscn': scene(local('uid://loose')),
}
/** A second folder source with a Godot project and no map at all. */
const OTHER_FILES: Record<string, string> = {
  'game/project.godot': 'config_version=5\n',
  'game/scenes/other-source.tscn': scene(local('uid://lvl')),
  'game/scenes/empty.tscn': '[gd_scene format=3]\n[node name="a" type="Node"]\n',
}

const MAP = 'game/maps/level 100%.map'
const LINKED_TO_LEVEL = ['game/scenes/by-global.tscn', 'game/scenes/by-path.tscn', 'game/scenes/by-uid.tscn', 'game/scenes/two.tscn']

type Doc = Record<string, unknown> & { id: number; relPath: string; sourceId: string; name: string; ext: string; class: string; status: string }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let otherEnv: Env
let sourceId: string
let otherSourceId: string
let access: FileAccess
const read: string[] = []
const previousDir = process.env.GG_WORKER_DIR

function write(root: string, rel: string, text: string) {
  const abs = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

async function index(id: string) {
  const doc = await L.findByID({ collection: 'folder-sources', id, depth: 0 })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  await indexer.stop()
}

const fileDoc = async (relPath: string, source = sourceId) => {
  const found = (await L.find({ collection: 'files', where: { and: [{ sourceId: { equals: source } }, { relPath: { equals: relPath } }] }, limit: 1, depth: 0 })).docs[0]
  if (!found) throw new Error(`no record for ${relPath}`)
  return found
}
const relPathOf = async (id: string | number) => (await L.findByID({ collection: 'files', id, depth: 0 })).relPath
const rowOf = async (relPath: string) =>
  (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String((await fileDoc(relPath)).id) } }, { analyzer: { equals: 'godot' } }] }, limit: 1, depth: 0 })).docs[0]!

async function mapsOf(relPath: string, options: Parameters<typeof findFuncGodotMaps>[2] = {}, source = sourceId): Promise<FuncGodotMaps> {
  return findFuncGodotMaps({ payload, access }, (await fileDoc(relPath, source)).id, options)
}
type Scene = Extract<FuncGodotMaps, { kind: 'scene' }>
const asScene = (r: FuncGodotMaps): Scene => {
  if (r.kind !== 'scene') throw new Error(`expected a scene with a map node: ${r.kind}`)
  return r
}
const names = (r: FuncGodotMaps) => asScene(r).maps.map((m) => m.relPath).sort()
const reasons = (r: FuncGodotMaps) => asScene(r).unresolved.map((u) => u.reason).sort()

/** Changes a file record for the length of `body`. */
async function whileStatus(relPath: string, status: string, body: () => Promise<void>) {
  const doc = await fileDoc(relPath)
  await L.update({ collection: 'files', id: doc.id, data: { status }, depth: 0 })
  try {
    await body()
  } finally {
    await L.update({ collection: 'files', id: doc.id, data: { status: doc.status }, depth: 0 })
  }
}
async function whileFile(rel: string, text: string, body: () => Promise<void>) {
  const abs = path.join(env.root, ...rel.split('/'))
  const original = fs.readFileSync(abs)
  fs.writeFileSync(abs, text)
  try {
    await body()
  } finally {
    fs.writeFileSync(abs, original)
  }
}
async function whileRow(relPath: string, data: Record<string, unknown>, body: () => Promise<void>) {
  const row = await rowOf(relPath)
  await L.update({ collection: 'file-metadata', id: row.id, data, depth: 0 })
  try {
    await body()
  } finally {
    await L.update({ collection: 'file-metadata', id: row.id, data: { data: row.data, error: row.error ?? null, checksum: row.checksum, analyzerVersion: row.analyzerVersion }, depth: 0 })
  }
}

/** A payload that counts its reads. */
function counting(counter: { queries: number }): Payload {
  return new Proxy(payload, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown
      if (typeof value !== 'function') return value
      const bound = (value as (a: unknown) => unknown).bind(target)
      if (name !== 'find' && name !== 'findByID') return bound
      return (args: unknown) => (counter.queries++, bound(args))
    },
  })
}

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  env = makeEnv('quake-links')
  otherEnv = makeEnv('quake-links-other')
  for (const [rel, text] of Object.entries(FILES)) write(env.root, rel, text)
  for (const [rel, text] of Object.entries(OTHER_FILES)) write(otherEnv.root, rel, text)
  const create = async (e: Env) => String((await L.create({ collection: 'folder-sources', data: { name: e.sourceId, mappings: { [process.platform]: e.root }, caseSensitive: 'auto' } })).id)
  sourceId = await create(env)
  otherSourceId = await create(otherEnv)
  await index(sourceId)
  await index(otherSourceId)
  const real = createFileAccess({ payload, adapter: localAdapter })
  const note = async (id: string | number) => void read.push(await relPathOf(id))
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
  const cache = createCacheStore({ dir: path.join(env.base, 'cache') })
  await analyzePending({ payload, access: real, cache, analyzers: defaultAnalyzers }, { sourceId })
  await analyzePending({ payload, access: real, cache, analyzers: defaultAnalyzers }, { sourceId: otherSourceId })
}, 240_000)

afterAll(async () => {
  await access?.close()
  await closePayload?.()
  env?.cleanup()
  otherEnv?.cleanup()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('from a scene to its maps', () => {
  it('finds the map by uid, by res:// path and by the global map file', async () => {
    for (const rel of ['game/scenes/by-uid.tscn', 'game/scenes/by-path.tscn', 'game/scenes/by-global.tscn']) {
      const r = await mapsOf(rel)
      expect(names(r), rel).toEqual([MAP])
      expect(r).toMatchObject({ inProject: true, incomplete: false, unresolved: [] })
    }
    expect(names(await mapsOf('game/scenes/two.tscn'))).toEqual(['game/maps/copy_a.map', MAP])
  })

  it('names every map that has the uid', async () => {
    expect(names(await mapsOf('game/scenes/dup.tscn'))).toEqual(['game/maps/copy_a.map', 'game/maps/copy_b.map'])
  })

  it('opens only .map.import files: no map, scene or code file', async () => {
    read.length = 0
    for (const rel of Object.keys(FILES).filter((f) => f.endsWith('.tscn'))) await mapsOf(rel)
    expect(read.length).toBeGreaterThan(0)
    expect(read.filter((rel) => !rel.endsWith('.map.import'))).toEqual([])
    expect(read.filter((rel) => rel.includes('app.js'))).toEqual([])
  })

  it('opens only the import of a map named by path, when no node names a uid', async () => {
    read.length = 0
    await mapsOf('game/scenes/by-path.tscn')
    expect(read).toEqual([`${MAP}.import`])
  })

  it('says nothing for a scene with no map node, and for a file that is no scene', async () => {
    expect(await mapsOf('game/scenes/no-node.tscn')).toEqual({ kind: 'no-map-node' })
    expect(await mapsOf('game/res.tres')).toEqual({ kind: 'no-map-node' })
    expect(await mapsOf('game/scenes/empty.tscn', {}, otherSourceId)).toEqual({ kind: 'no-map-node' })
  })

  it.each([
    ['game/scenes/missing.tscn', ['not-found']],
    ['game/scenes/to-plain.tscn', ['not-func-godot']],
    ['game/scenes/to-other.tscn', ['not-func-godot']],
    ['game/scenes/unknown-uid.tscn', ['uid-not-found']],
    ['game/scenes/overridden.tscn', ['untrusted']],
  ])('says why %s has no link', async (rel, why) => {
    const r = await mapsOf(rel)
    expect(names(r)).toEqual([])
    expect(reasons(r)).toEqual(why)
  })

  it('never links the source map of a code file', async () => {
    const r = await mapsOf('game/scenes/to-code.tscn')
    expect(names(r)).toEqual([])
    expect(reasons(r)).toEqual(['not-found', 'uid-not-found'])
  })

  it('keeps to its own Godot project', async () => {
    expect(names(await mapsOf('game/sub/scenes/own.tscn'))).toEqual(['game/sub/maps/sub.map'])
    expect(names(await mapsOf('game/sub/scenes/foreign.tscn'))).toEqual([])
    expect(names(await mapsOf('game/scenes/to-sub.tscn'))).toEqual([])
    // The same uid in another folder source is another thing.
    expect(names(await mapsOf('game/scenes/other-source.tscn', {}, otherSourceId))).toEqual([])
  })

  it('says a scene without a Godot project cannot be linked', async () => {
    expect(await mapsOf('loose/loose.tscn')).toMatchObject({ kind: 'scene', inProject: false, maps: [], incomplete: false })
  })

  it.each(['error', 'offline'])('is unknown when a project.godot above the scene is %s', async (status) => {
    await whileStatus('game/project.godot', status, async () => {
      expect(await mapsOf('game/scenes/by-uid.tscn')).toEqual({ kind: 'unknown', reason: 'project-unreadable' })
    })
    await whileStatus('game/sub/project.godot', status, async () => {
      expect(await mapsOf('game/sub/scenes/own.tscn')).toEqual({ kind: 'unknown', reason: 'project-unreadable' })
    })
  })

  it('is unknown, not unlinked, without a current analysis of the scene', async () => {
    for (const data of [{ error: 'godot: broken' }, { checksum: 'sha256:00' }, { analyzerVersion: 1 }]) {
      await whileRow('game/scenes/by-uid.tscn', data, async () => {
        expect(await mapsOf('game/scenes/by-uid.tscn')).toEqual({ kind: 'unknown', reason: 'scene-not-analyzed' })
      })
    }
    // With no map import anywhere in the folder there is nothing it could be linked to.
    const row = (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String((await fileDoc('game/scenes/empty.tscn', otherSourceId)).id) } }, { analyzer: { equals: 'godot' } }] }, limit: 1, depth: 0 })).docs[0]!
    await L.update({ collection: 'file-metadata', id: row.id, data: { analyzerVersion: 1 }, depth: 0 })
    expect(await mapsOf('game/scenes/empty.tscn', {}, otherSourceId)).toEqual({ kind: 'no-map-node' })
    await L.update({ collection: 'file-metadata', id: row.id, data: { analyzerVersion: row.analyzerVersion }, depth: 0 })
  })

  it.each(['error', 'offline'])('is unknown for a map whose import record is %s', async (status) => {
    await whileStatus(`${MAP}.import`, status, async () => {
      for (const rel of ['game/scenes/by-uid.tscn', 'game/scenes/by-path.tscn']) {
        const r = await mapsOf(rel)
        expect(names(r)).toEqual([])
        expect(reasons(r)).toEqual(['unreadable'])
        expect(r).toMatchObject({ incomplete: true })
      }
      // A uid link that was found may then have more maps behind it.
      expect(await mapsOf('game/scenes/dup.tscn')).toMatchObject({ incomplete: true })
      // A link by path asks only about its own map.
      expect(await mapsOf('game/scenes/to-plain.tscn')).toMatchObject({ incomplete: false })
    })
  })

  it('cannot rule out a map whose import has no uid', async () => {
    await whileFile('game/maps/copy_b.map.import', importText(null), async () => {
      const r = await mapsOf('game/scenes/unknown-uid.tscn')
      expect(reasons(r)).toEqual(['not-checked'])
      expect(r).toMatchObject({ incomplete: true })
    })
  })

  it('reads a bounded number of imports, and says when that was not enough', async () => {
    read.length = 0
    const r = await mapsOf('game/scenes/dup.tscn', { importLimit: 1 })
    expect(read).toHaveLength(1)
    expect(r).toMatchObject({ incomplete: true })
    expect(asScene(await mapsOf('game/scenes/unknown-uid.tscn', { importLimit: 1 })).unresolved.map((u) => u.reason)).toEqual(['not-checked'])
    // A caller cannot raise the limit.
    expect(REVERSE_LIMITS.imports).toBe(500)
  })

  it('reads an import of no more than 64 KiB', async () => {
    await whileFile(`${MAP}.import`, importText('uid://lvl') + ';'.repeat(70_000), async () => {
      expect(names(await mapsOf('game/scenes/by-path.tscn'))).toEqual([])
    })
  })

  it('looks at a bounded number of maps, a page at a time', async () => {
    const paged = await mapsOf('game/scenes/dup.tscn', { pageSize: 1 })
    expect(names(paged)).toEqual(['game/maps/copy_a.map', 'game/maps/copy_b.map'])
    const cut = await mapsOf('game/scenes/dup.tscn', { mapLimit: 1, pageSize: 1 })
    expect(cut).toMatchObject({ incomplete: true })
  })

  it('follows the case rule of the folder for the import beside a map named by path, as the map page does', async () => {
    // Only a folder that ignores case lets cased.map.import be the import of Cased.map.
    const ignoresCase = fs.existsSync(path.join(env.root, 'GAME'))
    const r = await mapsOf('game/scenes/to-cased.tscn')
    expect(names(r)).toEqual(ignoresCase ? ['game/maps/Cased.map'] : [])
    const back = await findFuncGodotScenes({ payload, access }, (await fileDoc('game/maps/Cased.map')).id)
    const listed = back.kind === 'func-godot' ? await Promise.all(back.scenes.map((s) => relPathOf(s.fileRecordId))) : []
    expect(listed.includes('game/scenes/to-cased.tscn')).toBe(ignoresCase)
  })

  it('finds a map whose folder and file names are in different Unicode forms', async () => {
    const r = await mapsOf('game/scenes/to-nive.tscn')
    expect(names(r).map((n) => n.normalize('NFC'))).toEqual(['game/maps/Caf\u00e9/niv\u00e9.map'])
    expect(r).toMatchObject({ incomplete: false })
  })

  it('finds a map named by its path however many other maps the folder holds', async () => {
    // With room for one record only, a scan would stop before it reached the named map.
    const r = await mapsOf('game/scenes/by-path.tscn', { mapLimit: 1, pageSize: 1 })
    expect(names(r)).toEqual([MAP])
    expect(r).toMatchObject({ incomplete: false })
  })

  it('does not call a search complete when the limit falls inside a page', async () => {
    const r = await mapsOf('game/scenes/unknown-uid.tscn', { mapLimit: 2 })
    expect(r).toMatchObject({ incomplete: true })
    expect(reasons(r)).toEqual(['not-checked'])
  })

  it('counts only maps that could be the one toward its limit', async () => {
    // Every map of the project, and not one more: web source maps and other projects do not count.
    expect(asScene(await mapsOf('game/scenes/unknown-uid.tscn')).incomplete).toBe(false)
    const mapsOfProject = Object.keys(FILES).filter((rel) => rel.startsWith('game/maps/') && rel.endsWith('.map')).length
    expect(await mapsOf('game/scenes/unknown-uid.tscn', { mapLimit: mapsOfProject })).toMatchObject({ incomplete: false })
  })

  it('stops at its checkpoint and when cancelled', async () => {
    await expect(mapsOf('game/scenes/by-uid.tscn', { signal: AbortSignal.abort() })).rejects.toThrow()
    let calls = 0
    await expect(
      mapsOf('game/scenes/by-uid.tscn', {
        checkpoint: () => {
          if (++calls > 2) throw new Error('out of time')
        },
      }),
    ).rejects.toThrow('out of time')
  })

  it('survives row data of any shape, and never shows what it holds', async () => {
    const hostile: unknown[] = [
      { mapNodes: 'x' },
      { mapNodes: [null, 5, 'a', []] },
      { mapNodes: [{ localMapFile: 'C:/Users/nobody/a.map' }, { globalMapFile: '../../etc.map' }, { localMapFile: {} }, { localMapFile: 'uid://' + 'a'.repeat(100_000) }] },
      { mapNodes: Array.from({ length: 5000 }, (_, i) => ({ name: 'n', localMapFile: `res://m${i}.map` })), truncated: true },
      null,
      [],
    ]
    for (const data of hostile) {
      await whileRow('game/scenes/by-uid.tscn', { data }, async () => {
        const r = await mapsOf('game/scenes/by-uid.tscn')
        expect(JSON.stringify(r)).not.toContain('nobody')
        if (r.kind === 'scene') expect(r.maps).toEqual([])
      })
    }
  })
})

describe('both directions', () => {
  it('say the same about every map and scene of the project', async () => {
    const all = (await L.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, limit: 0, pagination: false, depth: 0 })).docs
    const maps = all.filter((f) => f.ext === 'map')
    const scenes = all.filter((f) => f.ext === 'tscn')
    const forward = new Set<string>()
    for (const map of maps) {
      const join = await findFuncGodotScenes({ payload, access }, map.id)
      if (join.kind !== 'func-godot') continue
      for (const linked of join.scenes) forward.add(`${map.relPath} <> ${await relPathOf(linked.fileRecordId)}`)
    }
    const backward = new Set<string>()
    for (const each of scenes) {
      const r = await findFuncGodotMaps({ payload, access }, each.id)
      if (r.kind === 'scene') for (const map of r.maps) backward.add(`${map.relPath} <> ${each.relPath}`)
    }
    expect([...backward].sort()).toEqual([...forward].sort())
    expect(forward.size).toBeGreaterThanOrEqual(8)
  })
})

describe('what the pages say', () => {
  const links = (view: QuakeLinksView | null) => view!.links.map((l) => l.relPath)
  const words = (view: QuakeLinksView | null) => view!.notes.join(' ')
  const page = async (rel: string, source = sourceId, limits?: Parameters<typeof quakeLinks>[3]) => quakeLinks(payload, (await fileDoc(rel, source)) as never, access, limits)

  it('links a map to its scenes and a scene to its map, with file page ids', async () => {
    const map = await page(MAP)
    expect(map).toMatchObject({ heading: 'Built into scene', more: 0, notes: expect.any(Array) })
    expect(links(map)).toEqual(LINKED_TO_LEVEL)
    expect(map!.links[0]!.id).toBe(String((await fileDoc(LINKED_TO_LEVEL[0]!)).id))
    const back = await page('game/scenes/by-uid.tscn')
    expect(back).toMatchObject({ heading: 'Built from map', notes: [] })
    expect(links(back)).toEqual([MAP])
  })

  it.each(['game/maps/plain.map', 'game/maps/other.map', 'game/web/app.js.map', 'game/scenes/no-node.tscn', 'game/res.tres', 'game/project.godot'])('shows nothing at all for %s', async (rel) => {
    expect(await page(rel)).toBeNull()
  })

  it('never says there is no link when it does not know', async () => {
    const none = /^No text scene/
    // A scene of the project that cannot answer: the whole answer is open.
    await whileRow('game/scenes/by-uid.tscn', { error: 'godot: broken' }, async () => {
      const map = await page(MAP)
      expect(words(map)).toContain('may be more')
      expect(words(map)).toContain('1 scene')
      const nothing = await page('game/maps/copy_b.map')
      expect(nothing!.links.length).toBeGreaterThan(0)
      expect(words(nothing)).not.toMatch(none)
      expect(words(await page('game/scenes/by-uid.tscn'))).toMatch(/^Unknown/)
    })
    await whileStatus(`${MAP}.import`, 'error', async () => {
      expect(words(await page(MAP))).toMatch(/^Unknown/)
    })
    expect(words(await page('game/scenes/overridden.tscn'))).toContain('Unknown')
  })

  it('says unknown, not none, for a map no scene is known to build while a scene cannot answer', () => {
    const base = { kind: 'func-godot' as const, uid: 'uid://a', inProject: true, resPath: 'res://a.map', scenes: [] }
    expect(mapLinksView({ ...base, unknownScenes: 2, incomplete: true })!.notes[0]).toMatch(/^Unknown/)
    expect(mapLinksView({ ...base, unknownScenes: 0, incomplete: true })!.notes[0]).toMatch(/^Unknown/)
    expect(mapLinksView({ ...base, unknownScenes: 0, incomplete: false })!.notes[0]).toMatch(/^No text scene/)
    expect(mapLinksView({ kind: 'not-func-godot' })).toBeNull()
    expect(sceneLinksView({ kind: 'no-map-node' })).toBeNull()
  })

  it('says how many paths, ids and settings are not linked, when there are several', () => {
    const unlinked = (reason: UnlinkedReason, count: number) => sceneLinksView({ kind: 'scene', inProject: true, maps: [], unresolved: [{ reason, count }], incomplete: false })!.notes[0]!
    const reasons: UnlinkedReason[] = ['untrusted', 'not-found', 'uid-not-found', 'not-func-godot', 'unreadable', 'not-checked']
    for (const reason of reasons) {
      expect(unlinked(reason, 1), reason).not.toMatch(/\d/)
      expect(unlinked(reason, 3), reason).toMatch(/\b3\b/)
      expect(unlinked(reason, 3), reason).not.toMatch(/\bA (map|path|node)\b/)
      // What was unknown for one is unknown for several.
      expect(unlinked(reason, 3).startsWith('Unknown'), reason).toBe(unlinked(reason, 1).startsWith('Unknown'))
    }
    expect(unlinked('not-found', 3)).toBe('Map nodes name 3 paths that no file of this Godot project has.')
  })

  it('counts them on a real scene that names two maps that are not there', async () => {
    const r = await mapsOf('game/scenes/to-code.tscn')
    await whileRow('game/scenes/by-uid.tscn', { data: { mapNodes: [{ localMapFile: 'res://maps/gone.map' }, { localMapFile: 'res://maps/lost.map' }] } }, async () => {
      expect(words(await page('game/scenes/by-uid.tscn'))).toBe('Map nodes name 2 paths that no file of this Godot project has.')
    })
    expect(asScene(r).unresolved.every((u) => u.count === 1)).toBe(true)
  })

  it('heads a section with no link in it by what it is about, never by "Built …"', async () => {
    const base = { kind: 'func-godot' as const, uid: 'uid://a', inProject: true, resPath: 'res://a.map', scenes: [] }
    expect(mapLinksView({ ...base, unknownScenes: 0, incomplete: false })!.heading).toBe('Godot scenes')
    expect(mapLinksView({ ...base, unknownScenes: 2, incomplete: true })!.heading).toBe('Godot scenes')
    expect(mapLinksView({ kind: 'import-unreadable' })!.heading).toBe('Godot scenes')
    expect(sceneLinksView({ kind: 'unknown', reason: 'scene-not-analyzed' })!.heading).toBe('Godot maps')
    expect((await page('game/scenes/missing.tscn'))!.heading).toBe('Godot maps')
    expect((await page(MAP, sourceId, { totalMs: 0 }))!.heading).toBe('Godot scenes')
    expect((await page('game/scenes/by-uid.tscn', sourceId, { totalMs: 0 }))!.heading).toBe('Godot maps')
  })

  it('says that scenes could not be checked', () => {
    const base = { kind: 'func-godot' as const, uid: 'uid://a', inProject: true, resPath: 'res://a.map', scenes: [] }
    expect(mapLinksView({ ...base, unknownScenes: 1, incomplete: true })!.notes[0]).toBe(
      'Unknown whether a scene is built from this map: 1 scene of this Godot project could not be checked (not analyzed yet, out of date or unreadable).',
    )
    expect(mapLinksView({ ...base, unknownScenes: 2, incomplete: true })!.notes[0]).toContain('2 scenes of this Godot project could not be checked (')
  })

  it('lists a bounded number of links and says how many more there are', () => {
    const scenes = Array.from({ length: QUAKE_LINKS.listed + 7 }, (_, i) => ({ fileRecordId: i + 1, relPath: `s/${String(i).padStart(3, '0')}.tscn`, nodes: [] }))
    const view = mapLinksView({ kind: 'func-godot', uid: null, inProject: true, resPath: 'res://a.map', scenes, unknownScenes: 0, incomplete: false })!
    expect(view.links).toHaveLength(QUAKE_LINKS.listed)
    expect(view.more).toBe(7)
  })

  it('out of time, it says the search stopped: the page still gets an answer', async () => {
    for (const rel of [MAP, 'game/scenes/by-uid.tscn']) {
      const view = await page(rel, sourceId, { totalMs: 0 })
      expect(words(view)).toContain('took too long')
      expect(view!.links).toEqual([])
    }
  })

  it('keeps the links found before the time ran out', async () => {
    // The scene search reads one scene at a time, and the clock runs out after a few.
    let looks = 0
    const view = await quakeLinks(payload, (await fileDoc(MAP)) as never, access, {
      pageSize: 1,
      clock: () => async () => {
        if (++looks > 8) throw Object.assign(new Error('late'), { name: 'LookupTimeoutError' })
      },
    })
    expect(view!.links.length).toBeGreaterThan(0)
    expect(view!.links.length).toBeLessThan(LINKED_TO_LEVEL.length)
    expect(words(view)).toContain('took too long')
    expect(words(view)).toContain('may be more')
  })

  it('ends a lookup that never answers', async () => {
    const stuck: FileAccess = { ...access, resolveSiblings: () => new Promise<never>(() => {}) }
    const started = Date.now()
    const view = await quakeLinks(payload, (await fileDoc('game/scenes/by-uid.tscn')) as never, stuck, { totalMs: 300 })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(words(view)).toContain('took too long')
  })

  it('answers the page even while a folder never finishes opening', async () => {
    const mount = vi.spyOn(localAdapter, 'mount').mockImplementation(() => new Promise<never>(() => {}))
    try {
      const file = (await fileDoc('game/scenes/by-uid.tscn')) as never
      const started = Date.now()
      const view = await getFilePageQuakeLinks(payload, file)
      expect(Date.now() - started).toBeLessThan(QUAKE_LINKS.totalMs + 2000)
      expect(words(view)).toContain('took too long')
    } finally {
      mount.mockRestore()
    }
  }, 12_000)

  it('a failure never breaks the page, and its words hold no path', async () => {
    const broken = new Proxy(access, {
      get: (target, name) =>
        name === 'close'
          ? target.close
          : () => {
              throw new Error('C:/Users/nobody/secret is on fire')
            },
    })
    for (const rel of [MAP, 'game/scenes/by-uid.tscn']) {
      const view = await quakeLinks(payload, (await fileDoc(rel)) as never, broken)
      expect(words(view)).toContain('could not')
      expect(JSON.stringify(view)).not.toContain('nobody')
    }
  })

  it('uses a FileAccess of its own, never the process-wide one', async () => {
    const G = globalThis as { __ggFileAccess?: unknown }
    const before = G.__ggFileAccess
    G.__ggFileAccess = undefined
    try {
      expect(links(await getFilePageQuakeLinks(payload, (await fileDoc(MAP)) as never))).toEqual(LINKED_TO_LEVEL)
      expect(G.__ggFileAccess).toBeUndefined()
    } finally {
      G.__ggFileAccess = before
    }
  })

  it('asks nothing about a file that is neither a map nor a scene, or is not present', async () => {
    const counter = { queries: 0 }
    const doc = await fileDoc(MAP)
    expect(await quakeLinks(counting(counter), { ...doc, ext: 'png', name: 'a.png' } as never, access)).toBeNull()
    expect(await quakeLinks(counting(counter), { ...doc, status: 'missing' } as never, access)).toBeNull()
    expect(await quakeLinks(counting(counter), { ...doc, class: 'code' } as never, access)).toBeNull()
    expect(counter.queries).toBe(0)
  })

  it('is what the file page shows', () => {
    const source = fs.readFileSync(path.resolve('src/app/(frontend)/files/[id]/page.tsx'), 'utf8')
    expect(source).toContain('getFilePageWithLinks(payload, file)')
    expect(source).toContain('<QuakeLinks view={links.view} />')
    expect(source).toContain('<QuakeLinksLoader key={id} fileId={id} finding={links.finding} revision={linksRevision(file.checksum, metadata.docs)} />')
    // The page never runs or waits for the lookup itself: the browser asks for it once it has the page,
    // so it also cannot take time from the preview's search.
    expect(source).not.toMatch(/getFilePageQuakeLinks|quakeLinks\(|findFuncGodot/)
    expect(source).not.toContain('sharedFileAccess')
  })
})

describe('the file page: one search of the Godot project', () => {
  /** A payload that keeps what was asked of it. */
  function recording(log: { collection: string; where: string }[]): Payload {
    return new Proxy(payload, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (typeof value !== 'function') return value
        const bound = (value as (a: unknown) => unknown).bind(target)
        if (name !== 'find') return bound
        return (args: { collection: string; where?: unknown }) => (log.push({ collection: args.collection, where: JSON.stringify(args.where ?? {}) }), bound(args))
      },
    })
  }
  /** Scans of the project's scenes that were started: the first page of each. */
  const sceneScans = (log: { collection: string; where: string }[]) => log.filter((q) => q.collection === 'files' && q.where.includes('"ext":{"equals":"tscn"}') && !q.where.includes('greater_than')).length
  const markerQueries = (log: { collection: string; where: string }[]) => log.filter((q) => q.collection === 'files' && q.where.includes('"name":{"like":"project.godot"}')).length

  it('a FuncGodot map page with texture names scans the scenes exactly once, and has its links at once', async () => {
    const log: { collection: string; where: string }[] = []
    const { source, links } = await getFilePageWithLinks(recording(log), (await fileDoc(MAP)) as never)
    expect(source?.kind).toBe('quake-map')
    expect(links && 'view' in links ? links.view.links.map((l) => l.relPath) : links).toEqual(LINKED_TO_LEVEL)
    expect(sceneScans(log)).toBe(1)
    expect(markerQueries(log)).toBe(1)
  })

  /** What the browser does when the page says so: it asks the route. */
  const ask = async (id: string | number, from: Payload = payload) => {
    const response = await handleQuakeLinks(from, String(id))
    return { status: response.status, headers: response.headers, body: (await response.json()) as { view?: QuakeLinksView | null; error?: string } }
  }

  it("searches again, from the route, when the preview's search failed", async () => {
    let failed = false
    const failingOnce = new Proxy(payload, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (typeof value !== 'function') return value
        const bound = (value as (a: unknown) => unknown).bind(target)
        if (name !== 'find') return bound
        return (args: { collection: string; where?: unknown }) => {
          if (!failed && JSON.stringify(args.where ?? {}).includes('"ext":{"equals":"tscn"}')) {
            failed = true
            return Promise.reject(new Error('busy'))
          }
          return bound(args)
        }
      },
    })
    const doc = await fileDoc(MAP)
    const { links } = await getFilePageWithLinks(failingOnce, doc as never)
    expect(failed).toBe(true)
    expect(links).toEqual({ finding: 'scenes' })
    expect((await ask(doc.id)).body.view!.links.map((l) => l.relPath)).toEqual(LINKED_TO_LEVEL)
  })

  it('does not search on the page when the preview did not: a scene is asked about afterwards', async () => {
    const log: { collection: string; where: string }[] = []
    const { links } = await getFilePageWithLinks(recording(log), (await fileDoc('game/scenes/by-uid.tscn')) as never)
    expect(links).toEqual({ finding: 'maps' })
    // No .map.import and no project.godot was looked for: the page did not run the lookup.
    expect(log.filter((q) => q.where.includes('.map.import') || q.where.includes('project.godot'))).toEqual([])
  })

  const pending = async (rel: string) => filePageQuakeLinks(payload, (await fileDoc(rel)) as never, null)

  it.each([MAP, 'game/maps/copy_a.map', 'game/maps/Cafe\u0301/niv\u00e9.map', 'game/maps/Cased.map', 'game/maps/other.map'])('says it is looking for scenes where a .map.import is beside the map: %s', async (rel) => {
    expect(await pending(rel)).toEqual({ finding: 'scenes' })
  })

  it.each(['game/maps/plain.map', 'game/web/app.js.map', 'game/scenes/no-node.tscn', 'game/res.tres', 'game/project.godot'])('shows no placeholder for %s, which cannot have links', async (rel) => {
    expect(await pending(rel)).toBeNull()
  })

  it('asks one query to tell whether there can be links', async () => {
    for (const rel of [MAP, 'game/maps/plain.map', 'game/scenes/by-uid.tscn', 'game/scenes/no-node.tscn']) {
      const log: { collection: string; where: string }[] = []
      await filePageQuakeLinks(recording(log), (await fileDoc(rel)) as never, null)
      expect(log, rel).toHaveLength(1)
    }
  })

  it('still looks when a record cannot say: an import that could not be read, a scene row that is not current', async () => {
    await whileStatus(`${MAP}.import`, 'error', async () => expect(await pending(MAP)).toEqual({ finding: 'scenes' }))
    for (const data of [{ error: 'godot: broken' }, { checksum: 'sha256:00' }, { analyzerVersion: 1 }]) {
      await whileRow('game/scenes/no-node.tscn', data, async () => expect(await pending('game/scenes/no-node.tscn')).toEqual({ finding: 'maps' }))
    }
  })

  it('a failing check shows the placeholder and leaves the rest to the route, never a broken page', async () => {
    const broken = new Proxy(payload, {
      get: (target, name) => (name === 'find' ? () => Promise.reject(new Error('C:/Users/nobody/db is locked')) : Reflect.get(target, name)),
    })
    await expect(filePageQuakeLinks(broken, (await fileDoc(MAP)) as never, null)).resolves.toEqual({ finding: 'scenes' })
    const answer = await ask((await fileDoc(MAP)).id, broken)
    expect(answer.status).toBe(500)
    expect(answer.body).toEqual({ error: 'could not look for linked files' })
  })

  it('answers the route with the view, uncached, and refuses what is no file', async () => {
    const found = await ask((await fileDoc('game/scenes/by-uid.tscn')).id)
    expect(found.status).toBe(200)
    expect(found.headers.get('cache-control')).toBe('no-store')
    expect(found.headers.get('x-content-type-options')).toBe('nosniff')
    expect(found.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    expect(found.body.view!.links.map((l) => l.relPath)).toEqual([MAP])
    expect(JSON.stringify(found.body)).not.toContain(path.basename(env.base))
    expect((await ask((await fileDoc('game/project.godot')).id)).body).toEqual({ view: null })
    for (const bad of ['abc', '1.5', '-1', '999999999', '1'.repeat(40)]) {
      const refused = await handleQuakeLinks(payload, bad)
      expect(refused.status, bad).toBe(404)
      expect(await refused.json()).toEqual({ error: 'not found' })
    }
  })

  it('has a read-only route', () => {
    const route = fs.readFileSync(path.resolve('src/app/(frontend)/files/[id]/quake-links/route.ts'), 'utf8')
    expect(route).toContain('handleQuakeLinks(payload, id)')
    expect(route).toContain("export const dynamic = 'force-dynamic'")
    expect([...route.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1])).toEqual(['GET'])
    expect(route).not.toContain('sharedFileAccess')
  })
})

describe('how many queries', () => {
  /** Queries of one lookup, with file access that counts too. */
  async function measure(run: (deps: { payload: Payload; access: FileAccess }) => Promise<unknown>): Promise<number> {
    const counter = { queries: 0 }
    const counted = counting(counter)
    const own = createFileAccess({ payload: counted, adapter: localAdapter })
    try {
      await run({ payload: counted, access: own })
    } finally {
      await own.close()
    }
    return counter.queries
  }

  it('grow with the imports read, not with the scenes of the project', async () => {
    const byPath = (await fileDoc('game/scenes/by-path.tscn')).id
    const dup = (await fileDoc('game/scenes/dup.tscn')).id
    const plain = (await fileDoc('game/scenes/no-node.tscn')).id
    const map = (await fileDoc(MAP)).id
    const counts = {
      noMapNode: await measure((deps) => findFuncGodotMaps(deps, plain)),
      byPath: await measure((deps) => findFuncGodotMaps(deps, byPath)),
      byUid: await measure((deps) => findFuncGodotMaps(deps, dup)),
      forward: await measure((deps) => findFuncGodotScenes(deps, map)),
    }
    console.log('queries on the fixture:', JSON.stringify(counts))
    expect(counts.noMapNode).toBe(2)
    expect(counts.byPath).toBeLessThanOrEqual(10)
    // One or two queries for each import of this project. The maps with a differently cased import and
    // with mixed Unicode forms took it from 12 to 16, two each.
    expect(counts.byUid).toBeLessThanOrEqual(16)
  })
})
