import { describe, expect, it } from 'vitest'

import type { FileDoc } from '@/analysis'
import { objAnalyzer } from '@/analysis/obj'
import { plyAnalyzer } from '@/analysis/ply'
import { stlAnalyzer } from '@/analysis/stl'
import { MeshParseError, scanMtl, scanObj, scanPly, scanStl } from '@/engine/mesh'
import { createFileAccess } from '@/storage'

// Byte-built fixtures only; no real assets.

const enc = (t: string) => new TextEncoder().encode(t)
const doc = (ext: string, id: string | number = 1) => ({ id, ext }) as unknown as FileDoc

/** In-memory FileAccess: files keyed by root-relative path; siblings resolve against the folder of `self`, refuse escapes. */
function fakeAccess(files: Record<string, Uint8Array>, self = 'm.obj', calls?: string[][]) {
  const dir = self.includes('/') ? self.slice(0, self.lastIndexOf('/')) : ''
  const fake = {
    async readBytes(id: string | number) {
      const b = files[String(id)]
      if (!b) throw new Error(`no file ${String(id)}`)
      return b
    },
    async resolveSibling(_id: string | number, ref: string) {
      if (/^[a-z]{2,}:/i.test(ref) || ref.startsWith('/') || /^[a-z]:/i.test(ref)) throw new Error('off limits')
      const out: string[] = dir ? dir.split('/') : []
      for (const seg of ref.split('/')) {
        if (seg === '..') {
          if (!out.length) throw new Error('off limits')
          out.pop()
        } else if (seg && seg !== '.') out.push(seg)
      }
      const key = out.join('/')
      return Object.hasOwn(files, key) && key !== self ? { id: key } : null
    },
    async resolveSiblings(id: string | number, refs: string[]): Promise<({ id: string } | null)[]> {
      calls?.push([...refs])
      return Promise.all(refs.map((ref) => fake.resolveSibling(id, ref).catch(() => null)))
    },
  }
  return fake as never
}
const runObj = (text: string, extra: Record<string, Uint8Array | string> = {}, self = 'm.obj') => {
  const files: Record<string, Uint8Array> = { [self]: enc(text) }
  for (const [k, v] of Object.entries(extra)) files[k] = typeof v === 'string' ? enc(v) : v
  return objAnalyzer.analyze({ file: doc('obj', self), access: fakeAccess(files, self) })
}

describe('scanObj', () => {
  it('counts vertices, faces, triangles (n-gons give n-2), objects, groups, materials, mtllib', () => {
    const s = scanObj(
      enc(`# comment
mtllib mats.mtl
o thing
g a
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
v 2 2 2
vt 0 0
vn 0 0 1
usemtl red
f 1 2 3
f 1/1/1 2/2/2 3/3/3 4/4/4
usemtl blue
f 1 2 3 4 5
usemtl red
g b
f -1 -2 -3
`),
    )
    expect(s).toMatchObject({ vertices: 5, faces: 4, triangles: 1 + 2 + 3 + 1, objects: 1, groups: 2, usedMaterialCount: 2, usedMaterials: ['red', 'blue'], mtllibs: ['mats.mtl'] })
    expect(s.bounds).toEqual({ min: [0, 0, 0], max: [2, 2, 2] })
  })

  it('handles CRLF, tabs, exponents, signs, vertex colours, and ignores unknown or short lines', () => {
    const s = scanObj(enc('v 1e1 -2.5E-1 +3\r\nv\t0\t0\t0\t1\t0\t0\r\nv 1 2\r\nv a b c\r\nxyz 1 2 3\r\ns off\r\nl 1 2\r\np 1\r\nf 1 2\r\n'))
    expect(s.vertices).toBe(2)
    expect(s.bounds).toEqual({ min: [0, -0.25, 0], max: [10, 0, 3] })
    expect(s).toMatchObject({ faces: 1, triangles: 0, objects: 0, groups: 0 })
  })

  it('joins backslash continuation lines', () => {
    expect(scanObj(enc('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nf 1 2 \\\n 3 \\\n 4\n')).triangles).toBe(2)
  })

  it('rejects a line over the length cap with MeshParseError', () => {
    expect(() => scanObj(new Uint8Array(1_000_001).fill(0x61))).toThrow(MeshParseError)
  })

  it('empty and binary garbage never throw anything else', () => {
    expect(scanObj(new Uint8Array(0))).toMatchObject({ vertices: 0, bounds: null })
    expect(() => scanObj(new Uint8Array(5000).map((_, i) => (i * 31) & 0xff))).not.toThrow(RangeError)
  })

  it('caps the stored material list but keeps counting', () => {
    const lines = Array.from({ length: 700 }, (_, i) => `usemtl m${i}`).join('\n')
    const s = scanObj(enc(lines))
    expect(s.usedMaterials).toHaveLength(500)
    expect(s.usedMaterialCount).toBeGreaterThanOrEqual(500)
  })
})

