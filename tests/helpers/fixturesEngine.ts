/**
 * Synthetic engine fixtures for the step-6 gate (docs/contracts/step-6-engine.md §5).
 * Nothing here is a real engine export (decision A9 is still open): every byte is written by
 * this file. Unreal headers are built field by field following the UE5 package summary layout
 * as documented by UAssetAPI (MIT); see `buildUasset` for exactly what is emitted.
 */
import { pngBytes } from './fixtures2d'
import { buildFixtures3d } from './fixtures3d'

export const MARKERS = {
  /** Inside an embedded GDScript sub_resource: must appear in no stored row. */
  gdEmbedded: 'GG_MARKER_7f3a91c2',
  /** Inside a standalone .gd file: that file must never be read. */
  gdFile: 'GG_GD_FILE_MARKER_55e1',
  /** Inside a .gml file next to a GameMaker object: never read. */
  gml: 'GG_GML_MARKER_9b04',
  /** Inside a shader file: never read. */
  shader: 'GG_SHADER_MARKER_c7d2',
} as const

export type FileBytes = Record<string, Uint8Array | string>

export interface EngineFixture {
  files: FileBytes
  /** The record whose analysis result is asserted. */
  main: string
  expected: { tags: string[]; metadata: Record<string, unknown> }
}

// ------------------------------------------------------------------ Godot texts

export const GODOT = {
  project: `config_version=5\n\n[application]\n\nconfig/name="Fixture"\n`,

  meshScene: `[gd_scene load_steps=2 format=3 uid="uid://b1meshscene"]

[ext_resource type="PackedScene" path="res://models/crate.glb" id="1_abc12"]

[node name="Root" type="Node3D"]

[node name="Crate" type="MeshInstance3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0)
`,

  spriteScene: `[gd_scene load_steps=2 format=3 uid="uid://b2spritescn"]

[ext_resource type="Texture2D" path="res://art/hero.png" id="1_tex01"]

[node name="Hero" type="Node2D"]

[node name="Sprite2D" type="Sprite2D" parent="."]
texture = ExtResource("1_tex01")
position = Vector2(10, 20)
`,

  spriteFrames: `[gd_resource type="SpriteFrames" load_steps=2 format=3 uid="uid://b3frames"]

[ext_resource type="Texture2D" path="res://art/hero.png" id="1_tex01"]

[resource]
animations = [{
"frames": [{
"duration": 1.0,
"texture": ExtResource("1_tex01")
}],
"loop": true,
"name": &"default",
"speed": 5.0
}]
`,

  material: `[gd_resource type="StandardMaterial3D" format=3 uid="uid://b4material"]

[resource]
albedo_color = Color(1, 0.5, 0.25, 1)
metallic = 0.4
`,

  /** The code body holds a marker and must be skipped, never decoded or stored. */
  embeddedScript: `[gd_scene load_steps=2 format=3 uid="uid://b5script"]

[sub_resource type="GDScript" id="GDScript_1a2b3"]
script/source = "extends Node\\nvar secret = \\"${MARKERS.gdEmbedded}\\"\\nfunc _ready():\\n\\tprint(secret)\\n"

[node name="Root" type="Node"]
script = SubResource("GDScript_1a2b3")
`,

  /** One legit ref, one that climbs out of the Godot project, one that climbs out of the root. */
  escapeScene: `[gd_scene load_steps=4 format=3 uid="uid://b6escape"]

[ext_resource type="PackedScene" path="res://models/crate.glb" id="1_ok"]
[ext_resource type="Texture2D" path="res://../escape/secret.png" id="2_up"]
[ext_resource type="Texture2D" path="res://../../outside.png" id="3_out"]

[node name="Root" type="Node3D"]
`,

  broken: `[gd_scene load_steps=2 format=3\n[node name="Root" type=\n`,

  /** A typed array property and a node whose type is the word "constructor" (a prototype-key trap). */
  typed: `[gd_scene format=3]

[node name="Root" type="Node"]
typed = Array[int]([1, 2])

[node name="Weird" type="constructor" parent="."]
`,

  /** An ext_resource whose path is 900k characters long. */
  hugePath: () => `[gd_scene load_steps=2 format=3]

[ext_resource type="Texture2D" path="res://${'a'.repeat(900_000)}.png" id="1_big"]

[node name="Root" type="Node2D"]
`,

  /** Malformed, and holds a marker that must never be echoed into a stored error. */
  secretError: `[gd_resource type="Resource" format=3]

[resource]
x = SECRET_MARKER
y = [1, 2
`,
} as const

