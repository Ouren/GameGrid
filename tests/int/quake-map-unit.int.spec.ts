/**
 * Quake .map reader: behaviour from docs/engines/quake.md §1.0, §1.1, §2.7 and §6 and the public
 * API of src/engine/quake. Every fixture is written here or in tests/helpers/fixturesQuake.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { decodeMapText, displayText, mapStructure, parseMap, sniffMap, wadFileNames } from '@/engine/quake'
import { QUAKE_LIMITS, TEXTURE_OVERFLOW_NAME } from '@/engine/quake/limits'
import { FACE_STANDARD, FACE_VALVE, TEXTURING, TEXTURING_STRIDE, type QuakeMap, type WarningKind } from '@/engine/quake/types'

import {
  boxBrush,
  boxPoints,
  concatBytes,
  entity,
  faceLine,
  manyFaceBrush,
  mapText,
  rawBytes,
  simpleMap,
  STANDARD_TAIL,
  tbGroup,
  tbLayer,
  trenchBroomMap,
  utf8,
  worldspawn,
  type Pair,
  type Vec3,
} from '../helpers/fixturesQuake'

const parse = (text: string): QuakeMap => parseMap(utf8(text))

/** The error `fn` throws: it must be an EngineParseError of the quake format. */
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

const warning = (m: QuakeMap, kind: WarningKind) => m.warnings.find((w) => w.kind === kind)
const props = (m: QuakeMap, i: number) => m.entities[i]!.properties
const texturing = (m: QuakeMap, face: number) => Array.from(m.faceTexturing.subarray(face * TEXTURING_STRIDE, (face + 1) * TEXTURING_STRIDE))
const faceName = (m: QuakeMap, face: number) => m.textureNames[m.faceTexture[face]!]
/** A worldspawn holding one brush made of the given face lines. */
const oneBrush = (...lines: string[]) => worldspawn([`{\n${lines.join('\n')}\n}`])
const PTS = '( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 )'

describe('decodeMapText and displayText', () => {
  it('reads strict UTF-8', () => {
    expect(decodeMapText(utf8('café ✓ 漢'))).toBe('café ✓ 漢')
  })

  it('falls back to windows-1252 for the whole input when it is not UTF-8', () => {
    expect(decodeMapText(Uint8Array.of(0x63, 0x61, 0x66, 0xe9))).toBe('café')
    // 0x80, 0x93 and 0x94 differ between windows-1252 and Latin-1.
    expect(decodeMapText(Uint8Array.of(0x80, 0x93, 0x94))).toBe('\u20ac\u201c\u201d')
  })

  it('strips a byte order mark', () => {
    expect(decodeMapText(concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), utf8('{}')))).toBe('{}')
    expect(decodeMapText(concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), Uint8Array.of(0x61, 0xe9)))).toBe('a\u00e9')
  })

  it('replaces control characters with a space and leaves other text alone', () => {
    expect(displayText('a\u0000b\u001bc\nd\te\rf\u007f')).toBe('a b c d e f ')
    expect(displayText('<b>café</b> \\n')).toBe('<b>café</b> \\n')
    expect(displayText('')).toBe('')
  })
})

describe('wadFileNames', () => {
  it('keeps only file names, from either kind of slash', () => {
    expect(wadFileNames('C:\\Users\\someone\\wads\\base.wad;/home/someone/tex.wad;../rel/other.wad;plain.wad')).toEqual([
      'base.wad',
      'tex.wad',
      'other.wad',
      'plain.wad',
    ])
  })

  it('drops empty parts, dot names, folders and names with control characters', () => {
    expect(wadFileNames('')).toEqual([])
    expect(wadFileNames(';;;')).toEqual([])
    expect(wadFileNames('a/.;a/..;.;..;folder/;bad\u0001.wad;x/nul\u0000.wad;ok.wad')).toEqual(['ok.wad'])
  })

  it('dedupes without regard to case, keeping one', () => {
    const names = wadFileNames('a/Base.WAD;b/base.wad;BASE.wad;two.wad')
    expect(names.map((n) => n.toLowerCase())).toEqual(['base.wad', 'two.wad'])
  })

  it('returns at most 64 names of at most 255 characters', () => {
    const many = wadFileNames(Array.from({ length: 200 }, (_, i) => `w${i}.wad`).join(';'))
    expect(many).toHaveLength(64)
    expect(many[0]).toBe('w0.wad')
    const long = wadFileNames(`dir/${'n'.repeat(1000)}.wad`)
    expect(long).toHaveLength(1)
    expect(long[0]).toHaveLength(255)
  })

  it('finishes quickly on a very long value', () => {
    const value = 'a/b.wad;'.repeat(8000) + '\\'.repeat(60_000)
    const t0 = performance.now()
    expect(wadFileNames(value)).toEqual(['b.wad'])
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

describe('sniffMap', () => {
  const sniff = (s: string) => sniffMap(utf8(s))
  const face = faceLine(boxPoints([0, 0, 0], [8, 8, 8])[0]!, 'wall', 'standard')

  it('accepts Valve and Standard maps', () => {
    expect(sniff(simpleMap('valve'))).toBe('quake-map')
    expect(sniff(simpleMap('standard'))).toBe('quake-map')
    expect(sniff(trenchBroomMap())).toBe('quake-map')
  })

  it('accepts a BOM, blank lines, comments and CRLF', () => {
    const text = `\r\n\r\n// Game: X\r\n// Format: Valve\r\n// entity 0\r\n${simpleMap().replace(/\n/g, '\r\n')}`
    expect(sniffMap(concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), utf8(text)))).toBe('quake-map')
  })

  it('accepts an entity with only pairs when it shows a classname', () => {
    expect(sniff('{ "classname" "worldspawn" }')).toBe('quake-map')
    expect(sniff('{\n"message" "hi"\n"classname" "worldspawn"\n}')).toBe('quake-map')
  })

  it('accepts a file that starts with a brush when a face line is visible', () => {
    expect(sniff(`{\n{\n${face}\n}\n}`)).toBe('quake-map')
  })

  it('accepts the head of a long map that was cut off', () => {
    const long = mapText([worldspawn(Array.from({ length: 400 }, () => boxBrush()))])
    expect(long.length).toBeGreaterThan(QUAKE_LIMITS.sniffBytes)
    expect(sniffMap(utf8(long).subarray(0, QUAKE_LIMITS.sniffBytes))).toBe('quake-map')
    expect(sniff(long)).toBe('quake-map')
  })

  it('looks only at the first sniffBytes: skipped comments count toward it', () => {
    const comments = '// filler\n'.repeat(Math.ceil(QUAKE_LIMITS.sniffBytes / 10) + 1)
    expect(sniff(comments + simpleMap())).toBe('not-map')
  })

  it('reports a Doom 3 map by its Version 2 line', () => {
    expect(sniff('Version 2\n// entity 0\n{\n"classname" "worldspawn"\n}\n')).toBe('doom3-map')
    expect(sniffMap(concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), utf8('// note\n\n  Version 2\n')))).toBe('doom3-map')
  })

  it.each<[string, string]>([
    ['a compact JavaScript source map', '{"version":3,"file":"app.min","sources":["a"],"names":[],"mappings":"AAAA"}'],
    ['a pretty-printed source map', '{\n  "version": 3,\n  "sources": [],\n  "mappings": ";;AAAA"\n}\n'],
    ['a CSS source map', '{"version":3,"sourceRoot":"","sources":["site.scss"],"names":[],"mappings":"AAAA;EACE","file":"site"}'],
    ['a source map that embeds map text', `{"version":3,"sourcesContent":["{ \\"classname\\" \\"worldspawn\\" }\\n${face}"]}`],
    ['a JSON object with a classname key', '{ "classname" : "worldspawn" }'],
    ['a prefixed source map', ')]}\'\n{"version":3}'],
    ['an MSVC-style linker map', ' app\n\n Timestamp is 00000000\n\n Preferred load address is 00400000\n\n  Address         Publics by Value\n'],
    ['a GNU-style linker map', 'Archive member included to satisfy reference by file (symbol)\n\nMemory Configuration\n\nName  Origin  Length\n'],
    ['CSS-like text', '{ color: red; }'],
    ['quoted pairs with neither a classname nor a face', '{ "a" "b" "c" "d" }'],
    ['nested braces with no face', '{\n{\nhello world\n}\n}'],
    ['a different version line', 'Version 3\n{\n"classname" "worldspawn"\n}'],
    ['plain prose', 'This is not a map.'],
    ['nothing', ''],
    ['whitespace and comments only', '\n\n// nothing here\n   \n'],
    ['one brace', '{'],
  ])('rejects %s', (_name, text) => {
    expect(sniff(text)).toBe('not-map')
  })

  it('rejects binary input and never throws', () => {
    expect(sniffMap(new Uint8Array(0))).toBe('not-map')
    expect(sniffMap(new Uint8Array(1000))).toBe('not-map')
    expect(sniffMap(new Uint8Array(100_000).fill(0xff))).toBe('not-map')
    expect(sniffMap(Uint8Array.from({ length: 4096 }, (_, i) => (i * 151 + 13) & 0xff))).toBe('not-map')
  })

  it('is fast on hostile heads', () => {
    const n = QUAKE_LIMITS.sniffBytes
    for (const text of ['{'.repeat(n), '{ ' + '"a" "b" '.repeat(n / 8), '{"' + '\\"'.repeat(n / 2), '/'.repeat(n), '{ {' + ' ('.repeat(n / 2)]) {
      const t0 = performance.now()
      expect(() => sniff(text)).not.toThrow()
      expect(performance.now() - t0).toBeLessThan(2000)
    }
  })
})

