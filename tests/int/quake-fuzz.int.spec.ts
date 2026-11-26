/**
 * Quake gate, fuzz part (docs/engines/quake.md §6): seeded cases against the .map and WAD readers.
 * Each case must return a consistent result or throw `EngineParseError` within 2 s, never another
 * error type, and never copy file text into the reason. Deterministic: case i uses a PRNG seeded
 * with BASE_SEED + i; set FUZZ_SEED to explore elsewhere.
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { decodeMapText, displayText, mapStructure, parseMap, parseMiptexHeader, parseWadDirectory, parseWadHeader, sniffMap, sniffWad, wadFileNames } from '@/engine/quake'
import { QUAKE_LIMITS, TEXTURE_OVERFLOW_NAME } from '@/engine/quake/limits'
import { TEXTURING_STRIDE, type QuakeMap } from '@/engine/quake/types'

import {
  boxBrush,
  buildWad,
  concatBytes,
  entity,
  manyFaceBrush,
  mapText,
  MIPTEX_HEADER_BYTES,
  miptexLump,
  rawBytes,
  sampleWad,
  simpleMap,
  tbGroup,
  tbLayer,
  trenchBroomMap,
  utf8,
  WAD_ENTRY_BYTES,
  WAD_HEADER_BYTES,
  worldspawn,
} from '../helpers/fixturesQuake'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261125)
const CASES = 320
const TIME_LIMIT_MS = 2000
/** Planted in every map seed: it must never reach an error reason. */
const MARKER = 'ZZSECRETZZ'

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
const int = (r: Rng, n: number) => Math.floor(r() * n)
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[int(r, xs.length)]!

function truncate(b: Uint8Array, r: Rng): Uint8Array {
  return b.slice(0, int(r, b.length + 1))
}
function flip(b: Uint8Array, r: Rng): Uint8Array {
  const out = b.slice()
  for (let i = 0, n = 1 + int(r, 16); i < n; i++) out[int(r, out.length)] = int(r, 256)
  return out
}
function splice(b: Uint8Array, insert: Uint8Array, r: Rng): Uint8Array {
  const at = int(r, b.length + 1)
  return concatBytes(b.subarray(0, at), insert, b.subarray(at))
}
const garbage = (r: Rng, max: number) => new Uint8Array(1 + int(r, max)).map(() => int(r, 256))

// ------------------------------------------------------------------ map cases

const patch = `{\npatchDef2\n{\n{${MARKER}\n( 3 3 0 0 0 )\n(\n( ( 0 0 0 0 0 ) )\n)\n}\n}`

const MAP_SEEDS: string[] = [
  simpleMap('valve'),
  simpleMap('standard'),
  trenchBroomMap(),
  mapText([
    worldspawn([boxBrush({ texture: MARKER, trailing: '0 0 0' }), patch, boxBrush({ texture: `"${MARKER} two"` })], [[MARKER, `${MARKER} \\"x\\" // y`]]),
    entity([['classname', MARKER], ['path', 'C:\\x\\']]),
  ]),
]

const BAD_NUMBERS = ['NaN', 'nan', 'Infinity', '-Infinity', 'inf', '1.#INF', '1e999', '-1e999', '1e-999', '9'.repeat(400), '4294967296', '-2147483649', '0x10', '1,5', '--1', '+', '-', '.', 'e5', '1e', '']
const TOKENS = ['{', '}', '(', ')', '[', ']', '"', '\\', '\\"', '//', '//TX1', '\n', '\r', ' ', '\u0000', 'brushDef', 'patchDef2', 'brushDef3', 'patchDef3', 'Version 2', '__proto__', 'constructor', MARKER]
const HOSTILE = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf', '__defineGetter__']

const MAP_KINDS = ['truncate', 'flip', 'garbage', 'tokens', 'numbers', 'huge-counts', 'deep-braces', 'quotes', 'proto', 'duplicate-chunk', 'delete-chunk'] as const
type MapKind = (typeof MAP_KINDS)[number]

