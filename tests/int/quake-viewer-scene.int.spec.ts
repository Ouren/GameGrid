/**
 * The pure half of the .map viewer (docs/engines/quake.md §2.3, §2.7, §6): bytes to the data the
 * page draws, and the two in-place rewrites a toggle needs.
 */
import { describe, expect, it } from 'vitest'

import { RANGE_STRIDE, SURFACE } from '@/engine/quake/geometryTypes'
import {
  buildViewerScene,
  defaultView,
  MARKER_FAMILY,
  paintColors,
  transferListOf,
  VIEWER_LIMITS,
  writeVisibleIndices,
  writeVisibleMarkers,
  type ViewerScene,
  type ViewerView,
} from '@/engine/quake/viewerScene'
import { EngineParseError } from '@/engine/errors'

import { boxBrush, entity, mapText, tbGroup, tbLayer, trenchBroomMap, utf8, worldspawn, type Vec3 } from '../helpers/fixturesQuake'

const build = (text: string, sizes: { name: string; width: number; height: number }[] = [], options = {}) => buildViewerScene(utf8(text), sizes, options)

const box = (min: Vec3, max: Vec3, texture: string | string[] = 'wall') => boxBrush({ min, max, texture })

const nameOf = (s: ViewerScene, texture: number) => s.textures[texture]!.name

/** The triangles of one batch, as three corner points each. */
function triangles(s: ViewerScene, indices: Uint32Array, start: number, count: number): number[][][] {
  const out: number[][][] = []
  for (let i = start; i < start + count; i += 3) {
    out.push([0, 1, 2].map((k) => Array.from(s.positions.subarray(indices[i + k]! * 3, indices[i + k]! * 3 + 3))))
  }
  return out
}

const centroid = (tris: number[][][]) => {
  const points = tris.flat()
  return [0, 1, 2].map((a) => points.reduce((sum, p) => sum + p[a]!, 0) / points.length)
}

const centreOf = (s: ViewerScene, texture: string) => {
  const batch = s.batches.find((b) => nameOf(s, b.texture) === texture)!
  return centroid(triangles(s, s.indices, batch.indexStart, batch.indexCount))
}

describe('coordinates: Quake (Z up) to three (Y up), divided by 32', () => {
  // A base cube, one east (+X), one north (+Y), one above (+Z), all different distances.
  const text = mapText([
    worldspawn([box([0, 0, 0], [64, 64, 64], 'base'), box([320, 0, 0], [384, 64, 64], 'east'), box([0, 640, 0], [64, 704, 64], 'north'), box([0, 0, 960], [64, 64, 1024], 'above')]),
  ])

  it('puts east on +x, north on -z and up on +y: nothing is mirrored', () => {
    const s = build(text)
    const base = centreOf(s, 'base')
    const offset = (name: string) => centreOf(s, name).map((v, a) => v - base[a]!)
    expect(offset('east')).toEqual([10, 0, 0].map((v) => expect.closeTo(v, 4)))
    expect(offset('north')).toEqual([0, 0, -20].map((v) => expect.closeTo(v, 4)))
    expect(offset('above')).toEqual([0, 30, 0].map((v) => expect.closeTo(v, 4)))
  })

  it('keeps every triangle counterclockwise seen from outside', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 128, 32])])]))
    const all = triangles(s, s.indices, 0, s.indices.length)
    expect(all).toHaveLength(12)
    const middle = centroid(all)
    for (const [a, b, c] of all) {
      const u = b!.map((v, i) => v - a![i]!)
      const v = c!.map((value, i) => value - a![i]!)
      const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]
      const outwards = centroid([[a!, b!, c!]]).map((value, i) => value - middle[i]!)
      expect(normal.reduce((sum, n, i) => sum + n * outwards[i]!, 0)).toBeGreaterThan(0)
    }
  })

  it('gives bounds in the same space as the positions', () => {
    const s = build(text)
    const size = (b: NonNullable<ViewerScene['bounds']>) => b.max.map((v, a) => v - b.min[a]!)
    expect(size(s.bounds!)).toEqual([12, 32, 22].map((v) => expect.closeTo(v, 4)))
    for (let a = 0; a < 3; a++) {
      const values = Array.from(s.positions).filter((_, i) => i % 3 === a)
      expect(s.bounds!.min[a]).toBeCloseTo(Math.min(...values), 4)
      expect(s.bounds!.max[a]).toBeCloseTo(Math.max(...values), 4)
    }
    expect(s.framingBounds).not.toBeNull()
  })
})

