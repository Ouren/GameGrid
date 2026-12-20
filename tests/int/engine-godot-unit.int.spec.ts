import { describe, expect, it, vi } from 'vitest'

import { godotAnalyzer } from '@/analysis/godot'
import type { FileDoc } from '@/analysis/types'
import { EngineParseError } from '@/engine/errors'
import { parseGodotText } from '@/engine/godot/parse'
import { CodeFileExcludedError, resolveRef, type FileAccess } from '@/storage/fileAccess'

const MARKER = 'SECRET_CODE_MARKER_9f3a'

/** An in-memory FileAccess over relPath -> content. resolveSibling uses the real ref rules. */
function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    return new TextEncoder().encode(files[p])
  })
  const access = {
    readBytes,
    openRead: vi.fn(),
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, readBytes, docOf, ids }
}

const SCENE = `[gd_scene load_steps=4 format=3 uid="uid://abc123"]

[ext_resource type="PackedScene" uid="uid://m1" path="res://models/hero.glb" id="1_hero"]
[ext_resource type="Script" path="res://scripts/hero.gd" id="2_s"]
[ext_resource type="Texture2D" path="res://../outside.png" id="3_t"]

[sub_resource type="GDScript" id="GDScript_1"]
script/source = "extends Node
# ${MARKER}
func _ready():
	print(\\"hi\\")
"

[sub_resource type="StandardMaterial3D" id="Mat_1"]
albedo_color = Color(1, 0.5, 0, 1)

[node name="Root" type="Node3D"]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)

[node name="Hero" parent="." instance=ExtResource("1_hero")]
[node name="Mesh" type="MeshInstance3D" parent="."]
mesh = SubResource("Mat_1")
`

describe('parseGodotText', () => {
  it('parses header, resources, sub-resources and nodes', () => {
    const d = parseGodotText(SCENE)
    expect(d).toMatchObject({ kind: 'scene', format: 3, uid: 'uid://abc123' })
    expect(d.extResources).toHaveLength(3)
    expect(d.extResources[0]).toEqual({ id: '1_hero', type: 'PackedScene', path: 'res://models/hero.glb', uid: 'uid://m1' })
    expect(d.subResources.map((s) => s.type)).toEqual(['GDScript', 'StandardMaterial3D'])
    expect(d.nodes.map((n) => n.name)).toEqual(['Root', 'Hero', 'Mesh'])
    expect(d.nodes[1]).toMatchObject({ parent: '.', instance: '1_hero' })
  })

  it('consumes embedded code without decoding or storing it', () => {
    const d = parseGodotText(SCENE)
    expect(d.subResources[0]).toEqual({ id: 'GDScript_1', type: 'GDScript', skippedCode: true })
    expect(d.embeddedCodeSkipped).toBe(1)
    expect(JSON.stringify(d)).not.toContain(MARKER)
  })

  it('skips code properties on other sections too', () => {
    const d = parseGodotText('[gd_resource type="Shader" format=3]\n\n[resource]\ncode = "shader_type spatial; // ' + MARKER + '"\n')
    expect(d.kind).toBe('resource')
    expect(d.resourceType).toBe('Shader')
    expect(d.embeddedCodeSkipped).toBe(1)
    expect(JSON.stringify(d)).not.toContain(MARKER)
  })

  it('handles multi-line values, comments, nested arrays and dicts', () => {
    const d = parseGodotText(
      '[gd_resource type="SpriteFrames" format=3]\n; comment\n[resource]\nanimations = [{\n"frames": [{"duration": 1.0, "texture": ExtResource("1")}],\n"loop": true,\n"name": &"default"\n}]\n',
    )
    expect(d.resourceType).toBe('SpriteFrames')
  })

  it('rejects malformed input with EngineParseError only', () => {
    const bad = ['', 'hello', '[node name="x"]', '[gd_scene', '[gd_scene format=3]\n[node name="a"\n', '[gd_scene]\nkey = "open', '[gd_scene]\nk = [1, 2', '[gd_scene]\nk = Foo(', '[gd_scene]\nk = ?', '[gd_scene]\n[node]\n']
    for (const b of bad) expect(() => parseGodotText(b)).toThrow(EngineParseError)
  })

  it('refuses deep nesting without overflowing the stack', () => {
    const deep = '[gd_scene]\nk = ' + '['.repeat(100_000) + ']'.repeat(100_000)
    expect(() => parseGodotText(deep)).toThrow(EngineParseError)
    const deepCall = '[gd_scene]\nk = Foo(' + '('.repeat(100_000)
    expect(() => parseGodotText(deepCall)).toThrow(EngineParseError)
  })

  it('survives truncation and random byte flips', () => {
    let seed = 7
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    for (let n = 0; n <= SCENE.length; n += 3) {
      try {
        parseGodotText(SCENE.slice(0, n))
      } catch (e) {
        expect(e).toBeInstanceOf(EngineParseError)
      }
    }
    for (let k = 0; k < 200; k++) {
      const chars = SCENE.split('')
      for (let f = 0; f < 5; f++) chars[Math.floor(rnd() * chars.length)] = String.fromCharCode(Math.floor(rnd() * 128))
      try {
        parseGodotText(chars.join(''))
      } catch (e) {
        expect(e).toBeInstanceOf(EngineParseError)
      }
    }
  })
})

