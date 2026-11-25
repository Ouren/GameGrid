/**
 * Fixtures and pixel checks for the step-7 preview gate (docs/contracts/step-7-preview.md §5).
 * Everything is generated: a GameMaker sprite with three solid-colour PNG frames, a Godot project
 * whose scene holds a coloured cube GLB, a plain PNG and a .gd code file. No real engine files.
 * Pixel checks use sharp with tolerances, never baselines, because SwiftShader may be rendering.
 */
import { Document, NodeIO } from '@gltf-transform/core'
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'

import { GM } from './fixturesEngine'

export type Rgb = [number, number, number]

/** Clearly different, strongly saturated frame colours (red, green, blue). */
export const FRAME_COLORS: Rgb[] = [
  [220, 30, 30],
  [30, 200, 30],
  [30, 60, 230],
]

/** Cube base colour (orange). Lighting changes brightness, not hue, so checks go by hue. */
export const CUBE_COLOR: Rgb = [255, 128, 0]

export const REL = {
  sprite: 'gm/sprites/spr_new/spr_new.yy',
  scene: 'godot/scenes/cube.tscn',
  cube: 'godot/models/cube.glb',
  png: 'art/photo.png',
  code: 'godot/scripts/player.gd',
} as const

export const CODE_MARKER = 'GG_PREVIEW_CODE_MARKER_2c81'

async function solidPng(rgb: Rgb, size: number): Promise<Buffer> {
  return sharp({ create: { width: size, height: size, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } })
    .png()
    .toBuffer()
}

/** A cube with normals and one orange material, built with glTF-Transform. */
async function cubeGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const faces: { n: number[]; v: number[][] }[] = [
    { n: [0, 0, 1], v: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], v: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { n: [1, 0, 0], v: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], v: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 1, 0], v: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [0, -1, 0], v: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
  ]
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  faces.forEach((f, i) => {
    for (const v of f.v) {
      positions.push(...v)
      normals.push(...f.n)
    }
    const b = i * 4
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3)
  })
  const acc = (type: string, array: Float32Array | Uint16Array) =>
    doc.createAccessor().setType(type as never).setArray(array as never).setBuffer(buffer)
  const material = doc
    .createMaterial('orange')
    .setBaseColorFactor([1, Math.pow(CUBE_COLOR[1] / 255, 2.2), 0, 1]) // linear space
    .setMetallicFactor(0)
    .setRoughnessFactor(0.9)
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', acc('VEC3', new Float32Array(positions)))
    .setAttribute('NORMAL', acc('VEC3', new Float32Array(normals)))
    .setIndices(acc('SCALAR', new Uint16Array(indices)))
    .setMaterial(material)
  const mesh = doc.createMesh('cube').addPrimitive(prim)
  doc.createScene('scene').addChild(doc.createNode('cube').setMesh(mesh))
  return new NodeIO().writeBinary(doc)
}

/** The cube again, with one two-second clip that slides it up and down. */
export async function animatedCubeGlb(): Promise<Uint8Array> {
  const io = new NodeIO()
  const doc = await io.readBinary(await cubeGlb())
  const buffer = doc.getRoot().listBuffers()[0]!
  const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1, 2])).setBuffer(buffer)
  const moves = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 0])).setBuffer(buffer)
  const sampler = doc.createAnimationSampler().setInput(times).setOutput(moves)
  const channel = doc.createAnimationChannel().setTargetNode(doc.getRoot().listNodes()[0]!).setTargetPath('translation').setSampler(sampler)
  doc.createAnimation('bob').addSampler(sampler).addChannel(channel)
  return io.writeBinary(doc)
}

export interface PreviewProject {
  root: string
  rel: typeof REL
}