describe('shade and tint', () => {
  const text = mapText([
    worldspawn([box([0, 0, 0], [64, 64, 64], 'w')]),
    entity([['classname', 'func_wall']], [box([128, 0, 0], [192, 64, 64], 'e')]),
    entity([['classname', 'func_door']], [box([256, 0, 0], [320, 64, 64], 'm')]),
  ])
  const colourOf = (s: ViewerScene, colours: Float32Array, texture: string, pick: (positions: number[]) => number) => {
    const batch = s.batches.find((b) => nameOf(s, b.texture) === texture)!
    const vertices = [...new Set(s.indices.subarray(batch.indexStart, batch.indexStart + batch.indexCount))]
    const v = vertices.sort((a, b) => pick(Array.from(s.positions.subarray(b * 3, b * 3 + 3))) - pick(Array.from(s.positions.subarray(a * 3, a * 3 + 3))))[0]!
    return Array.from(colours.subarray(v * 3, v * 3 + 3))
  }

  it('bakes one fixed brightness per face direction, the top brightest', () => {
    const s = build(text)
    const levels = new Set(Array.from(s.shade).map((v) => v.toFixed(3)))
    expect(levels.size).toBe(4)
    expect(Math.max(...s.shade)).toBe(1)
    const colours = new Float32Array(s.shade.length * 3)
    paintColors(s, false, colours)
    // The blue channel is the one a tint leaves alone.
    for (let v = 0; v < s.shade.length; v++) expect(colours[v * 3 + 2]).toBeCloseTo(s.shade[v]!, 5)
  })

  it('tints moving brushes blue always, and the other brush entities only when highlighted; never the world', () => {
    const s = build(text)
    const colours = new Float32Array(s.shade.length * 3)
    const blue = (texture: string) => {
      const [r, , b] = colourOf(s, colours, texture, (p) => p[1]!)
      return b! > r! * 1.2
    }
    paintColors(s, false, colours)
    expect([blue('w'), blue('e'), blue('m')]).toEqual([false, false, true])
    paintColors(s, true, colours)
    expect([blue('w'), blue('e'), blue('m')]).toEqual([false, true, true])
    paintColors(s, false, colours)
    expect([blue('w'), blue('e'), blue('m')]).toEqual([false, false, true])
  })
})

describe('textures', () => {
  const text = mapText([worldspawn([box([0, 0, 0], [64, 64, 64], ['Big', 'Big', 'Big', 'Big', 'Big', 'Big']), box([128, 0, 0], [192, 64, 64], 'gone'), box([256, 0, 0], [320, 64, 64], '__TB_empty'), box([384, 0, 0], [448, 64, 64], 'clip')])])

  it('divides UVs by the size given for that name, and counts the others as 64 x 64', () => {
    const plain = build(text)
    const sized = build(text, [{ name: 'Big', width: 128, height: 256 }])
    const span = (s: ViewerScene, texture: string, axis: 0 | 1) => {
      const batch = s.batches.find((b) => nameOf(s, b.texture) === texture)!
      const values = Array.from(s.indices.subarray(batch.indexStart, batch.indexStart + batch.indexCount), (v) => s.uvs[v * 2 + axis]!)
      return Math.max(...values) - Math.min(...values)
    }
    expect(span(sized, 'Big', 0)).toBeLessThan(span(plain, 'Big', 0))
    expect(span(sized, 'gone', 0)).toBeCloseTo(span(plain, 'gone', 0), 5)
    expect(sized.textures.find((t) => t.name === 'Big')!.source).toBe('Big')
    expect(sized.textures.find((t) => t.name === 'gone')!.source).toBeNull()
  })

  it('lists missing names, but not __TB_empty or tool textures', () => {
    expect(build(text, [{ name: 'Big', width: 64, height: 64 }]).missingTextures).toEqual(['gone'])
    expect(build(text).missingTextures).toEqual(['Big', 'gone'])
  })

  it('matches a size given under the stored form of a name', () => {
    // The stored row holds names with control characters replaced and paths cut to their last part.
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64], '/home/someone/tex/brick')])]), [{ name: 'brick', width: 32, height: 32 }])
    expect(s.textures[0]).toMatchObject({ name: 'brick', source: 'brick' })
    expect(s.missingTextures).toEqual([])
  })
})