function hugeCounts(r: Rng): string {
  const L = QUAKE_LIMITS
  const near = (n: number) => n - 2 + int(r, 5)
  switch (int(r, 7)) {
    case 0:
      return mapText([worldspawn([manyFaceBrush(near(L.facesPerBrush))])])
    case 1:
      return mapText([worldspawn([manyFaceBrush(10_000)])])
    case 2:
      return mapText([entity(Array.from({ length: near(L.keysPerEntity) }, (_, i) => [`k${i}`, 'v'] as const))])
    case 3:
      return mapText([entity([['k', 'v'.repeat(near(L.valueChars))]])])
    case 4:
      return mapText([worldspawn([boxBrush({ texture: 't'.repeat(near(L.tokenChars)) })])])
    case 5:
      return '{}\n'.repeat(near(L.entities))
    default:
      return mapText([worldspawn([boxBrush({ trailing: '1 '.repeat(int(r, 3000)) })])])
  }
}

function deepBraces(r: Rng): string {
  const n = pick(r, [2, 64, 1000, 50_000, 300_000])
  return pick(r, [
    () => '{'.repeat(n),
    () => '{ '.repeat(n),
    () => '}'.repeat(n),
    () => '{'.repeat(n) + '}'.repeat(n),
    () => `{\n{\nbrushDef3\n${'{ '.repeat(n)}`,
    () => `{\n{\npatchDef2\n${'{ '.repeat(n)}${'} '.repeat(n)}\n}\n}`,
    () => `{\n{\n${'( '.repeat(n)}`,
    () => `{\n{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${'[ '.repeat(n)}`,
  ])()
}

function quotes(seed: string, r: Rng): string {
  const n = pick(r, [1, 2, 3, 100, 20_000])
  const run = pick(r, [
    () => '"',
    () => '\\'.repeat(n),
    () => `${'\\'.repeat(n)}"`,
    () => '\\" '.repeat(n),
    () => `\\"${' '.repeat(n)}x`.repeat(3),
    () => '\\"\n'.repeat(n),
    () => '\\"//'.repeat(n),
    () => `"${'x'.repeat(n * 5)}`,
  ])()
  const at = int(r, seed.length + 1)
  return seed.slice(0, at) + run + (r() < 0.5 ? seed.slice(at) : '')
}

function hostileNames(r: Rng): string {
  const name = () => pick(r, HOSTILE)
  const groups = Array.from({ length: 2 + int(r, 20) }, () =>
    (r() < 0.5 ? tbGroup : tbLayer)(name(), name(), [
      [pick(r, ['_tb_group', '_tb_layer']), name()],
      [name(), name()],
      ...(r() < 0.4 ? ([['_tb_layer_hidden', '1']] as const) : []),
    ]),
  )
  return mapText([
    worldspawn([boxBrush({ texture: [name(), name(), name(), name(), name(), name()] })], [[name(), name()], ['wad', `${name()};${name()}`]]),
    ...groups,
    entity([['classname', name()], [name(), name()], [name(), name()], ['_tb_group', name()]]),
  ])
}

function mutateMap(kind: MapKind, r: Rng): Uint8Array {
  const text = pick(r, MAP_SEEDS)
  const bytes = utf8(text)
  switch (kind) {
    case 'truncate':
      return truncate(bytes, r)
    case 'flip':
      return flip(bytes, r)
    case 'garbage':
      return splice(bytes, garbage(r, 200), r)
    case 'tokens': {
      let out = text
      for (let i = 0, n = 1 + int(r, 6); i < n; i++) {
        const at = int(r, out.length + 1)
        out = out.slice(0, at) + ` ${pick(r, TOKENS)} ` + out.slice(at + int(r, 4))
      }
      return utf8(out)
    }
    case 'numbers': {
      let seen = 0
      const target = int(r, 40)
      const every = 1 + int(r, 30)
      return utf8(text.replace(/(?<= )-?\d+(?= )/g, (m) => (seen++ % every === target % every ? pick(r, BAD_NUMBERS) : m)))
    }
    case 'huge-counts':
      return utf8(hugeCounts(r))
    case 'deep-braces':
      return utf8(deepBraces(r))
    case 'quotes':
      return utf8(quotes(text, r))
    case 'proto': {
      const out = utf8(hostileNames(r))
      return r() < 0.6 ? out : flip(out, r)
    }
    case 'duplicate-chunk': {
      const from = int(r, bytes.length)
      const chunk = bytes.slice(from, from + 1 + int(r, 400))
      return splice(bytes, concatBytes(...Array.from({ length: 1 + int(r, 200) }, () => chunk)), r)
    }
    case 'delete-chunk': {
      const from = int(r, bytes.length)
      return concatBytes(bytes.subarray(0, from), bytes.subarray(from + 1 + int(r, 200)))
    }
  }
}