describe('scanMtl', () => {
  it('counts materials and finds textures behind option flags, including names with spaces', () => {
    const s = scanMtl(
      enc(`newmtl a
Kd 1 1 1
map_Kd -s 1 1 1 -o 0 0 0 diffuse.png
map_Bump -bm 0.5 normal map.png
bump bump.jpg
map_Kd diffuse.png
newmtl b
map_d -clamp on alpha.png
# map_Ks ignored.png
`),
    )
    expect(s.materials).toBe(2)
    expect(s.textures).toEqual(['diffuse.png', 'normal map.png', 'bump.jpg', 'alpha.png'])
  })
})

describe('objAnalyzer', () => {
  const tri = 'mtllib m.mtl\nv 0 0 0\nv 1 0 0\nv 0 2 0\nusemtl a\nf 1 2 3\n'

  it('accepts only obj', () => {
    expect(objAnalyzer.accepts(doc('obj'))).toBe(true)
    expect(objAnalyzer.accepts(doc('OBJ'))).toBe(true)
    expect(objAnalyzer.accepts(doc('mtl'))).toBe(false)
  })

  it('no MTL: plain tag, exact metadata', async () => {
    const r = await runObj('v 0 0 0\nv 1 0 0\nv 0 2 0\nf 1 2 3\n')
    expect(r.tags).toEqual(['obj'])
    expect(r.metadata).toEqual({
      vertices: 3,
      faces: 1,
      triangles: 1,
      objects: 0,
      groups: 0,
      materials: 0,
      usedMaterials: [],
      mtlMaterials: 0,
      mtlLibs: [],
      textures: [],
      bounds: { min: [0, 0, 0], max: [1, 2, 0] },
    })
  })

  it('resolves the MTL and its textures to file ids; textured tag', async () => {
    const r = await runObj(tri, { 'm.mtl': 'newmtl a\nmap_Kd tex.png\n', 'tex.png': new Uint8Array(4) })
    expect(r.tags).toEqual(['obj', 'textured'])
    expect(r.metadata).toMatchObject({ mtlMaterials: 1, mtlLibs: [{ ref: 'm.mtl', fileRecordId: 'm.mtl' }], textures: [{ ref: 'tex.png', fileRecordId: 'tex.png' }], materials: 1, usedMaterials: ['a'] })
  })

  it('an unresolved texture gives missing-textures; a mix gives both tags', async () => {
    const r1 = await runObj(tri, { 'm.mtl': 'newmtl a\nmap_Kd gone.png\n' })
    expect(r1.tags).toEqual(['obj', 'missing-textures'])
    expect(r1.metadata).toMatchObject({ textures: [{ ref: 'gone.png', fileRecordId: null }] })
    const r2 = await runObj(tri, { 'm.mtl': 'newmtl a\nmap_Kd tex.png\nmap_Bump gone.png\n', 'tex.png': new Uint8Array(1) })
    expect(r2.tags).toEqual(['obj', 'textured', 'missing-textures'])
  })

  it('a missing MTL is recorded as null, not an error; hostile refs stay unresolved', async () => {
    const r = await runObj('mtllib nope.mtl\nmtllib ../../etc/x.mtl\nmtllib http://x/y.mtl\nv 0 0 0\n')
    expect(r.metadata).toMatchObject({
      mtlLibs: [
        { ref: 'nope.mtl', fileRecordId: null },
        { ref: '../../etc/x.mtl', fileRecordId: null },
        { ref: 'http://x/y.mtl', fileRecordId: null },
      ],
    })
    const r2 = await runObj(tri, { 'm.mtl': 'newmtl a\nmap_Kd ../../secret.png\nmap_Ks C:/x.png\n' })
    expect(r2.tags).toEqual(['obj', 'missing-textures'])
  })

  it('backslash texture paths are normalised before resolving', async () => {
    const r = await runObj(tri, { 'm.mtl': 'newmtl a\nmap_Kd sub\\t.png\n', 'sub/t.png': new Uint8Array(1) })
    expect(r.metadata).toMatchObject({ textures: [{ ref: 'sub\\t.png', fileRecordId: 'sub/t.png' }] })
  })

  it('an absolute exporter path is mapped by basename to the same folder, Textures/, ../ or ../glTF/', async () => {
    const mtl = (p: string) => `newmtl a\nmap_Kd ${p}\nmap_Bump -bm 1.0 C:\\Users\\me\\Textures\\n.png\n`
    const obj = 'mtllib m.mtl\nv 0 0 0\nf 1 1 1\n'
    const png = new Uint8Array(1)
    const abs = 'C:/Users/me/Desktop/Art Files/Textures/tex.png'
    for (const where of ['OBJ/tex.png', 'OBJ/Textures/tex.png', 'tex.png', 'Textures/tex.png', 'glTF/tex.png']) {
      const r = await runObj(obj, { 'OBJ/m.mtl': mtl(abs), [where]: png, 'glTF/n.png': png }, 'OBJ/m.obj')
      const tex = (r.metadata as { textures: { ref: string; fileRecordId: unknown; viaBasename?: boolean }[] }).textures
      expect(tex[0], where).toEqual({ ref: abs, fileRecordId: where, viaBasename: true })
      expect(tex[1].fileRecordId, where).toBe('glTF/n.png') // backslash path: basename of a Windows path
      expect(r.tags, where).toEqual(['obj', 'textured'])
    }
    // a texture that exists nowhere in the allowed places stays unresolved
    const none = await runObj(obj, { 'OBJ/m.mtl': mtl(abs) }, 'OBJ/m.obj')
    expect(none.tags).toEqual(['obj', 'missing-textures'])
    expect((none.metadata as { textures: unknown[] }).textures[0]).toEqual({ ref: abs, fileRecordId: null })
  })

  it('url refs are never mapped by basename; relative refs that resolve are not flagged', async () => {
    const r = await runObj('mtllib m.mtl\nv 0 0 0\n', { 'm.mtl': 'newmtl a\nmap_Kd http://x/y/tex.png\nmap_Ks ok.png\n', 'tex.png': new Uint8Array(1), 'ok.png': new Uint8Array(1) })
    expect((r.metadata as { textures: unknown[] }).textures).toEqual([
      { ref: 'http://x/y/tex.png', fileRecordId: null },
      { ref: 'ok.png', fileRecordId: 'ok.png' },
    ])
  })

  it('high-poly above 100,000 triangles only', async () => {
    const make = (tris: number) => 'v 0 0 0\nv 1 0 0\nv 0 1 0\n' + 'f 1 2 3\n'.repeat(tris)
    expect((await runObj(make(100_000))).tags).not.toContain('high-poly')
    expect((await runObj(make(100_001))).tags).toContain('high-poly')
  })

  it('honours an abort signal', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(objAnalyzer.analyze({ file: doc('obj', 'm.obj'), access: fakeAccess({ 'm.obj': enc('v 0 0 0\n') }), signal: ac.signal })).rejects.toThrow(/aborted/)
  })
})