// ------------------------------------------------------------------ GameMaker texts

const frameName = (n: number) => `a1b2c3d4-0000-4000-8000-00000000000${n}`

const frameJsonNew = (n: number) =>
  `{"$GMSpriteFrame":"v1","%Name":"${frameName(n)}","name":"${frameName(n)}","resourceType":"GMSpriteFrame",},`
const frameJsonOld = (n: number) =>
  `{"id":"${frameName(n)}","modelName":"GMSpriteFrame","name":"${frameName(n)}","resourceType":"GMSpriteFrame",},`

export const GM = {
  frameName,
  spriteNew: `{
  "$GMSprite":"v2",
  "%Name":"spr_new",
  "bboxMode":0,
  "frames":[
    ${frameJsonNew(1)}
    ${frameJsonNew(2)}
    ${frameJsonNew(3)}
  ],
  "height":16,
  "name":"spr_new",
  "sequence":{
    "$GMSequence":"v1",
    "%Name":"spr_new",
    "playbackSpeed":12.0,
    "playbackSpeedType":0,
    "xorigin":8,
    "yorigin":4,
    "resourceType":"GMSequence",
  },
  "width":16,
  "resourceType":"GMSprite",
}
`,
  spriteOld: `{
  "bboxMode":0,
  "frames":[
    ${frameJsonOld(1)}
    ${frameJsonOld(2)}
    ${frameJsonOld(3)}
  ],
  "height":24,
  "name":"spr_old",
  "sequence":{
    "name":"spr_old",
    "playbackSpeed":15.0,
    "resourceType":"GMSequence",
    "xorigin":0,
    "yorigin":0,
  },
  "width":32,
  "resourceType":"GMSprite",
}
`,
  room: `{
  "$GMRoom":"v1",
  "%Name":"room_main",
  "layers":[
    {"$GMRInstanceLayer":"","%Name":"Instances","instances":[
        {"$GMRInstance":"v1","%Name":"inst_1","name":"inst_1","resourceType":"GMRInstance",},
        {"$GMRInstance":"v1","%Name":"inst_2","name":"inst_2","resourceType":"GMRInstance",},
      ],"name":"Instances","resourceType":"GMRInstanceLayer",},
    {"$GMRBackgroundLayer":"","%Name":"Background","name":"Background","resourceType":"GMRBackgroundLayer",},
  ],
  "name":"room_main",
  "roomSettings":{"$GMRoomSettings":"v2","Height":768,"Width":1024,"inheritRoomSettings":false,"resourceType":"GMRoomSettings",},
  "resourceType":"GMRoom",
}
`,
  object: `{
  "$GMObject":"",
  "%Name":"obj_player",
  "eventList":[
    {"$GMEvent":"v1","%Name":"","collisionObjectId":null,"eventNum":0,"eventType":0,"isDnD":false,"name":"","resourceType":"GMEvent",},
    {"$GMEvent":"v1","%Name":"","collisionObjectId":null,"eventNum":0,"eventType":3,"isDnD":false,"name":"","resourceType":"GMEvent",},
  ],
  "name":"obj_player",
  "parentObjectId":null,
  "spriteId":{"name":"spr_new","path":"sprites/spr_new/spr_new.yy",},
  "resourceType":"GMObject",
}
`,
  project: `{
  "$GMProject":"v1",
  "%Name":"Fixture",
  "name":"Fixture",
  "resources":[
    {"id":{"name":"spr_new","path":"sprites/spr_new/spr_new.yy",},},
    {"id":{"name":"spr_old","path":"sprites/spr_old/spr_old.yy",},},
    {"id":{"name":"obj_player","path":"objects/obj_player/obj_player.yy",},},
    {"id":{"name":"room_main","path":"rooms/room_main/room_main.yy",},},
  ],
  "resourceType":"GMProject",
}
`,
  broken: `{"name": ["spr", {"frames": [1, 2,`,

  /** A 5 MB sprite name, two good frames and one frame with a string FrameId and no name. */
  bigName: () => `{
  "$GMSprite":"v2",
  "%Name":"spr_big",
  "frames":[
    ${frameJsonNew(1)}
    ${frameJsonNew(2)}
    {"resourceType":"GMSpriteFrame","FrameId":"oops",},
  ],
  "height":16,
  "name":"${'n'.repeat(5_000_000)}",
  "width":16,
  "resourceType":"GMSprite",
}
`,

  /** A Bison grammar that happens to be called .yy. It is not JSON and must never be parsed as JSON. */
  bison: `%token X\n%token Y\n%%\nstart: X Y ;\n%%\n`,
} as const