describe('godotAnalyzer', () => {
  const files = {
    'proj/project.godot': 'config_version=5',
    'proj/models/hero.glb': 'glb',
    'proj/scripts/hero.gd': 'extends Node',
    'proj/outside.png': 'png',
    'proj/scenes/level.tscn': SCENE,
  }

  it('accepts tscn, tres and material', () => {
    const { docOf } = fakeAccess({ 'a.tscn': '', 'b.tres': '', 'm.material': '', 'c.gd': '', 'd.glb': '' })
    expect(godotAnalyzer.accepts(docOf('a.tscn'))).toBe(true)
    expect(godotAnalyzer.accepts(docOf('b.tres'))).toBe(true)
    expect(godotAnalyzer.accepts(docOf('m.material'))).toBe(true)
    expect(godotAnalyzer.accepts(docOf('c.gd'))).toBe(false)
    expect(godotAnalyzer.accepts(docOf('d.glb'))).toBe(false)
  })

  it('resolves res:// against project.godot, never escapes, never stores code', async () => {
    const { access, docOf, ids, readBytes } = fakeAccess(files)
    const r = await godotAnalyzer.analyze({ file: docOf('proj/scenes/level.tscn'), access })
    const ext = r.metadata.extResources as { path: string; fileRecordId: unknown }[]
    expect(ext[0]).toMatchObject({ path: 'res://models/hero.glb', fileRecordId: ids.get('proj/models/hero.glb') })
    // The fake resolves the script record; the real FileAccess throws for code, which the analyzer maps to null.
    expect(ext[2].fileRecordId).toBeNull() // res://../ climbs out of the project
    expect(r.metadata).toMatchObject({ kind: 'scene', format: 3, uid: 'uid://abc123', nodeCount: 3, rootType: 'Node3D', embeddedCodeSkipped: 1 })
    expect(r.metadata.nodeTypes).toEqual({ Node3D: 1, MeshInstance3D: 1 })
    expect(r.tags).toEqual(expect.arrayContaining(['godot', 'godot-scene', 'has-mesh']))
    expect(JSON.stringify(r)).not.toContain(MARKER)
    // Only the scene itself was read; the script and the model were not.
    expect(readBytes.mock.calls.map((c) => c[0])).toEqual([ids.get('proj/scenes/level.tscn')])
  })

  it('maps a refused (code) sibling to an unresolved reference', async () => {
    const { access, docOf } = fakeAccess(files)
    const refusing = {
      ...access,
      resolveSibling: async (id: string | number, ref: string) => {
        if (ref.endsWith('hero.gd')) throw new CodeFileExcludedError(ref)
        return access.resolveSibling(id, ref)
      },
    } as unknown as FileAccess
    const r = await godotAnalyzer.analyze({ file: docOf('proj/scenes/level.tscn'), access: refusing })
    expect((r.metadata.extResources as { fileRecordId: unknown }[])[1].fileRecordId).toBeNull()
  })

  it('leaves references unresolved when there is no project.godot', async () => {
    const { access, docOf } = fakeAccess({ 'x/level.tscn': SCENE, 'x/models/hero.glb': 'glb' })
    const r = await godotAnalyzer.analyze({ file: docOf('x/level.tscn'), access })
    expect((r.metadata.extResources as { fileRecordId: unknown }[]).every((e) => e.fileRecordId === null)).toBe(true)
  })

  it('tags sprites, animation and materials from resources', async () => {
    const frames = '[gd_resource type="SpriteFrames" format=3]\n[resource]\nanimations = []\n'
    const mat = '[gd_resource type="StandardMaterial3D" format=3]\n[resource]\nalbedo_color = Color(1, 1, 1, 1)\n'
    const sprite = '[gd_scene format=3]\n[node name="S" type="Sprite2D"]\n[node name="A" type="AnimationPlayer" parent="."]\n'
    const { access, docOf } = fakeAccess({ 'f.tres': frames, 'm.tres': mat, 's.tscn': sprite })
    const rf = await godotAnalyzer.analyze({ file: docOf('f.tres'), access })
    expect(rf.tags).toEqual(['godot', 'godot-resource', 'has-sprite', 'animated'])
    const rm = await godotAnalyzer.analyze({ file: docOf('m.tres'), access })
    expect(rm.tags).toEqual(['godot', 'godot-resource', 'material', 'godot-material', 'material:pbr'])
    const rs = await godotAnalyzer.analyze({ file: docOf('s.tscn'), access })
    expect(rs.tags).toEqual(['godot', 'godot-scene', 'has-sprite', 'godot-2d', 'animated'])
  })

  it('fails with EngineParseError on a malformed file', async () => {
    const { access, docOf } = fakeAccess({ 'bad.tscn': '[gd_scene\n' })
    await expect(godotAnalyzer.analyze({ file: docOf('bad.tscn'), access })).rejects.toBeInstanceOf(EngineParseError)
  })
})

