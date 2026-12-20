/**
 * Godot references and keys (godot analyzer version 3, godot-sidecar analyzer): what the analyzers report for
 * synthetic projects, hostile text, the sidecar parser (with a seeded fuzz), and end to end through the runner
 * and the reference store: a moved file found by its uid, a case-only difference, a target that appears later,
 * hidden sidecars reaching their analyzer, no code file ever read, and a version bump keeping user tags.
 * Every fixture is made up here.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { analyzePending, defaultAnalyzers, runAnalysis } from '@/analysis'
import { godotAnalyzer } from '@/analysis/godot'
import { godotSidecarAnalyzer } from '@/analysis/godotSidecar'
import { godotFacts } from '@/components/app/godotFactsView'
import type { Analyzer, FileDoc } from '@/analysis/types'
import { EngineParseError } from '@/engine/errors'
import { parseImportRecord, parseUidFile, SIDECAR_MAX_BYTES } from '@/engine/godot/sidecar'
import { isGodotUid, isResPath } from '@/engine/quake/funcgodot'
import { createIndexer } from '@/indexer'
import { effectiveTags, setTagOverride, toStorageSource } from '@/model'
import { REFERENCE_LIMITS, relinkUnresolved, usesOf } from '@/model/references'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

import { pngBytes } from '../helpers/fixtures2d'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

// ------------------------------------------------------------------ in-memory access

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number, max?: number) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    const b = new TextEncoder().encode(files[p])
    return max === undefined ? b : b.subarray(0, max)
  })
  const access = {
    readBytes,
    openRead: vi.fn(),
    resolveSibling: async (id: string | number, ref: string) => {
      const rel = resolveRef([...ids].find(([, v]) => v === id)![0], ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, readBytes, docOf, ids }
}

const run = async (files: Record<string, string>, scene: string) => {
  const w = fakeAccess(files)
  return { ...(await godotAnalyzer.analyze({ file: w.docOf(scene), access: w.access })), w }
}

const SCENE = `[gd_scene load_steps=5 format=3 uid="uid://sceneown1"]

[ext_resource type="PackedScene" uid="uid://basescene" path="res://scenes/base.tscn" id="1_base"]
[ext_resource type="PackedScene" uid="uid://propscene" path="res://scenes/prop.tscn" id="2_prop"]
[ext_resource type="Script" path="res://scripts/hero.gd" id="3_scr"]
[ext_resource type="Texture2D" uid="uid://tex1" path="res://art/a%20b.png" id="4_tex"]
[ext_resource type="Texture2D" uid="uid://tex1" path="res://art/a%20b.png" id="5_tex"]
[ext_resource type="Texture2D" path="res://../outside.png" id="6_out"]
[ext_resource type="Texture2D" path="user://save.png" id="7_user"]

[node name="Root" instance=ExtResource("1_base")]
[node name="Prop" parent="." instance=ExtResource("2_prop")]
`

// ------------------------------------------------------------------ godot analyzer

describe('godot analyzer version 3: references and keys', () => {
  it('maps res:// into a nested project and gives each ext resource a kind', async () => {
    const r = await run({ 'game/project.godot': '', 'game/scenes/level.tscn': SCENE }, 'game/scenes/level.tscn')
    expect(godotAnalyzer.version).toBe(10)
    // A uid is unique in its Godot project: the key and the references to keys carry the project folder.
    expect(r.keys).toEqual([{ key: 'uid://sceneown1', scope: 'game' }])
    expect(r.references).toEqual([
      { kind: 'inherits', targetPath: 'game/scenes/base.tscn', targetKey: 'uid://basescene', scope: 'game' }, // the root node instances it
      { kind: 'instances', targetPath: 'game/scenes/prop.tscn', targetKey: 'uid://propscene', scope: 'game' },
      { kind: 'script', targetPath: 'game/scripts/hero.gd' },
      { kind: 'texture', targetPath: 'game/art/a%20b.png', targetKey: 'uid://tex1', scope: 'game' }, // '%' stays literal; the duplicate collapses
    ])
    const ext = r.metadata.extResources as { path: string; uid?: string }[]
    expect(ext[0]!.uid).toBe('uid://basescene')
    expect(ext[2]!.uid).toBeUndefined()
  })

  it('maps res:// in a top-level project; no project.godot gives keys only', async () => {
    const files = { 'project.godot': '', 'level.tscn': SCENE }
    const top = await run(files, 'level.tscn')
    expect(top.references).toContainEqual({ kind: 'texture', targetPath: 'art/a%20b.png', targetKey: 'uid://tex1' })
    const lone = await run({ 'x/level.tscn': SCENE }, 'x/level.tscn')
    expect(lone.references).toEqual([
      { kind: 'inherits', targetKey: 'uid://basescene' },
      { kind: 'instances', targetKey: 'uid://propscene' },
      { kind: 'texture', targetKey: 'uid://tex1' },
    ])
  })

  it('names kinds from the scene root only, and a duplicate id instances nothing', async () => {
    const text = `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://a.tscn" id="1"]
[ext_resource type="PackedScene" path="res://b.tscn" id="1"]
[ext_resource type="PackedScene" path="res://c.tscn" id="2"]
[node name="Root" type="Node"]
[node name="A" parent="." instance=ExtResource("1")]
[node name="C" parent="." instance=ExtResource("2")]
[node name="Z" parent="." instance=ExtResource("nope")]
`
    const r = await run({ 'project.godot': '', 'l.tscn': text }, 'l.tscn')
    expect(r.references).toEqual([
      { kind: 'uses', targetPath: 'a.tscn' },
      { kind: 'uses', targetPath: 'b.tscn' },
      { kind: 'instances', targetPath: 'c.tscn' },
    ])
  })

  it('survives hostile ext resources: nothing breaks, bad values give no path or key, a code path is never read', async () => {
    const long = 'a/'.repeat(5000)
    const text = `[gd_scene format=3 uid="uid://bad\u0001id"]
[ext_resource type="Texture2D" uid="uid://ok1" path="res://${long}x.png" id="1"]
[ext_resource type="Texture2D" uid="uid://look\u0001alike" path="res://nul\u0000.png" id="2"]
[ext_resource type="Texture2D" path="res://back\\slash.png" id="3"]
[ext_resource type="Texture2D" path="res://a/../../up.png" id="4"]
[ext_resource type="Script" path="res://scripts/../../evil.gd" id="5"]
[ext_resource type="Script" uid="uid://scr1" path="res://scripts/s.gd" id="6"]
[ext_resource type="Texture2D" path="res://./a//b/../c.png" id="7"]
[ext_resource type="Texture2D" path="C:/x.png" id="8"]
[node name="Root" type="Node"]
`
    const files = { 'project.godot': '', 'l.tscn': text, 'scripts/s.gd': 'GG_CODE_MARKER', 'evil.gd': 'GG_CODE_MARKER' }
    const r = await run(files, 'l.tscn')
    expect(r.keys).toEqual([])
    expect(r.references).toEqual([
      { kind: 'texture', targetKey: 'uid://ok1' }, // the path was too long to store: the key stays
      { kind: 'texture', targetPath: 'backslash.png' }, // the reader decodes the escape: no backslash is left in the path
      { kind: 'script', targetPath: 'scripts/s.gd', targetKey: 'uid://scr1' },
      { kind: 'texture', targetPath: 'a/c.png' },
    ])
    const ext = r.metadata.extResources as { uid?: string }[]
    expect(ext.map((e) => e.uid)).toEqual(['uid://ok1', undefined, undefined, undefined, undefined, 'uid://scr1', undefined, undefined])
  })

  it('never reads a script, a shader or any code file', async () => {
    const text = `[gd_scene format=3]
[ext_resource type="Script" path="res://a.gd" id="1"]
[ext_resource type="CSharpScript" path="res://b.cs" id="2"]
[ext_resource type="Shader" path="res://c.gdshader" id="3"]
[node name="Root" type="Node"]
`
    const r = await run({ 'project.godot': '', 'l.tscn': text, 'a.gd': 'x', 'b.cs': 'x', 'c.gdshader': 'x' }, 'l.tscn')
    expect((r.references ?? []).map((x) => x.kind)).toEqual(['script', 'script', 'shader']) // a shader is not a script
    expect(r.w.readBytes.mock.calls.map((c) => c[0])).toEqual([r.w.ids.get('l.tscn')])
    expect(r.w.access.openRead).not.toHaveBeenCalled()
  })

  it('says when the root node instances another scene, and only then', async () => {
    const base = { 'project.godot': '', 'a.tscn': '' }
    const head = '[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://a.tscn" id="1"]\n'
    const inherited = await run({ ...base, 'l.tscn': head + '[node name="R" instance=ExtResource("1")]\n' }, 'l.tscn')
    expect(inherited.metadata.rootInstancesScene).toBe(true)
    const plain = await run({ ...base, 'l.tscn': head + '[node name="R" type="Node"]\n[node name="C" parent="." instance=ExtResource("1")]\n' }, 'l.tscn')
    expect(plain.metadata.rootInstancesScene).toBeUndefined()
    const parented = await run({ ...base, 'l.tscn': head + '[node name="R" parent="." instance=ExtResource("1")]\n' }, 'l.tscn')
    expect(parented.metadata.rootInstancesScene).toBeUndefined()
  })

  it('caps the references of one file and says so', async () => {
    const n = REFERENCE_LIMITS.perFile + 5
    const lines = Array.from({ length: n }, (_, i) => `[ext_resource type="Texture2D" path="res://t/${i}.png" id="${i}"]`)
    const r = await run({ 'project.godot': '', 'l.tscn': `[gd_scene format=3]\n${lines.join('\n')}\n[node name="R" type="Node"]\n` }, 'l.tscn')
    expect(r.references).toHaveLength(REFERENCE_LIMITS.perFile)
    expect(r.metadata.truncated).toBe(true)
  })

  it('a resource file reports its own uid and its uses', async () => {
    const tres = `[gd_resource type="SpriteFrames" format=3 uid="uid://frames1"]\n[ext_resource type="Texture2D" uid="uid://tex9" path="res://art/h.png" id="1"]\n[resource]\n`
    const r = await run({ 'project.godot': '', 'f.tres': tres }, 'f.tres')
    expect(r.keys).toEqual([{ key: 'uid://frames1' }])
    expect(r.references).toEqual([{ kind: 'texture', targetPath: 'art/h.png', targetKey: 'uid://tex9' }])
  })

  it('tags has-mesh for every model format Godot imports, not only glTF', async () => {
    for (const model of ['hero.glb', 'hero.gltf', 'hero.fbx', 'hero.obj', 'hero.dae', 'hero.blend', 'HERO.FBX', 'hero.mesh', 'hero.res']) {
      const scene = `[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://models/${model}" id="1"]\n[node name="Root" type="Node"]\n`
      expect((await run({ 'project.godot': '', 'l.tscn': scene }, 'l.tscn')).tags, model).toContain('has-mesh')
    }
    for (const other of ['other.tscn', 'hero.fbx.import', 'hero.png', 'hero.fbxx']) {
      const scene = `[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://models/${other}" id="1"]\n[node name="Root" type="Node"]\n`
      expect((await run({ 'project.godot': '', 'l.tscn': scene }, 'l.tscn')).tags, other).not.toContain('has-mesh')
    }
  })
})

// ------------------------------------------------------------------ sidecar parser and analyzer

const IMPORT = `[remap]

importer="texture"
type="CompressedTexture2D"
uid="uid://b3x7sidecar"
path="res://.godot/imported/a.png-abc.ctex"

[deps]

source_file="res://art/a.png"
dest_files=["res://.godot/imported/a.png-abc.ctex"]

[params]

compress/mode=0
`

describe('sidecar parser', () => {
  it('reads only importer, type, uid and source_file', () => {
    expect(parseImportRecord(IMPORT)).toEqual({ importer: 'texture', type: 'CompressedTexture2D', uid: 'uid://b3x7sidecar', sourceFile: 'res://art/a.png' })
  })

  it('handles CRLF and a byte order mark, and ignores keys in other sections or of another case', () => {
    const text = '\uFEFF' + IMPORT.replace(/\n/g, '\r\n') + '[other]\r\nimporter="x"\r\n'
    expect(parseImportRecord(text)?.importer).toBe('texture')
    expect(parseImportRecord('[remap]\nImporter="x"\nuid="uid://abc"\n')).toBeNull()
    expect(parseImportRecord('[params]\nimporter="x"\n')).toBeNull()
  })

  it('drops malformed values instead of repairing them', () => {
    const r = parseImportRecord('[remap]\nimporter="a\\"b"\ntype="T"\nuid="uid://has space"\n[deps]\nsource_file="res://../x.png"\n')
    expect(r).toBeNull() // an importer with an escape is not trusted
    const r2 = parseImportRecord('[remap]\nimporter="texture"\nuid="uid://a\u0001b"\n[deps]\nsource_file="res://../x.png"\n')
    expect(r2).toEqual({ importer: 'texture' })
  })

  it('needs exactly one well-formed uid line in a .uid file', () => {
    expect(parseUidFile('uid://abc123\n')).toBe('uid://abc123')
    expect(parseUidFile('\uFEFFuid://abc123\r\n')).toBe('uid://abc123')
    for (const bad of ['', 'uid://', 'uid://a b', 'uid://abc\nuid://def', 'x uid://abc', 'uid://abc\u0000', 'uid://' + 'a'.repeat(33)]) expect(parseUidFile(bad)).toBeNull()
  })

  it('fuzz: seeded mutations never throw and only well-formed values come out', () => {
    let seed = 20261203
    const rnd = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed % n
    }
    const pieces = ['[remap]', '[deps]', 'importer="x"', 'uid="uid://abc"', 'source_file="res://a/b.png"', '"', '\\', '\r', '\n', '\u0000', '\uFEFF', '=', '[', ']', 'type="T"', 'path="res://.godot/x"', ' ']
    for (let i = 0; i < 3000; i++) {
      let text = ''
      for (let n = rnd(30); n > 0; n--) text += pieces[rnd(pieces.length)]! + (rnd(3) === 0 ? '\n' : '')
      const r = parseImportRecord(text)
      if (r) {
        expect(r.importer.length).toBeGreaterThan(0)
        if (r.uid !== undefined) expect(isGodotUid(r.uid)).toBe(true)
        if (r.sourceFile !== undefined) expect(isResPath(r.sourceFile)).toBe(true)
      }
      const u = parseUidFile(text)
      if (u !== null) expect(isGodotUid(u)).toBe(true)
    }
  })
})

describe('godot sidecar analyzer', () => {
  const analyze = (files: Record<string, string>, rel: string) => {
    const w = fakeAccess(files)
    return godotSidecarAnalyzer.analyze({ file: w.docOf(rel), access: w.access })
  }

  it('accepts .import and .uid only', () => {
    const { docOf } = fakeAccess({ 'a.png.import': '', 'a.gd.uid': '', 'a.png': '', 'a.gd': '', 'a.tscn': '' })
    expect(['a.png.import', 'a.gd.uid', 'a.png', 'a.gd', 'a.tscn'].map((n) => godotSidecarAnalyzer.accepts(docOf(n)))).toEqual([true, true, false, false, false])
    expect(godotSidecarAnalyzer.id).toBe('godot-sidecar')
    expect(godotSidecarAnalyzer.version).toBe(3)
  })

  it('an .import file names its owner by uid and path, with no tags', async () => {
    const r = await analyze({ 'art/a.png.import': IMPORT }, 'art/a.png.import')
    expect(r).toEqual({
      tags: [],
      metadata: { kind: 'import', importer: 'texture', type: 'CompressedTexture2D', uid: 'uid://b3x7sidecar', sourceFile: 'res://art/a.png' },
      keys: [{ key: 'uid://b3x7sidecar', ownerPath: 'art/a.png' }],
      references: [{ kind: 'import-of', targetPath: 'art/a.png' }],
    })
  })

  it('10: a name with a zero-width or bidi character is counted as rejected, not dropped silently', async () => {
    const text = `[gd_scene format=3]
[ext_resource type="Texture2D" path="res://art/a​b.png" id="1"]
[ext_resource type="Texture2D" path="res://art/x‮y.png" id="2"]
[ext_resource type="Texture2D" path="res://art/ok.png" id="3"]
[node name="Root" type="Node"]
`
    const r = await run({ 'project.godot': '', 'l.tscn': text }, 'l.tscn')
    expect(r.references).toEqual([{ kind: 'texture', targetPath: 'art/ok.png' }])
    expect(r.metadata.rejectedReferences).toBe(2)
    expect(godotFacts('godot', r.metadata)?.warnings.join(' ')).toContain('2 references were not kept')
    const clean = await run({ 'project.godot': '', 'l.tscn': SCENE }, 'l.tscn')
    expect(clean.metadata.rejectedReferences).toBeUndefined()
  })

  it('10b: a reference kept by its uid is not counted as rejected, and one bad name written twice counts once', async () => {
    const text = `[gd_scene format=3]
[ext_resource type="Texture2D" uid="uid://keptbykey" path="res://art/a​b.png" id="1"]
[ext_resource type="Texture2D" path="res://art/x‮y.png" id="2"]
[ext_resource type="Texture2D" path="res://art/x‮y.png" id="3"]
[node name="Root" type="Node"]
`
    const r = await run({ 'project.godot': '', 'l.tscn': text }, 'l.tscn')
    expect(r.references).toEqual([{ kind: 'texture', targetKey: 'uid://keptbykey' }])
    expect(r.metadata.rejectedReferences).toBe(1)
    expect(godotFacts('godot', r.metadata)?.warnings.join(' ')).toContain('1 reference was not kept')
  })

  it('8: a sidecar key carries the project folder it lives in', async () => {
    const nested = await analyze({ 'game/project.godot': '', 'game/art/a.png.import': IMPORT }, 'game/art/a.png.import')
    expect(nested.keys).toEqual([{ key: 'uid://b3x7sidecar', ownerPath: 'game/art/a.png', scope: 'game' }])
    const top = await analyze({ 'project.godot': '', 'art/a.png.import': IMPORT }, 'art/a.png.import')
    expect(top.keys).toEqual([{ key: 'uid://b3x7sidecar', ownerPath: 'art/a.png' }])
  })

  it('a .uid file of a script stores the id of the script, never reads it', async () => {
    const w = fakeAccess({ 'code/foo.gd': 'GG_CODE_MARKER', 'code/foo.gd.uid': 'uid://c8script\n' })
    const r = await godotSidecarAnalyzer.analyze({ file: w.docOf('code/foo.gd.uid'), access: w.access })
    expect(r).toEqual({ tags: [], metadata: { kind: 'uid', uid: 'uid://c8script' }, keys: [{ key: 'uid://c8script', ownerPath: 'code/foo.gd' }], references: [{ kind: 'uid-of', targetPath: 'code/foo.gd' }] })
    expect(w.readBytes.mock.calls.map((c) => c[0])).toEqual([w.ids.get('code/foo.gd.uid')])
  })

  it('is not applicable to a file that is not a sidecar', async () => {
    expect((await analyze({ 'a.import': '[params]\nx=1\n' }, 'a.import')).notApplicable).toBe(true)
    expect((await analyze({ 'a.uid': 'hello' }, 'a.uid')).notApplicable).toBe(true)
    expect((await analyze({ 'a.uid': 'uid://a\nuid://b' }, 'a.uid')).notApplicable).toBe(true)
    expect((await analyze({ '.import': IMPORT }, '.import')).notApplicable).toBe(true)
  })

  it('an .import record without a usable uid still names its owner', async () => {
    const r = await analyze({ 'a.png.import': '[remap]\nimporter="keep"\n' }, 'a.png.import')
    expect(r).toMatchObject({ metadata: { kind: 'import', importer: 'keep' }, keys: [], references: [{ kind: 'import-of', targetPath: 'a.png' }] })
  })

  it('reads up to 1 MiB (including ~75 KiB rigged .glb.import sidecars), and a bigger file is an error row', async () => {
    const rigged = importOf('uid://riggedglb1', 'res://models/rigged.glb') + '; bone_pad\n'.repeat(7500)
    expect(rigged.length).toBeGreaterThan(70 * 1024)
    expect(rigged.length).toBeLessThan(SIDECAR_MAX_BYTES)
    const ok = await analyze({ 'models/rigged.glb.import': rigged }, 'models/rigged.glb.import')
    expect(ok.keys).toEqual([{ key: 'uid://riggedglb1', ownerPath: 'models/rigged.glb' }])

    const big = '[remap]\nimporter="x"\n' + '; filler\n'.repeat(Math.ceil((SIDECAR_MAX_BYTES + 128) / 9))
    expect(big.length).toBeGreaterThan(SIDECAR_MAX_BYTES)
    await expect(analyze({ 'a.png.import': big }, 'a.png.import')).rejects.toBeInstanceOf(EngineParseError)
    const w = fakeAccess({ 'a.png.import': big })
    await godotSidecarAnalyzer.analyze({ file: w.docOf('a.png.import'), access: w.access }).catch(() => undefined)
    expect(w.readBytes).toHaveBeenCalledWith(w.ids.get('a.png.import'), SIDECAR_MAX_BYTES + 1)
  })

  it('caps long strings and strips control characters from stored values', async () => {
    const text = `[remap]\nimporter="${'i'.repeat(3000)}"\ntype="a\u0001b"\n`
    const r = await analyze({ 'a.png.import': text }, 'a.png.import')
    expect((r.metadata.importer as string).length).toBe(1024)
    expect(r.metadata.type).toBe('ab')
    expect(r.metadata.truncated).toBe(true)
  })
})

// ------------------------------------------------------------------ end to end: runner and store

type Doc = Record<string, unknown> & { id: string | number }
let payload: Payload
let closePayload: () => Promise<void>
const cleanups: (() => void)[] = []
beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  closePayload = booted.close
})
afterAll(async () => {
  await closePayload?.()
})
afterEach(() => cleanups.splice(0).forEach((c) => c()))

async function world(files: Record<string, string | Uint8Array>) {
  const env: Env = makeEnv('godot-links')
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-cache-'))
  cleanups.push(env.cleanup, () => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const put = (more: Record<string, string | Uint8Array>) => {
    for (const [rel, content] of Object.entries(more)) {
      const abs = path.join(env.root, ...rel.split('/'))
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, content)
    }
  }
  put(files)
  const loose = payload as unknown as { create(a: Record<string, unknown>): Promise<Doc>; find(a: Record<string, unknown>): Promise<{ docs: Doc[] }> }
  const doc = await loose.create({ collection: 'folder-sources', data: { name: `gl-${env.sourceId}`, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })
  const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(doc as never), watchMode: 'off' })
  await indexer.reconcile()
  const access = createFileAccess({ payload, adapter: localAdapter })
  cleanups.push(() => void access.close())
  const reads: (string | number)[] = []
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
  const cache = createCacheStore({ dir: cacheDir })
  const sourceId = String(doc.id)
  const deps = (list: Analyzer[] = defaultAnalyzers) => ({ payload, access: spied, cache, analyzers: list })
  const idOf = async (rel: string) => String((await loose.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })).docs[0]!.id)
  const settle = async () => {
    await indexer.reconcile()
    await analyzePending(deps(), { sourceId })
    await relinkUnresolved(payload)
  }
  return { env, put, indexer, deps, sourceId, idOf, reads, settle, remove: (rel: string) => fs.rmSync(path.join(env.root, ...rel.split('/'))), move: (a: string, b: string) => {
    fs.mkdirSync(path.dirname(path.join(env.root, b)), { recursive: true })
    fs.renameSync(path.join(env.root, a), path.join(env.root, b))
  } }
}

const importOf = (uid: string, src: string) => `[remap]\nimporter="texture"\ntype="CompressedTexture2D"\nuid="${uid}"\npath="res://.godot/imported/x.ctex"\n\n[deps]\nsource_file="${src}"\n`
const sceneWith = (res: string, uid: string) => `[gd_scene format=3 uid="uid://wscene1"]\n[ext_resource type="Texture2D" uid="${uid}" path="${res}" id="1_a"]\n[node name="R" type="Sprite2D"]\ntexture = ExtResource("1_a")\n`
const uses = async (id: string) => (await usesOf(payload, id)).map((u) => ({ kind: u.kind, state: u.state, via: u.via, target: u.target?.relPath ?? null }))

describe('godot references end to end', () => {
  it('a file that moved is found by the uid its .import carries (state moved)', async () => {
    const png = await pngBytes(8, 8)
    const w = await world({
      'game/project.godot': 'config_version=5\n',
      'game/scenes/level.tscn': sceneWith('res://old/a.png', 'uid://moveduid1'),
      'game/new/a.png': png,
      'game/new/a.png.import': importOf('uid://moveduid1', 'res://new/a.png'),
    })
    await w.settle()
    const scene = await w.idOf('game/scenes/level.tscn')
    expect(await uses(scene)).toEqual([{ kind: 'texture', state: 'moved', via: 'key', target: 'game/new/a.png' }])
  })

  it('a case-only difference resolves as case, an exact path as ok', async () => {
    const png = await pngBytes(8, 8)
    const w = await world({
      'project.godot': 'config_version=5\n',
      'level.tscn': sceneWith('res://Art/A.png', 'uid://caseuid1'),
      'art/a.png': png,
    })
    await w.settle()
    const state = (await uses(await w.idOf('level.tscn')))[0]!
    // On a case-insensitive disk the index folds case, so 'case' is what the store reports; on a case-sensitive one the same.
    expect(state).toMatchObject({ target: 'art/a.png', state: 'case', via: 'case' })
  })

  it('links again after the target appears later, and reads as missing before', async () => {
    const w = await world({ 'project.godot': 'config_version=5\n', 'level.tscn': sceneWith('res://art/late.png', 'uid://lateuid1') })
    await w.settle()
    const scene = await w.idOf('level.tscn')
    expect(await uses(scene)).toEqual([{ kind: 'texture', state: 'missing', via: null, target: null }])
    w.put({ 'art/late.png': await pngBytes(8, 8) })
    await w.settle()
    expect(await uses(scene)).toEqual([{ kind: 'texture', state: 'ok', via: 'path', target: 'art/late.png' }])
  })

  it('hidden .import and .uid files reach the sidecar analyzer, and no code file is read', async () => {
    const w = await world({
      'project.godot': 'config_version=5\n',
      'code/foo.gd': 'extends Node # GG_CODE_MARKER\n',
      'code/foo.gd.uid': 'uid://scriptuid1\n',
      'level.tscn': '[gd_scene format=3]\n[ext_resource type="Script" uid="uid://scriptuid1" path="res://code/gone.gd" id="1"]\n[node name="R" type="Node"]\n',
      'models/m.glb.import': importOf('uid://glbuid1', 'res://models/m.glb'),
    })
    await w.settle()
    const rows = (await payload.find({ collection: 'file-metadata', where: { and: [{ analyzer: { equals: 'godot-sidecar' } }, { fileRecordId: { in: [await w.idOf('code/foo.gd.uid'), await w.idOf('models/m.glb.import')] } }] }, limit: 10, depth: 0, pagination: false, overrideAccess: true })).docs
    expect(rows.map((r) => (r.data as { kind: string }).kind).sort()).toEqual(['import', 'uid'])
    // The scene's script moved: found by the uid in the .uid sidecar, the script itself never opened.
    const scene = await w.idOf('level.tscn')
    expect(await uses(scene)).toEqual([{ kind: 'script', state: 'moved', via: 'key', target: 'code/foo.gd' }])
    const gd = await w.idOf('code/foo.gd')
    expect(w.reads).not.toContain(gd)
    expect(w.reads).not.toContain(Number(gd))
    // The import record of a file that is not there: the reference reads as missing.
    expect(await uses(await w.idOf('models/m.glb.import'))).toEqual([{ kind: 'import-of', state: 'missing', via: null, target: null }])
  })

  it('a version bump re-analyzes every scene and keeps the user tag overrides', async () => {
    const w = await world({ 'project.godot': 'config_version=5\n', 'level.tscn': sceneWith('res://art/a.png', 'uid://tagsuid1'), 'art/a.png': await pngBytes(8, 8) })
    const old = defaultAnalyzers.map((a) => (a.id === 'godot' ? { ...a, version: 2, analyze: async (ctx: Parameters<Analyzer['analyze']>[0]) => ({ ...(await a.analyze(ctx)), references: undefined, keys: undefined }) } : a))
    await analyzePending(w.deps(old), { sourceId: w.sourceId })
    const scene = await w.idOf('level.tscn')
    expect(await uses(scene)).toEqual([])
    const target = { relationTo: 'files' as const, value: scene }
    await setTagOverride(payload, target, 'sprite-scene', 'add')
    await setTagOverride(payload, target, 'godot-scene', 'remove')
    const before = (await effectiveTags(payload, target)).map((t) => t.name).sort()
    const report = await runAnalysis(w.deps(), scene)
    expect(report.ran).toContain('godot')
    expect(await uses(scene)).toEqual([{ kind: 'texture', state: 'ok', via: 'path', target: 'art/a.png' }])
    const row = (await payload.find({ collection: 'file-metadata', where: { and: [{ fileRecordId: { equals: scene } }, { analyzer: { equals: 'godot' } }] }, limit: 1, depth: 0, overrideAccess: true })).docs[0]!
    expect(row.analyzerVersion).toBe(10)
    expect((await effectiveTags(payload, target)).map((t) => t.name).sort()).toEqual(before)
  })
})
