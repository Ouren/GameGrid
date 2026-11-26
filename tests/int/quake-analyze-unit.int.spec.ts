/**
 * The pure functions that turn Quake-family files into the stored metadata (docs/engines/quake.md §5):
 * `.map` bytes into the quake-map row, and a parsed WAD directory into the quake-wad row. Fixtures are
 * written by hand (tests/helpers/fixturesQuake.ts).
 */
import { describe, expect, it } from 'vitest'

import { EngineParseError } from '@/engine/errors'
import { LIMITS } from '@/engine/limits'
import { analyzeQuakeMap, describeQuakeWad, QUAKE_STORE_LIMITS, QuakeTimeLimitError, parseMiptexHeader, parseWadDirectory, parseWadHeader } from '@/engine/quake'
import type { QuakeMapMetadata } from '@/engine/quake'

import {
  boxBrush,
  brushOf,
  buildWad,
  entity,
  manyFaceBrush,
  mapText,
  miptexLump,
  sampleWad,
  simpleMap,
  tbGroup,
  trenchBroomMap,
  utf8,
  worldspawn,
  type FacePoints,
} from '../helpers/fixturesQuake'

const run = (text: string, options?: Parameters<typeof analyzeQuakeMap>[1]) => analyzeQuakeMap(utf8(text), options)
const meta = (text: string, options?: Parameters<typeof analyzeQuakeMap>[1]): QuakeMapMetadata => run(text, options).metadata

describe('analyzeQuakeMap: the stored contract', () => {
  it('stores exactly these fields for a small Valve 220 map', () => {
    expect(meta(simpleMap('valve'))).toEqual({
      kind: 'quake-map',
      format: 'valve220',
      variant: 'quake',
      gameHint: 'Test Game',
      formatHint: 'Valve',
      entities: 3,
      pointEntities: 1,
      brushEntities: 1,
      brushes: 2,
      faces: 12,
      patches: 0,
      invalidBrushes: 0,
      droppedBrushes: [],
      classnames: [
        { name: 'func_door', count: 1 },
        { name: 'info_player_start', count: 1 },
        { name: 'worldspawn', count: 1 },
      ],
      classnamesTruncated: false,
      textures: [
        { name: 'door', faces: 6 },
        { name: 'wall', faces: 6 },
      ],
      texturesTruncated: false,
      wads: ['one.wad', 'two.wad'],
      message: 'Test Room',
      sky: null,
      worldtype: null,
      mapversion: '220',
      playerStarts: 1,
      spawn: { origin: [32, 32, 88], yaw: 90 },
      bounds: { min: [0, 0, 0], max: [116, 64, 96] },
      boundsPartial: false,
      approximateUvFaces: 0,
      warnings: [],
      truncated: false,
      thumbnail: 'drawn',
    })
  })

  it('never says how it ran: that is the caller (worker or in-thread)', () => {
    expect(meta(simpleMap())).not.toHaveProperty('ranIn')
  })

  it('gives the same result twice', () => {
    expect(run(trenchBroomMap())).toEqual(run(trenchBroomMap()))
  })

  it('takes bounds from built geometry, never from the plane points', () => {
    // A box whose plane points reach far outside the solid they bound.
    const far: FacePoints[] = [
      [[64, 0, 0], [64, 0, 9000], [64, 9000, 0]],
      [[0, 0, 0], [0, 9000, 0], [0, 0, 9000]],
      [[0, 64, 0], [9000, 64, 0], [0, 64, 9000]],
      [[0, 0, 0], [0, 0, 9000], [9000, 0, 0]],
      [[0, 0, 64], [0, 9000, 64], [9000, 0, 64]],
      [[0, 0, 0], [9000, 0, 0], [0, 9000, 0]],
    ]
    expect(meta(mapText([worldspawn([brushOf(far)])])).bounds).toEqual({ min: [0, 0, 0], max: [64, 64, 64] })
  })

  it('has null bounds and no spawn for a map without brushes or player starts', () => {
    const m = meta(mapText([worldspawn()]))
    expect(m).toMatchObject({ format: 'none', bounds: null, boundsPartial: false, spawn: null, playerStarts: 0, brushes: 0 })
  })

  it('counts every dropped brush per reason, non-finite and parser drops included', () => {
    const bad = brushOf([[['nan' as unknown as number, 0, 0], [0, 1, 0], [1, 0, 0]]])
    const m = meta(mapText([worldspawn([boxBrush(), bad, manyFaceBrush(300), '{\n}'])]))
    expect(m.droppedBrushes).toEqual([
      { reason: 'empty', count: 1 },
      { reason: 'non-finite', count: 1 },
      { reason: 'too-many-faces', count: 1 },
    ])
    expect(m.invalidBrushes).toBe(3)
    expect(m.brushes).toBe(2)
    expect(m.warnings.map((w) => w.kind).sort()).toEqual(['brush-empty', 'brush-too-many-faces'])
    for (const w of m.warnings) expect(Object.keys(w).sort()).toEqual(['count', 'kind', 'lines'])
  })

  it('counts Standard faces as approximate', () => {
    expect(meta(simpleMap('standard'))).toMatchObject({ format: 'standard', approximateUvFaces: 12 })
  })

  it('reports skipped brushDef blocks as a warning and counts patches', () => {
    const m = meta(mapText([worldspawn(['{\nbrushDef\n{\n}\n}', '{\npatchDef2\n{\n}\n}'])]))
    expect(m.patches).toBe(1)
    expect(m.warnings).toContainEqual({ kind: 'brush-primitives-skipped', count: 1, lines: [] })
  })

  it.each<[string, string, string, string]>([
    ['a Quake2 format header', '// Format: Quake2 (Valve)\n', '', 'quake2'],
    ['a Quake3 format header', '// Format: Quake3 (legacy)\n', '', 'quake3'],
    ['a Hexen2 format header', '// Format: Hexen2\n', '', 'hexen2'],
    ['a Quake 2 game header', '// Game: Quake 2\n', '', 'quake2'],
    ['three trailing numbers on every face', '', '0 0 0', 'quake2'],
    ['one trailing number on every face', '', '0', 'hexen2'],
    ['no evidence', '// Game: Quake\n', '', 'quake'],
  ])('variant from %s', (_name, header, trailing, variant) => {
    expect(meta(mapText([worldspawn([boxBrush({ trailing })])], header)).variant).toBe(variant)
  })

  it('does not call a map Quake 2 because a few faces carry extra numbers', () => {
    const text = mapText([worldspawn([boxBrush(), boxBrush({ trailing: '0 0 0', min: [100, 0, 0], max: [164, 64, 64] })])])
    expect(meta(text).variant).toBe('quake')
  })

  it('calls a map with patches Quake 3', () => {
    expect(meta(mapText([worldspawn([boxBrush(), '{\npatchDef2\n{\n}\n}'])])).variant).toBe('quake3')
  })
})