describe('parseMap: entities, brushes and faces', () => {
  it('reads a Valve 220 map', () => {
    const m = parse(simpleMap('valve'))
    expect(m.header).toEqual({ game: 'Test Game', format: 'Valve' })
    expect(m.dialect).toBe('valve220')
    expect(m.entities).toHaveLength(3)
    expect(m.brushCount).toBe(2)
    expect(m.faceCount).toBe(12)
    expect(m.entities.map((e) => e.brushCount)).toEqual([1, 0, 1])
    expect(m.entities[0]!.brushStart).toBe(0)
    expect(m.entities[2]!.brushStart).toBe(1)
    expect(Array.from(m.brushFaceStart)).toEqual([0, 6, 12])
    expect(Array.from(m.brushEntity)).toEqual([0, 2])
    expect(m.textureNames).toEqual(['wall', 'door'])
    expect(Array.from(m.faceTexture)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1])
    expect(Array.from(m.faceKind)).toEqual(new Array(12).fill(FACE_VALVE))
    expect(Array.from(m.faceTrailing)).toEqual(new Array(12).fill(0))
    expect(props(m, 0).get('classname')).toBe('worldspawn')
    expect(props(m, 0).get('message')).toBe('Test Room')
    expect(props(m, 1).get('origin')).toBe('32 32 88')
    expect(m.patchCount).toBe(0)
    expect(m.primitiveCount).toBe(0)
    expect(m.warnings).toEqual([])
  })

  it('returns exact-length arrays that own their buffers', () => {
    const m = parse(simpleMap())
    expect(m.brushFaceStart).toHaveLength(m.brushCount + 1)
    expect(m.brushEntity).toHaveLength(m.brushCount)
    expect(m.facePoints).toHaveLength(m.faceCount * 9)
    expect(m.faceTexture).toHaveLength(m.faceCount)
    expect(m.faceKind).toHaveLength(m.faceCount)
    expect(m.faceTexturing).toHaveLength(m.faceCount * TEXTURING_STRIDE)
    expect(m.faceTrailing).toHaveLength(m.faceCount)
    for (const a of [m.brushFaceStart, m.brushEntity, m.facePoints, m.faceTexture, m.faceKind, m.faceTexturing, m.faceTrailing]) {
      expect(a.buffer.byteLength).toBe(a.byteLength)
    }
  })

  it('keeps the three points in file order, and the box fixture faces outward', () => {
    const min: Vec3 = [-16, -8, 0]
    const max: Vec3 = [16, 8, 32]
    const m = parse(mapText([worldspawn([boxBrush({ min, max })])]))
    expect(Array.from(m.facePoints)).toEqual(boxPoints(min, max).flat(2))
    const outward = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
    for (let f = 0; f < 6; f++) {
      const p = m.facePoints.subarray(f * 9, f * 9 + 9)
      const a = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!]
      const b = [p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!]
      const n = [b[1]! * a[2]! - b[2]! * a[1]!, b[2]! * a[0]! - b[0]! * a[2]!, b[0]! * a[1]! - b[1]! * a[0]!]
      const len = Math.hypot(n[0]!, n[1]!, n[2]!)
      expect(n.map((v) => v / len + 0)).toEqual(outward[f])
    }
  })

  it('stores Valve 220 texturing at the documented offsets', () => {
    const m = parse(mapText([oneBrush(`${PTS} tex [ 1 2 3 4 ] [ 5 6 7 8 ] 9 10 11`)]))
    const t = texturing(m, 0)
    expect(t.slice(TEXTURING.uAxis, TEXTURING.uAxis + 3)).toEqual([1, 2, 3])
    expect(t[TEXTURING.uOffset]).toBe(4)
    expect(t.slice(TEXTURING.vAxis, TEXTURING.vAxis + 3)).toEqual([5, 6, 7])
    expect(t[TEXTURING.vOffset]).toBe(8)
    expect([t[TEXTURING.rotation], t[TEXTURING.xScale], t[TEXTURING.yScale]]).toEqual([9, 10, 11])
  })

  it('stores Standard texturing with zero axes', () => {
    const m = parse(mapText([oneBrush(`${PTS} tex 12 -13 30 0.5 -2`)]))
    expect(m.dialect).toBe('standard')
    expect(m.faceKind[0]).toBe(FACE_STANDARD)
    const t = texturing(m, 0)
    expect(t.slice(TEXTURING.uAxis, TEXTURING.uAxis + 3)).toEqual([0, 0, 0])
    expect(t.slice(TEXTURING.vAxis, TEXTURING.vAxis + 3)).toEqual([0, 0, 0])
    expect([t[TEXTURING.uOffset], t[TEXTURING.vOffset], t[TEXTURING.rotation], t[TEXTURING.xScale], t[TEXTURING.yScale]]).toEqual([12, -13, 30, 0.5, -2])
  })

  it('detects the dialect per face, never from the header or mapversion', () => {
    const lying = mapText([worldspawn([boxBrush({ format: 'standard' })], [['mapversion', '220']])], '// Format: Valve\n')
    expect(parse(lying).dialect).toBe('standard')
    const mixed = parse(mapText([worldspawn([boxBrush({ format: 'standard' }), boxBrush({ format: 'valve' })])]))
    expect(mixed.dialect).toBe('mixed')
    expect(Array.from(mixed.faceKind)).toEqual([...new Array(6).fill(FACE_STANDARD), ...new Array(6).fill(FACE_VALVE)])
    expect(parse(mapText([worldspawn()])).dialect).toBe('none')
  })

  it('takes header hints only from comments before the first entity', () => {
    const m = parse('{\n// Game: Late\n// Format: Late\n"classname" "worldspawn"\n}\n')
    expect(m.header.game).toBeUndefined()
    expect(m.header.format).toBeUndefined()
  })

  it('accepts floats, -0 and exponent notation', () => {
    const m = parse(mapText([oneBrush('( -0 1.5 -2.25 ) ( 1e3 -1.5E-2 2e+2 ) ( .5 -.5 6.1e-17 ) t -0 1.25e1 3E0 1e0 -1.0')]))
    expect(Array.from(m.facePoints).map((v) => v + 0)).toEqual([0, 1.5, -2.25, 1000, -0.015, 200, 0.5, -0.5, 6.1e-17])
    const t = texturing(m, 0)
    expect([t[TEXTURING.vOffset], t[TEXTURING.rotation], t[TEXTURING.xScale], t[TEXTURING.yScale]]).toEqual([12.5, 3, 1, -1])
  })

  it.each([
    ['a word as a coordinate', `( 0 zero 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`],
    ['a coordinate with a tail', `( 0 12abc 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`],
    ['two decimal points', `( 0 1.2.3 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`],
    ['a point with two numbers', `( 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`],
    ['a point with four numbers', `( 0 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`],
    ['only two points', `( 0 0 0 ) ( 0 1 0 ) t ${STANDARD_TAIL}`],
    ['a missing scale', `${PTS} t 0 0 0 1`],
    ['a word as a scale', `${PTS} t 0 0 0 1 big`],
    ['a short Valve axis', `${PTS} t [ 1 0 0 ] [ 0 1 0 0 ] 0 1 1`],
    ['an unclosed Valve axis', `${PTS} t [ 1 0 0 0 [ 0 1 0 0 ] 0 1 1`],
    ['only one Valve axis', `${PTS} t [ 1 0 0 0 ] 0 1 1`],
    ['a word after the scales', `${PTS} t ${STANDARD_TAIL} extra`],
  ])('refuses %s', (_name, line) => {
    refusal(() => parse(mapText([oneBrush(line)])))
  })

  it.each([
    ['{fence'], ['*lava'], ['+0button'], ['!water'], ['#trim'], ['dir/sub/name-2'], ['a{b}c'], ['tex}'], ['wall[1]'], ['[x]'], ['-0rock'], ['123'], ['__TB_empty'],
    ['__proto__'], ['constructor'],
  ])('reads the texture name %s in both formats', (name) => {
    for (const format of ['valve', 'standard'] as const) {
      const m = parse(mapText([worldspawn([boxBrush({ texture: name, format })])]))
      expect(m.textureNames).toEqual([name])
      expect(m.faceCount).toBe(6)
      expect(m.dialect).toBe(format === 'valve' ? 'valve220' : 'standard')
    }
  })

  it('reads a quoted texture name, spaces included, without the quotes', () => {
    for (const format of ['valve', 'standard'] as const) {
      const m = parse(mapText([worldspawn([boxBrush({ texture: '"my old wall"', format })])]))
      expect(m.textureNames).toEqual(['my old wall'])
      expect(m.faceCount).toBe(6)
    }
  })

  it('keeps names as written, in first-use order, with no case folding', () => {
    const m = parse(mapText([worldspawn([boxBrush({ texture: ['b', 'A', 'a', 'b', 'A', 'c'] })])]))
    expect(m.textureNames).toEqual(['b', 'A', 'a', 'c'])
    expect(Array.from(m.faceTexture)).toEqual([0, 1, 2, 0, 1, 3])
  })

  it('counts the numbers after the scales', () => {
    for (const format of ['valve', 'standard'] as const) {
      for (const [trailing, count] of [['', 0], ['5', 1], ['0 0 0', 3], ['1 2 3 4 5 6 7 8', 8]] as const) {
        const m = parse(mapText([worldspawn([boxBrush({ format, trailing })])]))
        expect(Array.from(m.faceTrailing), `${format} "${trailing}"`).toEqual(new Array(6).fill(count))
        expect(m.faceCount).toBe(6)
      }
    }
  })

  it('ends trailing numbers at the next face or at the closing brace, on one line too', () => {
    const m = parse(`{ "classname" "worldspawn" { ${PTS} a 0 0 0 1 1 7 8 9 ${PTS} b 0 0 0 1 1 4 } }`)
    expect(Array.from(m.faceTrailing)).toEqual([3, 1])
    expect(m.textureNames).toEqual(['a', 'b'])
  })

  it('allows comments, CRLF and a BOM', () => {
    const text = simpleMap().replace(/\n\(/g, '\n// a face\n(').replace(/\n/g, '\r\n')
    const m = parseMap(concatBytes(Uint8Array.of(0xef, 0xbb, 0xbf), utf8(text)))
    expect(m.brushCount).toBe(2)
    expect(m.faceCount).toBe(12)
    expect(m.header).toEqual({ game: 'Test Game', format: 'Valve' })
    expect(props(m, 0).get('message')).toBe('Test Room')
  })

  it('decodes windows-1252 values and texture names when the file is not UTF-8', () => {
    const m = parseMap(rawBytes(mapText([worldspawn([boxBrush({ texture: 'mur\u00e9' })], [['message', 'caf\u00e9']])])))
    expect(props(m, 0).get('message')).toBe('café')
    expect(m.textureNames).toEqual(['muré'])
  })

  it('does not require worldspawn', () => {
    const m = parse(mapText([entity([['classname', 'light']])]))
    expect(m.entities).toHaveLength(1)
  })
})