/** What must hold for any accepted map. Plain checks: returns the first broken one. */
function brokenMapInvariant(m: QuakeMap): string | null {
  const L = QUAKE_LIMITS
  if (m.entities.length > L.entities) return 'too many entities'
  if (m.brushCount > L.brushes || m.faceCount > L.faces) return 'too many brushes or faces'
  const lengths: [number, number][] = [
    [m.brushFaceStart.length, m.brushCount + 1],
    [m.brushEntity.length, m.brushCount],
    [m.facePoints.length, m.faceCount * 9],
    [m.faceTexture.length, m.faceCount],
    [m.faceKind.length, m.faceCount],
    [m.faceTexturing.length, m.faceCount * TEXTURING_STRIDE],
    [m.faceTrailing.length, m.faceCount],
  ]
  if (lengths.some(([a, b]) => a !== b)) return 'array lengths disagree with the counts'
  if (m.brushFaceStart[0] !== 0 || m.brushFaceStart[m.brushCount] !== m.faceCount) return 'brushFaceStart ends are wrong'
  for (let b = 0; b < m.brushCount; b++) {
    const n = m.brushFaceStart[b + 1]! - m.brushFaceStart[b]!
    if (n < 1 || n > L.facesPerBrush) return 'a brush has a bad face count'
    if (m.brushEntity[b]! >= m.entities.length) return 'brushEntity out of range'
  }
  if (m.faceTexture.some((t) => t >= m.textureNames.length)) return 'faceTexture out of range'
  if (m.faceKind.some((k) => k > 1)) return 'unknown face kind'
  if (m.faceTrailing.some((n) => n > L.trailingNumbers)) return 'too many trailing numbers'
  if (m.textureNames.length > L.textureNames + 1) return 'too many texture names'
  let owned = 0
  for (let e = 0; e < m.entities.length; e++) {
    const ent = m.entities[e]!
    if (!(ent.properties instanceof Map)) return 'properties is not a Map'
    for (let b = ent.brushStart; b < ent.brushStart + ent.brushCount; b++) if (m.brushEntity[b] !== e) return 'an entity brush range is wrong'
    owned += ent.brushCount
  }
  if (owned !== m.brushCount) return 'entity brush counts do not add up'
  if (m.entities.reduce((n, e) => n + e.patchCount, 0) !== m.patchCount) return 'patch counts do not add up'
  if (m.entities.reduce((n, e) => n + e.primitiveCount, 0) !== m.primitiveCount) return 'primitive counts do not add up'
  if (m.warnings.some((w) => w.lines.length > L.warningExamples || w.count < 1)) return 'bad warning'
  if (new Set(m.warnings.map((w) => w.kind)).size !== m.warnings.length) return 'warnings are not aggregated by kind'
  return null
}

/** Runs the map readers the way an analyzer would. */
function driveMap(input: Uint8Array): string | null {
  const sniffed = sniffMap(input.subarray(0, QUAKE_LIMITS.sniffBytes))
  if (!['quake-map', 'doom3-map', 'not-map'].includes(sniffed)) return 'sniffMap returned an unknown value'
  displayText(decodeMapText(input).slice(0, 1000))
  const map = parseMap(input)
  const broken = brokenMapInvariant(map)
  if (broken) return broken
  const s = mapStructure(map)
  if (s.roles.length !== map.entities.length || s.hidden.length !== map.entities.length || s.omitted.length !== map.entities.length) return 'structure lengths are wrong'
  for (const e of map.entities) {
    const wad = e.properties.get('wad')
    if (wad !== undefined && wadFileNames(wad).some((n) => /[\\/;]/.test(n) || n === '..' || n === '.' || n === '')) return 'an unsafe WAD name'
  }
  return null
}

// ------------------------------------------------------------------ map cases that reach past parsing

/** Numbers the parser accepts but geometry has to cope with. */
const EXTREME_NUMBERS = ['1e999', '-1e999', '9'.repeat(400), `-${'9'.repeat(400)}`, '1e-999', '4294967296', '-2147483649', 'nan', '-nan(ind)', 'inf', '-inf']
const DEEP_KINDS = ['extreme-numbers', 'many-textures'] as const
type DeepKind = (typeof DEEP_KINDS)[number]
const DEEP_CASES = 60

