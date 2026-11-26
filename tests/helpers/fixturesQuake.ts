/**
 * Quake-family fixtures, written from docs/engines/quake.md §1: map text by hand and WAD archives
 * built byte by byte. Everything here is generated; nothing is copied from a project or a game.
 * The Valve 220 axes are one constant dummy pair: the parser only stores them.
 */

export type Vec3 = readonly [number, number, number]
export type FaceFormat = 'valve' | 'standard'
export type Pair = readonly [string, string]

const encoder = new TextEncoder()
export const utf8 = (s: string): Uint8Array => encoder.encode(s)

/** One byte per character (code points 0..255 only). For raw, non-UTF-8 input. */
export function rawBytes(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff)
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

// ------------------------------------------------------------------ .map text

export const point = (p: Vec3): string => `( ${p[0]} ${p[1]} ${p[2]} )`

export const VALVE_TAIL = '[ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1'
export const STANDARD_TAIL = '0 0 0 1 1'

export function faceLine(points: readonly [Vec3, Vec3, Vec3], texture: string, format: FaceFormat = 'valve', trailing = ''): string {
  const tail = format === 'valve' ? VALVE_TAIL : STANDARD_TAIL
  return `${points.map(point).join(' ')} ${texture} ${tail}${trailing ? ` ${trailing}` : ''}`
}

/**
 * The three points of each face of an axis-aligned box, ordered so that
 * normalize((p3 - p1) x (p2 - p1)) points out of the box (§1.1).
 * Order: +x, -x, +y, -y, +z, -z.
 */
export function boxPoints(min: Vec3, max: Vec3): [Vec3, Vec3, Vec3][] {
  const axis = (i: number): Vec3 => [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]
  const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const face = (origin: Vec3, toP2: number, toP3: number): [Vec3, Vec3, Vec3] => [origin, add(origin, axis(toP2)), add(origin, axis(toP3))]
  const [X, Y, Z] = [0, 1, 2]
  return [
    face([max[0], min[1], min[2]], Z, Y),
    face(min, Y, Z),
    face([min[0], max[1], min[2]], X, Z),
    face(min, Z, X),
    face([min[0], min[1], max[2]], Y, X),
    face(min, X, Y),
  ]
}

export interface BoxOptions {
  min?: Vec3
  max?: Vec3
  /** One name for all faces, or six names. */
  texture?: string | readonly string[]
  format?: FaceFormat
  trailing?: string
}

/** A closed axis-aligned box brush, braces included. */
export function boxBrush(o: BoxOptions = {}): string {
  const min = o.min ?? [0, 0, 0]
  const max = o.max ?? [64, 64, 64]
  const texture = o.texture ?? 'wall'
  const lines = boxPoints(min, max).map((p, i) => faceLine(p, typeof texture === 'string' ? texture : texture[i]!, o.format ?? 'valve', o.trailing))
  return `{\n${lines.join('\n')}\n}`
}

/** A brush with `faces` face lines. Not a meaningful solid: for parser limits only. */
export function manyFaceBrush(faces: number, texture = 't'): string {
  const line = `( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) ${texture} ${STANDARD_TAIL}\n`
  return `{\n${line.repeat(faces)}}`
}

/** `props` is a list of pairs so that `__proto__` and repeated keys can be written. */
export function entity(props: readonly Pair[], blocks: readonly string[] = []): string {
  return ['{', ...props.map(([k, v]) => `"${k}" "${v}"`), ...blocks, '}'].join('\n')
}

export function mapText(entities: readonly string[], header = ''): string {
  return `${header}${entities.join('\n')}\n`
}

export const worldspawn = (blocks: readonly string[] = [], extra: readonly Pair[] = []): string =>
  entity([['classname', 'worldspawn'], ...extra], blocks)

export const tbLayer = (id: string, name: string, extra: readonly Pair[] = [], blocks: readonly string[] = []): string =>
  entity([['classname', 'func_group'], ['_tb_type', '_tb_layer'], ['_tb_name', name], ['_tb_id', id], ...extra], blocks)

export const tbGroup = (id: string, name: string, extra: readonly Pair[] = [], blocks: readonly string[] = []): string =>
  entity([['classname', 'func_group'], ['_tb_type', '_tb_group'], ['_tb_name', name], ['_tb_id', id], ...extra], blocks)

/** A small valid map in either face format, with the usual TrenchBroom header comments. */
export function simpleMap(format: FaceFormat = 'valve'): string {
  return mapText(
    [
      worldspawn([boxBrush({ format })], [['mapversion', format === 'valve' ? '220' : '1'], ['message', 'Test Room'], ['wad', 'one.wad;two.wad']]),
      entity([['classname', 'info_player_start'], ['origin', '32 32 88'], ['angle', '90']]),
      entity([['classname', 'func_door']], [boxBrush({ min: [100, 0, 0], max: [116, 64, 96], texture: 'door', format })]),
    ],
    `// Game: Test Game\n// Format: ${format === 'valve' ? 'Valve' : 'Standard'}\n`,
  )
}