describe('parseMap: strings', () => {
  const valueOf = (source: string) => {
    const m = parse(`{\n"classname" "worldspawn"\n${source}\n"after" "ok"\n}\n`)
    expect(props(m, 0).get('after')).toBe('ok')
    return { value: props(m, 0).get('k'), m }
  }

  it('keeps an escaped quote raw and does not end the string there', () => {
    const { value, m } = valueOf('"k" "say \\"hi\\" now"')
    expect(value).toBe('say \\"hi\\" now')
    expect(warning(m, 'unterminated-quote-recovered')).toBeUndefined()
  })

  it('an escaped quote right before the closing quote stays inside', () => {
    expect(valueOf('"k" "the \\"end\\""').value).toBe('the \\"end\\"')
  })

  it('an even number of backslashes ends the string normally', () => {
    const { value, m } = valueOf('"k" "dir\\\\"')
    expect(value).toBe('dir\\\\')
    expect(m.warnings).toEqual([])
  })

  it.each([
    ['the end of the line', '"k" "C:\\maps\\"'],
    ['trailing spaces', '"k" "C:\\maps\\"   \t'],
    ['a comment', '"k" "C:\\maps\\" // a "quoted" note'],
    ['a carriage return', '"k" "C:\\maps\\"\r'],
  ])('a lone final backslash closes the value before %s, with a warning', (_name, source) => {
    const { value, m } = valueOf(source)
    expect(value).toBe('C:\\maps\\')
    expect(warning(m, 'unterminated-quote-recovered')?.count).toBe(1)
  })

  it('keeps // inside a string as text', () => {
    const { value } = valueOf('"k" "http://example.invalid/x // not a comment"')
    expect(value).toBe('http://example.invalid/x // not a comment')
  })

  it('lets a value span lines', () => {
    expect(valueOf('"k" "first\nsecond"').value).toBe('first\nsecond')
  })

  it('keeps braces, parentheses, markup and empty values as text', () => {
    expect(valueOf('"k" "} { ( ) [ ] <img src=x>"').value).toBe('} { ( ) [ ] <img src=x>')
    expect(valueOf('"k" ""').value).toBe('')
  })

  it('keeps the last value of a repeated key and warns', () => {
    const m = parse(mapText([entity([['classname', 'light'], ['k', 'one'], ['k', 'two'], ['k', 'three']])]))
    expect(props(m, 0).get('k')).toBe('three')
    expect(warning(m, 'duplicate-key')?.count).toBe(2)
  })

  it('treats prototype names as ordinary keys, values and classnames', () => {
    const m = parse(mapText([entity([['classname', 'constructor'], ['__proto__', 'p'], ['constructor', 'c'], ['toString', 's']])]))
    expect(props(m, 0)).toBeInstanceOf(Map)
    expect(props(m, 0).get('__proto__')).toBe('p')
    expect(props(m, 0).get('constructor')).toBe('c')
    expect(props(m, 0).get('toString')).toBe('s')
    expect(props(m, 0).size).toBe(4)
    expect(warning(m, 'duplicate-key')).toBeUndefined()
    expect(({} as Record<string, unknown>).p).toBeUndefined()
  })

  it('keeps at most a few example line numbers for each kind of warning', () => {
    const pairs: Pair[] = Array.from({ length: 50 }, () => ['k', 'v'] as const)
    const w = warning(parse(mapText([entity(pairs)])), 'duplicate-key')!
    expect(w.count).toBe(49)
    expect(w.lines.length).toBeGreaterThan(0)
    expect(w.lines.length).toBeLessThanOrEqual(QUAKE_LIMITS.warningExamples)
    for (const line of w.lines) expect(Number.isInteger(line) && line > 0).toBe(true)
  })

  it('reports the right line numbers, also for a warning raised after a later one', () => {
    // The dropped brush opens on line 4 but is only reported after the comment inside it (line 261).
    const face = `${PTS} t ${STANDARD_TAIL}\n`
    const m = parse(`{\n"a" "1"\n"a" "2"\n{\n${face.repeat(256)}//TX1\n${face}}\n{\n}\n"a" "3"\n}\n`)
    expect(warning(m, 'duplicate-key')?.lines).toEqual([3, 266])
    expect(warning(m, 'quark-texture-positioning')?.lines).toEqual([261])
    expect(warning(m, 'brush-too-many-faces')?.lines).toEqual([4])
    expect(warning(m, 'brush-empty')?.lines).toEqual([264])
  })

  it('warns about QuArK texture positioning comments', () => {
    for (const mark of ['//TX1', '//TX2']) {
      const m = parse(mapText([oneBrush(`${PTS} t ${STANDARD_TAIL} ${mark}`)]))
      expect(warning(m, 'quark-texture-positioning'), mark).toBeDefined()
      expect(m.faceCount).toBe(1)
      expect(m.faceTrailing[0]).toBe(0)
    }
    expect(warning(parse(simpleMap('standard')), 'quark-texture-positioning')).toBeUndefined()
  })
})

