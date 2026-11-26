/**
 * Quake WAD2/WAD3 reader: behaviour from docs/engines/quake.md §1.2, §2.5 and §6 and the public
 * API of src/engine/quake. Every archive is built byte by byte in tests/helpers/fixturesQuake.ts.
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { parseMap, parseMiptexHeader, parseWadDirectory, parseWadHeader, sniffWad } from '@/engine/quake'
import { QUAKE_LIMITS } from '@/engine/quake/limits'
import type { MiptexResult, WadEntry, WadHeader, WadKind } from '@/engine/quake/types'

import {
  buildWad,
  concatBytes,
  directoryBytes,
  MIPTEX_HEADER_BYTES,
  miptexHeader,
  miptexLump,
  packedMipOffsets,
  rawBytes,
  sampleWad,
  WAD_ENTRY_BYTES,
  WAD_HEADER_BYTES,
  wadHeaderBytes,
  type DirEntrySpec,
  type MiptexOptions,
} from '../helpers/fixturesQuake'

function refusal(fn: () => unknown): EngineParseError {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(EngineParseError)
    expect((e as EngineParseError).format).toBe('quake')
    return e as EngineParseError
  }
  throw new Error('expected the input to be refused')
}

/** Header then directory, with ranged slices, as a caller would. */
function read(wad: Uint8Array): { header: WadHeader; entries: WadEntry[] } {
  const header = parseWadHeader(wad.subarray(0, WAD_HEADER_BYTES), wad.length)
  const directory = wad.subarray(header.directoryOffset, header.directoryOffset + header.directoryBytes)
  return { header, entries: parseWadDirectory(directory, header, wad.length) }
}

function readMiptex(wad: Uint8Array, entry: WadEntry, kind: WadKind): MiptexResult {
  const head = wad.subarray(entry.offset, entry.offset + Math.min(MIPTEX_HEADER_BYTES, entry.diskSize))
  return parseMiptexHeader(head, entry, wad.length, kind)
}

/** One directory entry against a file of `fileSize` bytes. */
function entryOf(spec: DirEntrySpec, kind: WadKind = 'WAD2', fileSize = 100_000): WadEntry {
  const header: WadHeader = { kind, entryCount: 1, directoryOffset: WAD_HEADER_BYTES, directoryBytes: WAD_ENTRY_BYTES }
  return parseWadDirectory(directoryBytes([spec]), header, fileSize)[0]!
}

/** A header-only miptex check: the lump claims `diskSize` bytes, but no pixels are built. */
function check(o: MiptexOptions, diskSize: number, kind: WadKind = 'WAD2'): MiptexResult {
  const fileSize = WAD_HEADER_BYTES + diskSize + WAD_ENTRY_BYTES
  const entry: WadEntry = { offset: WAD_HEADER_BYTES, diskSize, size: diskSize, type: kind === 'WAD2' ? 0x44 : 0x43, compression: 0, name: 'tex', kind: 'miptex' }
  return parseMiptexHeader(miptexHeader(o), entry, fileSize, kind)
}

/** The smallest lump that holds the packed mips of a size. */
function packedSize(width: number, height: number): number {
  return packedMipOffsets(width, height)[3] + (width >>> 3) * (height >>> 3)
}

describe('sniffWad', () => {
  it('knows WAD2 and WAD3 by magic only', () => {
    expect(sniffWad(sampleWad('WAD2'))).toBe('WAD2')
    expect(sniffWad(sampleWad('WAD3').subarray(0, 12))).toBe('WAD3')
  })

  it.each(['IWAD', 'PWAD', 'WAD4', 'wad2', 'PACK', '{\n"c'])('rejects %j', (magic) => {
    expect(sniffWad(wadHeaderBytes(magic, 0, 12))).toBeNull()
  })

  it('rejects short and empty input', () => {
    expect(sniffWad(new Uint8Array(0))).toBeNull()
    expect(sniffWad(rawBytes('WAD'))).toBeNull()
  })
})