// ------------------------------------------------------------------ STL

function binaryStl(tris: number[][], header = 'binary'): Uint8Array {
  const out = new Uint8Array(84 + 50 * tris.length)
  out.set(enc(header))
  const dv = new DataView(out.buffer)
  dv.setUint32(80, tris.length, true)
  tris.forEach((t, i) => t.forEach((x, j) => dv.setFloat32(84 + i * 50 + 12 + j * 4, x, true)))
  return out
}
const T1 = [0, 0, 0, 1, 0, 0, 0, 2, 0]
const T2 = [-1, -2, -3, 4, 5, 6, 0, 0, 0]

describe('scanStl / stlAnalyzer', () => {
  it('binary: count and bounds', () => {
    expect(scanStl(binaryStl([T1, T2]))).toEqual({ format: 'binary', triangles: 2, vertices: 6, bounds: { min: [-1, -2, -3], max: [4, 5, 6] } })
  })

  it('binary that starts with "solid" is still binary (the size formula wins)', () => {
    expect(scanStl(binaryStl([T1], 'solid exported by a tool')).format).toBe('binary')
  })

  it('ascii', () => {
    const s = scanStl(enc('solid cube\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 0\n   vertex 1 0 0\n   vertex 0 1e1 0\n  endloop\n endfacet\nendsolid cube\n'))
    expect(s).toEqual({ format: 'ascii', triangles: 1, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 10, 0] } })
  })

  it('a count that does not match the size is not trusted', () => {
    const b = binaryStl([T1, T2])
    new DataView(b.buffer).setUint32(80, 1_000_000, true)
    expect(() => scanStl(b)).toThrow(MeshParseError)
    expect(() => scanStl(b)).toThrow(/does not match the file size/)
    expect(() => scanStl(binaryStl([T1, T2]).subarray(0, 150))).toThrow(MeshParseError)
  })

  it('solid with no facets, tiny files and garbage are errors', () => {
    expect(() => scanStl(enc('solid empty\nendsolid empty\n'))).toThrow(/no facets/)
    expect(() => scanStl(new Uint8Array(5))).toThrow(MeshParseError)
    expect(() => scanStl(new Uint8Array(200))).toThrow(MeshParseError)
  })

  it('a NaN coordinate is skipped on its own and never reaches the bounds', () => {
    expect(scanStl(binaryStl([[NaN, 0, 0, 1, 1, 1, 2, 2, 2]])).bounds).toEqual({ min: [1, 0, 0], max: [2, 2, 2] })
  })

  it('an axis with no finite value gives null bounds', () => {
    expect(scanStl(binaryStl([[0, NaN, 0, 1, NaN, 1, 2, NaN, 2]])).bounds).toBeNull()
  })

  it('analyzer tags and high-poly', async () => {
    const run = (b: Uint8Array) => stlAnalyzer.analyze({ file: doc('stl'), access: fakeAccess({ 1: b }) })
    expect(stlAnalyzer.accepts(doc('stl'))).toBe(true)
    const small = await run(binaryStl([T1]))
    expect(small.tags).toEqual(['stl'])
    expect(small.metadata).toEqual({ format: 'binary', triangles: 1, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 2, 0] } })
    expect((await run(binaryStl(new Array(100_000).fill(T1)))).tags).not.toContain('high-poly')
    expect((await run(binaryStl(new Array(100_001).fill(T1)))).tags).toContain('high-poly')
  })
})