describe('parseMap: dropped brushes, patches and brush primitives', () => {
  it('drops an empty brush with a warning', () => {
    const m = parse(mapText([worldspawn(['{\n}', boxBrush(), '{ }'])]))
    expect(m.brushCount).toBe(1)
    expect(m.faceCount).toBe(6)
    expect(m.entities[0]!.brushCount).toBe(1)
    expect(warning(m, 'brush-empty')?.count).toBe(2)
  })

  it('keeps a brush at the face limit and drops one past it, without its faces', () => {
    const limit = QUAKE_LIMITS.facesPerBrush
    const m = parse(mapText([worldspawn([boxBrush({ texture: 'a' }), manyFaceBrush(limit + 1, 'big'), manyFaceBrush(limit, 'ok'), boxBrush({ texture: 'z' })])]))
    expect(m.brushCount).toBe(3)
    expect(m.faceCount).toBe(6 + limit + 6)
    expect(m.entities[0]!.brushCount).toBe(3)
    expect(Array.from(m.brushFaceStart)).toEqual([0, 6, 6 + limit, 12 + limit])
    expect(faceName(m, 0)).toBe('a')
    expect(faceName(m, 6)).toBe('ok')
    expect(faceName(m, 6 + limit)).toBe('z')
    expect(m.facePoints).toHaveLength(m.faceCount * 9)
    expect(warning(m, 'brush-too-many-faces')?.count).toBe(1)
  })

  const brushDef = '{\nbrushDef\n{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) ( ( 1 0 0 ) ( 0 1 0 ) ) some/shader 0 0 0\n}\n}'
  const brushDef3 = '{\nbrushDef3\n{\n( 0 0 1 -64 ) ( ( 1 0 0 ) ( 0 1 0 ) ) "some/shader" 0 0 0\n}\n}'
  // Shader names with braces inside a word must not count: only braces that stand alone do.
  const patchDef2 = (shader: string) =>
    `{\npatchDef2\n{\n${shader}\n( 3 3 0 0 0 )\n(\n( ( 0 0 0 0 0 ) ( 0 1 0 0 1 ) ( 0 2 0 0 2 ) )\n( ( 1 0 0 1 0 ) ( 1 1 0 1 1 ) ( 1 2 0 1 2 ) )\n( ( 2 0 0 2 0 ) ( 2 1 0 2 1 ) ( 2 2 0 2 2 ) )\n)\n}\n}`
  const patchDef3 = '{\npatchDef3\n{\n"some/shader"\n( 3 3 4 4 0 0 0 )\n(\n( ( 0 0 0 0 0 ) )\n)\n}\n}'

  it('skips and counts brushDef, brushDef3, patchDef2 and patchDef3 blocks', () => {
    const m = parse(
      mapText([
        worldspawn([brushDef, boxBrush({ texture: 'a' }), patchDef2('{grate'), patchDef2('odd}name'), brushDef3]),
        entity([['classname', 'func_static']], [patchDef3, patchDef2('a{b'), boxBrush({ texture: 'z' })]),
      ]),
    )
    expect(m.patchCount).toBe(4)
    expect(m.primitiveCount).toBe(2)
    expect(m.entities.map((e) => [e.patchCount, e.primitiveCount, e.brushCount])).toEqual([[2, 2, 1], [2, 0, 1]])
    expect(m.brushCount).toBe(2)
    expect(m.faceCount).toBe(12)
    expect(m.textureNames).toEqual(['a', 'z'])
    expect(Array.from(m.brushEntity)).toEqual([0, 1])
    expect(warning(m, 'brush-empty')).toBeUndefined()
  })

  it('skips deeply nested braces inside a skipped block without recursion', () => {
    const depth = 200_000
    const m = parse(`{\n{\nbrushDef3\n${'{ '.repeat(depth)}${'} '.repeat(depth)}\n}\n}\n`)
    expect(m.primitiveCount).toBe(1)
    expect(m.brushCount).toBe(0)
  })
})