describe('review fixes (godot)', () => {
  it('#1 parses typed containers as opaque values', () => {
    const d = parseGodotText(
      '[gd_scene format=3]\n[node name="a" type="Node"]\nx = Array[int]([1, 2])\ny = Array[ExtResource("1_x")]([ExtResource("1_x")])\nz = Dictionary[String,int]({"a": 1})\nw = Array[Array[int]]([[1]])\n[node name="b" type="Node" parent="."]\n',
    )
    expect(d.nodes.map((n) => n.name)).toEqual(['a', 'b'])
  })

  it('#1 still rejects broken typed containers', () => {
    for (const b of ['[gd_scene]\nk = Array[int', '[gd_scene]\nk = Array[int] 5', '[gd_scene]\nk = Array[int](', '[gd_scene]\nk = Foo' + '['.repeat(200) + ']']) {
      expect(() => parseGodotText(b)).toThrow(EngineParseError)
    }
  })

  it('#2 counts node types named like Object.prototype members', async () => {
    const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty']
    const scene =
      '[gd_scene format=3]\n' + names.map((n, i) => `[node name="n${i}" type="${n}"]\n[node name="m${i}" type="${n}" parent="."]\n`).join('')
    const { access, docOf } = fakeAccess({ 's.tscn': scene })
    const r = await godotAnalyzer.analyze({ file: docOf('s.tscn'), access })
    const stored = JSON.parse(JSON.stringify(r.metadata.nodeTypes)) as Record<string, number>
    expect(Object.keys(stored).sort()).toEqual([...names].sort())
    for (const n of names) expect(Object.getOwnPropertyDescriptor(stored, n)?.value).toBe(2)
  })

  it('#3 caps stored strings and key counts and flags truncation', async () => {
    const long = 'res://' + 'a'.repeat(900_000)
    const types = Array.from({ length: 700 }, (_, i) => `[node name="n${i}" type="T${i}"]\n`).join('')
    const scene = `[gd_scene format=3]\n[ext_resource type="${'X'.repeat(5000)}" path="${long}" id="1"]\n${types}`
    const { access, docOf } = fakeAccess({ 's.tscn': scene })
    const r = await godotAnalyzer.analyze({ file: docOf('s.tscn'), access })
    const ext = r.metadata.extResources as { path: string; type: string }[]
    expect(ext[0].path.length).toBeLessThanOrEqual(1024)
    expect(ext[0].type.length).toBeLessThanOrEqual(1024)
    expect(Object.keys(r.metadata.nodeTypes as object).length).toBeLessThanOrEqual(500)
    expect(r.metadata.truncated).toBe(true)
    expect(JSON.stringify(r.metadata).length).toBeLessThan(200_000)
  })

  it('#3 does not flag small files as truncated', async () => {
    const { access, docOf } = fakeAccess({ 's.tscn': '[gd_scene format=3]\n[node name="a" type="Node"]\n' })
    const r = await godotAnalyzer.analyze({ file: docOf('s.tscn'), access })
    expect(r.metadata.truncated).toBeUndefined()
  })

  it('#4 error reasons never echo file content', () => {
    for (const src of ['[gd_scene]\nk = SECRETWORDxyz', '[gd_scene]\nk = ¤SECRETWORDxyz', '[gd_scene]\nk = Foo SECRETWORDxyz']) {
      let caught: unknown
      try {
        parseGodotText(src)
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(EngineParseError)
      expect((caught as EngineParseError).message).not.toContain('SECRET')
      expect((caught as EngineParseError).reason).not.toContain('SECRET')
    }
  })

  it('#5 skips expression and custom_code bodies', () => {
    const d = parseGodotText(
      `[gd_resource type="VisualShaderNodeCustom" format=3]\n[sub_resource type="Expression" id="e"]\nexpression = "${MARKER}"\n[resource]\ncustom_code = "${MARKER}"\n`,
    )
    expect(d.embeddedCodeSkipped).toBe(2)
    expect(d.subResources[0].skippedCode).toBe(true)
    expect(JSON.stringify(d)).not.toContain(MARKER)
  })

  it('#6 only a missing project.godot means no project; other errors fail the analysis', async () => {
    const { access, docOf } = fakeAccess({ 'p/s.tscn': SCENE, 'p/project.godot': 'x' })
    const broken = {
      ...access,
      resolveSibling: async (id: string | number, ref: string) => {
        if (ref.endsWith('project.godot')) throw new Error('database is down')
        return access.resolveSibling(id, ref)
      },
    } as unknown as FileAccess
    await expect(godotAnalyzer.analyze({ file: docOf('p/s.tscn'), access: broken })).rejects.toThrow('database is down')
  })
})

describe('real-project findings (godot)', () => {
  it('parses a scene whose single property line is longer than 1,000,000 characters', () => {
    const bytes = Array.from({ length: 400_000 }, (_, i) => i % 256).join(', ')
    expect(bytes.length).toBeGreaterThan(1_000_000)
    const d = parseGodotText(`[gd_scene format=3]\n[node name="Map" type="TileMap"]\ntile_data = PackedByteArray(${bytes})\n[node name="B" type="Node" parent="."]\n`)
    expect(d.nodes.map((n) => n.name)).toEqual(['Map', 'B'])
  })
})
