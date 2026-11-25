/**
 * Byte and text builders for the OBJ / STL / PLY gate (docs/areas/3d-files.md §3.1, §6, §7).
 *
 * Written from the public format descriptions, NOT from the analyzer, so a misreading cannot be shared:
 *   OBJ  text: `v x y z`, `vt`, `vn`, faces `f a b c ...` with `a`, `a/t`, `a//n` or `a/t/n` (1-based, negative = relative
 *        to the end), `mtllib <file>`, `usemtl <name>`; an n-gon with k corners is k - 2 triangles.
 *   MTL  text: `newmtl <name>`, `Kd r g b`, `map_Kd`, `map_Bump` ... `<file>`.
 *   STL  binary: 80-byte header, uint32 triangle count, then per triangle 12 float32 (normal + 3 vertices) and a uint16
 *        attribute, so the size is exactly 84 + 50 * count. ASCII: `solid`, `facet normal`, `outer loop`, `vertex`.
 *   PLY  header `ply`, `format ascii|binary_little_endian|binary_big_endian 1.0`, `element vertex N` with properties,
 *        `element face M` with `property list uchar int vertex_indices`, `end_header`, then the body.
 * Every fixture carries its facts (triangles, bounds ...) computed here from the same arrays that wrote its bytes.
 */
import { pngBytes } from './fixtures2d'

export type MeshKind = 'obj' | 'mtl' | 'stl' | 'ply' | 'png'

export interface MeshFacts {
  /** Triangles after triangulating every polygon. */
  triangles?: number
  vertices?: number
  /** MTL `newmtl` count (OBJ only). */
  materials?: number
  /** Texture map references in the MTL (OBJ only). */
  textureRefs?: number
  /** Texture files named in the MTL that do not exist next to the OBJ. */
  missingTextures?: string[]
  vertexColors?: boolean
  bounds?: { min: [number, number, number]; max: [number, number, number] }
  /** The file is damaged on purpose: reading it must end in a normal error (or a partial result), never a crash. */
  damaged?: boolean
  /** A damaged file whose problem is a count that disagrees with the bytes. */
  lies?: 'count-too-big' | 'count-too-small'
}

export interface MeshFixture {
  /** Path relative to the fixture root. */
  file: string
  kind: MeshKind
  bytes: Uint8Array
  facts: MeshFacts
}

/** Files that must live OUTSIDE the fixture root (one level up), to prove a `../` reference is not followed. */
export interface OutsideFile {
  /** Relative to the fixture root, e.g. '../escape.mtl'. */
  rel: string
  bytes: Uint8Array
}

type V3 = [number, number, number]

const text = (s: string) => new TextEncoder().encode(s)

function boundsOf(points: V3[]): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity]
  const max: V3 = [-Infinity, -Infinity, -Infinity]
  for (const p of points)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, p[i]!)
      max[i] = Math.max(max[i]!, p[i]!)
    }
  return { min, max }
}

/** Triangles of a polygon with k corners. */
const tris = (k: number) => Math.max(k - 2, 0)

// ------------------------------------------------------------------ OBJ

