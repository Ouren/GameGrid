/**
 * Which Godot scenes were built from a FuncGodot map (docs/engines/quake.md §2.9): the pure rules,
 * then end to end with the real indexer, the default analyzers and FileAccess on files we write.
 */
import fs from 'fs'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import type { AnalysisDeps } from '@/analysis'
import { findFuncGodotScenes, type FuncGodotJoin } from '@/analysis/quakeFuncGodot'
import { MAP_IMPORT_MAX_BYTES, matchSceneRow, parseMapImport, type FuncGodotSceneRow } from '@/engine/quake/funcgodot'
import { createIndexer } from '@/indexer'
import { effectiveTags, setTagOverride, toStorageSource } from '@/model'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import type { FileAccess } from '@/storage/fileAccess'

import { simpleMap } from '../helpers/fixturesQuake'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

const importText = (uid: string, importer = 'func_godot.map') =>
  `[remap]\n\nimporter="${importer}"\ntype="Resource"\nuid="${uid}"\npath="res://.godot/imported/x.res"\n\n[deps]\n\nsource_file="res://maps/x.map"\n\n[params]\n\n`

describe('parseMapImport', () => {
  it('reads the uid of a func_godot import, with CRLF and a BOM too', () => {
    expect(parseMapImport(importText('uid://abc'))).toEqual({ kind: 'func-godot', uid: 'uid://abc' })
    expect(parseMapImport('\ufeff' + importText('uid://abc').replaceAll('\n', '\r\n'))).toEqual({ kind: 'func-godot', uid: 'uid://abc' })
    expect(parseMapImport('[remap]\n importer = "func_godot.map" \n')).toEqual({ kind: 'func-godot', uid: null })
  })

  it('drops a uid that is not well formed', () => {
    for (const bad of ['C:/Users/x', 'uid://', 'uid://a/b', 'uid://' + 'a'.repeat(50), 'res://a']) {
      expect(parseMapImport(importText(bad))).toEqual({ kind: 'func-godot', uid: null })
    }
  })

  it.each([
    ['another importer', importText('uid://abc', 'texture')],
    ['no importer', '[remap]\nuid="uid://abc"\n'],
    ['the importer outside [remap]', '[params]\nimporter="func_godot.map"\n'],
    ['the importer in a second [remap]', '[remap]\nuid="uid://a"\n[deps]\n[remap]\nimporter="func_godot.map"\n'],
    ['an unquoted importer', '[remap]\nimporter=func_godot.map\n'],
    ['a later invalid importer', '[remap]\nimporter="func_godot.map"\nimporter=5\n'],
    ['a commented importer', '[remap]\n;importer="func_godot.map"\n'],
    ['nothing', ''],
    ['not INI at all', '{"importer": "func_godot.map"}'],
  ])('says no for %s', (_label, text) => {
    expect(parseMapImport(text)).toEqual({ kind: 'not-func-godot' })
  })

  it('the last duplicate wins', () => {
    expect(parseMapImport('[remap]\nimporter="x"\nimporter="func_godot.map"\nuid="uid://a"\nuid="uid://b"\n')).toEqual({ kind: 'func-godot', uid: 'uid://b' })
    expect(parseMapImport('[remap]\nimporter="func_godot.map"\nuid="uid://a"\nuid="nope"\n')).toEqual({ kind: 'func-godot', uid: null })
  })

  it('refuses text over its size limit', () => {
    expect(parseMapImport(importText('uid://abc') + ' '.repeat(MAP_IMPORT_MAX_BYTES))).toEqual({ kind: 'too-large' })
  })

  it('returns a defined result, quickly, for seeded noise', () => {
    let seed = 91
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const pieces = ['[remap]', '[', ']', '=', '"', '\\', '\n', '\r', ' ', '\t', ';', 'importer', 'uid', 'func_godot.map', 'uid://abc', '__proto__', 'constructor', '\u0000']
    const seen = new Set<string>()
    for (let n = 0; n < 500; n++) {
      let text = n % 2 ? importText('uid://abc') : ''
      for (let k = 0, mutations = 1 + (n % 40); k < mutations; k++) {
        const at = Math.floor(rnd() * (text.length + 1))
        const piece = pieces[Math.floor(rnd() * pieces.length)]!
        text = rnd() < 0.7 ? text.slice(0, at) + piece + text.slice(at) : text.slice(0, at) + text.slice(at + 3)
      }
      const result = parseMapImport(text)
      seen.add(result.kind)
      if (result.kind === 'func-godot' && result.uid !== null) expect(result.uid).toMatch(/^uid:\/\/[A-Za-z0-9]{1,32}$/)
    }
    expect([...seen].sort()).toEqual(['func-godot', 'not-func-godot'])
    const started = Date.now()
    for (const hostile of ['[remap]\nimporter="' + ' '.repeat(60_000), '[remap]\n' + '= '.repeat(30_000), '['.repeat(65_000), '\n'.repeat(65_000), '[remap]\n' + 'a'.repeat(64_000) + '=']) {
      parseMapImport(hostile)
    }
    expect(Date.now() - started).toBeLessThan(1000)
  })
})