describe('analyzeQuakeMap: tags', () => {
  it('tags a Valve 220 map with a player start, a brush entity and a wad key', () => {
    expect(run(simpleMap('valve')).tags.sort()).toEqual(['has-brush-entities', 'has-player-start', 'quake', 'quake-map', 'uses-wad', 'valve220'])
  })

  it('tags Standard, mixed and none', () => {
    expect(run(simpleMap('standard')).tags).toContain('quake-standard')
    const mixed = mapText([worldspawn([boxBrush(), boxBrush({ format: 'standard' })])])
    expect(run(mixed).tags).toEqual(expect.arrayContaining(['quake-standard', 'valve220']))
    expect(run(mapText([worldspawn()])).tags.sort()).toEqual(['quake', 'quake-map'])
  })

  it('tags patches, linked groups and variants', () => {
    const text = mapText([worldspawn(['{\npatchDef2\n{\n}\n}']), tbGroup('1', 'g', [['_tb_linked_group_id', 'abc']])])
    expect(run(text).tags).toEqual(expect.arrayContaining(['has-patches', 'has-linked-groups', 'quake3-map']))
    expect(run(mapText([worldspawn([boxBrush({ trailing: '0 0 0' })])])).tags).toContain('quake2-map')
    expect(run(mapText([worldspawn([boxBrush({ trailing: '0' })])])).tags).toContain('hexen2-map')
  })

  it('never tags missing-textures, and no uses-wad for an empty wad key', () => {
    const tags = run(mapText([worldspawn([boxBrush()], [['wad', '  ']])])).tags
    expect(tags).not.toContain('uses-wad')
    expect(tags).not.toContain('missing-textures')
  })
})