describe('parseWadHeader', () => {
  it('reads the flavour, count and directory position', () => {
    const wad = sampleWad('WAD2')
    expect(parseWadHeader(wad.subarray(0, 12), wad.length)).toEqual({
      kind: 'WAD2',
      entryCount: 4,
      directoryOffset: wad.length - 4 * WAD_ENTRY_BYTES,
      directoryBytes: 4 * WAD_ENTRY_BYTES,
    })
  })

  it('accepts bytes after the directory and an empty archive', () => {
    const wad = concatBytes(sampleWad('WAD3'), new Uint8Array(100))
    expect(read(wad).entries).toHaveLength(4)
    const empty = buildWad('WAD2', [])
    expect(read(empty).entries).toEqual([])
  })

  it.each<[string, Uint8Array, number]>([
    ['empty input', new Uint8Array(0), 0],
    ['a cut header', wadHeaderBytes('WAD2', 0, 12).subarray(0, 11), 11],
    ['a Doom IWAD', wadHeaderBytes('IWAD', 0, 12), 1000],
    ['a negative count', wadHeaderBytes('WAD2', -1, 12), 1000],
    ['a negative directory offset', wadHeaderBytes('WAD2', 1, -32), 1000],
    ['a directory past the end', wadHeaderBytes('WAD2', 1, 1000), 1000],
    ['a directory that runs one byte past the end', wadHeaderBytes('WAD2', 2, 100), 163],
    ['a huge count', wadHeaderBytes('WAD2', 0x7fffffff, 12), 1000],
    ['a count whose byte size wraps 32 bits', wadHeaderBytes('WAD2', 0x08000000, 12), 1000],
    ['a huge offset', wadHeaderBytes('WAD3', 1, 0x7fffffff), 1000],
  ])('refuses %s', (_name, head, size) => {
    refusal(() => parseWadHeader(head, size))
  })

  it('allows a directory that ends exactly at the end of the file', () => {
    expect(parseWadHeader(wadHeaderBytes('WAD2', 2, 100), 164).directoryBytes).toBe(64)
  })

  it('caps the entry count even when the file is big enough', () => {
    const max = QUAKE_LIMITS.wadEntries
    const size = WAD_HEADER_BYTES + (max + 1) * WAD_ENTRY_BYTES
    expect(parseWadHeader(wadHeaderBytes('WAD2', max, 12), size).entryCount).toBe(max)
    refusal(() => parseWadHeader(wadHeaderBytes('WAD2', max + 1, 12), size))
  })
})

