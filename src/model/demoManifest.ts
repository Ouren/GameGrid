/**
 * Pure synthetic asset manifest and deterministic builders for `Starforge Arena (Demo)`.
 * Zero `node:fs` access — consumed by both `src/model/demoProject.ts` (`DEMO_PATHS`) and the
 * thin disk writer in `src/storage/demoProject.ts` (`buildDemoEntries`).
 */
import zlib from 'node:zlib'

export const DEMO_PATHS = {
  projectGodot: 'project.godot',
  crateAlbedo: 'textures/crate_albedo.png',
  crateNormal: 'textures/crate_normal.png',
  heroSheet: 'textures/hero_sheet.png',
  crateModel: 'models/sci_fi_crate.glb',
  crateMaterial: 'materials/crate_metal.tres',
  arenaScene: 'scenes/arena_01.tscn',
  hudScene: 'scenes/hud_panel.tscn',
  laserAudio: 'audio/laser_shot.wav',
  weaponsJson: 'config/weapons.json',
  arenaRulesYaml: 'config/arena_rules.yaml',
  missingDecalRef: 'res://textures/missing_decal.png',
} as const

export type DemoFileEntry = readonly [relPath: string, data: Buffer]

// ------------------------------------------------------------------ PNG encoder (zero dependencies)

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(chunks: Uint8Array[]): number {
  let c = 0xffffffff
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      c = CRC_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32([typeBuf, data]), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

function encodePng(width: number, height: number, channels: 3 | 4, pixel: (x: number, y: number) => readonly number[]): Buffer {
  const stride = 1 + width * channels
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride
    raw[rowStart] = 0 // filter: None
    for (let x = 0; x < width; x++) {
      const p = pixel(x, y)
      const off = rowStart + 1 + x * channels
      for (let c = 0; c < channels; c++) raw[off + c] = Math.max(0, Math.min(255, Math.round(p[c] ?? 0)))
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = channels === 4 ? 6 : 2 // RGBA or RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const idat = zlib.deflateSync(raw, { level: 6 })
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

function buildCrateAlbedoPng(): Buffer {
  return encodePng(64, 64, 4, (x, y) => {
    const edge = x < 4 || x >= 60 || y < 4 || y >= 60
    const innerTrim = x === 8 || x === 55 || y === 8 || y === 55
    const cross = Math.abs(x - 31.5) < 1.2 || Math.abs(y - 31.5) < 1.2
    const stripe = y >= 50 && y < 56 && x >= 10 && x < 54 && ((x + y) >> 2) % 2 === 0
    if (edge) return [46, 56, 68, 255]
    if (stripe) return [214, 152, 54, 255]
    if (innerTrim) return [124, 152, 174, 255]
    if (cross) return [64, 78, 92, 255]
    const brush = ((x * 13 + y * 3) & 7) - 3
    return [92 + brush, 106 + brush, 120 + brush, 255]
  })
}

function buildCrateNormalPng(): Buffer {
  return encodePng(64, 64, 3, (x, y) => {
    let nx = 0
    let ny = 0
    if (x < 4) nx = -0.6
    else if (x >= 60) nx = 0.6
    else if (x === 8 || x === 32) nx = -0.35
    else if (x === 55 || x === 31) nx = 0.35

    if (y < 4) ny = -0.6
    else if (y >= 60) ny = 0.6
    else if (y === 8 || y === 32) ny = -0.35
    else if (y === 55 || y === 31) ny = 0.35

    const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny))
    return [(nx * 0.5 + 0.5) * 255, (ny * 0.5 + 0.5) * 255, (nz * 0.5 + 0.5) * 255]
  })
}

function buildHeroSheetPng(): Buffer {
  return encodePng(128, 64, 4, (x, y) => {
    const frame = x < 64 ? 0 : 1
    const lx = x % 64
    const ly = y
    const bob = frame === 1 ? -2 : 0
    const dx = lx - 32
    const head = dx * dx + (ly - (20 + bob)) * (ly - (20 + bob)) <= 9 * 9
    const visor = Math.abs(dx) <= 6 && ly >= 18 + bob && ly <= 21 + bob
    const torso = Math.abs(dx) <= 10 && ly >= 30 + bob && ly <= 48 + bob
    const legs = (Math.abs(dx + 5) <= 3 || Math.abs(dx - 5) <= 3) && ly >= 49 + bob && ly <= 59 + bob
    if (visor) return [72, 212, 228, 255]
    if (head) return [218, 226, 236, 255]
    if (torso) return [58, 122, 168, 255]
    if (legs) return [42, 54, 68, 255]
    return [0, 0, 0, 0]
  })
}

// ------------------------------------------------------------------ GLB unit cube (zero dependencies)

function buildCrateGlb(): Buffer {
  const s = 0.5
  const positions = new Float32Array([
    -s, -s, s, s, -s, s, s, s, s, -s, s, s,
    s, -s, -s, -s, -s, -s, -s, s, -s, s, s, -s,
    s, -s, s, s, -s, -s, s, s, -s, s, s, s,
    -s, -s, -s, -s, -s, s, -s, s, s, -s, s, -s,
    -s, s, s, s, s, s, s, s, -s, -s, s, -s,
    -s, -s, -s, s, -s, -s, s, -s, s, -s, -s, s,
  ])
  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ])
  const uvs = new Float32Array([
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
  ])
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ])

  const posBuf = Buffer.from(positions.buffer)
  const normBuf = Buffer.from(normals.buffer)
  const uvBuf = Buffer.from(uvs.buffer)
  const idxBuf = Buffer.from(indices.buffer)
  const binRaw = Buffer.concat([posBuf, normBuf, uvBuf, idxBuf])
  const binPad = (4 - (binRaw.length % 4)) % 4
  const binChunk = binPad ? Buffer.concat([binRaw, Buffer.alloc(binPad)]) : binRaw

  const jsonObj = {
    asset: { version: '2.0', generator: 'GameGrid Demo' },
    scene: 0,
    scenes: [{ name: 'CrateScene', nodes: [0] }],
    nodes: [{ name: 'SciFiCrate', mesh: 0 }],
    materials: [
      {
        name: 'CrateMetal',
        pbrMetallicRoughness: {
          baseColorFactor: [0.68, 0.76, 0.84, 1.0],
          metallicFactor: 0.75,
          roughnessFactor: 0.35,
        },
      },
    ],
    meshes: [
      {
        name: 'SciFiCrateMesh',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: binRaw.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length, byteLength: normBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length + normBuf.length, byteLength: uvBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length + normBuf.length + uvBuf.length, byteLength: idxBuf.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-s, -s, -s], max: [s, s, s] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 2, componentType: 5126, count: 24, type: 'VEC2', min: [0, 0], max: [1, 1] },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR', min: [0], max: [23] },
    ],
  }

  const jsonRaw = Buffer.from(JSON.stringify(jsonObj), 'utf8')
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4
  const jsonChunk = jsonPad ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(totalLength, 8)

  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(jsonChunk.length, 0)
  jsonHeader.writeUInt32LE(0x4e4f534a, 4)

  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(binChunk.length, 0)
  binHeader.writeUInt32LE(0x004e4942, 4)

  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk])
}