// ------------------------------------------------------------------ Unreal header builder

class Bytes {
  private b: number[] = []
  get length() { return this.b.length }
  u8(v: number) { this.b.push(v & 0xff); return this }
  u16(v: number) { return this.u8(v).u8(v >>> 8) }
  i32(v: number) { return this.u8(v).u8(v >>> 8).u8(v >>> 16).u8(v >>> 24) }
  u32(v: number) { return this.i32(v | 0) }
  i64(v: number) { this.i32(v); return this.i32(Math.floor(v / 2 ** 32)) }
  fstring(s: string) {
    if (s === '') return this.i32(0)
    this.i32(s.length + 1)
    for (const ch of s) this.u8(ch.charCodeAt(0))
    return this.u8(0)
  }
  raw(a: ArrayLike<number>) { for (let i = 0; i < a.length; i++) this.u8(a[i]!); return this }
  patchI32(at: number, v: number) {
    this.b[at] = v & 0xff; this.b[at + 1] = (v >>> 8) & 0xff; this.b[at + 2] = (v >>> 16) & 0xff; this.b[at + 3] = (v >>> 24) & 0xff
  }
  done() { return new Uint8Array(this.b) }
}

export interface UassetExport {
  /** Class of this export, e.g. 'Blueprint'. */
  cls: string
  /** The bIsAsset flag. Only the main asset normally has it. */
  isAsset?: boolean
}

export interface UassetOptions {
  /** The class of the main export, e.g. 'StaticMesh'. Ignored when `exports` is given. */
  assetClass: string
  packageName?: string
  legacyVersion?: number
  fileVersionUE4?: number
  fileVersionUE5?: number
  /** Editor-saved file: FilterEditorOnly cleared, an empty LocalizationId, imports carry an 8-byte PackageName. */
  editorSaved?: boolean
  /** Extra class imports (repeats allowed), e.g. ['Material', 'Material']. */
  extraImportClasses?: string[]
  /** Explicit exports, all with the package as outer, in file order. */
  exports?: UassetExport[]
}

/** Bytes per FObjectExport at a UE5 object version, following UAssetAPI (MIT). */
export function uassetExportSize(ue5: number): number {
  // class, super, template, outer (16) + name (8) + flags (4) + serial size/offset (16) + 3 bools (12)
  let n = 16 + 8 + 4 + 16 + 12
  if (ue5 < 1005) n += 16 // package guid (removed in REMOVE_OBJECT_EXPORT_PACKAGE_GUID)
  if (ue5 >= 1006) n += 4 // IsInheritedInstance
  n += 12 // package flags, not-always-loaded-for-editor-game, bIsAsset
  if (ue5 >= 1003) n += 4 // bGeneratePublicHash (OPTIONAL_RESOURCES)
  n += 20 // five preload dependency ints
  if (ue5 >= 1010) n += 16 // script serialization start / end offsets (two int64)
  return n
}

/**
 * Builds a small UE5-style `.uasset` header: package summary, name map, imports (a script
 * Package and one entry per class), exports, and a depends table that starts right after the
 * export table (so a reader can check export-table size against the export count).
 *
 * Layout notes (UAssetAPI, MIT): by default the package has FilterEditorOnly set (cooked style):
 * no localization id, imports without PackageName. `editorSaved` clears the flag. File versions
 * default to UE4 522 / UE5 1008. FName = int32 index + int32 number. Import = ClassPackage,
 * ClassName, OuterIndex, ObjectName, [PackageName], bImportOptional.
 */