/**
 * Entity indices in `trenchBroomMap()`:
 * 0 worldspawn, 1 hidden layer "1", 2 omitted layer "2", 3 group "3" in layer 1,
 * 4 group "4" nested in group 3, 5 light in group 4, 6 door in group 3, 7 group "5" in layer 2,
 * 8 monster in group 5, 9 free group "6", 10 item in group 6, 11 and 12 player starts.
 */
export function trenchBroomMap(): string {
  return mapText([
    worldspawn([boxBrush()]),
    tbLayer('1', 'Hidden layer', [['_tb_layer_hidden', '1'], ['_tb_layer_sort_index', '0']], [boxBrush({ min: [128, 0, 0], max: [192, 64, 64] })]),
    tbLayer('2', 'Not exported', [['_tb_layer_omit_from_export', '1']]),
    tbGroup('3', 'Outer', [['_tb_layer', '1']], [boxBrush({ min: [256, 0, 0], max: [320, 64, 64] })]),
    tbGroup('4', 'Inner', [['_tb_group', '3']]),
    entity([['classname', 'light'], ['origin', '0 0 32'], ['_tb_group', '4']]),
    entity([['classname', 'func_door'], ['_tb_group', '3']], [boxBrush({ texture: 'door' })]),
    tbGroup('5', 'In omitted layer', [['_tb_layer', '2']]),
    entity([['classname', 'monster_thing'], ['origin', '0 0 0'], ['_tb_group', '5']]),
    tbGroup('6', 'Free'),
    entity([['classname', 'item_thing'], ['origin', '1 2 3'], ['_tb_group', '6']]),
    entity([['classname', 'info_player_start'], ['origin', '0 0 24']]),
    entity([['classname', 'info_player_deathmatch'], ['origin', '8 8 24']]),
  ])
}

// ------------------------------------------------------------------ WAD bytes

export const WAD_HEADER_BYTES = 12
export const WAD_ENTRY_BYTES = 32
export const MIPTEX_HEADER_BYTES = 40

/** Up to `length` bytes of `name`, NUL-padded; a name of exactly `length` has no terminator. */
function writeName(target: Uint8Array, at: number, name: string, length = 16): void {
  target.set(rawBytes(name).subarray(0, length), at)
}

export interface MiptexOptions {
  name?: string
  width: number
  height: number
  /** Overrides the packed mip offsets. */
  offsets?: readonly [number, number, number, number]
  /** Bytes left between the header and mip 0. */
  gap?: number
  /** WAD3: a u16 count and `count` RGB triples after mip 3. */
  paletteColours?: number
}

export const mipLength = (width: number, height: number, i: number): number => (width >>> i) * (height >>> i)

export function packedMipOffsets(width: number, height: number, gap = 0): [number, number, number, number] {
  const out: [number, number, number, number] = [0, 0, 0, 0]
  let at = MIPTEX_HEADER_BYTES + gap
  for (let i = 0; i < 4; i++) {
    out[i] = at
    at += mipLength(width, height, i)
  }
  return out
}

/** Only the 40-byte header: sizes and offsets may lie. */
export function miptexHeader(o: MiptexOptions): Uint8Array {
  const out = new Uint8Array(MIPTEX_HEADER_BYTES)
  const dv = new DataView(out.buffer)
  writeName(out, 0, o.name ?? 'tex')
  dv.setUint32(16, o.width >>> 0, true)
  dv.setUint32(20, o.height >>> 0, true)
  const offsets = o.offsets ?? packedMipOffsets(o.width, o.height, o.gap)
  offsets.forEach((v, i) => dv.setUint32(24 + i * 4, v >>> 0, true))
  return out
}

/** A whole miptex lump with generated pixels. Use only with small sizes. */
export function miptexLump(o: MiptexOptions): Uint8Array {
  let pixels = o.gap ?? 0
  for (let i = 0; i < 4; i++) pixels += mipLength(o.width, o.height, i)
  const palette = o.paletteColours === undefined ? 0 : 2 + o.paletteColours * 3
  const out = new Uint8Array(MIPTEX_HEADER_BYTES + pixels + palette)
  out.set(miptexHeader(o), 0)
  for (let i = 0; i < pixels; i++) out[MIPTEX_HEADER_BYTES + i] = i & 0xff
  if (o.paletteColours !== undefined) {
    const at = MIPTEX_HEADER_BYTES + pixels
    new DataView(out.buffer).setUint16(at, o.paletteColours, true)
    for (let i = 0; i < o.paletteColours * 3; i++) out[at + 2 + i] = (i * 7) & 0xff
  }
  return out
}

export interface DirEntrySpec {
  offset: number
  diskSize: number
  size?: number
  type: number
  compression?: number
  name: string
}