// ------------------------------------------------------------------ PCM WAV encoder (zero dependencies)

function buildLaserShotWav(): Buffer {
  const sampleRate = 22050
  const channels = 1
  const bitsPerSample = 16
  const sampleCount = 5512
  const dataSize = sampleCount * channels * (bitsPerSample / 8)
  const buf = Buffer.alloc(44 + dataSize)

  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28)
  buf.writeUInt16LE(channels * (bitsPerSample / 8), 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)

  let phase = 0
  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount
    const freq = 1320 * Math.pow(0.14, t)
    phase += (2 * Math.PI * freq) / sampleRate
    const env = Math.pow(1 - t, 1.8)
    const sample = Math.sin(phase) * env * 0.7
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2)
  }
  return buf
}

// ------------------------------------------------------------------ Godot 4 text assets & configs

const PROJECT_GODOT = `; Engine configuration file.
config_version=5

[application]

config/name="Starforge Arena"
config/features=PackedStringArray("4.3")
run/main_scene="res://${DEMO_PATHS.arenaScene}"
`

const CRATE_METAL_TRES = `[gd_resource type="StandardMaterial3D" load_steps=3 format=3 uid="uid://demokratemetal01"]

[ext_resource type="Texture2D" path="res://${DEMO_PATHS.crateAlbedo}" id="1_albedo"]
[ext_resource type="Texture2D" path="res://${DEMO_PATHS.crateNormal}" id="2_normal"]

[resource]
albedo_texture = ExtResource("1_albedo")
metallic = 0.75
roughness = 0.35
normal_enabled = true
normal_texture = ExtResource("2_normal")
`