export function buildUasset(o: UassetOptions): Uint8Array {
  const legacy = o.legacyVersion ?? -8
  const ue4 = o.fileVersionUE4 ?? 522
  const ue5 = o.fileVersionUE5 ?? 1008
  const editor = o.editorSaved === true
  const pkg = o.packageName ?? `/Game/Fixtures/T_${o.assetClass}`
  const base = pkg.split('/').pop()!
  const exps: UassetExport[] = o.exports ?? [{ cls: o.assetClass, isAsset: true }]

  // Class imports: extras first (repeats kept), then any export class not yet imported.
  const classImports = [...(o.extraImportClasses ?? [])]
  for (const e of exps) if (!classImports.includes(e.cls)) classImports.push(e.cls)

  const names = ['/Script/CoreUObject', '/Script/Engine', 'Package', 'Class', base, 'None']
  for (const c of classImports) if (!names.includes(c)) names.push(c)
  const N = (s: string) => names.indexOf(s)

  const out = new Bytes()
  out.u32(0x9e2a83c1).i32(legacy)
  if (legacy !== -4) out.i32(0) // legacy UE3 version
  out.i32(ue4)
  if (legacy <= -8) out.i32(ue5)
  out.i32(0) // licensee version
  out.i32(0) // custom version count
  const totalHeaderSizeAt = out.length
  out.i32(0)
  out.fstring(pkg)
  out.u32(editor ? 0 : 0x80000000) // PKG_FilterEditorOnly
  const nameAt = out.length
  out.i32(0).i32(0) // name count, offset
  out.i32(0).i32(0) // soft object paths count, offset
  if (editor) out.fstring('') // LocalizationId
  out.i32(0).i32(0) // gatherable text data count, offset
  const exportAt = out.length
  out.i32(0).i32(0) // export count, offset
  const importAt = out.length
  out.i32(0).i32(0) // import count, offset
  const dependsAt = out.length
  out.i32(0) // depends offset (patched below)
  for (let i = 0; i < 39; i++) out.i32(0) // soft package refs, searchable names, thumbnails, guids, ...

  const nameOffset = out.length
  for (const n of names) out.fstring(n).u16(0).u16(0)
  const importOffset = out.length
  const fname = (s: string) => out.i32(N(s)).i32(0)
  const importEntry = (classPkg: string, className: string, outer: number, objectName: string) => {
    fname(classPkg); fname(className); out.i32(outer); fname(objectName)
    if (editor) fname('None') // PackageName
    out.i32(0) // bImportOptional
  }
  importEntry('/Script/CoreUObject', 'Package', 0, '/Script/Engine') // import 0, package index -1
  for (const c of classImports) importEntry('/Script/CoreUObject', 'Class', -1, c)
  const importCount = 1 + classImports.length

  const exportOffset = out.length
  const size = uassetExportSize(ue5)
  for (const e of exps) {
    const start = out.length
    const classIndex = -(1 + 1 + classImports.indexOf(e.cls)) // import i is index -(i + 1); import 0 is the package
    out
      .i32(classIndex).i32(0).i32(0).i32(0) // class, super, template, outer = package
      .i32(N(base)).i32(0) // object name
      .u32(0x8).i64(16).i64(0) // flags, serial size, serial offset
      .i32(0).i32(0).i32(0) // forced export, not for client, not for server
    if (ue5 < 1005) out.raw(new Array<number>(16).fill(0)) // package guid
    if (ue5 >= 1006) out.i32(0) // is inherited instance
    out.u32(0).i32(0).i32(e.isAsset ? 1 : 0) // package flags, not always loaded, bIsAsset
    if (ue5 >= 1003) out.i32(0) // bGeneratePublicHash
    out.i32(-1).i32(0).i32(0).i32(0).i32(0) // dependency counters
    if (ue5 >= 1010) out.i64(0).i64(0) // script serialization start / end offsets
    if (out.length - start !== size) throw new Error(`fixture bug: export entry ${out.length - start} != ${size}`)
  }
  const dependsOffset = out.length
  for (let i = 0; i < exps.length; i++) out.i32(0) // empty depends list per export
  const total = out.length + 16
  out.raw(new Array<number>(16).fill(0xab)) // pretend payload

  out.patchI32(totalHeaderSizeAt, total)
  out.patchI32(nameAt, names.length)
  out.patchI32(nameAt + 4, nameOffset)
  out.patchI32(exportAt, exps.length)
  out.patchI32(exportAt + 4, exportOffset)
  out.patchI32(importAt, importCount)
  out.patchI32(importAt + 4, importOffset)
  out.patchI32(dependsAt, dependsOffset)
  return out.done()
}