describe('analyzeQuakeMap: spawn', () => {
  const spawnOf = (...entities: string[]) => meta(mapText([worldspawn(), ...entities])).spawn
  const start = (classname: string, extra: [string, string][]) => entity([['classname', classname], ...extra])

  it('prefers info_player_start, then coop, then deathmatch', () => {
    const dm = start('info_player_deathmatch', [['origin', '1 1 1']])
    const coop = start('info_player_coop', [['origin', '2 2 2']])
    const single = start('info_player_start', [['origin', '3 3 3']])
    expect(spawnOf(dm, coop, single)).toEqual({ origin: [3, 3, 3], yaw: 0 })
    expect(spawnOf(dm, coop)).toEqual({ origin: [2, 2, 2], yaw: 0 })
    expect(spawnOf(dm)).toEqual({ origin: [1, 1, 1], yaw: 0 })
  })

  it('takes yaw from angle, else from angles, and treats -1 and -2 as 0', () => {
    expect(spawnOf(start('info_player_start', [['origin', '0 0 0'], ['angle', '45'], ['angles', '10 180 0']]))!.yaw).toBe(45)
    expect(spawnOf(start('info_player_start', [['origin', '0 0 0'], ['angles', '10 180 0']]))!.yaw).toBe(180)
    for (const angle of ['-1', '-2', 'nan', 'north', '']) expect(spawnOf(start('info_player_start', [['origin', '0 0 0'], ['angle', angle]]))!.yaw).toBe(0)
  })

  it('skips a start with an unusable origin, and ignores other info_player classes', () => {
    const broken = start('info_player_start', [['origin', '1 2']])
    expect(spawnOf(broken, start('info_player_coop', [['origin', '4 5 6']]))!.origin).toEqual([4, 5, 6])
    for (const origin of ['a b c', 'inf 0 0', '1e99 0 0', ' ']) expect(spawnOf(start('info_player_start', [['origin', origin]]))).toBeNull()
    const other = meta(mapText([worldspawn(), start('info_player_teleport_thing', [['origin', '0 0 0']])]))
    expect(other).toMatchObject({ playerStarts: 0, spawn: null })
  })
})