// ------------------------------------------------------------------ PLY

function plyAscii(): Uint8Array {
  return enc(`ply
format ascii 1.0
comment made by a test
element vertex 4
property float x
property float y
property float z
property uchar red
property uchar green
property uchar blue
element face 2
property list uchar int vertex_indices
end_header
0 0 0 255 0 0
1 0 0 0 255 0
1 -2 5 0 0 255
0 1 0 9 9 9
3 0 1 2
4 0 1 2 3
`)
}
function plyBinary(le: boolean): Uint8Array {
  const head = enc(
    `ply\nformat binary_${le ? 'little' : 'big'}_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 2\nproperty list uchar uint vertex_indices\nend_header\n`,
  )
  const body = new Uint8Array(3 * 12 + (1 + 12) + (1 + 16))
  const dv = new DataView(body.buffer)
  ;[0, 0, 0, 1, 0, 0, 0, 3, -4].forEach((v, i) => dv.setFloat32(i * 4, v, le))
  let p = 36
  dv.setUint8(p++, 3)
  for (const x of [0, 1, 2]) {
    dv.setUint32(p, x, le)
    p += 4
  }
  dv.setUint8(p++, 4)
  for (const x of [0, 1, 2, 0]) {
    dv.setUint32(p, x, le)
    p += 4
  }
  const out = new Uint8Array(head.length + body.length)
  out.set(head)
  out.set(body, head.length)
  return out
}