describe('layers and groups', () => {
  it('lists them with names and flags, and what each entity belongs to', () => {
    const s = build(trenchBroomMap())
    expect(s.items.map((i) => [i.entity, i.kind, i.name, i.hidden, i.omitFromExport, i.parent])).toEqual([
      [1, 'layer', 'Hidden layer', true, false, -1],
      [2, 'layer', 'Not exported', false, true, -1],
      [3, 'group', 'Outer', false, false, 1],
      [4, 'group', 'Inner', false, false, 3],
      [7, 'group', 'In omitted layer', false, false, 2],
      [9, 'group', 'Free', false, false, -1],
    ])
    expect(Array.from(s.parents)).toEqual([-1, -1, -1, 1, 3, 4, 3, 2, 7, -1, 9, -1, -1])
    expect(Array.from(s.authorHidden)).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(s.itemsTotal).toBe(6)
  })

  const visibleBrushes = (s: ViewerScene, view: ViewerView) => {
    const out = new Uint32Array(s.indices.length)
    const groups = writeVisibleIndices(s, view, out)
    expect(groups).toHaveLength(s.batches.length)
    const entities = new Set<number>()
    let total = 0
    groups.forEach((g, batch) => {
      expect(g.start).toBe(total)
      total += g.count
      // Each written index must come from a range of this batch.
      const mine = new Map<number, number>()
      const b = s.batches[batch]!
      for (let r = 0; r < s.ranges.length; r += RANGE_STRIDE) {
        const first = s.ranges[r]!
        if (first < b.indexStart || first >= b.indexStart + b.indexCount) continue
        for (let i = first; i < first + s.ranges[r + 1]!; i++) mine.set(s.indices[i]!, s.ranges[r + 3]!)
      }
      for (let i = g.start; i < g.start + g.count; i++) {
        expect(mine.has(out[i]!)).toBe(true)
        entities.add(mine.get(out[i]!)!)
      }
    })
    return { entities: [...entities].sort((a, b) => a - b), total }
  }

  it('starts with author-hidden layers hidden, including everything nested under them', () => {
    const s = build(trenchBroomMap())
    // Entity 1 is the hidden layer, 3 the group in it, 6 the door in that group.
    expect(visibleBrushes(s, defaultView(s)).entities).toEqual([0])
    const shown = defaultView(s)
    shown.hidden[1] = 0
    expect(visibleBrushes(s, shown)).toEqual({ entities: [0, 1, 3, 6], total: s.indices.length })
  })

  it('hides a group and what is nested in it, and back again, in the same array', () => {
    const s = build(trenchBroomMap())
    const view = defaultView(s)
    view.hidden[1] = 0
    view.hidden[3] = 1
    expect(visibleBrushes(s, view).entities).toEqual([0, 1])
    view.hidden[3] = 0
    expect(visibleBrushes(s, view).entities).toEqual([0, 1, 3, 6])
  })

  it('hides the markers of a hidden group too, through two levels', () => {
    const s = build(trenchBroomMap())
    const out = new Uint32Array(s.markers.entity.length)
    const shown = (view: ViewerView) => Array.from(out.subarray(0, writeVisibleMarkers(s, view, out)), (i) => s.markers.entity[i]!)
    // 5 is a light two groups down in the hidden layer.
    expect(shown(defaultView(s))).toEqual([8, 10, 11, 12])
    const all = defaultView(s)
    all.hidden[1] = 0
    expect(shown(all)).toEqual([5, 8, 10, 11, 12])
    all.hidden[2] = 1
    expect(shown(all)).toEqual([5, 10, 11, 12])
  })

  it('ends on a loop of parents and hides all of it together', () => {
    const s = build(
      mapText([
        worldspawn([box([0, 0, 0], [64, 64, 64])]),
        tbGroup('1', 'a', [['_tb_group', '2']], [box([128, 0, 0], [192, 64, 64])]),
        tbGroup('2', 'b', [['_tb_group', '1']], [box([256, 0, 0], [320, 64, 64])]),
      ]),
    )
    const view = defaultView(s)
    view.hidden[2] = 1
    expect(visibleBrushes(s, view).entities).toEqual([0])
  })

  it('caps the listed items but still hides what an unlisted one hides', () => {
    const groups = Array.from({ length: VIEWER_LIMITS.listedItems + 5 }, (_, i) => tbGroup(String(i + 1), 'x'.repeat(5000)))
    const last = tbLayer('last', 'z', [['_tb_layer_hidden', '1']], [box([128, 0, 0], [192, 64, 64])])
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])]), ...groups, last]))
    expect(s.items).toHaveLength(VIEWER_LIMITS.listedItems)
    expect(s.itemsTotal).toBe(VIEWER_LIMITS.listedItems + 6)
    expect(s.items[0]!.name).toHaveLength(VIEWER_LIMITS.nameChars)
    expect(visibleBrushes(s, defaultView(s)).entities).toEqual([0])
  })

  it('replaces control characters in names', () => {
    const s = build(mapText([worldspawn(), tbLayer('1', 'a\u0007b')]))
    expect(s.items[0]!.name).toBe('a b')
  })
})