describe('parseMap: malformed input', () => {
  it.each([
    ['an unterminated entity', '{\n"classname" "worldspawn"\n'],
    ['a lone brace', '{'],
    ['an unterminated string', '{\n"classname" "worldspawn'],
    ['an unterminated key', '{\n"classname'],
    ['a key with no value', '{\n"classname"\n}'],
    ['an unterminated brush', `{\n{\n${PTS} t ${STANDARD_TAIL}\n`],
    ['a truncated face', '{\n{\n( 0 0 0 ) ( 0 1'],
    ['a face cut before the name', `{\n{\n${PTS}`],
    ['an unterminated quoted texture name', `{\n{\n${PTS} "wall`],
    ['an unterminated patch block', '{\n{\npatchDef2\n{\nshader\n( 3 3 0 0 0 )\n'],
    ['an unterminated brushDef', '{\n{\nbrushDef\n{\n}\n'],
    ['a stray closing brace', '{\n"classname" "worldspawn"\n}\n}\n'],
    ['words at the top level', 'hello world'],
    ['a pair at the top level', '"classname" "worldspawn"'],
    ['a bare word in an entity', '{\nclassname worldspawn\n}'],
    ['a JSON source map', '{"version":3,"sources":[],"mappings":"AAAA"}'],
  ])('refuses %s', (_name, text) => {
    refusal(() => parse(text))
  })

  it('never copies file text into the reason', () => {
    const marker = 'ZZSECRETZZ'
    for (const text of [
      `{\n"${marker}" "${marker}`,
      `{\n${marker}\n}`,
      `${marker}`,
      `{\n{\n${PTS} ${marker} ${marker}\n}\n}`,
      `{\n{\n( ${marker} 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}\n}\n}`,
      `{\n{\n${PTS} t ${STANDARD_TAIL} ${marker}\n}\n}`,
    ]) {
      const e = refusal(() => parse(text))
      expect(e.reason).not.toContain(marker)
      expect(e.message).not.toContain(marker)
    }
  })
})