function mutateDeep(kind: DeepKind, r: Rng): Uint8Array {
  switch (kind) {
    case 'extreme-numbers': {
      // Only one to three face coordinates or offsets change, so the map still parses.
      const text = pick(r, MAP_SEEDS)
      const faceNumber = /(?<=[([] (?:-?\d+ )*)-?\d+(?= )/g
      const total = text.match(faceNumber)!.length
      const targets = new Set(Array.from({ length: 1 + int(r, 3) }, () => int(r, total)))
      let seen = 0
      return utf8(text.replace(faceNumber, (m) => (targets.has(seen++) ? pick(r, EXTREME_NUMBERS) : m)))
    }
    case 'many-textures': {
      const names = QUAKE_LIMITS.textureNames + 1 + int(r, 600)
      const brushes: string[] = []
      for (let start = 0; start < names; start += 200) {
        const lines: string[] = []
        for (let i = start; i < Math.min(start + 200, names); i++) lines.push(`( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) ${MARKER}${i} 0 0 0 1 1`)
        brushes.push(`{\n${lines.join('\n')}\n}`)
      }
      return utf8(mapText([worldspawn(brushes)]))
    }
  }
}

// ------------------------------------------------------------------ WAD cases

const WAD_SEEDS: Uint8Array[] = [
  sampleWad('WAD2'),
  sampleWad('WAD3'),
  buildWad('WAD2', [
    { name: '__proto__', type: 0x44, data: miptexLump({ name: 'constructor', width: 1, height: 1 }) },
    { name: 'constructor', type: 0x44, data: miptexLump({ name: '__proto__', width: 24, height: 8 }) },
    { name: 'CONCHARS', type: 0x44, data: new Uint8Array(16384) },
    { name: 'abcdefghijklmnop', type: 0x44, compression: 1, data: new Uint8Array(10) },
    { name: 'short', type: 0x44, data: new Uint8Array(20) },
  ]),
  // The marker in entry names, miptex names and lump data.
  buildWad('WAD2', [
    { name: MARKER, type: 0x44, data: miptexLump({ name: MARKER, width: 16, height: 16 }) },
    { name: `${MARKER}2`, type: 0x42, data: rawBytes(MARKER.repeat(8)) },
    { name: `${MARKER}3`, type: 0x44, data: concatBytes(miptexLump({ name: `${MARKER}3`, width: 8, height: 8 }), rawBytes(MARKER)) },
  ]),
]

const EDGES = [0, 1, 11, 12, 13, 39, 40, 41, 0xff, 4096, 4097, 0xffff, 0x10000, 0x08000000, 0x7fffffe0, 0x7fffffff, 0x80000000, 0xffffffe0, 0xfffffffe, 0xffffffff]
const WAD_KINDS = ['truncate', 'flip', 'garbage', 'header', 'directory', 'miptex', 'magic', 'zero-fill', 'random', 'many-entries'] as const
type WadFuzzKind = (typeof WAD_KINDS)[number]

function mutateWad(kind: WadFuzzKind, r: Rng): Uint8Array {
  const b = pick(r, WAD_SEEDS).slice()
  const dv = new DataView(b.buffer)
  const directoryOffset = dv.getInt32(8, true)
  const count = dv.getInt32(4, true)
  const edge = () => pick(r, [...EDGES, b.length - 1, b.length, b.length + 1, int(r, b.length)])
  switch (kind) {
    case 'truncate':
      return truncate(b, r)
    case 'flip':
      return flip(b, r)
    case 'garbage':
      return splice(b, garbage(r, 100), r)
    case 'header':
      dv.setUint32(pick(r, [4, 8]), edge(), true)
      if (r() < 0.4) dv.setUint32(pick(r, [4, 8]), edge(), true)
      return b
    case 'directory': {
      for (let i = 0, n = 1 + int(r, 5); i < n; i++) {
        const at = directoryOffset + int(r, count) * WAD_ENTRY_BYTES
        const field = int(r, 4)
        if (field < 3) dv.setUint32(at + field * 4, edge(), true)
        else {
          b[at + 12] = int(r, 256)
          b[at + 13] = r() < 0.7 ? 0 : int(r, 256)
        }
      }
      return b
    }
    case 'miptex': {
      // Sizes and offsets of the lumps' own headers.
      for (let i = 0, n = 1 + int(r, 6); i < n; i++) {
        const at = directoryOffset + int(r, count) * WAD_ENTRY_BYTES
        const lump = dv.getInt32(at, true)
        if (lump >= 0 && lump + MIPTEX_HEADER_BYTES <= b.length) dv.setUint32(lump + 16 + int(r, 6) * 4, edge(), true)
      }
      return b
    }
    case 'magic':
      b.set(rawBytes(pick(r, ['IWAD', 'PWAD', 'PACK', 'WAD0', 'WAD2', 'WAD3'])), 0)
      return b
    case 'zero-fill': {
      const from = int(r, b.length)
      b.fill(pick(r, [0, 0xff]), from, from + int(r, b.length))
      return b
    }
    case 'random': {
      const out = garbage(r, 4000)
      if (out.length >= 4 && r() < 0.8) out.set(rawBytes(pick(r, ['WAD2', 'WAD3'])), 0)
      return out
    }
    case 'many-entries': {
      const n = pick(r, [1000, 8192, QUAKE_LIMITS.wadEntries, QUAKE_LIMITS.wadEntries + 1])
      const out = new Uint8Array(WAD_HEADER_BYTES + n * WAD_ENTRY_BYTES)
      out.set(b.subarray(0, 4), 0)
      const o = new DataView(out.buffer)
      o.setInt32(4, n, true)
      o.setInt32(8, WAD_HEADER_BYTES, true)
      const entryAt = WAD_HEADER_BYTES + int(r, n) * WAD_ENTRY_BYTES
      o.setUint32(entryAt, edge(), true)
      o.setUint32(entryAt + 4, edge(), true)
      out[entryAt + 12] = pick(r, [0x40, 0x43, 0x44])
      return out
    }
  }
}

/** Header, then directory, then each miptex header, with ranged slices, as a caller would. */
function driveWad(file: Uint8Array): string | null {
  const head = file.slice(0, WAD_HEADER_BYTES)
  const sniffed = sniffWad(head)
  if (sniffed !== null && sniffed !== 'WAD2' && sniffed !== 'WAD3') return 'sniffWad returned an unknown value'
  const header = parseWadHeader(head, file.length)
  if (sniffed !== header.kind) return 'sniffWad and parseWadHeader disagree'
  if (header.entryCount < 0 || header.entryCount > QUAKE_LIMITS.wadEntries) return 'bad entry count'
  if (header.directoryBytes !== header.entryCount * WAD_ENTRY_BYTES) return 'bad directory size'
  if (header.directoryOffset < 0 || header.directoryOffset + header.directoryBytes > file.length) return 'directory outside the file'
  const entries = parseWadDirectory(file.slice(header.directoryOffset, header.directoryOffset + header.directoryBytes), header, file.length)
  if (entries.length !== header.entryCount) return 'wrong number of entries'
  for (const e of entries) {
    if (e.name.length > 16 || e.name.includes('\u0000')) return 'bad entry name'
    if (e.kind !== 'miptex') continue
    if (e.compression !== 0 || e.offset < WAD_HEADER_BYTES || e.diskSize < 0 || e.offset + e.diskSize > file.length) return 'an unreadable entry is marked miptex'
    const result = parseMiptexHeader(file.slice(e.offset, e.offset + Math.min(MIPTEX_HEADER_BYTES, e.diskSize)), e, file.length, header.kind)
    if (!result.ok) continue
    const { width, height } = result
    if (width < 1 || height < 1 || width > QUAKE_LIMITS.textureSide || height > QUAKE_LIMITS.textureSide || width * height > QUAKE_LIMITS.texturePixels) return 'bad accepted size'
    if (MIPTEX_HEADER_BYTES + width * height > e.diskSize) return 'accepted mip 0 does not fit the lump'
  }
  return null
}

// ------------------------------------------------------------------ the runs

function run<K extends string>(kinds: readonly K[], mutate: (kind: K, r: Rng) => Uint8Array, drive: (b: Uint8Array) => string | null, cases = CASES) {
  const failures: string[] = []
  const acceptedByKind = new Map<K, number>()
  let marked = 0
  let rejected = 0
  let accepted = 0
  for (let i = 0; i < cases; i++) {
    const seed = BASE_SEED + i
    const r = mulberry32(seed)
    const kind = kinds[i % kinds.length]!
    const input = mutate(kind, r)
    const label = `case ${i} (seed ${seed}, ${kind})`
    if (Buffer.from(input.buffer, input.byteOffset, input.byteLength).includes('SECRET')) marked++
    const t0 = performance.now()
    try {
      const broken = drive(input)
      if (broken) failures.push(`${label}: ${broken}`)
      else {
        accepted++
        acceptedByKind.set(kind, (acceptedByKind.get(kind) ?? 0) + 1)
      }
    } catch (e) {
      if (!(e instanceof EngineParseError)) failures.push(`${label}: threw ${(e as Error)?.name}: ${(e as Error)?.message?.slice(0, 100)}`)
      else if (e.format !== 'quake') failures.push(`${label}: wrong format ${e.format}`)
      else if (e.message.includes('SECRET')) failures.push(`${label}: file text in the reason`)
      else rejected++
    }
    const ms = performance.now() - t0
    if (ms > TIME_LIMIT_MS) failures.push(`${label}: took ${Math.round(ms)} ms`)
  }
  return { failures: failures.slice(0, 10), rejected, accepted, acceptedByKind, marked }
}

describe('valid seeds are accepted (so the fuzz cases start from something real)', () => {
  it('maps', () => {
    for (const [i, text] of MAP_SEEDS.entries()) expect(driveMap(utf8(text)), `map seed ${i}`).toBeNull()
  })
  it('WADs', () => {
    for (const [i, wad] of WAD_SEEDS.entries()) expect(driveWad(wad), `wad seed ${i}`).toBeNull()
  })
})

describe(`fuzz: ${CASES} seeded cases each`, () => {
  it('.map: only returns a consistent result or throws EngineParseError, fast', () => {
    const result = run(MAP_KINDS, mutateMap, driveMap)
    expect(result.failures).toEqual([])
    expect(result.rejected).toBeGreaterThan(0)
    expect(result.accepted).toBeGreaterThan(0)
    for (const kind of ['huge-counts', 'proto'] as const) expect(result.acceptedByKind.get(kind) ?? 0, kind).toBeGreaterThanOrEqual(5)
  }, 180_000)

  it('.map: extreme numbers and too many texture names get past the parser', () => {
    let nonFinite = 0
    let huge = 0
    let truncated = 0
    const drive = (input: Uint8Array): string | null => {
      const broken = driveMap(input)
      if (broken) return broken
      const map = parseMap(input)
      const numbers = [...map.facePoints, ...map.faceTexturing]
      if (numbers.some((n) => !Number.isFinite(n))) nonFinite++
      if (numbers.some((n) => Number.isFinite(n) && Math.abs(n) >= 4294967296)) huge++
      if (map.textureNames.includes(TEXTURE_OVERFLOW_NAME)) truncated++
      return null
    }
    const result = run(DEEP_KINDS, mutateDeep, drive, DEEP_CASES)
    expect(result.failures).toEqual([])
    // Every one of these inputs is valid.
    for (const kind of DEEP_KINDS) expect(result.acceptedByKind.get(kind) ?? 0, kind).toBe(DEEP_CASES / DEEP_KINDS.length)
    expect(nonFinite).toBeGreaterThan(0)
    expect(huge).toBeGreaterThan(0)
    expect(truncated).toBe(DEEP_CASES / DEEP_KINDS.length)
  }, 180_000)

  it('WAD: only returns a consistent result or throws EngineParseError, fast', () => {
    const result = run(WAD_KINDS, mutateWad, driveWad)
    expect(result.failures).toEqual([])
    // Enough inputs carry the marker for the leak check to mean something.
    expect(result.marked).toBeGreaterThan(CASES / 20)
    expect(result.rejected).toBeGreaterThan(0)
    expect(result.accepted).toBeGreaterThan(0)
  }, 180_000)

  it('every prefix of a small map returns or throws EngineParseError', () => {
    const bytes = utf8(MAP_SEEDS[3]!)
    const failures: string[] = []
    for (let n = 0; n <= bytes.length; n++) {
      try {
        const broken = driveMap(bytes.slice(0, n))
        if (broken) failures.push(`prefix ${n}: ${broken}`)
      } catch (e) {
        if (!(e instanceof EngineParseError) || e.message.includes('SECRET')) failures.push(`prefix ${n}: ${(e as Error)?.name}`)
      }
    }
    expect(failures.slice(0, 10)).toEqual([])
  }, 120_000)
})