describe('surface toggles', () => {
  const text = mapText([
    worldspawn([box([0, 0, 0], [64, 64, 64], 'wall'), box([128, 0, 0], [192, 64, 64], 'clip'), box([256, 0, 0], [320, 64, 64], 'sky1'), box([384, 0, 0], [448, 64, 64], '*water')]),
    entity([['classname', 'trigger_once']], [box([512, 0, 0], [576, 64, 64], 'wall2')]),
    entity([['classname', 'trigger_once']], [box([640, 0, 0], [704, 64, 64], '*slime')]),
  ])
  const shownNames = (s: ViewerScene, view: ViewerView) => {
    const out = new Uint32Array(s.indices.length)
    return writeVisibleIndices(s, view, out)
      .flatMap((g, i) => (g.count ? [nameOf(s, s.batches[i]!.texture)] : []))
      .sort()
  }

  it('hides tool and trigger brushes by default, whatever a trigger is textured with', () => {
    const s = build(text)
    expect(shownNames(s, defaultView(s))).toEqual(['*water', 'sky1', 'wall'])
    expect(shownNames(s, { ...defaultView(s), showTools: true })).toEqual(['*slime', '*water', 'clip', 'sky1', 'wall', 'wall2'])
    expect(shownNames(s, { ...defaultView(s), showSky: false })).toEqual(['*water', 'wall'])
  })

  it('keeps the surface class of each batch', () => {
    const s = build(text)
    const surfaces = Object.fromEntries(s.batches.map((b) => [nameOf(s, b.texture), b.surface]))
    expect(surfaces).toMatchObject({ wall: SURFACE.normal, clip: SURFACE.tool, sky1: SURFACE.sky, '*water': SURFACE.liquid, wall2: SURFACE.trigger })
  })
})

describe('markers and spawn', () => {
  const point = (classname: string, origin: string, extra: [string, string][] = []) => entity([['classname', classname], ['origin', origin], ...extra])

  it('places point entities by family, with a yaw for player starts only', () => {
    const s = build(
      mapText([
        worldspawn([box([0, 0, 0], [64, 64, 64])]),
        point('light', '32 32 160'),
        point('monster_x', '96 32 32'),
        point('item_a', '32 96 32'),
        point('weapon_b', '32 32 32'),
        point('ammo_c', '32 32 32'),
        point('info_null', '32 32 32'),
        point('info_player_start', '32 32 56', [['angle', '90']]),
        point('trap_thing', '32 32 32'),
      ]),
    )
    const F = MARKER_FAMILY
    expect(Array.from(s.markers.family)).toEqual([F.light, F.monster, F.item, F.item, F.item, F.info, F.info, F.other])
    expect(Array.from(s.markers.yaw).map((v) => (Number.isNaN(v) ? null : v))).toEqual([null, null, null, null, null, null, 90, null])
    const at = (i: number) => Array.from(s.markers.positions.subarray(i * 3, i * 3 + 3))
    // Relative to the box centre (32 32 32): 128 up is +4 in y; 64 east +2 in x; 64 north -2 in z.
    expect(at(0)).toEqual([0, 4, 0])
    expect(at(1)).toEqual([2, 0, 0])
    expect(at(2)).toEqual([0, 0, -2])
    expect(s.spawn).toEqual({ position: [0, 0.75, 0], yaw: 90 })
    expect(s.markers).toMatchObject({ total: 8, truncated: false })
  })

  it('never marks a _tb_type entity, a brush entity, worldspawn or an unusable origin', () => {
    const s = build(
      mapText([
        entity([['classname', 'worldspawn'], ['origin', '1 2 3']]),
        tbLayer('1', 'l', [['origin', '1 2 3']]),
        tbGroup('2', 'g', [['origin', '1 2 3']]),
        entity([['classname', 'func_door'], ['origin', '1 2 3']], [box([0, 0, 0], [64, 64, 64])]),
        point('light', 'a b c'),
        point('light', '1 2'),
        point('light', '1e999 0 0'),
        point('light', '9999999999 0 0'),
        entity([['classname', 'light']]),
      ]),
    )
    expect(s.markers.entity).toHaveLength(0)
  })

  it('stops at the marker cap and says so', () => {
    const count = VIEWER_LIMITS.markers + 7
    const s = build(mapText([worldspawn(), ...Array.from({ length: count }, (_, i) => point('light', `${i} 0 0`))]))
    expect(s.markers.entity).toHaveLength(VIEWER_LIMITS.markers)
    expect(s.markers).toMatchObject({ total: count, truncated: true })
    expect(s.notices).toContainEqual({ kind: 'markers-truncated', count: 7 })
  })

  it('frames on the markers when there is no geometry, and has no bounds when there is nothing', () => {
    const only = build(mapText([worldspawn(), point('light', '0 0 0'), point('light', '320 0 0')]))
    expect(only.indices).toHaveLength(0)
    expect(only.framingBounds!.max[0] - only.framingBounds!.min[0]).toBeCloseTo(10)
    const nothing = build(mapText([worldspawn()]))
    expect(nothing.framingBounds).toBeNull()
    expect(nothing.bounds).toBeNull()
  })

  it('takes __proto__ and constructor as ordinary text', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64], '__proto__'), box([128, 0, 0], [192, 64, 64], 'constructor')]), point('constructor', '0 0 0'), tbLayer('__proto__', 'constructor')]), [
      { name: 'constructor', width: 16, height: 16 },
    ])
    expect(s.markers.family[0]).toBe(MARKER_FAMILY.other)
    expect(s.missingTextures).toEqual(['__proto__'])
    expect(s.items[0]!.name).toBe('constructor')
  })
})