describe('matchSceneRow', () => {
  const MAP = { uid: 'uid://lvl', resPath: 'res://maps/my level 100%.map' }
  const row = (mapNodes: unknown, extra: Partial<FuncGodotSceneRow> = {}): FuncGodotSceneRow => ({ analyzerVersion: 2, data: { kind: 'scene', mapNodes }, ...extra })
  const linked = (nodes: unknown) => {
    const m = matchSceneRow(MAP, row(nodes))
    if (m.state !== 'known') throw new Error('unknown')
    return m
  }
  const names = (nodes: unknown) => linked(nodes).nodes.map((n) => n.name)

  it('matches local_map_file by uid or by res:// path, with % and spaces taken literally', () => {
    expect(names([{ name: 'a', localMapFile: 'uid://lvl' }, { name: 'b', localMapFile: 'res://maps/my level 100%.map' }, { name: 'c', localMapFile: 'res://maps//./my level 100%.map' }])).toEqual(['a', 'b', 'c'])
    expect(names([{ name: 'd', localMapFile: 'res://maps/my%20level%20100%25.map' }, { name: 'e', localMapFile: 'res://maps/My level 100%.map' }, { name: 'f', localMapFile: 'uid://other' }])).toEqual([])
  })

  it('matches only the kept global_map_file when there is one', () => {
    expect(linked([{ name: 'a', localMapFile: 'uid://lvl', globalMapFile: 'res://maps/other.map' }])).toMatchObject({ nodes: [], incomplete: false })
    const m = linked([{ name: 'b', localMapFile: 'uid://other', globalMapFile: 'uid://lvl', unusable: true }])
    expect(m.nodes).toMatchObject([{ name: 'b', matchedBy: 'global_map_file' }])
  })

  it.each([{ globalOverride: true }, { unusable: true }])('does not trust local_map_file with %o, and says the answer may be incomplete', (flag) => {
    expect(linked([{ name: 'a', localMapFile: 'uid://lvl', ...flag }])).toEqual({ state: 'known', nodes: [], incomplete: true })
  })

  it('never joins on a node name', () => {
    expect(names([{ name: 'uid://lvl' }, { name: 'res://maps/my level 100%.map', localMapFile: 'uid://x' }])).toEqual([])
  })

  it('has no res:// path or uid to match when the map has none', () => {
    const m = matchSceneRow({ uid: null, resPath: MAP.resPath }, row([{ name: 'a', localMapFile: 'uid://lvl' }]))
    expect(m).toMatchObject({ state: 'known', nodes: [] })
    expect(matchSceneRow({ uid: 'uid://lvl', resPath: null }, row([{ name: 'a', localMapFile: MAP.resPath }]))).toMatchObject({ nodes: [] })
  })

  it('says incomplete when a node refers by uid and the map has no uid to compare it with', () => {
    const noUid = { uid: null, resPath: MAP.resPath }
    expect(matchSceneRow(noUid, row([{ name: 'a', localMapFile: 'uid://lvl' }]))).toEqual({ state: 'known', nodes: [], incomplete: true })
    expect(matchSceneRow(noUid, row([{ name: 'a', localMapFile: 'res://maps/other.map', globalMapFile: 'uid://x' }]))).toMatchObject({ incomplete: true })
    // A path can still be compared, and a map with a uid has answered for any other uid.
    expect(matchSceneRow(noUid, row([{ name: 'a', localMapFile: 'res://maps/other.map' }]))).toMatchObject({ incomplete: false })
    expect(matchSceneRow(MAP, row([{ name: 'a', localMapFile: 'uid://other' }]))).toMatchObject({ incomplete: false })
  })

  it('carries what the node says about its settings', () => {
    const [a, b, c] = linked([
      { name: 'a', localMapFile: 'uid://lvl', settingsPath: 'res://s.tres', settingsFileRecordId: 7 },
      { name: 'b', localMapFile: 'uid://lvl', settingsUnresolved: true },
      { name: 'c', localMapFile: 'uid://lvl' },
    ]).nodes
    expect(a).toEqual({ name: 'a', matchedBy: 'local_map_file', settingsNamed: true, settingsPath: 'res://s.tres', settingsFileRecordId: 7 })
    expect(b).toEqual({ name: 'b', matchedBy: 'local_map_file', settingsNamed: true })
    expect(c).toEqual({ name: 'c', matchedBy: 'local_map_file', settingsNamed: false })
  })

  it('calls a version 1 row, a failed row and a row without data unknown', () => {
    const nodes = [{ name: 'a', localMapFile: 'uid://lvl' }]
    expect(matchSceneRow(MAP, row(nodes, { analyzerVersion: 1 }))).toEqual({ state: 'unknown' })
    expect(matchSceneRow(MAP, row(nodes, { error: 'godot: broken' }))).toEqual({ state: 'unknown' })
    expect(matchSceneRow(MAP, { analyzerVersion: 2, data: null })).toEqual({ state: 'unknown' })
  })

  it('says a cut list may be incomplete', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => ({ name: `n${i}`, localMapFile: 'uid://x' }))
    expect(matchSceneRow(MAP, { analyzerVersion: 2, data: { mapNodes: hundred, truncated: true } })).toMatchObject({ incomplete: true })
    expect(matchSceneRow(MAP, { analyzerVersion: 2, data: { mapNodes: hundred } })).toMatchObject({ incomplete: false })
    expect(matchSceneRow(MAP, { analyzerVersion: 2, data: { truncated: true } })).toMatchObject({ nodes: [], incomplete: false })
  })

  it('survives data of any shape', () => {
    for (const data of [{}, { mapNodes: 'x' }, { mapNodes: [null, 5, 'a', [], { name: 5, localMapFile: {} }] }, { mapNodes: [{ localMapFile: 'uid://lvl' }] }, [], 'text', 5]) {
      expect(() => matchSceneRow(MAP, { analyzerVersion: 2, data })).not.toThrow()
    }
  })
})