describe('parseWadDirectory', () => {
  it('reads every field and keeps the order', () => {
    const header: WadHeader = { kind: 'WAD2', entryCount: 2, directoryOffset: 500, directoryBytes: 64 }
    const bytes = directoryBytes([
      { name: 'one', type: 0x44, offset: 12, diskSize: 100, size: 101 },
      { name: 'two', type: 0x42, offset: 112, diskSize: 8 },
    ])
    expect(parseWadDirectory(bytes, header, 1000)).toEqual([
      { name: 'one', type: 0x44, compression: 0, offset: 12, diskSize: 100, size: 101, kind: 'miptex' },
      { name: 'two', type: 0x42, compression: 0, offset: 112, diskSize: 8, size: 8, kind: 'other' },
    ])
  })

  it('needs exactly directoryBytes bytes', () => {
    const header: WadHeader = { kind: 'WAD2', entryCount: 2, directoryOffset: 12, directoryBytes: 64 }
    for (const length of [0, 32, 63, 65, 96]) refusal(() => parseWadDirectory(new Uint8Array(length), header, 1000))
  })

  it('reads a 16-byte unterminated name and cuts at the first NUL', () => {
    expect(entryOf({ name: 'abcdefghijklmnop', type: 0x44, offset: 12, diskSize: 50 }).name).toBe('abcdefghijklmnop')
    expect(entryOf({ name: 'ab\u0000hidden', type: 0x44, offset: 12, diskSize: 50 }).name).toBe('ab')
    expect(entryOf({ name: '', type: 0x44, offset: 12, diskSize: 50 }).name).toBe('')
    for (const name of ['__proto__', 'constructor', '{fence', '*lava', '+0slip']) {
      expect(entryOf({ name, type: 0x44, offset: 12, diskSize: 50 }).name).toBe(name)
    }
  })

  it.each<[WadKind, number, WadEntry['kind']]>([
    ['WAD2', 0x44, 'miptex'],
    ['WAD2', 0x43, 'other'],
    ['WAD2', 0x40, 'other'],
    ['WAD2', 0x42, 'other'],
    ['WAD2', 0x45, 'other'],
    ['WAD3', 0x43, 'miptex'],
    ['WAD3', 0x40, 'miptex'],
    ['WAD3', 0x44, 'other'],
    ['WAD3', 0x42, 'other'],
    ['WAD3', 0x45, 'other'],
    ['WAD3', 0x46, 'other'],
  ])('%s type %i is %s', (kind, type, expected) => {
    expect(entryOf({ name: 'x', type, offset: 12, diskSize: 100 }, kind).kind).toBe(expected)
  })

  it('treats the CONCHARS block of 16384 bytes as not a texture, in any case', () => {
    for (const name of ['CONCHARS', 'conchars', 'ConChars']) {
      expect(entryOf({ name, type: 0x44, offset: 12, diskSize: 16384 }).kind, name).toBe('other')
    }
    expect(entryOf({ name: 'CONCHARS', type: 0x44, offset: 12, diskSize: 16000 }).kind).toBe('miptex')
    expect(entryOf({ name: 'CONCHARS2', type: 0x44, offset: 12, diskSize: 16384 }).kind).toBe('miptex')
  })

  it('marks any compression as unsupported', () => {
    for (const compression of [1, 2, 0x80, 0xff]) {
      expect(entryOf({ name: 'x', type: 0x44, offset: 12, diskSize: 100, compression }).kind).toBe('unsupported-compression')
    }
  })

  it.each<[string, number, number]>([
    ['starts inside the header', 11, 100],
    ['starts at zero', 0, 100],
    ['has a negative offset', -1, 100],
    ['has a negative size', 12, -1],
    ['starts past the end', 1001, 0],
    ['ends past the end', 900, 101],
    ['is larger than the file', 12, 0x7fffffff],
    ['would wrap a 32-bit sum', 0x7fffffff, 0x7fffffff],
  ])('marks a lump that %s as out of bounds', (_name, offset, diskSize) => {
    expect(entryOf({ name: 'x', type: 0x44, offset, diskSize }, 'WAD2', 1000).kind).toBe('out-of-bounds')
  })

  it('allows a lump that ends exactly at the end of the file', () => {
    expect(entryOf({ name: 'x', type: 0x44, offset: 900, diskSize: 100 }, 'WAD2', 1000).kind).toBe('miptex')
  })

  it('reads a full archive and its miptex headers', () => {
    for (const kind of ['WAD2', 'WAD3'] as const) {
      const wad = sampleWad(kind)
      const { entries } = read(wad)
      expect(entries.map((e) => [e.name, e.kind])).toEqual([['wall', 'miptex'], ['{fence', 'miptex'], ['picture', 'other'], ['*water', 'miptex']])
      expect(entries.filter((e) => e.kind === 'miptex').map((e) => readMiptex(wad, e, kind))).toEqual([
        { ok: true, name: 'wall', width: 16, height: 16 },
        { ok: true, name: '{fence', width: 32, height: 16 },
        { ok: true, name: '*water', width: 8, height: 8 },
      ])
    }
  })
})