/** Writes the fixture project into `root` (which must exist). */
export async function writePreviewProject(root: string): Promise<PreviewProject> {
  const put = (rel: string, content: Uint8Array | string) => {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  // GameMaker: a new-style sprite with three frames, each a solid colour, next to the .yy.
  put(REL.sprite, GM.spriteNew)
  for (let i = 0; i < 3; i++) {
    put(`gm/sprites/spr_new/${GM.frameName(i + 1)}.png`, await solidPng(FRAME_COLORS[i]!, 16))
  }
  // Godot: project + scene with a MeshInstance3D + the cube it references.
  put('godot/project.godot', 'config_version=5\n\n[application]\n\nconfig/name="Preview Fixture"\n')
  put(REL.cube, await cubeGlb())
  put(
    REL.scene,
    `[gd_scene load_steps=2 format=3 uid="uid://cubescene"]

[ext_resource type="PackedScene" path="res://models/cube.glb" id="1_cube"]

[node name="Root" type="Node3D"]

[node name="Cube" type="MeshInstance3D" parent="."]
`,
  )
  put(REL.png, await solidPng([240, 200, 20], 64))
  put(REL.code, `extends Node\n# ${CODE_MARKER}\n`)
  return { root, rel: REL }
}

// ------------------------------------------------------------------ pixel checks

interface Pixels {
  data: Buffer
  width: number
  height: number
  channels: number
}

async function pixels(png: Buffer): Promise<Pixels> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, channels: info.channels }
}

const saturation = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b)

function hue(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

const hueDistance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))

/**
 * The most common colour among saturated pixels (greys such as the checkerboard background are
 * ignored), bucketed to 16 levels per channel. Returns null when nothing is saturated.
 */
export async function dominantColor(png: Buffer): Promise<{ rgb: Rgb; share: number } | null> {
  const p = await pixels(png)
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  let saturated = 0
  for (let i = 0; i < p.data.length; i += p.channels) {
    const r = p.data[i]!, g = p.data[i + 1]!, b = p.data[i + 2]!
    if (saturation(r, g, b) < 80) continue
    saturated++
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    e.n++; e.r += r; e.g += g; e.b += b
    buckets.set(key, e)
  }
  if (saturated === 0) return null
  const best = [...buckets.values()].sort((a, b) => b.n - a.n)[0]!
  return { rgb: [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)], share: best.n / (p.width * p.height) }
}

export const colorDistance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Index of the frame colour within `tolerance` (Euclidean RGB) of `rgb`, or -1. */
export function matchFrame(rgb: Rgb, tolerance = 70): number {
  let best = -1
  let bestD = tolerance
  FRAME_COLORS.forEach((c, i) => {
    const d = colorDistance(rgb, c)
    if (d <= bestD) { best = i; bestD = d }
  })
  return best
}

/** Share of all pixels that are saturated and within `hueTolerance` degrees of `target`'s hue. */
export async function hueShare(png: Buffer, target: Rgb, hueTolerance = 22): Promise<number> {
  const p = await pixels(png)
  const th = hue(...target)
  let n = 0
  for (let i = 0; i < p.data.length; i += p.channels) {
    const r = p.data[i]!, g = p.data[i + 1]!, b = p.data[i + 2]!
    if (saturation(r, g, b) < 60 || Math.max(r, g, b) < 40) continue
    if (hueDistance(hue(r, g, b), th) <= hueTolerance) n++
  }
  return n / (p.width * p.height)
}

/** Number of distinct colours after bucketing to 8 levels per channel. A flat image has 1. */
export async function distinctColors(png: Buffer): Promise<number> {
  const p = await pixels(png)
  const seen = new Set<number>()
  for (let i = 0; i < p.data.length; i += p.channels) {
    seen.add(((p.data[i]! >> 5) << 6) | ((p.data[i + 1]! >> 5) << 3) | (p.data[i + 2]! >> 5))
  }
  return seen.size
}

/** Mean absolute per-channel difference (0..255) between two screenshots; -1 if the sizes differ. */
export async function meanDifference(a: Buffer, b: Buffer): Promise<number> {
  const pa = await pixels(a)
  const pb = await pixels(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return -1
  let sum = 0
  for (let i = 0; i < pa.data.length; i++) sum += Math.abs(pa.data[i]! - pb.data[i]!)
  return sum / pa.data.length
}