describe('analyzeQuakeMap: nothing leaks and lists are capped', () => {
  const SECRET = 'VerySecretUserName'

  it('never stores a raw wad or _tb_def value, or any absolute path', () => {
    const text = mapText(
      [
        worldspawn(
          [boxBrush({ texture: `C:/Users/${SECRET}/art/brick` })],
          [
            ['wad', `C:\\Users\\${SECRET}\\wads\\base.wad;/home/${SECRET}/q/extra.wad;\\\\server\\${SECRET}\\net.wad`],
            ['_tb_def', `external:C:/Users/${SECRET}/defs/quake.fgd`],
            ['_tb_mod', `C:/Users/${SECRET}/mod`],
            ['_tb_textures', `/Users/${SECRET}/textures`],
            ['message', `built at C:\\Users\\${SECRET}\\maps\\a.map`],
            ['sky', `/home/${SECRET}/skies/night`],
            ['worldtype', `D:/${SECRET}/x`],
          ],
        ),
        entity([['classname', `\\\\host\\${SECRET}\\thing`]]),
      ],
      `// Game: C:/Users/${SECRET}/game\n// Format: /home/${SECRET}/format\n`,
    )
    const { metadata, tags } = run(text)
    expect(JSON.stringify([metadata, tags])).not.toContain(SECRET)
    expect(metadata.wads).toEqual(['base.wad', 'extra.wad', 'net.wad'])
    expect(metadata.textures).toEqual([{ name: 'brick', faces: 6 }])
    expect(metadata).toMatchObject({ message: null, sky: null, worldtype: null, gameHint: null, formatHint: null })
  })

  it('sees a drive path right after a literal line break, as Quake titles write one', () => {
    const message = `Made by\\nC:\\Users\\${SECRET}\\maps`
    expect(message).toContain('by\\nC:\\Users')
    expect(meta(mapText([worldspawn([], [['message', message]])])).message).toBeNull()
  })

  const literal = (s: string) => s.replaceAll('/n:', String.fromCharCode(92) + 'n').replaceAll('!', String.fromCharCode(92))

  it.each([
    `Intro/n:/home/${SECRET}/maps/a`,
    `Intro/n:/Users/${SECRET}/quake/maps`,
    `Intro/n:!!nas01!art!${SECRET}!maps`,
    `saved to //nas01/art/${SECRET}/maps`,
    `from //fileserver/users/${SECRET}/x`,
    `Intro/n://nas01/art/${SECRET}`,
    `[/home/${SECRET}/maps]`,
    `<//nas01/art/${SECRET}>`,
  ])('stores no free text that holds the path in %s', (raw) => {
    const stored = meta(mapText([worldspawn([boxBrush({})], [['message', literal(raw)]])]))
    expect(stored.message).toBeNull()
    expect(JSON.stringify(stored)).not.toContain(SECRET)
  })

  it.each(['read the manual at http://example.org/quake/maps', 'speed run // second try', 'north/south wing', 'and/or'])('keeps %s', (message) => {
    expect(meta(mapText([worldspawn([boxBrush({})], [['message', message]])])).message).toBe(message)
  })

  it('says truncated when the wad list or a wad name was cut, and not otherwise', () => {
    const withWad = (wad: string) => meta(mapText([worldspawn([boxBrush({})], [['wad', wad]])]))
    expect(withWad(Array.from({ length: 70 }, (_, i) => `w${i}.wad`).join(';'))).toMatchObject({ truncated: true })
    expect(withWad(`${'a'.repeat(300)}.wad`)).toMatchObject({ truncated: true })
    expect(withWad(Array.from({ length: 64 }, (_, i) => `w${i}.wad`).join(';') + ';;W0.WAD; ')).toMatchObject({ truncated: false })
  })

  it('merges names that become equal once control characters are replaced', () => {
    const point = (c: string) => `{
"classname" "${c}"
}
`
    const stored = meta(mapText([worldspawn([])]) + point('a' + String.fromCharCode(1) + 'b') + point('a' + String.fromCharCode(2) + 'b'))
    expect(stored.classnames).toContainEqual({ name: 'a b', count: 2 })
    expect(stored.classnames.filter((c) => c.name === 'a b')).toHaveLength(1)
  })

  it('keeps ordinary text that only looks a little like a path', () => {
    const m = meta(mapText([worldspawn([boxBrush({ texture: 'e1u1/floor1_3' })], [['message', 'Act 1/3\\nThe Gate: http://example.invalid/x'], ['sky', 'gfx/env/night']])]))
    expect(m.message).toBe('Act 1/3\\nThe Gate: http://example.invalid/x')
    expect(m.sky).toBe('gfx/env/night')
    expect(m.textures[0]!.name).toBe('e1u1/floor1_3')
  })

  it('never copies file text into an error', () => {
    try {
      run(`{\n"classname" "worldspawn"\n"wad" "C:/Users/${SECRET}/a.wad"\n{\n( ${SECRET}`)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(EngineParseError)
      expect((e as Error).message).not.toContain(SECRET)
    }
  })

  it('caps strings and replaces control characters', () => {
    const m = meta(mapText([worldspawn([], [['message', `a\u0001b${'x'.repeat(5000)}`]])]))
    expect(m.message).toHaveLength(LIMITS.storedString)
    expect(m.message!.startsWith('a b')).toBe(true)
    expect(m.truncated).toBe(true)
  })

  it('caps the classname histogram at the stored-list limit, keeping the most used', () => {
    const many = Array.from({ length: LIMITS.storedKeys + 20 }, (_, i) => entity([['classname', `thing_${String(i).padStart(4, '0')}`]]))
    const m = meta(mapText([worldspawn(), ...many, entity([['classname', 'zzz_common']]), entity([['classname', 'zzz_common']])]))
    expect(m.classnames).toHaveLength(LIMITS.storedKeys)
    expect(m.classnames[0]).toEqual({ name: 'zzz_common', count: 2 })
    expect(m).toMatchObject({ classnamesTruncated: true, truncated: true })
  })

  it('has its own texture cap of 2048', () => {
    expect(QUAKE_STORE_LIMITS.textures).toBe(2048)
    const brushes = Array.from({ length: 400 }, (_, b) => boxBrush({ texture: Array.from({ length: 6 }, (_, f) => `t${b * 6 + f}`) }))
    const m = meta(mapText([worldspawn(brushes)]))
    expect(m.textures).toHaveLength(2048)
    expect(m).toMatchObject({ texturesTruncated: true, truncated: true })
  })

  it('keeps prototype keys as ordinary text', () => {
    const m = meta(mapText([worldspawn([boxBrush({ texture: '__proto__' })], [['__proto__', 'x']]), entity([['classname', 'constructor']]), entity([['classname', '__proto__']])]))
    expect(m.classnames.map((c) => c.name).sort()).toEqual(['__proto__', 'constructor', 'worldspawn'])
    expect(m.textures).toEqual([{ name: '__proto__', faces: 6 }])
  })
})