describe('parseMiptexHeader', () => {
  it('needs only the 40-byte header', () => {
    expect(check({ width: 64, height: 64 }, packedSize(64, 64))).toEqual({ ok: true, name: 'tex', width: 64, height: 64 })
  })

  it('reads a 16-byte unterminated name', () => {
    expect(check({ name: 'ABCDEFGHIJKLMNOP', width: 16, height: 16 }, packedSize(16, 16))).toMatchObject({ ok: true, name: 'ABCDEFGHIJKLMNOP' })
  })

  it('follows the offsets: a gap before mip 0, any order, shared mips and trailing bytes', () => {
    const gap = miptexLump({ width: 16, height: 16, gap: 100, paletteColours: 256 })
    const wad = buildWad('WAD3', [{ name: 'gap', type: 0x43, data: gap }])
    expect(readMiptex(wad, read(wad).entries[0]!, 'WAD3')).toMatchObject({ ok: true, width: 16, height: 16 })
    expect(check({ width: 16, height: 16, offsets: [120, 56, 40, 40] }, 376)).toMatchObject({ ok: true })
    expect(check({ width: 16, height: 16 }, packedSize(16, 16) + 1000)).toMatchObject({ ok: true })
  })

  it('accepts sizes that are not multiples of 8', () => {
    for (const [w, h] of [[1, 1], [3, 5], [17, 9], [100, 1]] as const) {
      expect(check({ width: w, height: h }, packedSize(w, h)), `${w}x${h}`).toMatchObject({ ok: true, width: w, height: h })
    }
  })

  it('allows a zero-length mip when a side shifts to zero, still inside the lump', () => {
    expect(check({ width: 1, height: 1, offsets: [40, 41, 41, 41] }, 41)).toMatchObject({ ok: true })
    expect(check({ width: 1, height: 1, offsets: [40, 41, 41, 42] }, 41)).toEqual({ ok: false, reason: 'mip-out-of-bounds' })
    expect(check({ width: 1, height: 1, offsets: [40, 40, 39, 40] }, 41)).toEqual({ ok: false, reason: 'mip-out-of-bounds' })
  })

  it.each<[number]>([[0], [1], [2], [3]])('checks both ends of mip %i', (i) => {
    const diskSize = packedSize(16, 16)
    const len = (16 >> i) * (16 >> i)
    const withOffset = (value: number) => {
      const offsets = packedMipOffsets(16, 16)
      offsets[i] = value
      return check({ width: 16, height: 16, offsets }, diskSize)
    }
    expect(withOffset(diskSize - len)).toMatchObject({ ok: true })
    for (const bad of [diskSize - len + 1, 39, 0, 0xffffffff, 0x80000000]) {
      expect(withOffset(bad), `offset ${bad}`).toEqual({ ok: false, reason: 'mip-out-of-bounds' })
    }
  })

  it('refuses a lump one byte too small', () => {
    expect(check({ width: 32, height: 32 }, packedSize(32, 32) - 1)).toEqual({ ok: false, reason: 'mip-out-of-bounds' })
  })

  it('reports a short header', () => {
    const lump = miptexLump({ width: 16, height: 16 })
    for (const length of [0, 16, 39]) {
      const entry: WadEntry = { offset: 12, diskSize: length, size: length, type: 0x44, compression: 0, name: 'x', kind: 'miptex' }
      expect(parseMiptexHeader(lump.subarray(0, length), entry, 1000, 'WAD2'), `${length} bytes`).toEqual({ ok: false, reason: 'short' })
    }
  })

  it('refuses a zero side as a bad size', () => {
    expect(check({ width: 0, height: 16 }, 1000)).toEqual({ ok: false, reason: 'bad-size' })
    expect(check({ width: 16, height: 0 }, 1000)).toEqual({ ok: false, reason: 'bad-size' })
  })

  it('refuses sides over the cap, including values whose product wraps 32 bits', () => {
    const max = QUAKE_LIMITS.textureSide
    expect(check({ width: max, height: 1 }, packedSize(max, 1))).toMatchObject({ ok: true })
    for (const [w, h] of [[max + 1, 1], [1, max + 1], [0x10000, 0x10000], [0xffffffff, 0xffffffff], [0x80000000, 2]] as const) {
      const r = check({ width: w, height: h, offsets: [40, 40, 40, 40] }, 0x7fff0000)
      expect(r.ok, `${w}x${h}`).toBe(false)
      if (!r.ok) expect(['bad-size', 'too-large']).toContain(r.reason)
    }
  })

  it('caps the pixel count', () => {
    expect(QUAKE_LIMITS.texturePixels).toBe(4096 * 1024)
    expect(check({ width: 4096, height: 1024 }, packedSize(4096, 1024))).toMatchObject({ ok: true })
    expect(check({ width: 4096, height: 1025 }, packedSize(4096, 1025))).toEqual({ ok: false, reason: 'too-large' })
    expect(check({ width: 4096, height: 4096 }, packedSize(4096, 4096))).toEqual({ ok: false, reason: 'too-large' })
  })
})