describe('scanPly / plyAnalyzer', () => {
  it('ascii: counts, triangles, bounds, colour flag', () => {
    expect(scanPly(plyAscii())).toMatchObject({
      format: 'ascii',
      vertices: 4,
      faces: 2,
      triangles: 1 + 2,
      bounds: { min: [0, -2, 0], max: [1, 1, 5] },
      hasColors: true,
      hasNormals: false,
      elements: [
        { name: 'vertex', count: 4 },
        { name: 'face', count: 2 },
      ],
    })
  })

  it.each([true, false])('binary (little endian = %s)', (le) => {
    expect(scanPly(plyBinary(le))).toMatchObject({
      format: le ? 'binary_little_endian' : 'binary_big_endian',
      vertices: 3,
      faces: 2,
      triangles: 1 + 2,
      bounds: { min: [0, 0, -4], max: [1, 3, 0] },
    })
  })

  it('declared counts are bounded by the file size', () => {
    const asciiLie = enc('ply\nformat ascii 1.0\nelement vertex 1000000000\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n')
    expect(() => scanPly(asciiLie)).toThrow(/more records than the file can hold/)
    const binLie = enc('ply\nformat binary_little_endian 1.0\nelement vertex 99999999\nproperty float x\nproperty float y\nproperty float z\nend_header\n')
    const withBody = new Uint8Array(binLie.length + 24)
    withBody.set(binLie)
    expect(() => scanPly(withBody)).toThrow(/more records than the file can hold/)
  })

  it('truncated bodies, bad lists and missing headers are MeshParseError', () => {
    const b = plyBinary(true)
    for (let n = 0; n < b.length; n += 5) {
      try {
        scanPly(b.subarray(0, n))
      } catch (e) {
        expect(e).toBeInstanceOf(MeshParseError)
      }
    }
    expect(() => scanPly(enc('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\n'))).toThrow(/end_header/)
    expect(() => scanPly(enc('ply\nformat weird 1.0\nend_header\n'))).toThrow(/unknown format/)
    expect(() => scanPly(enc('ply\nelement vertex 1\nproperty float x\nend_header\n0\n'))).toThrow(/no format/)
    expect(() => scanPly(enc('ply\nformat ascii 1.0\nelement vertex 1\nproperty banana x\nend_header\n0\n'))).toThrow(/unknown property type/)
    expect(() => scanPly(enc('not a ply file at all'))).toThrow(/bad magic/)
    const bigList = enc('ply\nformat ascii 1.0\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n200 1 2\n')
    expect(() => scanPly(bigList)).toThrow(MeshParseError)
  })

  it('binary list lengths that run past the data are refused', () => {
    const head = enc('ply\nformat binary_little_endian 1.0\nelement face 1\nproperty list uint int vertex_indices\nend_header\n')
    const body = new Uint8Array(8)
    new DataView(body.buffer).setUint32(0, 0xffffffff, true)
    const out = new Uint8Array(head.length + body.length)
    out.set(head)
    out.set(body, head.length)
    expect(() => scanPly(out)).toThrow(/list runs past/)
  })

  it('analyzer tags, metadata, high-poly', async () => {
    const run = (b: Uint8Array) => plyAnalyzer.analyze({ file: doc('ply'), access: fakeAccess({ 1: b }) })
    expect(plyAnalyzer.accepts(doc('ply'))).toBe(true)
    const r = await run(plyAscii())
    expect(r.tags).toEqual(['ply'])
    expect(r.metadata).toMatchObject({ format: 'ascii', vertices: 4, faces: 2, triangles: 3, hasColors: true })
    const faces = 100_001
    const text =
      `ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face ${faces}\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n` +
      '3 0 1 2\n'.repeat(faces)
    expect((await run(enc(text))).tags).toEqual(['ply', 'high-poly'])
  })
})

// ------------------------------------------------------------------ hostile input

describe('mesh parsers survive random corruption', () => {
  const seeds: [string, Uint8Array, (b: Uint8Array) => unknown][] = [
    ['obj', enc('mtllib a.mtl\no x\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl m\nf 1 2 3\nf 1/1/1 2/2/2 3/3/3 1/1/1\n'), scanObj],
    ['mtl', enc('newmtl a\nmap_Kd -s 1 1 1 t.png\nbump b.png\n'), scanMtl],
    ['stl-bin', binaryStl([T1, T2]), scanStl],
    ['stl-ascii', enc('solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a\n'), scanStl],
    ['ply-ascii', plyAscii(), scanPly],
    ['ply-le', plyBinary(true), scanPly],
    ['ply-be', plyBinary(false), scanPly],
  ]
  it.each(seeds)('%s: always a result or a MeshParseError, quickly', (_n, seed, fn) => {
    let s = 4242
    const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const t0 = Date.now()
    for (let i = 0; i < 800; i++) {
      const m = seed.slice()
      for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) m[Math.floor(rnd() * m.length)] = Math.floor(rnd() * 256)
      const cut = rnd() < 0.3 ? m.subarray(0, Math.floor(rnd() * m.length)) : m
      try {
        fn(cut)
      } catch (e) {
        expect(e).toBeInstanceOf(MeshParseError)
      }
    }
    expect(Date.now() - t0).toBeLessThan(10_000)
  })
})