describe('parseMap: limits', () => {
  const L = QUAKE_LIMITS

  it('refuses a file over mapBytes', () => {
    refusal(() => parseMap(new Uint8Array(L.mapBytes + 1).fill(0x20)))
  }, 30_000)

  it('caps keys, texture names and unquoted words at tokenChars', () => {
    const ok = 'k'.repeat(L.tokenChars)
    const long = 'k'.repeat(L.tokenChars + 1)
    expect(parse(mapText([entity([[ok, 'v']])])).entities[0]!.properties.get(ok)).toBe('v')
    refusal(() => parse(mapText([entity([[long, 'v']])])))
    expect(parse(mapText([worldspawn([boxBrush({ texture: ok })])])).textureNames).toEqual([ok])
    refusal(() => parse(mapText([worldspawn([boxBrush({ texture: long })])])))
    refusal(() => parse(mapText([worldspawn([boxBrush({ texture: `"${long}"` })])])))
    refusal(() => parse(mapText([oneBrush(`( ${'1'.repeat(L.tokenChars + 1)} 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${STANDARD_TAIL}`)])))
  })

  it('caps an entity value at valueChars', () => {
    const ok = 'v'.repeat(L.valueChars)
    expect(parse(mapText([entity([['k', ok]])])).entities[0]!.properties.get('k')).toHaveLength(L.valueChars)
    refusal(() => parse(mapText([entity([['k', `${ok}v`]])])))
  })

  it('handles a value that is all backslashes in linear time', () => {
    const t0 = performance.now()
    const m = parse(mapText([entity([['k', '\\'.repeat(L.valueChars)]])]))
    expect(m.entities[0]!.properties.get('k')).toHaveLength(L.valueChars)
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('caps keys per entity', () => {
    const pairs = (n: number): Pair[] => Array.from({ length: n }, (_, i) => [`k${i}`, 'v'] as const)
    expect(parse(mapText([entity(pairs(L.keysPerEntity))])).entities[0]!.properties.size).toBe(L.keysPerEntity)
    refusal(() => parse(mapText([entity(pairs(L.keysPerEntity + 1))])))
  })

  it('caps entities', () => {
    expect(parse('{}\n'.repeat(L.entities)).entities).toHaveLength(L.entities)
    refusal(() => parse('{}\n'.repeat(L.entities + 1)))
  }, 30_000)

  it('caps brushes', () => {
    const brush = `{\n${PTS} t ${STANDARD_TAIL}\n}\n`
    expect(parse(`{\n${brush.repeat(L.brushes)}}\n`).brushCount).toBe(L.brushes)
    expect(refusal(() => parse(`{\n${brush.repeat(L.brushes + 1)}}\n`)).reason).toBe('too many brushes')
  }, 60_000)

  it('caps faces', () => {
    const full = `${manyFaceBrush(L.facesPerBrush)}\n`
    const whole = Math.floor(L.faces / L.facesPerBrush)
    const rest = L.faces + 1 - whole * L.facesPerBrush
    const bytes = utf8(`{\n${full.repeat(whole)}${manyFaceBrush(rest)}\n}\n`)
    expect(bytes.length, 'the face cap, not the byte cap, must be what refuses it').toBeLessThanOrEqual(L.mapBytes)
    expect(refusal(() => parseMap(bytes)).reason).toBe('too many faces')
    const atCap = utf8(`{\n${full.repeat(whole)}${manyFaceBrush(rest - 1)}\n}\n`)
    expect(parseMap(atCap).faceCount).toBe(L.faces)
  }, 60_000)

  it('caps the numbers after the scales', () => {
    const trailing = Array.from({ length: L.trailingNumbers + 1 }, (_, i) => i).join(' ')
    refusal(() => parse(mapText([oneBrush(`${PTS} t ${STANDARD_TAIL} ${trailing}`)])))
  })

  it('maps texture names past the cap to the overflow name, with a warning', () => {
    const total = L.textureNames + 20
    const brushes: string[] = []
    for (let start = 0; start < total; start += 200) {
      const lines: string[] = []
      for (let i = start; i < Math.min(start + 200, total); i++) lines.push(`${PTS} t${i} ${STANDARD_TAIL}`)
      brushes.push(`{\n${lines.join('\n')}\n}`)
    }
    // A name seen before the cap must still resolve to itself afterwards.
    brushes.push(`{\n${PTS} t0 ${STANDARD_TAIL}\n}`)
    const m = parse(mapText([worldspawn(brushes)]))
    expect(m.faceCount).toBe(total + 1)
    expect(m.textureNames.length).toBeLessThanOrEqual(L.textureNames + 1)
    expect(m.textureNames).toContain(TEXTURE_OVERFLOW_NAME)
    expect(faceName(m, 0)).toBe('t0')
    expect(faceName(m, 8000)).toBe('t8000')
    expect(faceName(m, total - 1)).toBe(TEXTURE_OVERFLOW_NAME)
    expect(faceName(m, total - 2)).toBe(TEXTURE_OVERFLOW_NAME)
    expect(faceName(m, total)).toBe('t0')
    expect(new Set(m.textureNames).size).toBe(m.textureNames.length)
    expect(warning(m, 'texture-names-truncated')).toBeDefined()
  })
})

describe('mapStructure', () => {
  const structure = (entities: string[]) => mapStructure(parse(mapText(entities)))

  it('gives roles, layers, groups, inherited state and player starts', () => {
    const m = parse(trenchBroomMap())
    const s = mapStructure(m)
    expect(s.roles).toEqual([
      'worldspawn', 'tb-layer', 'tb-layer', 'tb-group', 'tb-group', 'point', 'brush', 'tb-group', 'point', 'tb-group', 'point', 'point', 'point',
    ])
    expect(s.layersAndGroups.map((g) => [g.entity, g.id, g.kind, g.name])).toEqual([
      [1, '1', 'layer', 'Hidden layer'],
      [2, '2', 'layer', 'Not exported'],
      [3, '3', 'group', 'Outer'],
      [4, '4', 'group', 'Inner'],
      [7, '5', 'group', 'In omitted layer'],
      [9, '6', 'group', 'Free'],
    ])
    // The flags in the list are the entry's own, not inherited ones.
    expect(s.layersAndGroups.map((g) => g.hidden)).toEqual([true, false, false, false, false, false])
    expect(s.layersAndGroups.map((g) => g.omitFromExport)).toEqual([false, true, false, false, false, false])
    expect(s.hidden).toHaveLength(m.entities.length)
    expect(s.omitted).toHaveLength(m.entities.length)
    expect(Array.from(s.hidden)).toEqual([0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0])
    expect(Array.from(s.omitted)).toEqual([0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0])
    expect(s.playerStarts).toEqual([11, 12])
    expect(s.danglingParents).toBe(0)
    expect(s.cycles).toBe(0)
  })

  it('inherits from parents that appear later in the file', () => {
    const s = structure([
      entity([['classname', 'light'], ['_tb_group', 'g']]),
      tbGroup('g', 'g', [['_tb_layer', 'l']]),
      tbLayer('l', 'l', [['_tb_layer_hidden', '1'], ['_tb_layer_omit_from_export', '1']]),
    ])
    expect(Array.from(s.hidden)).toEqual([1, 1, 1])
    expect(Array.from(s.omitted)).toEqual([1, 1, 1])
  })

  it('treats a _tb_type entity as structure with or without brushes, and a plain func_group by its brushes', () => {
    const s = structure([
      tbGroup('1', 'with brushes', [], [boxBrush()]),
      tbGroup('2', 'empty'),
      entity([['classname', 'func_group']], [boxBrush()]),
      entity([['classname', 'func_detail']], [boxBrush()]),
    ])
    expect(s.roles).toEqual(['tb-group', 'tb-group', 'brush', 'brush'])
  })

  it('lets the first _tb_id win', () => {
    const member = entity([['classname', 'light'], ['_tb_layer', '7']])
    const first = structure([tbLayer('7', 'first', [['_tb_layer_hidden', '1']]), tbLayer('7', 'second'), member])
    expect(first.hidden[2]).toBe(1)
    const second = structure([tbLayer('7', 'first'), tbLayer('7', 'second', [['_tb_layer_hidden', '1']]), member])
    expect(second.hidden[2]).toBe(0)
  })

  it('counts a missing parent as dangling and shows the entity', () => {
    const s = structure([entity([['classname', 'light'], ['_tb_group', 'nowhere']]), entity([['classname', 'light'], ['_tb_layer', 'toString']])])
    expect(s.danglingParents).toBeGreaterThan(0)
    expect(s.cycles).toBe(0)
    expect(Array.from(s.hidden)).toEqual([0, 0])
    expect(Array.from(s.omitted)).toEqual([0, 0])
  })

  it('ends on a self-parent and on loops, and reports them', () => {
    for (const entities of [
      [tbGroup('a', 'a', [['_tb_group', 'a']])],
      [tbGroup('a', 'a', [['_tb_group', 'b']]), tbGroup('b', 'b', [['_tb_group', 'a']]), entity([['classname', 'light'], ['_tb_group', 'a']])],
    ]) {
      const s = structure(entities)
      expect(s.cycles).toBeGreaterThan(0)
      expect(Array.from(s.hidden)).toEqual(entities.map(() => 0))
    }
  })

  it('uses prototype names as ordinary ids', () => {
    const s = structure([
      tbLayer('__proto__', '__proto__', [['_tb_layer_hidden', '1']]),
      tbGroup('constructor', 'constructor', [['_tb_layer', '__proto__']]),
      entity([['classname', '__proto__'], ['_tb_group', 'constructor']]),
      entity([['classname', 'constructor'], ['_tb_group', 'hasOwnProperty']]),
    ])
    expect(Array.from(s.hidden)).toEqual([1, 1, 1, 0])
    expect(s.layersAndGroups.map((g) => g.id)).toEqual(['__proto__', 'constructor'])
    expect(s.danglingParents).toBeGreaterThan(0)
  })

  it.each<[string, number[]]>([
    ['in file order', [0, 1, 2, 3]],
    ['in reverse order', [3, 2, 1, 0]],
    ['with the child first', [3, 1, 0, 2]],
  ])('shares hidden and omit state round a loop and passes it on, %s', (_name, order) => {
    // A -> B -> C -> A. Only B is hidden and only C is omitted. D hangs off A, outside the loop.
    const members = [
      tbGroup('a', 'A', [['_tb_group', 'b']]),
      tbGroup('b', 'B', [['_tb_group', 'c'], ['_tb_layer_hidden', '1']]),
      tbGroup('c', 'C', [['_tb_group', 'a'], ['_tb_layer_omit_from_export', '1']]),
      tbGroup('d', 'D', [['_tb_group', 'a']]),
    ]
    const s = structure(order.map((i) => members[i]!))
    expect(Array.from(s.hidden)).toEqual([1, 1, 1, 1])
    expect(Array.from(s.omitted)).toEqual([1, 1, 1, 1])
    expect(s.cycles).toBe(1)
  })

  /** Child first and root last, so that a walk without memoisation is quadratic. */
  function chain(length: number, closed: boolean, hiddenGroup = -1): QuakeMap {
    const out: string[] = []
    for (let i = length - 1; i > 0; i--) {
      const flag: Pair[] = i === hiddenGroup ? [['_tb_layer_hidden', '1']] : []
      out.push(tbGroup(`g${i}`, 'n', [['_tb_group', `g${i - 1}`], ...flag]))
    }
    out.push(tbGroup('g0', 'root', closed ? [['_tb_group', `g${length - 1}`]] : [['_tb_layer', 'L']]))
    out.push(tbLayer('L', 'L', [['_tb_layer_hidden', '1']]))
    return parse(mapText(out))
  }

  it('resolves a 65,000-long chain quickly', () => {
    const m = chain(65_000, false)
    const t0 = performance.now()
    const s = mapStructure(m)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(s.hidden.every((v) => v === 1)).toBe(true)
    expect(s.cycles).toBe(0)
    expect(s.danglingParents).toBe(0)
  }, 30_000)

  it('ends quickly on a 65,000-long cycle', () => {
    const m = chain(65_000, true)
    const t0 = performance.now()
    const s = mapStructure(m)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(s.cycles).toBeGreaterThan(0)
    expect(s.hidden[s.hidden.length - 1]).toBe(1) // the layer's own flag
  }, 30_000)

  it('hides every group of a 65,000-long cycle when one group in it is hidden', () => {
    const s = mapStructure(chain(65_000, true, 30_000))
    expect(s.cycles).toBe(1)
    expect(s.hidden.every((v) => v === 1)).toBe(true)
  }, 30_000)
})

describe('interface gaps: dropped brushes and duplicate _tb_id', () => {
  const lines = (...parts: string[]) => parts.join(String.fromCharCode(10))
  const face = '( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) T 0 0 0 1 1'
  const tooMany = lines('{', ...Array<string>(257).fill(face), '}')
  const read = (text: string) => parseMap(new TextEncoder().encode(text))
  const entity = (...parts: string[]) => lines('{', ...parts, '}')
  const group = (id: string, ...extra: string[]) => entity('"classname" "func_group"', '"_tb_type" "_tb_group"', `"_tb_id" "${id}"`, ...extra)

  it('counts dropped brushes per entity, empty ones included', () => {
    const map = read(lines(entity('"classname" "worldspawn"'), entity('"classname" "func_wall"', '{', '}', tooMany)))
    expect(map.entities.map((e) => [e.brushCount, e.droppedBrushCount])).toEqual([[0, 0], [0, 2]])
  })

  it('never calls an entity whose brushes were all dropped a point entity', () => {
    const map = read(lines(entity('"classname" "worldspawn"'), entity('"classname" "func_wall"', tooMany), entity('"classname" "light"')))
    expect(mapStructure(map).roles).toEqual(['worldspawn', 'brush', 'point'])
  })

  it('lists each duplicated _tb_id with how often it is declared, and the first still wins', () => {
    const text = lines(group('7', '"_tb_layer_hidden" "1"'), group('7'), group('7'), group('8'), entity('"classname" "light"', '"_tb_group" "7"'))
    const structure = mapStructure(read(text))
    expect(structure.duplicateIds).toEqual([{ id: '7', count: 3 }])
    expect(structure.hidden[4]).toBe(1)
  })

  it('reports no duplicates for distinct or empty ids', () => {
    const noId = entity('"classname" "func_group"', '"_tb_type" "_tb_group"')
    expect(mapStructure(read(lines(noId, noId, group('1'), group('2')))).duplicateIds).toEqual([])
  })

  it('caps the list of duplicates', () => {
    const many = Array.from({ length: 600 }, (_, i) => lines(group(String(i)), group(String(i))))
    expect(mapStructure(read(lines(...many))).duplicateIds).toHaveLength(500)
  })
})

describe('hostile _tb_ ids', () => {
  const cap = QUAKE_LIMITS.tbIdChars
  const longId = (i: number, length: number) => String(i).padStart(8, '0').padStart(length, 'x')

  it('links through an id at the cap', () => {
    const id = 'i'.repeat(cap)
    const s = mapStructure(parse(mapText([tbLayer(id, 'l', [['_tb_layer_hidden', '1']]), entity([['classname', 'light'], ['_tb_layer', id]])])))
    expect(s.layersAndGroups[0]!.id).toBe(id)
    expect(Array.from(s.hidden)).toEqual([1, 1])
    expect(s.danglingParents).toBe(0)
  })

  it('ignores a longer id without shortening it: no link, no copy, and the reference dangles', () => {
    const a = `${'i'.repeat(cap)}a`
    const b = `${'i'.repeat(cap)}b`
    const s = mapStructure(
      parse(
        mapText([
          tbLayer(a, 'l', [['_tb_layer_hidden', '1']]),
          tbLayer(a, 'again'),
          tbLayer('i'.repeat(cap), 'the cut form'),
          entity([['classname', 'light'], ['_tb_layer', b]]),
          entity([['classname', 'light'], ['_tb_group', a]]),
        ]),
      ),
    )
    expect(s.layersAndGroups.map((g) => g.id)).toEqual(['', '', 'i'.repeat(cap)])
    expect(s.duplicateIds).toEqual([])
    expect(Array.from(s.hidden)).toEqual([1, 0, 0, 0, 0])
    expect(s.danglingParents).toBe(2)
  })

  it('falls back to the layer when the group id is over the cap', () => {
    const s = mapStructure(parse(mapText([tbLayer('l', 'l', [['_tb_layer_hidden', '1']]), entity([['_tb_group', 'g'.repeat(cap + 1)], ['_tb_layer', 'l']])])))
    expect(Array.from(s.hidden)).toEqual([1, 1])
    expect(s.danglingParents).toBe(1)
  })

  // Above about 16,383 characters, V8 hashes strings of one length alike.
  it('stays fast with many long ids of equal length', () => {
    const count = 1000
    const m = parse(mapText(Array.from({ length: count }, (_, i) => tbGroup(longId(i, 16_500), 'n', [['_tb_group', longId(i + count, 16_500)]]))))
    const t0 = performance.now()
    const s = mapStructure(m)
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(s.danglingParents).toBe(count)
    expect(s.duplicateIds).toEqual([])
  }, 60_000)
})

describe('header comments', () => {
  /** How often a UTF-8 decode runs while `fn` does. */
  function decodes(fn: () => void): number {
    const spy = vi.spyOn(TextDecoder.prototype, 'decode')
    try {
      fn()
      return spy.mock.calls.length
    } finally {
      spy.mockRestore()
    }
  }

  it('does not decode comments that cannot be header comments', () => {
    const bytes = utf8(`${'//\n// entity\n'.repeat(20_000)}`)
    expect(decodes(() => parseMap(bytes))).toBe(0)
  })

  it('stops looking after the start of the file, even for keys that never get a value', () => {
    const bytes = utf8('// Game:\n'.repeat(100_000))
    expect(decodes(() => parseMap(bytes))).toBeLessThan(10_000)
    expect(parseMap(utf8(`${'//\n'.repeat(QUAKE_LIMITS.sniffBytes)}// Game: Far\n`)).header).toEqual({})
  })

  it('still reads the first non-empty value of each key, with or without spaces', () => {
    const m = parse('//Game:\n// \t Game:  One \n// Game: Two\n//\tFormat:Valve\n{\n}\n')
    expect(m.header).toEqual({ game: 'One', format: 'Valve' })
  })
})

describe('total key/value pairs', () => {
  const full = `{${'"a" ""'.repeat(QUAKE_LIMITS.keysPerEntity)}}\n`
  const entities = QUAKE_LIMITS.totalPairs / QUAKE_LIMITS.keysPerEntity

  it('accepts exactly the cap and refuses one more, repeated keys included', () => {
    expect(parse(full.repeat(entities)).entities).toHaveLength(entities)
    expect(refusal(() => parse(`${full.repeat(entities)}{"a" ""}`)).reason).toBe('too many keys in the map')
  }, 60_000)
})

describe('short windows-1252 strings', () => {
  it('reads every length around the short-string path, and a long one', () => {
    for (const length of [1, 2, 11, 12, 13, 14, 100, 20_000]) {
      const bytes = Uint8Array.from({ length }, (_, i) => [0x80, 0x41, 0xe9, 0x9f][i % 4]!)
      const expected = Array.from({ length }, (_, i) => ['\u20ac', 'A', '\u00e9', '\u0178'][i % 4]).join('')
      expect(decodeMapText(bytes), `${length} bytes`).toBe(expected)
    }
  })
})

describe('wadFileNames: drive prefixes and surrounding blanks', () => {
  it('never keeps a drive prefix, and trims what follows it', () => {
    expect(wadFileNames('C:C:secret.wad;x/D:E:foo.wad;C: a.wad;D:;E: ..;F:\tb.wad')).toEqual(['secret.wad', 'foo.wad', 'a.wad', 'b.wad'])
  })

  it('trims tabs and line breaks around an entry', () => {
    expect(wadFileNames('base.wad;\nmetal.wad')).toEqual(['base.wad', 'metal.wad'])
    expect(wadFileNames('base.wad\t;metal.wad')).toEqual(['base.wad', 'metal.wad'])
    expect(wadFileNames('\r\na.wad\r\n;\r\n\tb.wad \t\r\n;\n')).toEqual(['a.wad', 'b.wad'])
    expect(wadFileNames('in\nside.wad;in\tside.wad')).toEqual([])
  })
})

describe('end-of-line quote recovery is a retry', () => {
  const NL = '\n'
  const wrap = (pair: string) => `{\n"classname" "worldspawn"\n${pair}\n}\n`
  const read = (pair: string) => {
    const text = wrap(pair)
    expect(sniffMap(utf8(text))).toBe('quake-map')
    return parse(text)
  }

  it.each([
    ['a line feed', `The sign says \\"EXIT\\"${NL}Go north`],
    ['CRLF', 'Press \\"use\\"\r\nto open'],
    ['//', 'type \\"//help\\" now'],
    ['trailing blanks and a line break', `\\"a\\"  \t${NL}b`],
  ])('keeps a value whole with an escaped quote before %s', (_name, value) => {
    for (const next of ['', `${NL}"after" "ok"`, `${NL}${boxBrush()}`, `${NL}// note${NL}"after" "ok"`]) {
      const m = read(`"message" "${value}"${next}`)
      expect(props(m, 0).get('message')).toBe(value)
      expect(m.warnings).toEqual([])
    }
  })

  // The sniffer must follow the same rule: with the greedy one it never gets to the classname.
  it('sniffs a map whose classname comes after such a value', () => {
    const text = `{\n"message" "a \\"b\\"\nc"\n"classname" "worldspawn"\n}\n`
    expect(parse(text).entities[0]!.properties.get('classname')).toBe('worldspawn')
    expect(sniffMap(utf8(text))).toBe('quake-map')
  })

  it('does the same for a key', () => {
    const m = read(`"a \\"b\\"${NL}c" "v"`)
    expect(props(m, 0).get(`a \\"b\\"${NL}c`)).toBe('v')
    expect(m.warnings).toEqual([])
  })

  it('still recovers a lone final backslash when the strict string would be too long', () => {
    const filler = `// ${'y'.repeat(100)}\n`.repeat(3000)
    const m = parse(`{\n"k" "C:\\"\n${filler}}\n{\n"classname" "x"\n}\n`)
    expect(props(m, 0).get('k')).toBe('C:\\')
    expect(props(m, 1).get('classname')).toBe('x')
    expect(warning(m, 'unterminated-quote-recovered')?.count).toBe(1)
  })

  // A strict close just before the end can only leave the entity open, so it never wins.
  it('recovers when the only later quote is the last thing in the file', () => {
    const m = parse(`{\n"k" "C:\\"\n}\n// stray "`)
    expect(props(m, 0).get('k')).toBe('C:\\')
  })

  it('recovers at the end of the file, and stays fast with many lone backslashes', () => {
    const m = parse(`{\n"k" "C:\\"\n}\n`)
    expect(props(m, 0).get('k')).toBe('C:\\')
    const text = `{\n"k" "C:\\"\n}\n// c\n`.repeat(20_000)
    const t0 = performance.now()
    expect(parse(text).entities).toHaveLength(20_000)
    expect(performance.now() - t0).toBeLessThan(2000)
  })
})

describe('braces next to comments and the block word in skipped blocks', () => {
  const body = 'common/caulk\n( 3 3 0 0 0 )'
  it.each([
    ['a comment right after the inner closing brace', `{\npatchDef2\n{\n${body}\n}// end patch\n}`],
    ['a comment right after the outer closing brace', `{\npatchDef2\n{\n${body}\n}\n}// brush end`],
    ['a comment right after the inner opening brace', `{\npatchDef2\n{//ctl\n${body}\n}\n}`],
    ['braces inside such a comment', `{\npatchDef2\n{// } {\n${body}\n}//}\n}`],
    ['a brace touching the block word', `{\npatchDef2{\n${body}\n}\n}`],
    ['a brace touching brushDef', '{\nbrushDef{\n}\n}'],
  ])('reads %s', (_name, block) => {
    const m = parse(mapText([worldspawn([block, boxBrush()]), entity([['classname', 'light']])]))
    expect(m.entities).toHaveLength(2)
    expect(m.brushCount).toBe(1)
    expect(m.patchCount + m.primitiveCount).toBe(1)
  })
})

describe('non-finite number spellings', () => {
  it.each<[string, number]>([
    ['nan', NaN], ['NaN', NaN], ['-nan', NaN], ['-nan(ind)', NaN], ['nan(IND)', NaN],
    ['inf', Infinity], ['+Inf', Infinity], ['-inf', -Infinity], ['Infinity', Infinity], ['-Infinity', -Infinity],
  ])('keeps %s for geometry to reject, wherever a face has a number', (word, value) => {
    const standard = parse(mapText([oneBrush(`( ${word} 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t ${word} 0 0 ${word} 1 ${word}`)]))
    expect(standard.facePoints[0]).toBe(value)
    expect(texturing(standard, 0)[TEXTURING.uOffset]).toBe(value)
    expect(texturing(standard, 0)[TEXTURING.xScale]).toBe(value)
    expect(standard.faceTrailing[0]).toBe(1)
    const valve = parse(mapText([oneBrush(`${PTS} t [ ${word} 0 0 0 ] [ 0 1 0 ${word} ] 0 1 ${word}//c`)]))
    expect(texturing(valve, 0)[TEXTURING.uAxis]).toBe(value)
    expect(texturing(valve, 0)[TEXTURING.yScale]).toBe(value)
  })

  it.each(['na', 'nanx', 'nan(x)', 'nan(ind', 'infin', 'infinityx', '.nan', '1nan', '1.#INF', '--inf'])('still refuses %s', (word) => {
    expect(refusal(() => parse(mapText([oneBrush(`${PTS} t ${word} 0 0 1 1`)]))).reason).toBe('expected a number')
  })
})