describe('reasons', () => {
  it('never copy file text', () => {
    const marker = 'ZZSECRETZZ'
    const bad = concatBytes(rawBytes('ZZSE'), rawBytes(marker))
    const e = refusal(() => parseWadHeader(bad, bad.length))
    expect(e.reason).not.toContain('ZZSE')
    expect(e.message).not.toContain('ZZSE')
  })

  // One input for every fail() path, each carrying the marker wherever the call has bytes.
  const MARK = 'ZZSECRETZZ'
  const marked = (head: Uint8Array) => concatBytes(head, rawBytes(MARK))
  const directory = directoryBytes([{ name: MARK, type: 0x44, offset: 12, diskSize: 50 }])
  const header: WadHeader = { kind: 'WAD2', entryCount: 1, directoryOffset: 12, directoryBytes: WAD_ENTRY_BYTES }
  const miptexEntry: WadEntry = { offset: 12, diskSize: 100, size: 100, type: 0x44, compression: 0, name: MARK, kind: 'miptex' }

  it.each<[string, () => unknown]>([
    ['invalid file size', () => parseWadHeader(marked(wadHeaderBytes('WAD2', 0, 12)), -1)],
    ['WAD header is truncated', () => parseWadHeader(rawBytes(MARK), 10)],
    ['not a WAD2 or WAD3 file', () => parseWadHeader(rawBytes(MARK + MARK), 1000)],
    ['negative WAD entry count', () => parseWadHeader(marked(wadHeaderBytes('WAD2', -1, 12)), 1000)],
    ['too many WAD entries', () => parseWadHeader(marked(wadHeaderBytes('WAD2', QUAKE_LIMITS.wadEntries + 1, 12)), 1000)],
    ['WAD directory offset is out of bounds', () => parseWadHeader(marked(wadHeaderBytes('WAD2', 1, 5000)), 1000)],
    ['WAD directory does not fit in the file', () => parseWadHeader(marked(wadHeaderBytes('WAD2', 100, 12)), 1000)],
    ['invalid file size', () => parseWadDirectory(directory, header, -1)],
    ['invalid WAD header', () => parseWadDirectory(directory, { ...header, directoryBytes: 1 }, 1000)],
    ['WAD directory has the wrong length', () => parseWadDirectory(concatBytes(directory, rawBytes(MARK)), header, 1000)],
    ['invalid file size', () => parseMiptexHeader(miptexHeader({ name: MARK, width: 1, height: 1 }), miptexEntry, -1, 'WAD2')],
  ])('"%s" carries no file text', (reason, call) => {
    const e = refusal(call)
    expect(e.reason).toBe(reason)
    expect(e.message).not.toContain('SECRET')
  })
})

describe('names match .map texture names', () => {
  it.each<[string, number[]]>([
    ['a UTF-8 byte order mark', [0xef, 0xbb, 0xbf, 0x61, 0x62]],
    ['only a byte order mark', [0xef, 0xbb, 0xbf]],
    ['a byte order mark before windows-1252', [0xef, 0xbb, 0xbf, 0xe9]],
    ['UTF-8', [0x63, 0xc3, 0xa9]],
    ['windows-1252', [0x63, 0xe9, 0x80]],
  ])('keeps %s exactly as the map parser does', (_name, name) => {
    const text = concatBytes(
      rawBytes('{\n{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) '),
      Uint8Array.from(name),
      rawBytes(' 0 0 0 1 1\n}\n}\n'),
    )
    const mapName = parseMap(text).textureNames[0]!

    const lump = miptexLump({ width: 8, height: 8 })
    lump.fill(0, 0, 16)
    lump.set(name, 0)
    const wad = buildWad('WAD2', [{ name: String.fromCharCode(...name), type: 0x44, data: lump }])
    const entry = read(wad).entries[0]!
    expect(entry.name).toBe(mapName)
    expect(readMiptex(wad, entry, 'WAD2')).toMatchObject({ ok: true, name: mapName })
  })
})