// ------------------------------------------------------------------ review regressions

describe('regression: PLY elements without properties and impossible totals', () => {
  const ply = (header: string, body = '', format = 'ascii') => enc(`ply\nformat ${format} 1.0\n${header}end_header\n${body}`)
  const xyz = 'property float x\nproperty float y\nproperty float z\n'

  it('a lying property-less element is refused at once', () => {
    const t0 = Date.now()
    expect(() => scanPly(ply('element x 4000000000\n', '0\n'))).toThrow(MeshParseError)
    expect(Date.now() - t0).toBeLessThan(500)
  })

  it('property-less elements that fit the per-element check cost no per-record loop', () => {
    const body = '\n'.repeat(4 * 1024 * 1024)
    const header = Array.from({ length: 60 }, (_, i) => `element e${i} 4000000\n`).join('')
    const bytes = ply(header, body)
    const t0 = Date.now()
    expect(scanPly(bytes)).toMatchObject({ vertices: 0, faces: 0, triangles: 0 })
    expect(Date.now() - t0).toBeLessThan(300) // 240 million iterations before the fix
  })

  it('elements that each fit but not together are refused up front (ascii and binary)', () => {
    const two = `element vertex 10\n${xyz}element other 10\n${xyz}`
    expect(() => scanPly(ply(two, '0 0 0\n'.repeat(12)))).toThrow(/more records than the file can hold/)
    const head = ply(two, '', 'binary_little_endian')
    const bytes = new Uint8Array(head.length + 150) // each element needs 120 bytes, 240 together
    bytes.set(head)
    expect(() => scanPly(bytes)).toThrow(/more records than the file can hold/)
  })

  it('the tightest valid ascii body, without a final newline, still parses', () => {
    expect(scanPly(ply(`element vertex 2\n${xyz}`, '0 0 0\n1 1 1'))).toMatchObject({ vertices: 2, bounds: { min: [0, 0, 0], max: [1, 1, 1] } })
  })
})

describe('regression: usemtl repeats past the stored-name cap', () => {
  it('counts each name once however often it appears', () => {
    const names = Array.from({ length: 700 }, (_, i) => `usemtl m${i}\n`).join('')
    const s = scanObj(enc(names.repeat(3)))
    expect(s.usedMaterialCount).toBe(700)
    expect(s.usedMaterials).toHaveLength(500)
  })
})

describe('regression: several files on one mtllib line', () => {
  const libs = (r: { metadata: Record<string, unknown> }) => r.metadata.mtlLibs
  const mtl = (n: string) => `newmtl ${n}\n`

  it('"a.mtl b.mtl" resolves both and counts both', async () => {
    const r = await runObj('mtllib a.mtl b.mtl\n', { 'a.mtl': mtl('a'), 'b.mtl': mtl('b') })
    expect(libs(r)).toEqual([
      { ref: 'a.mtl', fileRecordId: 'a.mtl' },
      { ref: 'b.mtl', fileRecordId: 'b.mtl' },
    ])
    expect(r.metadata.mtlMaterials).toBe(2)
  })

  it('a name with spaces wins as a whole, even when a token also exists', async () => {
    const r = await runObj('mtllib My Mats.mtl\n', { 'My Mats.mtl': mtl('w'), 'Mats.mtl': mtl('t') })
    expect(libs(r)).toEqual([{ ref: 'My Mats.mtl', fileRecordId: 'My Mats.mtl' }])
    expect(r.metadata.mtlMaterials).toBe(1)
  })

  it('a partly missing list reports each name; a fully missing one stays one reference', async () => {
    expect(libs(await runObj('mtllib a.mtl gone.mtl\n', { 'a.mtl': mtl('a') }))).toEqual([
      { ref: 'a.mtl', fileRecordId: 'a.mtl' },
      { ref: 'gone.mtl', fileRecordId: null },
    ])
    expect(libs(await runObj('mtllib No Such.mtl\n'))).toEqual([{ ref: 'No Such.mtl', fileRecordId: null }])
  })

  it('the same library twice is read once', async () => {
    const r = await runObj('mtllib a.mtl\nmtllib a.mtl\n', { 'a.mtl': mtl('a') })
    expect(r.metadata.mtlMaterials).toBe(1)
  })
})