const CUBE: V3[] = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
]
const CUBE_QUADS = [
  [1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [5, 1, 4, 8],
]

function objCube(): { obj: string; mtl: string; facts: MeshFacts } {
  const lines = ['# cube with two materials', 'mtllib cube.mtl', 'o Cube']
  for (const v of CUBE) lines.push(`v ${v.join(' ')}`)
  lines.push('vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vn 0 0 1')
  CUBE_QUADS.forEach((q, i) => {
    if (i === 0) lines.push('usemtl red')
    if (i === 3) lines.push('usemtl blue')
    // Mixes the four index forms on purpose: v, v/t, v//n, v/t/n.
    const forms = [(n: number) => `${n}`, (n: number) => `${n}/1`, (n: number) => `${n}//1`, (n: number) => `${n}/2/1`]
    lines.push(`f ${q.map((n, k) => forms[(i + k) % 4]!(n)).join(' ')}`)
  })
  const mtl = [
    'newmtl red', 'Kd 1 0 0', 'map_Kd tex.png', '',
    'newmtl blue', 'Kd 0 0 1', 'map_Bump missing_bump.png', '',
  ].join('\n')
  return {
    obj: lines.join('\n') + '\n',
    mtl,
    facts: { triangles: CUBE_QUADS.length * 2, vertices: 8, materials: 2, textureRefs: 2, missingTextures: ['missing_bump.png'], bounds: boundsOf(CUBE) },
  }
}

function objPolygons(): { obj: string; facts: MeshFacts } {
  const pts: V3[] = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0], [1, 3, 0], [3, 1, 0], [3, 3, 1], [-1, 1, 2]]
  const lines = ['# triangle, quad, pentagon, hexagon and a negative-index triangle']
  for (const p of pts) lines.push(`v ${p.join(' ')}`)
  lines.push('p 1', 'l 1 2') // points and lines are not faces
  lines.push('f 1 2 3') // 1 triangle
  lines.push('f 1 2 3 4') // 2
  lines.push('f 1 2 3 5 4') // 3
  lines.push('f 1 2 6 7 5 4') // 4
  lines.push('f -3 -2 -1') // 1, relative to the 8 vertices: 6 7 8
  return { obj: lines.join('\n') + '\n', facts: { triangles: 1 + 2 + 3 + 4 + 1, vertices: 8, materials: 0, bounds: boundsOf(pts) } }
}

// ------------------------------------------------------------------ STL

const TET: { tri: [V3, V3, V3] }[] = [
  { tri: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] },
  { tri: [[0, 0, 0], [0, 0, 1], [1, 0, 0]] },
  { tri: [[0, 0, 0], [0, 1, 0], [0, 0, 1]] },
  { tri: [[1, 0, 0], [0, 0, 1], [0, 1, 0]] },
]

function stlBinary(facets: { tri: [V3, V3, V3] }[], header: string, declared = facets.length): Uint8Array {
  const b = new Uint8Array(84 + 50 * facets.length)
  const dv = new DataView(b.buffer)
  b.set(text(header).slice(0, 80), 0)
  dv.setUint32(80, declared, true)
  facets.forEach((f, i) => {
    const o = 84 + 50 * i
    // The normal is left as zero (readers recompute it); the vertices are what matter.
    f.tri.forEach((v, k) => v.forEach((c, j) => dv.setFloat32(o + 12 + 12 * k + 4 * j, c, true)))
  })
  return b
}

function stlAscii(facets: { tri: [V3, V3, V3] }[], name = 'ascii'): string {
  const out = [`solid ${name}`]
  for (const f of facets) {
    out.push('  facet normal 0 0 1', '    outer loop')
    for (const v of f.tri) out.push(`      vertex ${v.join(' ')}`)
    out.push('    endloop', '  endfacet')
  }
  out.push(`endsolid ${name}`)
  return out.join('\n') + '\n'
}

const stlBounds = (f: { tri: [V3, V3, V3] }[]) => boundsOf(f.flatMap((x) => x.tri))

// ------------------------------------------------------------------ PLY

/** A unit square (z = 0) with an apex above one corner: 5 vertices, a quad and a triangle = 3 triangles. */
const PLY_VERTS: { p: V3; c: [number, number, number] }[] = [
  { p: [0, 0, 0], c: [255, 0, 0] },
  { p: [2, 0, 0], c: [0, 255, 0] },
  { p: [2, 2, 0], c: [0, 0, 255] },
  { p: [0, 2, 0], c: [255, 255, 0] },
  { p: [1, 1, 3], c: [10, 20, 30] },
]
const PLY_FACES = [[0, 1, 2, 3], [0, 1, 4]]