describe('analyzeQuakeMap: budget and clock', () => {
  const boxes = (n: number) => mapText([worldspawn(Array.from({ length: n }, (_, i) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64] })))])

  it('returns a flagged partial result when the work budget runs out, the same each time', () => {
    const a = meta(boxes(50), { workBudget: 2000 })
    expect(a.boundsPartial).toBe(true)
    expect(a.brushes).toBe(50)
    expect(a.bounds!.max[0]).toBeLessThan(4964)
    expect(meta(boxes(50), { workBudget: 2000 })).toEqual(a)
  })

  /** A clock that moves `step` ms each time it is read. */
  const clock = (step: number) => {
    let t = 0
    return () => (t += step)
  }

  it('throws a retryable error when only the clock cuts the build', () => {
    expect(() => run(boxes(500), { deadline: { now: clock(10), limitMs: 50 } })).toThrow(QuakeTimeLimitError)
    expect(() => run(boxes(500), { deadline: { now: clock(10), limitMs: 50 } })).toThrow(/time limit/)
  })

  it('throws before building when reading already used up the time', () => {
    expect(() => run(boxes(1), { deadline: { now: clock(1000), limitMs: 50 } })).toThrow(QuakeTimeLimitError)
  })

  it('a deadline that is not reached changes nothing', () => {
    expect(run(boxes(500), { deadline: { now: clock(1), limitMs: 1_000_000 } })).toEqual(run(boxes(500)))
  })

  it('a deterministic cut is stored even with a deadline that is not reached', () => {
    expect(meta(boxes(50), { workBudget: 2000, deadline: { now: () => 0, limitMs: 10 } }).boundsPartial).toBe(true)
  })
})

describe('describeQuakeWad', () => {
  const describeBytes = (bytes: Uint8Array, truncated = false, limit = Infinity) => {
    const header = parseWadHeader(bytes.subarray(0, 12), bytes.length)
    const entries = parseWadDirectory(bytes.subarray(header.directoryOffset, header.directoryOffset + header.directoryBytes), header, bytes.length)
    let read = 0
    const miptex = entries.map((e) => (e.kind === 'miptex' && read++ < limit ? parseMiptexHeader(bytes.subarray(e.offset, e.offset + 40), e, bytes.length, header.kind) : undefined))
    return describeQuakeWad(header, entries, miptex, truncated)
  }

  it.each(['WAD2', 'WAD3'] as const)('stores the %s contract', (kind) => {
    const { metadata, tags } = describeBytes(sampleWad(kind))
    expect(metadata).toEqual({
      kind: 'quake-wad',
      flavour: kind,
      entries: 4,
      textures: [
        { name: 'wall', width: 16, height: 16 },
        { name: '{fence', width: 32, height: 16 },
        { name: '*water', width: 8, height: 8 },
      ],
      texturesTruncated: false,
      byType: kind === 'WAD2' ? [{ type: 0x42, count: 1 }, { type: 0x44, count: 3 }] : [{ type: 0x42, count: 1 }, { type: 0x43, count: 3 }],
      unsupported: [],
      truncated: false,
    })
    expect(tags.sort()).toEqual(['quake', 'quake-wad', kind.toLowerCase()].sort())
  })

  it('counts what it cannot use, per reason', () => {
    const { metadata } = describeBytes(
      buildWad('WAD2', [
        { name: 'packed', type: 0x44, compression: 1, data: new Uint8Array(10) },
        { name: 'short', type: 0x44, data: new Uint8Array(20) },
        { name: 'outside', type: 0x44, data: new Uint8Array(4), diskSize: 100_000 },
        { name: 'ok', type: 0x44, data: miptexLump({ name: 'ok', width: 8, height: 8 }) },
      ]),
    )
    expect(metadata.textures).toEqual([{ name: 'ok', width: 8, height: 8 }])
    expect(metadata.unsupported).toEqual([
      { reason: 'compression', count: 1 },
      { reason: 'out-of-bounds', count: 1 },
      { reason: 'short', count: 1 },
    ])
  })

  it('has its own texture cap of 2048, and flags headers that were not read', () => {
    expect(QUAKE_STORE_LIMITS.wadTextures).toBe(2048)
    const lumps = Array.from({ length: 2060 }, (_, i) => ({ name: `t${i}`, type: 0x44, data: miptexLump({ name: `t${i}`, width: 1, height: 1 }) }))
    const full = describeBytes(buildWad('WAD2', lumps)).metadata
    expect(full.textures).toHaveLength(2048)
    expect(full).toMatchObject({ texturesTruncated: true, truncated: true, entries: 2060 })
    const some = describeBytes(sampleWad('WAD2'), true, 2).metadata
    expect(some.textures).toHaveLength(2)
    expect(some).toMatchObject({ texturesTruncated: true, truncated: true, unsupported: [] })
  })
})