describe('regression: texture fallbacks are looked up in batches', () => {
  it('200 unresolved textures cost one lookup for the MTL and one for every candidate', async () => {
    const maps = Array.from({ length: 200 }, (_, i) => `map_Kd C:/art/t${i}.png`).join('\n')
    const calls: string[][] = []
    const one = new Uint8Array(1)
    const files = { 'm.obj': enc('mtllib m.mtl\n'), 'm.mtl': enc(`newmtl a\n${maps}\n`), 'Textures/t7.png': one, 't7.png': one, 'textures/t9.png': one }
    const r = await objAnalyzer.analyze({ file: doc('obj', 'm.obj'), access: fakeAccess(files, 'm.obj', calls) })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toHaveLength(200 * 9)
    const tex = r.metadata.textures as { fileRecordId: unknown }[]
    expect(tex[7].fileRecordId).toBe('t7.png') // the same folder comes before Textures/
    expect(tex[9].fileRecordId).toBe('textures/t9.png')
    expect(tex.filter((t) => t.fileRecordId !== null)).toHaveLength(2)
  })

  it('a failing lookup fails the analysis instead of tagging missing-textures', async () => {
    const access = {
      async readBytes() {
        return enc('mtllib m.mtl\n')
      },
      async resolveSiblings() {
        throw new Error('database is locked')
      },
    } as never
    await expect(objAnalyzer.analyze({ file: doc('obj', 'm.obj'), access })).rejects.toThrow(/database is locked/)
  })

  it('FileAccess.resolveSiblings: chunks of 400, containment first, same refusals as resolveSibling', async () => {
    type Row = { id: number; sourceId: string; relPath: string; identityKey: string; status: string; kind: string; class: string }
    const row = (id: number, relPath: string, over: Partial<Row> = {}): Row => ({ id, sourceId: 's1', relPath, identityKey: relPath.toLowerCase(), status: 'present', kind: 'file', class: 'asset', ...over })
    const rows = [row(1, 'kit/OBJ/a.obj'), row(2, 'kit/OBJ/Tex.png'), row(3, 'kit/glTF/n.png'), row(4, 'kit/OBJ/run.gd', { class: 'code' }), row(5, 'kit/OBJ/gone.png', { status: 'missing' }), row(6, 'kit/OBJ/link.png', { kind: 'link' })]
    const finds: { keys: string[]; pagination: unknown }[] = []
    let byId = 0
    const payload = {
      async findByID({ collection, id }: { collection: string; id: unknown }) {
        byId++
        if (collection === 'folder-sources') return { id: 's1', name: 'kit', caseSensitive: 'no', mappings: { win32: '/x', darwin: '/x', linux: '/x' } }
        return rows.find((r) => r.id === id)
      },
      async find(args: { where: { and: [unknown, { identityKey: { in: string[] } }] }; pagination: unknown }) {
        const keys = args.where.and[1].identityKey.in
        finds.push({ keys, pagination: args.pagination })
        return { docs: rows.filter((r) => keys.includes(r.identityKey)) }
      },
    }
    const adapter = { mount: async () => ({ caseSensitive: false, unmount: async () => undefined }) }
    const access = createFileAccess({ payload: payload as never, adapter: adapter as never })

    const filler = Array.from({ length: 900 }, (_, i) => `none${i}.png`)
    const refs = ['tex.PNG', '../glTF/n.png', 'run.gd', 'gone.png', 'link.png', '../../../outside.png', '/abs.png', 'C:/x.png', 'http://e/x.png', 'tex.png', ...filler]
    const out = await access.resolveSiblings(1, refs)
    expect(out.slice(0, 10).map((d) => d?.id ?? null)).toEqual([2, 3, null, null, null, null, null, null, null, 2])
    expect(out).toHaveLength(refs.length)
    expect(finds.map((f) => f.keys.length)).toEqual([400, 400, 105])
    expect(finds.every((f) => f.pagination === false)).toBe(true)
    expect(finds.flatMap((f) => f.keys).some((k) => k.includes('outside') || k.includes('abs') || k.includes(':'))).toBe(false)
    expect(byId).toBe(2) // the base record and its folder source, once each
  })
})