// ------------------------------------------------------------------ end to end

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
  delete(a: Record<string, unknown>): Promise<unknown>
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let env: Env
let otherEnv: Env
let cacheDir: string
let sourceId: string
let otherSourceId: string
let access: FileAccess
let deps: AnalysisDeps
/** relPath of every file whose bytes were asked for. */
const read: string[] = []

const MAP_REL = 'game/maps/my level 100% #1.map'
const MAP_RES = 'res://maps/my level 100% #1.map'
const MARKER = 'SECRET_ABSOLUTE_PATH_funcgodot_5b8e'
const SETTINGS = '[gd_resource type="Resource" script_class="FuncGodotMapSettings" format=3]\n[resource]\nbase_texture_dir = "res://textures"\n'

const scene = (lines: string[], settings = 'fg/settings.tres', name = 'FuncGodotMap') =>
  `[gd_scene format=3]\n[ext_resource type="Script" path="res://addons/func_godot/map.gd" id="1_s"]\n[ext_resource type="Resource" path="res://${settings}" id="2_set"]\n` +
  `[node name="${name}" type="Node3D"]\nscript = ExtResource("1_s")\n${lines.join('\n')}\nmap_settings = ExtResource("2_set")\n`

const FILES: Record<string, string> = {
  'game/project.godot': 'config_version=5\n',
  'game/addons/func_godot/map.gd': 'extends Node3D\n',
  'game/fg/settings.tres': SETTINGS,
  'game/fg/second.tres': SETTINGS,
  [MAP_REL]: simpleMap(),
  [`${MAP_REL}.import`]: importText('uid://lvl'),
  'game/maps/plain.map': simpleMap(),
  'game/maps/other-importer.map': simpleMap(),
  'game/maps/other-importer.map.import': importText('uid://oth', 'something.else'),
  'game/maps/huge-import.map': simpleMap(),
  'game/maps/huge-import.map.import': importText('uid://big') + ';'.repeat(MAP_IMPORT_MAX_BYTES),
  'game/web/app.js.map': simpleMap(),
  'game/web/app.js.map.import': importText('uid://js'),
  'game/scenes/by-uid.tscn': scene(['local_map_file = "uid://lvl"']),
  'game/scenes/by-path.tscn': scene([`local_map_file = "${MAP_RES}"`], 'fg/second.tres'),
  'game/scenes/by-global.tscn': scene(['local_map_file = "uid://zzz"', `global_map_file = "${MAP_RES}"`]),
  'game/scenes/same-name.tscn': scene(['local_map_file = "uid://zzz"'], 'fg/settings.tres', 'my level 100% #1'),
  'game/scenes/plain.tscn': '[gd_scene format=3]\n[node name="a" type="Node"]\n',
  // Another Godot project inside the first one: its res:// is its own.
  'game/sub/project.godot': 'config_version=5\n',
  'game/sub/scenes/foreign.tscn': scene(['local_map_file = "uid://lvl"']),
  // No project.godot above.
  'loose/loose.map': simpleMap(),
  'loose/loose.map.import': importText('uid://loose'),
  'loose/loose.tscn': scene(['local_map_file = "uid://loose"']),
}