// ------------------------------------------------------------------ whole fixtures

/** Everything the end-to-end spec writes into one temp root, keyed by a short name. */
export async function buildEngineFixtures(): Promise<Record<string, EngineFixture>> {
  const f3 = await buildFixtures3d()
  const glb = f3.staticQuad!.files['3d/static.glb']!
  const png = await pngBytes(16, 16, 4)
  const out: Record<string, EngineFixture> = {}
  const godotBase: FileBytes = {
    'godot/project.godot': GODOT.project,
    'godot/models/crate.glb': glb,
    'godot/art/hero.png': png,
    'escape/secret.png': png, // inside the source root, outside the Godot project
  }

  out.godotMesh = {
    files: { ...godotBase, 'godot/scenes/mesh.tscn': GODOT.meshScene },
    main: 'godot/scenes/mesh.tscn',
    expected: {
      tags: ['godot', 'godot-scene', 'has-mesh'],
      metadata: { kind: 'scene', format: 3, rootType: 'Node3D', nodeCount: 2, nodeTypes: { Node3D: 1, MeshInstance3D: 1 } },
    },
  }
  out.godotSprite = {
    files: { 'godot/scenes/sprite.tscn': GODOT.spriteScene },
    main: 'godot/scenes/sprite.tscn',
    expected: {
      tags: ['godot', 'godot-2d', 'godot-scene', 'has-sprite'],
      metadata: { kind: 'scene', format: 3, rootType: 'Node2D', nodeCount: 2, nodeTypes: { Node2D: 1, Sprite2D: 1 } },
    },
  }
  out.godotFrames = {
    files: { 'godot/art/hero_frames.tres': GODOT.spriteFrames },
    main: 'godot/art/hero_frames.tres',
    expected: {
      tags: ['animated', 'godot', 'godot-resource', 'has-sprite'],
      metadata: { kind: 'resource', format: 3, resourceType: 'SpriteFrames' },
    },
  }
  out.godotMaterial = {
    files: { 'godot/art/crate_mat.tres': GODOT.material },
    main: 'godot/art/crate_mat.tres',
    expected: {
      tags: ['godot', 'godot-material', 'godot-resource', 'material', 'material:pbr'],
      metadata: { kind: 'resource', format: 3, resourceType: 'StandardMaterial3D' },
    },
  }
  out.godotScript = {
    files: { 'godot/scenes/with_script.tscn': GODOT.embeddedScript },
    main: 'godot/scenes/with_script.tscn',
    expected: {
      tags: ['godot', 'godot-scene'],
      metadata: { kind: 'scene', embeddedCodeSkipped: 1, subResourceTypes: ['GDScript'] },
    },
  }
  out.godotEscape = {
    files: { 'godot/scenes/escape.tscn': GODOT.escapeScene },
    main: 'godot/scenes/escape.tscn',
    expected: { tags: ['godot', 'godot-scene', 'has-mesh'], metadata: { kind: 'scene' } },
  }
  out.godotBroken = {
    files: { 'godot/scenes/broken.tscn': GODOT.broken },
    main: 'godot/scenes/broken.tscn',
    expected: { tags: [], metadata: {} },
  }

  const gmFrames = (name: string, n: number): FileBytes => {
    const f: FileBytes = {}
    for (let i = 1; i <= n; i++) f[`gm/sprites/${name}/${GM.frameName(i)}.png`] = png
    return f
  }
  out.gmSpriteNew = {
    files: { 'gm/sprites/spr_new/spr_new.yy': GM.spriteNew, ...gmFrames('spr_new', 3) },
    main: 'gm/sprites/spr_new/spr_new.yy',
    expected: {
      tags: ['animated', 'gamemaker', 'gm-sprite'],
      metadata: { resourceType: 'sprite', name: 'spr_new', width: 16, height: 16, frames: 3 },
    },
  }
  out.gmSpriteOld = {
    files: { 'gm/sprites/spr_old/spr_old.yy': GM.spriteOld, ...gmFrames('spr_old', 3) },
    main: 'gm/sprites/spr_old/spr_old.yy',
    expected: {
      tags: ['animated', 'gamemaker', 'gm-sprite'],
      metadata: { resourceType: 'sprite', name: 'spr_old', width: 32, height: 24, frames: 3 },
    },
  }
  out.gmRoom = {
    files: { 'gm/rooms/room_main/room_main.yy': GM.room },
    main: 'gm/rooms/room_main/room_main.yy',
    expected: {
      tags: ['gamemaker', 'gm-room'],
      metadata: { resourceType: 'room', name: 'room_main', width: 1024, height: 768, layers: 2, instances: 2 },
    },
  }
  out.gmObject = {
    files: {
      'gm/objects/obj_player/obj_player.yy': GM.object,
      // Event code lives next to the .yy. It is code: never read.
      'gm/objects/obj_player/Create_0.gml': `// ${MARKERS.gml}\nhp = 10;\n`,
    },
    main: 'gm/objects/obj_player/obj_player.yy',
    expected: {
      tags: ['gamemaker', 'gm-object'],
      metadata: { resourceType: 'object', name: 'obj_player', sprite: 'spr_new', events: 2 },
    },
  }
  out.gmProject = {
    files: { 'gm/Fixture.yyp': GM.project },
    main: 'gm/Fixture.yyp',
    expected: { tags: ['gamemaker', 'gm-project'], metadata: { resourceType: 'project', name: 'Fixture' } },
  }
  out.gmBroken = {
    files: { 'gm/broken/broken.yy': GM.broken },
    main: 'gm/broken/broken.yy',
    expected: { tags: [], metadata: {} },
  }

  const uasset = (key: string, assetClass: string, tags: string[]) => {
    const rel = `unreal/Content/${key}.uasset`
    out[key] = {
      files: { [rel]: buildUasset({ assetClass }) },
      main: rel,
      expected: { tags, metadata: { supported: true, assetClass, imports: 2, exports: 1 } },
    }
  }
  uasset('ueStaticMesh', 'StaticMesh', ['ue-static-mesh', 'unreal'])
  uasset('ueTexture', 'Texture2D', ['ue-texture', 'unreal'])
  uasset('ueMaterial', 'Material', ['ue-material', 'unreal'])
  uasset('ueBlueprint', 'Blueprint', ['ue-blueprint', 'unreal'])
  out.ueUnknownVersion = {
    files: { 'unreal/Content/ueUnknownVersion.uasset': buildUasset({ assetClass: 'StaticMesh', fileVersionUE5: 9999 }) },
    main: 'unreal/Content/ueUnknownVersion.uasset',
    expected: { tags: ['unreal', 'unreal-unsupported-version'], metadata: { supported: false } },
  }
  out.ueTruncated = {
    files: { 'unreal/Content/ueTruncated.uasset': buildUasset({ assetClass: 'Material' }).slice(0, 37) },
    main: 'unreal/Content/ueTruncated.uasset',
    expected: { tags: [], metadata: {} },
  }
  out.ueMap = {
    files: { 'unreal/Content/Maps/Empty.umap': buildUasset({ assetClass: 'World', packageName: '/Game/Maps/Empty' }) },
    main: 'unreal/Content/Maps/Empty.umap',
    expected: { tags: ['ue-map', 'unreal'], metadata: { supported: true, assetClass: 'World', isMap: true } },
  }

  out.ueExportWins = {
    files: { 'unreal/Content/ueExportWins.uasset': buildUasset({ assetClass: 'StaticMesh', extraImportClasses: ['Material', 'Material'] }) },
    main: 'unreal/Content/ueExportWins.uasset',
    expected: { tags: ['ue-static-mesh', 'unreal'], metadata: { supported: true, assetClass: 'StaticMesh', imports: 4, exports: 1 } },
  }
  out.ueEditorSaved = {
    files: { 'unreal/Content/ueEditorSaved.uasset': buildUasset({ assetClass: 'Texture2D', editorSaved: true }) },
    main: 'unreal/Content/ueEditorSaved.uasset',
    expected: { tags: ['ue-texture', 'unreal'], metadata: { supported: true, assetClass: 'Texture2D', imports: 2, exports: 1 } },
  }
  out.ueBlueprintTwoExports = {
    files: {
      'unreal/Content/ueBlueprintTwoExports.uasset': buildUasset({
        assetClass: 'Blueprint',
        exports: [
          { cls: 'BlueprintGeneratedClass', isAsset: false }, // first in the file, not the asset
          { cls: 'Blueprint', isAsset: true },
        ],
      }),
    },
    main: 'unreal/Content/ueBlueprintTwoExports.uasset',
    expected: { tags: ['ue-blueprint', 'unreal'], metadata: { supported: true, assetClass: 'Blueprint', imports: 3, exports: 2 } },
  }
  out.ueFuture = {
    files: { 'unreal/Content/ueFuture.uasset': buildUasset({ assetClass: 'StaticMesh', fileVersionUE5: 1019 }) },
    main: 'unreal/Content/ueFuture.uasset',
    expected: { tags: ['unreal', 'unreal-unsupported-version'], metadata: { supported: false } },
  }

  out.godotTyped = {
    files: { 'godot/scenes/typed.tscn': GODOT.typed },
    main: 'godot/scenes/typed.tscn',
    expected: { tags: ['godot', 'godot-scene'], metadata: { kind: 'scene', nodeCount: 2, rootType: 'Node' } },
  }
  out.godotHugePath = {
    files: { 'godot/scenes/hugepath.tscn': GODOT.hugePath() },
    main: 'godot/scenes/hugepath.tscn',
    expected: { tags: ['godot', 'godot-2d', 'godot-scene'], metadata: { kind: 'scene' } },
  }
  out.godotSecretError = {
    files: { 'godot/scenes/secret_error.tres': GODOT.secretError },
    main: 'godot/scenes/secret_error.tres',
    expected: { tags: [], metadata: {} },
  }
  out.gmBigName = {
    files: {
      'gm/sprites/spr_big/spr_big.yy': GM.bigName(),
      [`gm/sprites/spr_big/${GM.frameName(1)}.png`]: png,
      [`gm/sprites/spr_big/${GM.frameName(2)}.png`]: png,
    },
    main: 'gm/sprites/spr_big/spr_big.yy',
    expected: { tags: ['animated', 'gamemaker', 'gm-sprite'], metadata: { resourceType: 'sprite' } },
  }
  out.gmBison = {
    files: { 'gm/grammar/parser.yy': GM.bison },
    main: 'gm/grammar/parser.yy',
    expected: { tags: [], metadata: {} },
  }

  // Code files that must never be read.
  out.codeFiles = {
    files: {
      'godot/scripts/player.gd': `extends Node\n# ${MARKERS.gdFile}\n`,
      'shaders/water.hlsl': `float4 main() : SV_Target { return 0; }\n// ${MARKERS.shader}\n`,
    },
    main: 'godot/scripts/player.gd',
    expected: { tags: [], metadata: {} },
  }
  return out
}

/** Flattens fixtures into one `{ relPath: bytes }` map for writing to disk. */
export function allFiles(fixtures: Record<string, EngineFixture>): FileBytes {
  const files: FileBytes = {}
  for (const f of Object.values(fixtures)) Object.assign(files, f.files)
  return files
}

/** Valid seeds for the fuzz tests. */
export function fuzzSeeds() {
  return {
    godot: [GODOT.meshScene, GODOT.spriteScene, GODOT.spriteFrames, GODOT.material, GODOT.embeddedScript, GODOT.escapeScene] as string[],
    yy: [GM.spriteNew, GM.spriteOld, GM.room, GM.object, GM.project] as string[],
    uasset: ['StaticMesh', 'Texture2D', 'Material', 'Blueprint'].map((c) => buildUasset({ assetClass: c })),
  }
}