const ARENA_01_TSCN = `[gd_scene load_steps=4 format=3 uid="uid://demoarena000001"]

[ext_resource type="PackedScene" path="res://${DEMO_PATHS.crateModel}" id="1_crate"]
[ext_resource type="Material" path="res://${DEMO_PATHS.crateMaterial}" id="2_mat"]
[ext_resource type="Texture2D" path="${DEMO_PATHS.missingDecalRef}" id="3_missing"]

[node name="Arena01" type="Node3D"]

[node name="KeyLight" type="DirectionalLight3D" parent="."]
transform = Transform3D(0.866025, -0.353553, 0.353553, 0, 0.707107, 0.707107, -0.5, -0.612372, 0.612372, 0, 6, 0)

[node name="Crate" type="MeshInstance3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 0)
surface_material_override/0 = ExtResource("2_mat")

[node name="CrateScene" parent="." instance=ExtResource("1_crate")]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, -1)

[node name="ArenaDecal" type="Decal" parent="."]
texture_albedo = ExtResource("3_missing")
`

const HUD_PANEL_TSCN = `[gd_scene load_steps=2 format=3 uid="uid://demohudpanel001"]

[ext_resource type="Texture2D" path="res://${DEMO_PATHS.heroSheet}" id="1_hero"]

[node name="HudPanel" type="Control"]
layout_mode = 3
anchors_preset = 15

[node name="Portrait" type="Sprite2D" parent="."]
texture = ExtResource("1_hero")
`

const WEAPONS_JSON = `${JSON.stringify(
  {
    version: 1,
    weapons: [
      { id: 'pulse_rifle', name: 'Pulse Rifle', damage: 18, fireRate: 7.5, magazine: 28 },
      { id: 'arc_pistol', name: 'Arc Pistol', damage: 26, fireRate: 3.2, magazine: 12 },
      { id: 'plasma_lance', name: 'Plasma Lance', damage: 72, fireRate: 1.1, magazine: 5 },
    ],
  },
  null,
  2,
)}\n`

const ARENA_RULES_YAML = `arena:
  name: Starforge Arena 01
  max_players: 8
  score_limit: 25
  match_duration_sec: 480
  respawn_delay_sec: 3
  pickup_respawn_sec: 20
`

/** Builds every file entry for the synthetic Godot 4 demo project deterministically in memory. */
export function buildDemoEntries(): DemoFileEntry[] {
  return [
    [DEMO_PATHS.projectGodot, Buffer.from(PROJECT_GODOT, 'utf8')],
    [DEMO_PATHS.crateAlbedo, buildCrateAlbedoPng()],
    [DEMO_PATHS.crateNormal, buildCrateNormalPng()],
    [DEMO_PATHS.heroSheet, buildHeroSheetPng()],
    [DEMO_PATHS.crateModel, buildCrateGlb()],
    [DEMO_PATHS.crateMaterial, Buffer.from(CRATE_METAL_TRES, 'utf8')],
    [DEMO_PATHS.arenaScene, Buffer.from(ARENA_01_TSCN, 'utf8')],
    [DEMO_PATHS.hudScene, Buffer.from(HUD_PANEL_TSCN, 'utf8')],
    [DEMO_PATHS.laserAudio, buildLaserShotWav()],
    [DEMO_PATHS.weaponsJson, Buffer.from(WEAPONS_JSON, 'utf8')],
    [DEMO_PATHS.arenaRulesYaml, Buffer.from(ARENA_RULES_YAML, 'utf8')],
  ]
}