const OTHER_FILES: Record<string, string> = {
  'game/project.godot': 'config_version=5\n',
  'game/fg/settings.tres': SETTINGS,
  'game/scenes/other-source.tscn': scene(['local_map_file = "uid://lvl"']),
}

function write(root: string, rel: string, text: string) {
  const abs = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

async function scan(id: string) {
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
const godotRow = async (relPath: string) =>
  (await L.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: String((await fileDoc(relPath)).id) } }, { analyzer: { equals: 'godot' } }] }, limit: 1, depth: 0 })).docs[0]!
const setRow = async (relPath: string, data: Record<string, unknown>) => L.update({ collection: 'file-metadata', id: (await godotRow(relPath)).id, data, depth: 0 })

async function join(relPath = MAP_REL, options: Parameters<typeof findFuncGodotScenes>[2] = {}) {
  return findFuncGodotScenes({ payload, access }, (await fileDoc(relPath)).id, options)
}
type Linked = Extract<FuncGodotJoin, { kind: 'func-godot' }>
const funcGodot = (r: FuncGodotJoin): Linked => {
  if (r.kind !== 'func-godot') throw new Error('expected a FuncGodot map')
  return r
}
const sceneNames = async (r: FuncGodotJoin) =>
  Promise.all(funcGodot(r).scenes.map(async (s) => String((await L.findByID({ collection: 'files', id: s.fileRecordId, depth: 0 })).relPath))).then((l) => l.sort())
const settingsOf = async (r: FuncGodotJoin, relPath: string) => {
  const id = String((await fileDoc(relPath)).id)
  return funcGodot(r).scenes.find((s) => String(s.fileRecordId) === id)!.nodes[0]!.settings
}

const LINKED = ['game/scenes/by-global.tscn', 'game/scenes/by-path.tscn', 'game/scenes/by-uid.tscn']

const previousDir = process.env.GG_WORKER_DIR

beforeAll(async () => {
  delete process.env.GG_WORKER_DIR
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
  env = makeEnv('funcgodot')
  otherEnv = makeEnv('funcgodot-other')
  cacheDir = path.join(env.base, 'cache')
  for (const [rel, text] of Object.entries(FILES)) write(env.root, rel, text)
  for (const [rel, text] of Object.entries(OTHER_FILES)) write(otherEnv.root, rel, text)
  const create = async (e: Env) =>
    String((await L.create({ collection: 'folder-sources', data: { name: e.sourceId, mappings: { [process.platform]: e.root }, caseSensitive: 'auto' } })).id)
  sourceId = await create(env)
  otherSourceId = await create(otherEnv)
  await scan(sourceId)
  await scan(otherSourceId)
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
  deps = { payload, access, cache: createCacheStore({ dir: cacheDir }), analyzers: defaultAnalyzers }
  await analyzePending(deps, { sourceId })
  await analyzePending(deps, { sourceId: otherSourceId })
}, 180_000)