export function directoryBytes(entries: readonly DirEntrySpec[]): Uint8Array {
  const out = new Uint8Array(entries.length * WAD_ENTRY_BYTES)
  const dv = new DataView(out.buffer)
  entries.forEach((e, i) => {
    const at = i * WAD_ENTRY_BYTES
    dv.setInt32(at, e.offset | 0, true)
    dv.setInt32(at + 4, e.diskSize | 0, true)
    dv.setInt32(at + 8, (e.size ?? e.diskSize) | 0, true)
    out[at + 12] = e.type
    out[at + 13] = e.compression ?? 0
    writeName(out, at + 16, e.name)
  })
  return out
}

export function wadHeaderBytes(magic: string, entryCount: number, directoryOffset: number): Uint8Array {
  const out = new Uint8Array(WAD_HEADER_BYTES)
  out.set(rawBytes(magic).subarray(0, 4), 0)
  const dv = new DataView(out.buffer)
  dv.setInt32(4, entryCount | 0, true)
  dv.setInt32(8, directoryOffset | 0, true)
  return out
}

export interface LumpSpec {
  name: string
  type: number
  data: Uint8Array
  compression?: number
  /** Directory lies, applied over the true values. */
  offset?: number
  diskSize?: number
}

/** Header, lumps in order, then the directory. */
export function buildWad(kind: 'WAD2' | 'WAD3', lumps: readonly LumpSpec[]): Uint8Array {
  let at = WAD_HEADER_BYTES
  const entries: DirEntrySpec[] = lumps.map((l) => {
    const entry = { name: l.name, type: l.type, compression: l.compression, offset: l.offset ?? at, diskSize: l.diskSize ?? l.data.length }
    at += l.data.length
    return entry
  })
  return concatBytes(wadHeaderBytes(kind, lumps.length, at), ...lumps.map((l) => l.data), directoryBytes(entries))
}

/** A valid archive with miptex and non-miptex lumps. */
export function sampleWad(kind: 'WAD2' | 'WAD3'): Uint8Array {
  const type = kind === 'WAD2' ? 0x44 : 0x43
  const paletteColours = kind === 'WAD3' ? 256 : undefined
  return buildWad(kind, [
    { name: 'wall', type, data: miptexLump({ name: 'wall', width: 16, height: 16, paletteColours }) },
    { name: '{fence', type, data: miptexLump({ name: '{fence', width: 32, height: 16, paletteColours }) },
    { name: 'picture', type: 0x42, data: new Uint8Array(24) },
    { name: '*water', type, data: miptexLump({ name: '*water', width: 8, height: 8, paletteColours }) },
  ])
}

// ------------------------------------------------------------------ geometry solids

export type FacePoints = readonly [Vec3, Vec3, Vec3]

/** A brush from explicit face points. `tail` is everything after the texture name. Lists repeat. */
export function brushOf(faces: readonly FacePoints[], texture: string | readonly string[] = 'wall', tail: string | readonly string[] = VALVE_TAIL): string {
  const lines = faces.map((p, i) => {
    const name = typeof texture === 'string' ? texture : texture[i % texture.length]!
    const rest = typeof tail === 'string' ? tail : tail[i % tail.length]!
    return `${p.map(point).join(' ')} ${name} ${rest}`
  })
  return `{\n${lines.join('\n')}\n}`
}

type Numbers3 = readonly [number | string, number | string, number | string]

export const valveTail = (u: Numbers3, uOffset: number | string, v: Numbers3, vOffset: number | string, rotation: number | string, xScale: number | string, yScale: number | string): string =>
  `[ ${u.join(' ')} ${uOffset} ] [ ${v.join(' ')} ${vOffset} ] ${rotation} ${xScale} ${yScale}`

export const standardTail = (xOffset: number | string, yOffset: number | string, rotation: number | string, xScale: number | string, yScale: number | string): string =>
  `${xOffset} ${yOffset} ${rotation} ${xScale} ${yScale}`

/** The box 0..size cut by x + z <= size: five faces (-x, +y, -y, -z, slope). */
export function wedgePoints(size = 64): FacePoints[] {
  const box = boxPoints([0, 0, 0], [size, size, size])
  return [box[1]!, box[2]!, box[3]!, box[5]!, [[size, 0, 0], [0, 0, size], [size, 1, 0]]]
}

/** A regular upright prism along Z: `sides` side faces, then the top and the bottom. */
export function prismPoints(sides: number, radius: number, height: number, centre: Vec3 = [0, 0, 0]): FacePoints[] {
  const [x, y, z] = centre
  const ring = (i: number, up: number): Vec3 => {
    const a = (2 * Math.PI * (i % sides)) / sides
    return [x + radius * Math.cos(a), y + radius * Math.sin(a), z + up]
  }
  const faces: FacePoints[] = []
  for (let i = 0; i < sides; i++) faces.push([ring(i, 0), ring(i, height), ring(i + 1, 0)])
  faces.push([[x, y, z + height], [x, y + 1, z + height], [x + 1, y, z + height]])
  faces.push([[x, y, z], [x + 1, y, z], [x, y + 1, z]])
  return faces
}