function plyHeader(format: string, vertexCount: number, faceCount: number, colors: boolean): string {
  return [
    'ply', `format ${format} 1.0`, 'comment generated by the GameGrid gate fixtures',
    `element vertex ${vertexCount}`, 'property float x', 'property float y', 'property float z',
    ...(colors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    `element face ${faceCount}`, 'property list uchar int vertex_indices', 'end_header',
  ].join('\n') + '\n'
}

function plyAscii(colors = true, declaredVerts = PLY_VERTS.length, declaredFaces = PLY_FACES.length): Uint8Array {
  const body = [
    ...PLY_VERTS.map((v) => [...v.p, ...(colors ? v.c : [])].join(' ')),
    ...PLY_FACES.map((f) => `${f.length} ${f.join(' ')}`),
  ].join('\n')
  return text(plyHeader('ascii', declaredVerts, declaredFaces, colors) + body + '\n')
}

function plyBinary(le: boolean, declaredVerts = PLY_VERTS.length, declaredFaces = PLY_FACES.length): Uint8Array {
  const head = text(plyHeader(le ? 'binary_little_endian' : 'binary_big_endian', declaredVerts, declaredFaces, true))
  const vertBytes = 12 + 3
  const faceBytes = PLY_FACES.reduce((n, f) => n + 1 + 4 * f.length, 0)
  const body = new Uint8Array(PLY_VERTS.length * vertBytes + faceBytes)
  const dv = new DataView(body.buffer)
  let o = 0
  for (const v of PLY_VERTS) {
    for (const c of v.p) {
      dv.setFloat32(o, c, le)
      o += 4
    }
    for (const c of v.c) body[o++] = c
  }
  for (const f of PLY_FACES) {
    body[o++] = f.length
    for (const i of f) {
      dv.setInt32(o, i, le)
      o += 4
    }
  }
  const out = new Uint8Array(head.length + body.length)
  out.set(head, 0)
  out.set(body, head.length)
  return out
}

// ------------------------------------------------------------------ the set

export interface MeshFixtureSet {
  files: Record<string, MeshFixture>
  /** Written one level above the fixture root. */
  outside: OutsideFile[]
}

export async function buildMeshFixtures(): Promise<MeshFixtureSet> {
  const cube = objCube()
  const poly = objPolygons()
  const plyBounds = boundsOf(PLY_VERTS.map((v) => v.p))
  const plyFacts: MeshFacts = { triangles: PLY_FACES.reduce((n, f) => n + tris(f.length), 0), vertices: PLY_VERTS.length, vertexColors: true, bounds: plyBounds }
  const make = (key: string, file: string, kind: MeshKind, bytes: Uint8Array | string, facts: MeshFacts): [string, MeshFixture] => [
    key,
    { file, kind, bytes: typeof bytes === 'string' ? text(bytes) : bytes, facts },
  ]

  const secret = text('newmtl SECRET_1\nnewmtl SECRET_2\nnewmtl SECRET_3\nmap_Kd secret.png\n')
  const escapeObj = ['mtllib ../escape.mtl', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'usemtl SECRET_1', 'f 1 2 3', ''].join('\n')

  const entries: [string, MeshFixture][] = [
    make('objCube', 'meshes/cube.obj', 'obj', cube.obj, cube.facts),
    make('objCubeMtl', 'meshes/cube.mtl', 'mtl', cube.mtl, {}),
    make('objCubeTex', 'meshes/tex.png', 'png', await pngBytes(4, 4), {}),
    // The MTL it names is OUTSIDE the root: it must not be read (no materials, none of the SECRET names).
    make('objEscape', 'meshes/escape.obj', 'obj', escapeObj, { triangles: 1, vertices: 3, materials: 0, textureRefs: 0 }),
    make('objPolygons', 'meshes/polygons.obj', 'obj', poly.obj, poly.facts),
    make('stlBinary', 'meshes/tetra-binary.stl', 'stl', stlBinary(TET, 'binary stl made by the gate'), { triangles: 4, vertices: 12, bounds: stlBounds(TET) }),
    // Many real binary STLs start with "solid": the size formula 84 + 50n must win over the header text.
    make('stlBinarySolid', 'meshes/binary-starting-with-solid.stl', 'stl', stlBinary(TET.slice(0, 2), 'solid exported by some CAD tool'), { triangles: 2, vertices: 6, bounds: stlBounds(TET.slice(0, 2)) }),
    make('stlAscii', 'meshes/tetra-ascii.stl', 'stl', stlAscii(TET), { triangles: 4, vertices: 12, bounds: stlBounds(TET) }),
    make('stlLieBig', 'meshes/lie-big.stl', 'stl', stlBinary(TET.slice(0, 3), 'binary', 1000), { damaged: true, lies: 'count-too-big' }),
    make('stlLieHuge', 'meshes/lie-huge.stl', 'stl', stlBinary(TET.slice(0, 3), 'binary', 0xffffffff), { damaged: true, lies: 'count-too-big' }),
    make('stlLieSmall', 'meshes/lie-small.stl', 'stl', stlBinary(TET, 'binary', 1), { damaged: true, lies: 'count-too-small' }),
    make('plyAscii', 'meshes/mesh-ascii.ply', 'ply', plyAscii(true), plyFacts),
    make('plyAsciiPlain', 'meshes/mesh-plain.ply', 'ply', plyAscii(false), { ...plyFacts, vertexColors: false }),
    make('plyLe', 'meshes/mesh-le.ply', 'ply', plyBinary(true), plyFacts),
    make('plyBe', 'meshes/mesh-be.ply', 'ply', plyBinary(false), plyFacts),
    make('plyLieVertices', 'meshes/lie-vertices.ply', 'ply', plyBinary(true, 1_000_000), { damaged: true, lies: 'count-too-big' }),
    make('plyLieHuge', 'meshes/lie-huge.ply', 'ply', plyAscii(true, 4_294_967_295), { damaged: true, lies: 'count-too-big' }),
    make('plyLieFaces', 'meshes/lie-faces.ply', 'ply', plyBinary(false, PLY_VERTS.length, 500), { damaged: true, lies: 'count-too-big' }),
    make('plyLieSmall', 'meshes/lie-small.ply', 'ply', plyAscii(true, 2, PLY_FACES.length), { damaged: true, lies: 'count-too-small' }),
  ]
  return { files: Object.fromEntries(entries), outside: [{ rel: '../escape.mtl', bytes: secret }] }
}

/** Valid starting points for the mutator in the fuzz spec, one or more per format. */
export function meshFuzzSeeds(): { kind: 'obj' | 'stl' | 'ply'; name: string; bytes: Uint8Array }[] {
  const cube = objCube()
  const poly = objPolygons()
  return [
    { kind: 'obj', name: 'cube', bytes: text(cube.obj) },
    { kind: 'obj', name: 'polygons', bytes: text(poly.obj) },
    { kind: 'stl', name: 'binary', bytes: stlBinary(TET, 'seed') },
    { kind: 'stl', name: 'binary-solid', bytes: stlBinary(TET.slice(0, 2), 'solid seed') },
    { kind: 'stl', name: 'ascii', bytes: text(stlAscii(TET)) },
    { kind: 'ply', name: 'ascii', bytes: plyAscii(true) },
    { kind: 'ply', name: 'le', bytes: plyBinary(true) },
    { kind: 'ply', name: 'be', bytes: plyBinary(false) },
  ]
}

/** An OBJ whose faces name vertices that do not exist, or whose coordinates are not numbers. */
export const objBadIndices = (): Uint8Array => text('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 99\nf -50 1 2\nf 0 1 2\nf a b c\nv NaN 1 1\nv Infinity 0 0\n')

/** A very long line, to prove line length is capped. */
export const objLongLine = (bytes: number): Uint8Array => text(`v ${'1'.repeat(bytes)} 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n`)

/** An OBJ with a huge number of faces declared by repeating one line, for the element-count cap. */
export const objManyFaces = (n: number): Uint8Array => text(`v 0 0 0\nv 1 0 0\nv 0 1 0\n${'f 1 2 3\n'.repeat(n)}`)