afterAll(async () => {
  await access?.close()
  await closePayload?.()
  env?.cleanup()
  otherEnv?.cleanup()
  if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
})

describe('findFuncGodotScenes', () => {
  it('never read a code file, in analysis either', () => {
    expect(read.length).toBeGreaterThan(0)
    expect(read.filter((rel) => rel.endsWith('.gd'))).toEqual([])
  })

  it('returns every scene of the same project that builds the map, and nothing else', async () => {
    read.length = 0
    const r = funcGodot(await join())
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(r).toMatchObject({ uid: 'uid://lvl', resPath: MAP_RES, inProject: true, incomplete: false, unknownScenes: 0 })
    expect(await settingsOf(r, 'game/scenes/by-uid.tscn')).toEqual({ state: 'resolved', fileRecordId: (await fileDoc('game/fg/settings.tres')).id })
    expect(await settingsOf(r, 'game/scenes/by-path.tscn')).toEqual({ state: 'resolved', fileRecordId: (await fileDoc('game/fg/second.tres')).id })
    // The only bytes asked for are the map's import file: not the map, a scene or a script.
    expect(read).toEqual([`${MAP_REL}.import`])
  })

  it('asks for the map\'s own project only once, not for every scene folder', async () => {
    let asked = 0
    const counting: FileAccess = {
      ...access,
      resolveSiblings: (id, refs) => {
        asked++
        return access.resolveSiblings(id, refs)
      },
    }
    const r = await findFuncGodotScenes({ payload, access: counting }, (await fileDoc(MAP_REL)).id)
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(asked).toBe(1)
  })

  it('runs its checkpoint between pages, and stops when the checkpoint throws', async () => {
    let calls = 0
    await join(MAP_REL, { pageSize: 1, checkpoint: async () => void calls++ })
    expect(calls).toBeGreaterThan(3)
    await expect(
      join(MAP_REL, {
        checkpoint: async () => {
          throw new Error('out of time')
        },
      }),
    ).rejects.toThrow('out of time')
  })

  it('gives the same answer one scene at a time', async () => {
    const r = await join(MAP_REL, { pageSize: 1 })
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(funcGodot(r).incomplete).toBe(false)
  })

  it.each(['game/maps/plain.map', 'game/maps/other-importer.map', 'game/maps/huge-import.map'])('says %s is not a FuncGodot map', async (rel) => {
    expect(await join(rel)).toEqual({ kind: 'not-func-godot' })
  })

  it('does not touch anything beside a map named after a code file', async () => {
    read.length = 0
    expect(await join('game/web/app.js.map')).toEqual({ kind: 'not-func-godot' })
    expect(read).toEqual([])
  })

  it('says so for a record that is no map', async () => {
    expect(await join('game/scenes/plain.tscn')).toEqual({ kind: 'not-func-godot' })
  })

  it('links nothing for a map with no Godot project above it', async () => {
    expect(await join('loose/loose.map')).toEqual({ kind: 'func-godot', uid: 'uid://loose', inProject: false, resPath: null, scenes: [], incomplete: false, unknownScenes: 0 })
  })

  it('reads the import file as it is now, not as it was indexed', async () => {
    const rel = `${MAP_REL}.import`
    try {
      write(env.root, rel, importText('uid://lvl', 'changed.since'))
      expect(await join()).toEqual({ kind: 'not-func-godot' })
    } finally {
      write(env.root, rel, importText('uid://lvl'))
    }
  })

  it('can be cancelled', async () => {
    await expect(join(MAP_REL, { signal: AbortSignal.abort() })).rejects.toThrow()
  })

  it('calls a scene with no row, a failed row or an out-of-date row unknown, not unlinked', async () => {
    const original = await godotRow('game/scenes/by-uid.tscn')
    const expectUnknown = async () => {
      const r = funcGodot(await join())
      expect(await sceneNames(r)).toEqual(LINKED.filter((n) => n !== 'game/scenes/by-uid.tscn'))
      expect(r).toMatchObject({ incomplete: true, unknownScenes: 1 })
    }
    await setRow('game/scenes/by-uid.tscn', { error: 'godot: could not be parsed' })
    await expectUnknown()
    await setRow('game/scenes/by-uid.tscn', { error: null, checksum: 'sha256:00' })
    await expectUnknown()
    await setRow('game/scenes/by-uid.tscn', { checksum: original.checksum })
    await L.delete({ collection: 'file-metadata', id: original.id })
    await expectUnknown()
    await analyzePending(deps, { sourceId })
    expect(funcGodot(await join()).incomplete).toBe(false)
  })

  it('analyses a version 1 row again, and the user tag overrides stay', async () => {
    const rel = 'game/scenes/by-uid.tscn'
    const target = { relationTo: 'files' as const, value: (await fileDoc(rel)).id }
    await setTagOverride(payload, target, 'godot-scene', 'remove')
    await setTagOverride(payload, target, 'my-level', 'add')
    await setRow(rel, { analyzerVersion: 1, data: { kind: 'scene' } })
    expect(funcGodot(await join())).toMatchObject({ incomplete: true, unknownScenes: 1 })

    await analyzePending(deps, { sourceId })

    expect(await godotRow(rel)).toMatchObject({ analyzerVersion: 10, error: null })
    expect((await effectiveTags(payload, target)).map((t) => t.name).sort()).toEqual(['godot', 'my-level'])
    const r = await join()
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(funcGodot(r).incomplete).toBe(false)
  })

  it('does not follow a settings id that points into another folder source', async () => {
    const rel = 'game/scenes/by-uid.tscn'
    const original = (await godotRow(rel)).data as { mapNodes: Record<string, unknown>[] }
    const foreign = (await fileDoc('game/fg/settings.tres', otherSourceId)).id
    for (const id of [foreign, 999_999_999, 'not-an-id']) {
      await setRow(rel, { data: { ...original, mapNodes: [{ ...original.mapNodes[0], settingsFileRecordId: id }] } })
      expect(await settingsOf(await join(), rel)).toEqual({ state: 'unresolved' })
    }
    await setRow(rel, { data: original })
  })

  it('checks a stored settings id again: a settings file that has gone is unresolved', async () => {
    fs.rmSync(path.join(env.root, 'game', 'fg', 'second.tres'))
    await scan(sourceId)
    const gone = await fileDoc('game/fg/second.tres')
    expect(gone.status).not.toBe('present')
    const r = await join()
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(await settingsOf(r, 'game/scenes/by-path.tscn')).toEqual({ state: 'unresolved' })
    expect(await settingsOf(r, 'game/scenes/by-uid.tscn')).toMatchObject({ state: 'resolved' })
  })

  it('stores no absolute path anywhere in the row, and does not trust the local map beside it', async () => {
    const rel = 'game/scenes/overridden.tscn'
    write(env.root, rel, scene(['local_map_file = "uid://lvl"', `global_map_file = "C:/Users/${MARKER}/my.map"`]))
    await scan(sourceId)
    await analyzePending(deps, { sourceId })
    const row = await godotRow(rel)
    expect(JSON.stringify(row)).not.toContain(MARKER)
    expect((row.data as { mapNodes: unknown[] }).mapNodes).toMatchObject([{ globalOverride: true }])
    const r = funcGodot(await join())
    expect(await sceneNames(r)).toEqual(LINKED)
    expect(r).toMatchObject({ incomplete: true, unknownScenes: 0 })
  })

  /** Changes a file record for the length of `body`, as a scan that could not read the file would. */
  async function whileStatus(relPath: string, status: string, body: () => Promise<void>) {
    const doc = await fileDoc(relPath)
    await L.update({ collection: 'files', id: doc.id, data: { status }, depth: 0 })
    try {
      await body()
    } finally {
      await L.update({ collection: 'files', id: doc.id, data: { status: doc.status }, depth: 0 })
    }
  }

  it('a stored settings id that is now another file than the node names is unresolved', async () => {
    const rel = 'game/scenes/by-uid.tscn'
    const original = (await godotRow(rel)).data as { mapNodes: Record<string, unknown>[] }
    // The indexer keeps a record's id when its file is moved, and the scene is not analysed again.
    const elsewhere = (await fileDoc('game/scenes/plain.tscn')).id
    await setRow(rel, { data: { ...original, mapNodes: [{ ...original.mapNodes[0], settingsFileRecordId: elsewhere }] } })
    expect(await settingsOf(await join(), rel)).toEqual({ state: 'unresolved' })
    await setRow(rel, { data: { ...original, mapNodes: [{ ...original.mapNodes[0], settingsPath: undefined }] } })
    expect(await settingsOf(await join(), rel)).toEqual({ state: 'unresolved' })
    await setRow(rel, { data: original })
    expect(await settingsOf(await join(), rel)).toMatchObject({ state: 'resolved' })
  })

  it.each(['error', 'offline'])('a scene whose record is %s is unknown, not silently left out', async (status) => {
    await whileStatus('game/scenes/by-uid.tscn', status, async () => {
      const r = funcGodot(await join())
      expect(await sceneNames(r)).toEqual(LINKED.filter((n) => n !== 'game/scenes/by-uid.tscn'))
      expect(r).toMatchObject({ incomplete: true, unknownScenes: 1 })
    })
  })

  it.each(['error', 'offline'])('a nested project whose project.godot is %s still keeps its scenes to itself', async (status) => {
    await whileStatus('game/sub/project.godot', status, async () => {
      const r = funcGodot(await join())
      expect(await sceneNames(r)).not.toContain('game/sub/scenes/foreign.tscn')
      expect(r.incomplete).toBe(true)
    })
  })

  it('a scene that drops out of the index during the join makes no other scene be skipped', async () => {
    const before = await sceneNames(await join())
    let dropped: Doc | undefined
    const changing = new Proxy(payload, {
      get(target, name) {
        const value = Reflect.get(target, name) as unknown
        if (typeof value !== 'function') return value
        const bound = (value as (a: unknown) => Promise<{ docs: Doc[] }>).bind(target)
        if (name !== 'find') return bound
        return async (args: { collection: string; where?: unknown }) => {
          const found = await bound(args)
          if (!dropped && args.collection === 'files' && JSON.stringify(args.where).includes('tscn') && found.docs.length) {
            dropped = found.docs[0]
            await L.update({ collection: 'files', id: dropped!.id, data: { status: 'missing' }, depth: 0 })
          }
          return found
        }
      },
    })
    try {
      const r = await findFuncGodotScenes({ payload: changing, access }, (await fileDoc(MAP_REL)).id, { pageSize: 1 })
      const names = await sceneNames(r)
      for (const name of before) if (name !== String(dropped!.relPath)) expect(names).toContain(name)
    } finally {
      if (dropped) await L.update({ collection: 'files', id: dropped.id, data: { status: 'present' }, depth: 0 })
    }
  })

  it.each(['error', 'offline'])('a map whose own project.godot is %s, with no project above it, is not called unlinked', async (status) => {
    await whileStatus('game/project.godot', status, async () => {
      expect(await join()).toMatchObject({ kind: 'func-godot', inProject: false, scenes: [], incomplete: true })
    })
    // A map that has no project at all is a different thing: that answer is complete.
    expect(await join('loose/loose.map')).toMatchObject({ inProject: false, incomplete: false })
  })

  it.each(['error', 'offline'])('an import file whose record is %s is unknown, not "not a FuncGodot map"', async (status) => {
    await whileStatus(`${MAP_REL}.import`, status, async () => {
      expect(await join()).toEqual({ kind: 'import-unreadable' })
    })
    expect(await join('game/maps/plain.map')).toEqual({ kind: 'not-func-godot' })
  })

  it('without a usable uid for the map, a scene that refers by uid leaves the answer incomplete', async () => {
    const file = path.join(env.root, ...`${MAP_REL}.import`.split('/'))
    const original = fs.readFileSync(file)
    fs.writeFileSync(file, '[remap]\n\nimporter="func_godot.map"\n')
    try {
      const r = funcGodot(await join())
      expect(r.uid).toBeNull()
      expect(await sceneNames(r)).not.toContain('game/scenes/by-uid.tscn')
      expect(r.incomplete).toBe(true)
    } finally {
      fs.writeFileSync(file, original)
    }
  })
})