describe('counts and notices', () => {
  const kinds = (s: ViewerScene) => s.notices.map((n) => n.kind)

  it('is quiet for a whole Valve 220 map', () => {
    expect(build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])])])).notices).toEqual([])
  })

  it('says Standard alignment is approximate, and what was not drawn', () => {
    const patch = '{\npatchDef2\n{\ncommon/caulk\n( 3 3 0 0 0 )\n(\n( ( 0 0 0 0 0 ) )\n)\n}\n}'
    const s = build(mapText([worldspawn([boxBrush({ format: 'standard' }), patch, '{\n}'])]))
    expect(s.notices).toContainEqual({ kind: 'approximate-uv', count: 6 })
    expect(s.notices).toContainEqual({ kind: 'patches', count: 1 })
    expect(s.notices).toContainEqual({ kind: 'invalid-brushes', count: 1 })
    expect(s.counts).toMatchObject({ brushes: 1, brushesDrawn: 1 })
  })

  it('stops at the caller deadline and flags a partial result', () => {
    let asked = 0
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64]), box([128, 0, 0], [192, 64, 64]), box([256, 0, 0], [320, 64, 64])])]), [], { stop: () => ++asked > 1 })
    expect(kinds(s)).toContain('partial-time')
    expect(s.counts).toMatchObject({ brushes: 3, brushesDrawn: 1 })
  })

  it('flags a spent work budget', () => {
    expect(kinds(build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])])]), [], { workBudget: 10 }))).toContain('partial-work')
  })

  it('warns about brushes far from the rest', () => {
    const near = Array.from({ length: 60 }, (_, i) => box([i * 64, 0, 0], [i * 64 + 64, 64, 64]))
    const s = build(mapText([worldspawn([...near, box([500_000, 0, 0], [500_064, 64, 64])])]))
    expect(s.notices).toContainEqual({ kind: 'outliers', count: 1 })
    expect(s.bounds!.max[0]).toBeGreaterThan(s.framingBounds!.max[0] * 10)
  })

  it('throws EngineParseError for a broken map', () => {
    expect(() => build('{\n"classname" "worldspawn"\n{\n( 0 0 0 ) ( broken\n')).toThrow(EngineParseError)
  })
})

describe('transfer', () => {
  it('lists each buffer once, and the scene survives a structured clone that moves them', () => {
    const s = build(trenchBroomMap())
    const list = transferListOf(s)
    expect(new Set(list).size).toBe(list.length)
    const moved = structuredClone(s, { transfer: list })
    expect(moved.indices.length).toBeGreaterThan(0)
    expect(s.indices.length).toBe(0)
    expect(s.markers.positions.length).toBe(0)
  })
})