describe('regression: PLY property types that exist on Object.prototype', () => {
  const bytes = (header: string, body = 16) => {
    const head = enc(`ply\nformat binary_little_endian 1.0\n${header}end_header\n`)
    const out = new Uint8Array(head.length + body)
    out.set(head)
    return out
  }
  it.each(['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty'])('%s is an unknown type, refused at once', (key) => {
    const t0 = Date.now()
    for (const h of [
      `element a 1\nproperty ${key} p\nelement vertex 4000000000\nproperty uchar q\n`,
      `element a 1\nproperty list ${key} uchar p\n`,
      `element a 1\nproperty list uchar ${key} p\n`,
    ]) {
      expect(() => scanPly(bytes(h))).toThrow(MeshParseError)
    }
    expect(Date.now() - t0).toBeLessThan(500)
  })
})

describe('regression: the mtllib cap never drops a library that exists', () => {
  const mtl = (n: string) => `newmtl ${n}\n`
  const refs = (r: { metadata: Record<string, unknown> }) => r.metadata.mtlLibs as { ref: string; fileRecordId: string | null }[]

  it('many missing names on one line do not push out a later library', async () => {
    const r = await runObj('mtllib m1.mtl m2.mtl m3.mtl m4.mtl m5.mtl m6.mtl m7.mtl a.mtl\nmtllib b.mtl\n', { 'a.mtl': mtl('a'), 'b.mtl': mtl('b') })
    expect(refs(r)).toHaveLength(8)
    expect(refs(r).filter((x) => x.fileRecordId !== null).map((x) => x.ref)).toEqual(['a.mtl', 'b.mtl'])
    expect(r.metadata.mtlMaterials).toBe(2)
  })

  it('repeated lines and trailing comments take no slots', async () => {
    const repeated = await runObj('mtllib a.mtl\n'.repeat(20) + 'mtllib b.mtl\n', { 'a.mtl': mtl('a'), 'b.mtl': mtl('b') })
    expect(refs(repeated).map((x) => x.ref)).toEqual(['a.mtl', 'b.mtl'])
    const commented = await runObj('mtllib a.mtl # exported by some tool v 1 2\nmtllib b.mtl\n', { 'a.mtl': mtl('a'), 'b.mtl': mtl('b') })
    expect(refs(commented)).toEqual([
      { ref: 'a.mtl', fileRecordId: 'a.mtl' },
      { ref: 'b.mtl', fileRecordId: 'b.mtl' },
    ])
  })
})

describe('regression: endless backslash continuation lines', () => {
  it('lone backslashes cannot grow one logical line without limit', () => {
    const bytes = enc('\\n'.repeat(2_000_000))
    const t0 = Date.now()
    for (const scan of [scanObj, scanMtl]) expect(() => scan(bytes)).toThrow(/a line is too long/)
    expect(Date.now() - t0).toBeLessThan(500)
  })
})

describe('regression: mtllib comments and aliases', () => {
  const mtl = (n: string) => `newmtl ${n}\n`
  it('a trailing comment does not hide a name with spaces', async () => {
    const r = await runObj('mtllib my lib.mtl # exported\n', { 'my lib.mtl': mtl('a') })
    expect(r.metadata.mtlLibs).toEqual([{ ref: 'my lib.mtl', fileRecordId: 'my lib.mtl' }])
  })
  it('different spellings of one library use one slot', async () => {
    const aliases = Array.from({ length: 8 }, (_, i) => './'.repeat(i) + 'a.mtl')
    const r = await runObj(aliases.map((a) => `mtllib ${a}\n`).join('') + 'mtllib b.mtl\n', { 'a.mtl': mtl('a'), 'b.mtl': mtl('b') })
    expect(r.metadata.mtlLibs).toEqual([
      { ref: 'a.mtl', fileRecordId: 'a.mtl' },
      { ref: 'b.mtl', fileRecordId: 'b.mtl' },
    ])
    expect(r.metadata.mtlMaterials).toBe(2)
  })
})
