/**
 * Crosshair picking in the .map viewer (docs/engines/quake.md §2.3), in node: maps of our own go
 * through the real builder, and rays are given in map coordinates. What is picked is what is drawn
 * at that point of the view.
 */
import { describe, expect, it } from 'vitest'

import { PICK_LEAF, pickFilter, pickScene, type PickRay, type PickStats, type PickView } from '@/engine/quake/pick'
import { buildViewerScene, defaultView, transferListOf, VIEWER_LIMITS, VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { boxBrush, brushOf, entity, mapText, tbGroup, tbLayer, utf8, wedgePoints, worldspawn, type FacePoints, type Pair, type Vec3 } from '../helpers/fixturesQuake'

const build = (text: string) => buildViewerScene(utf8(text), [])
const box = (min: Vec3, max: Vec3, texture: string | string[] = 'wall') => boxBrush({ min, max, texture })
const named = (name: string, blocks: string[], extra: Pair[] = []) => entity([['classname', name], ...extra], blocks)
const marker = (name: string, at: Vec3, extra: Pair[] = []) => entity([['classname', name], ['origin', at.join(' ')], ...extra])

const toViewer = (s: ViewerScene, [x, y, z]: Vec3): [number, number, number] => [(x - s.origin[0]) / VIEWER_UNIT, (z - s.origin[2]) / VIEWER_UNIT, (s.origin[1] - y) / VIEWER_UNIT]

/** A ray from a map point along a map direction. Distances and `ceiling` are in map units. */
function ray(s: ViewerScene, from: Vec3, along: Vec3, extra: { near?: number; far?: number; ceiling?: number | null } = {}): PickRay {
  return {
    origin: toViewer(s, from),
    direction: [along[0], along[2], -along[1]],
    near: extra.near === undefined ? undefined : extra.near / VIEWER_UNIT,
    far: extra.far === undefined ? undefined : extra.far / VIEWER_UNIT,
    ceiling: extra.ceiling === undefined || extra.ceiling === null ? null : (extra.ceiling - s.origin[2]) / VIEWER_UNIT,
  }
}

const view = (s: ViewerScene, over: Partial<PickView> = {}): PickView => ({ ...defaultView(s), showMarkers: true, ...over })

/** The classname-free answer: which entity of the file, and how far in map units. */
function cast(s: ViewerScene, from: Vec3, along: Vec3, over: Partial<PickView> = {}, extra: Parameters<typeof ray>[3] = {}, stats?: PickStats) {
  const hit = pickScene(s, ray(s, from, along, extra), pickFilter(s, view(s, over)), stats)
  return hit ? { entity: hit.entity, kind: hit.kind, units: Math.round(hit.distance * VIEWER_UNIT * 100) / 100 } : null
}

describe('the narrow phase clips the ray against the brush planes', () => {
  // 1: a wedge (x + z <= 64). 2: a wall behind it.
  const wedge = build(mapText([worldspawn(), named('func_wedge', [brushOf(wedgePoints(64))]), named('func_behind', [box([-64, 128, -64], [128, 144, 128])])]))

  it('looks past the sloped side of a wedge, where its box would be in the way', () => {
    expect(cast(wedge, [48, -32, 48], [0, 1, 0])).toEqual({ entity: 2, kind: 'brush', units: 160 })
  })

  it('hits the wedge where it is solid, and its slope from above', () => {
    expect(cast(wedge, [16, -32, 16], [0, 1, 0])).toEqual({ entity: 1, kind: 'brush', units: 32 })
    expect(cast(wedge, [48, 32, 100], [0, 0, -1])).toMatchObject({ entity: 1, units: 84 })
  })

  // A thin wall along the diagonal y = x, from 0 to 512: its box is the whole square.
  const slab: FacePoints[] = (() => {
    const side = (a: Vec3, b: Vec3): FacePoints => [a, [a[0], a[1], a[2] + 64], b]
    const corners: Vec3[] = [
      [8, 0, 0],
      [0, 8, 0],
      [504, 512, 0],
      [512, 504, 0],
    ]
    const sides = corners.map((c, i) => side(corners[(i + 1) % 4]!, c))
    const top: FacePoints = [[0, 0, 64], [0, 1, 64], [1, 0, 64]]
    const bottom: FacePoints = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    return [...sides, top, bottom]
  })()
  const diagonal = build(mapText([worldspawn(), named('func_diagonal', [brushOf(slab)]), named('func_behind', [box([660, 560, 0], [740, 640, 64])])]))

  it('the diagonal fixture is a whole brush with a square box', () => {
    expect(diagonal.counts.brushesDrawn).toBe(2)
    expect(diagonal.notices).toEqual([])
  })

  it('looks along a diagonal brush inside its box without hitting it', () => {
    // Parallel to the wall, 100 units to its south-east, through its box and on to the other brush.
    expect(cast(diagonal, [100, 0, 32], [1, 1, 0])).toMatchObject({ entity: 2 })
  })

  it('hits the diagonal brush where it really is', () => {
    expect(cast(diagonal, [400, 100, 32], [0, 1, 0])).toMatchObject({ entity: 1, units: 292 })
  })
})

describe('occlusion', () => {
  const s = build(
    mapText([
      worldspawn([box([-64, 128, -64], [64, 144, 64])]),
      named('func_far', [box([-32, 256, -32], [32, 272, 32])]),
      marker('light', [0, 200, 0]),
      marker('item_front', [0, 64, 0]),
    ]),
  )

  it('takes the nearest thing: a marker in front of a wall, then the wall, which hides what is behind', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0])).toMatchObject({ entity: 3, kind: 'marker' })
    expect(cast(s, [0, 80, 0], [0, 1, 0])).toEqual({ entity: 0, kind: 'brush', units: 48 })
  })

  it('does not pick markers that are switched off', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0], { showMarkers: false })).toMatchObject({ entity: 0 })
    expect(cast(s, [0, 160, 0], [0, 1, 0])).toMatchObject({ entity: 2, kind: 'marker' })
    expect(cast(s, [0, 160, 0], [0, 1, 0], { showMarkers: false })).toMatchObject({ entity: 1, units: 96 })
  })

  it('hits a marker as large as it is drawn, and not beside it', () => {
    expect(cast(s, [8, 0, 0], [0, 1, 0])).toMatchObject({ entity: 3 })
    expect(cast(s, [11, 0, 0], [0, 1, 0])).toMatchObject({ entity: 0 })
  })

  it('answers null where there is nothing, and behind the eye', () => {
    expect(cast(s, [0, 0, 0], [0, -1, 0])).toBeNull()
    expect(cast(s, [0, 0, 500], [0, 1, 0])).toBeNull()
  })

  it('only looks between the near and the far plane', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0], {}, { far: 40 })).toBeNull()
    // The wall's face is nearer than the near plane, so it is not drawn: neither it nor its inside is picked.
    expect(cast(s, [0, 126, 0], [0, 1, 0], {}, { near: 4 })).toMatchObject({ entity: 2 })
  })

  it.each<[string, Vec3, Vec3]>([
    ['a zero direction', [0, 0, 0], [0, 0, 0]],
    ['a NaN direction', [0, 0, 0], [Number.NaN, 1, 0]],
    ['an infinite origin', [Number.POSITIVE_INFINITY, 0, 0], [0, 1, 0]],
  ])('answers null for %s', (_, from, along) => {
    expect(cast(s, from, along)).toBeNull()
  })
})

describe('an eye inside a brush', () => {
  const s = build(mapText([worldspawn(), named('func_around', [box([-64, -64, -64], [64, 64, 64])]), named('func_ahead', [box([-32, 128, -32], [32, 144, 32])]), marker('light', [0, -200, 0])]))

  it('does not pick the brush around it, whose faces are not drawn from inside: it sees through', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0])).toEqual({ entity: 2, kind: 'brush', units: 128 })
    expect(cast(s, [0, 0, 0], [1, 0, 0])).toBeNull()
  })

  it('does not pick a marker around it either', () => {
    expect(cast(s, [0, -200, 0], [0, -1, 0])).toBeNull()
  })
})

describe('layers and groups', () => {
  const s = build(
    mapText([
      worldspawn(),
      tbLayer('1', 'Hidden by the file', [['_tb_layer_hidden', '1']], [box([-32, 64, -32], [32, 80, 32])]),
      tbLayer('2', 'Shown'),
      tbGroup('3', 'In the shown layer', [['_tb_layer', '2']]),
      marker('light', [0, 128, 0], [['_tb_group', '3']]),
      named('func_wall', [box([-32, 192, -32], [32, 208, 32])]),
    ]),
  )

  it('ignores what the file hides, until it is switched on', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0])).toMatchObject({ entity: 4, kind: 'marker' })
    const hidden = defaultView(s).hidden
    hidden[1] = 0
    expect(cast(s, [0, 0, 0], [0, 1, 0], { hidden })).toMatchObject({ entity: 1, kind: 'brush' })
  })

  it('ignores what a switched-off layer holds, through its groups', () => {
    const hidden = defaultView(s).hidden
    hidden[2] = 1
    expect(cast(s, [0, 0, 0], [0, 1, 0], { hidden })).toMatchObject({ entity: 5 })
  })
})

describe('hidden surface classes', () => {
  // Ahead, one after another: a trigger, a sky brush, a wall.
  const s = build(mapText([worldspawn([box([-64, 256, -64], [64, 272, 64], 'sky1')]), named('trigger_once', [box([-64, 64, -64], [64, 80, 64])]), named('func_wall', [box([-64, 320, -64], [64, 336, 64])])]))

  it('ignores triggers unless the tool brushes are shown', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0])).toMatchObject({ entity: 0, units: 256 })
    expect(cast(s, [0, 0, 0], [0, 1, 0], { showTools: true })).toMatchObject({ entity: 1, units: 64 })
  })

  it('ignores the sky when it is hidden', () => {
    expect(cast(s, [0, 0, 0], [0, 1, 0], { showSky: false })).toMatchObject({ entity: 2, units: 320 })
  })

  it('a trigger with a sky texture needs both switches', () => {
    const both = build(mapText([worldspawn(), named('trigger_sky', [box([-32, 64, -32], [32, 80, 32], 'sky1')])]))
    expect(cast(both, [0, 0, 0], [0, 1, 0], { showTools: true })).toMatchObject({ entity: 1 })
    expect(cast(both, [0, 0, 0], [0, 1, 0], { showTools: true, showSky: false })).toBeNull()
    expect(cast(both, [0, 0, 0], [0, 1, 0])).toBeNull()
  })

  it('follows the face the ray enters through: a hidden tool face is not drawn, so the brush is looked through', () => {
    // Faces +x -x +y -y +z -z: only the south face (-y) has the tool texture.
    const mixed = build(mapText([worldspawn(), named('func_mixed', [box([-32, 64, -32], [32, 128, 32], ['wall', 'wall', 'wall', 'skip', 'wall', 'wall'])]), named('func_behind', [box([-32, 192, -32], [32, 208, 32])])]))
    expect(cast(mixed, [0, 0, 0], [0, 1, 0])).toMatchObject({ entity: 2 })
    expect(cast(mixed, [-100, 96, 0], [1, 0, 0])).toMatchObject({ entity: 1, units: 68 })
  })
})

describe('the ceiling cut', () => {
  // A tall pillar up to 128, and a floor under and behind it.
  const s = build(
    mapText([
      worldspawn(),
      named('func_tall', [box([-32, 64, 0], [32, 128, 128])]),
      named('func_floor', [box([-256, -256, -32], [256, 512, 0])]),
      marker('light', [0, 300, 96]),
    ]),
  )

  it('ignores what is cut away, markers included', () => {
    expect(cast(s, [0, 0, 96], [0, 1, 0])).toMatchObject({ entity: 1 })
    expect(cast(s, [0, 0, 96], [0, 1, 0], {}, { ceiling: 80 })).toBeNull()
    expect(cast(s, [0, 200, 96], [0, 1, 0])).toMatchObject({ entity: 3 })
    expect(cast(s, [0, 200, 96], [0, 1, 0], {}, { ceiling: 80 })).toBeNull()
  })

  it('still picks the lower part of a partly cut brush', () => {
    expect(cast(s, [0, 0, 48], [0, 1, 0], {}, { ceiling: 80 })).toMatchObject({ entity: 1, units: 64 })
    // From above, looking down and north, entering the south face below the cut.
    expect(cast(s, [0, 0, 112], [0, 64, -48], {}, { ceiling: 80 })).toMatchObject({ entity: 1, units: 80 })
  })

  it('a brush entered above the cut has no cap: the view goes through it to what is behind', () => {
    // Straight down through the pillar's cut top: the cut leaves it open, so the floor is seen.
    expect(cast(s, [0, 96, 200], [0, 0, -1])).toMatchObject({ entity: 1, units: 72 })
    expect(cast(s, [0, 96, 200], [0, 0, -1], {}, { ceiling: 80 })).toMatchObject({ entity: 2, units: 200 })
  })

  it('looking up from under the cut stops at it', () => {
    expect(cast(s, [0, 0, 16], [0, 64, 100], {}, { ceiling: 80 })).toBeNull()
    expect(cast(s, [0, 0, 16], [0, 64, 100])).toMatchObject({ entity: 1 })
  })
})

/** Boxes of 32 units on a flat grid, `side` a side, 64 apart, all in one brush entity each row. */
function grid(side: number, z = 0): string[] {
  const out: string[] = []
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) out.push(box([x * 64, y * 64, z], [x * 64 + 32, y * 64 + 32, z + 32]))
  return out
}

const stats = (): PickStats => ({ nodes: 0, brushes: 0, planes: 0, markers: 0 })

describe('the broad phase stays bounded', () => {
  it('agrees with testing every box by itself, over many random boxes and rays', () => {
    let seed = 12345
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const int = (from: number, to: number) => from + Math.floor(random() * (to - from))
    const boxes: { min: Vec3; max: Vec3 }[] = []
    for (let i = 0; i < 400; i++) {
      const min: Vec3 = [int(-2000, 2000), int(-2000, 2000), int(-500, 500)]
      boxes.push({ min, max: [min[0] + int(8, 300), min[1] + int(8, 300), min[2] + int(8, 300)] })
    }
    // One entity per box, so that the answer names the box: entity i + 1 is box i.
    const s = build(mapText([worldspawn(), ...boxes.map((b) => named('func_wall', [box(b.min, b.max)]))]))
    let hits = 0
    for (let i = 0; i < 600; i++) {
      const from: Vec3 = [int(-2200, 2200) + 0.5, int(-2200, 2200) + 0.5, int(-600, 600) + 0.5]
      const toward: Vec3 = [int(-1000, 1000) + 0.25, int(-1000, 1000) + 0.25, int(-300, 300) + 0.25]
      const length = Math.hypot(...toward)
      let best: { entity: number; t: number } | null = null
      boxes.forEach((b, at) => {
        let near = -Infinity
        let far = Infinity
        for (let a = 0; a < 3; a++) {
          const d = toward[a]! / length
          const t1 = (b.min[a]! - from[a]!) / d
          const t2 = (b.max[a]! - from[a]!) / d
          near = Math.max(near, Math.min(t1, t2))
          far = Math.min(far, Math.max(t1, t2))
        }
        if (near <= far && near >= 0 && (!best || near < best.t)) best = { entity: at + 1, t: near }
      })
      const got = cast(s, from, toward)
      const want = best as { entity: number; t: number } | null
      if (!want) expect(got, `ray ${i}`).toBeNull()
      else {
        hits++
        expect(got?.units, `ray ${i}`).toBeCloseTo(want.t, 0)
      }
    }
    expect(hits).toBeGreaterThan(50)
  })

  const side = 100
  const wide = build(mapText([worldspawn(grid(side))]))

  it('tests only a few of many spread-out brushes', () => {
    const seen = stats()
    expect(cast(wide, [16, -100, 16], [0, 1, 0], {}, {}, seen)).toMatchObject({ units: 100 })
    expect(seen.brushes).toBeLessThanOrEqual(2 * PICK_LEAF)
    const missed = stats()
    // Along a gap between two rows: through every row's neighbourhood, hitting nothing.
    expect(cast(wide, [48, -100, 16], [0, 1, 0], {}, {}, missed)).toBeNull()
    expect(missed.brushes).toBeLessThan(4 * side)
  })

  it('one huge brush around the whole map costs one more test, and does not spoil the rest', () => {
    const s = build(mapText([worldspawn([...grid(side), box([-100_000, -100_000, -100_000], [100_000, 100_000, 100_000])])]))
    const seen = stats()
    expect(cast(s, [16, -100, 16], [0, 1, 0], {}, {}, seen)).toMatchObject({ units: 100 })
    expect(seen.brushes).toBeLessThanOrEqual(4 * PICK_LEAF)
  })

  it('brushes at the coordinate limit do not crowd the others into one place', () => {
    const limit = 1_048_000
    const strays = [box([limit, limit, limit], [limit + 64, limit + 64, limit + 64]), box([-limit - 64, -limit - 64, -limit - 64], [-limit, -limit, -limit])]
    const s = build(mapText([worldspawn([...grid(side), ...strays])]))
    expect(s.counts.brushesDrawn).toBe(side * side + 2)
    const seen = stats()
    expect(cast(s, [16, -100, 16], [0, 1, 0], {}, {}, seen)).toMatchObject({ units: 100 })
    expect(seen.brushes).toBeLessThanOrEqual(4 * PICK_LEAF)
    // And the far ones are still found.
    expect(cast(s, [limit + 32, limit - 100, limit + 32], [0, 1, 0])?.units).toBeCloseTo(100, -1)
  })

  const N = 4000
  const stacked = build(mapText([worldspawn(Array.from({ length: N }, () => box([-32, 64, -32], [32, 96, 32])))]))

  it('many identical brushes: each is tested at most once, and each plane at most once', () => {
    const seen = stats()
    expect(cast(stacked, [0, 0, 0], [0, 1, 0], {}, {}, seen)).toMatchObject({ units: 64 })
    expect(seen.brushes).toBeLessThanOrEqual(N)
    expect(seen.planes).toBeLessThanOrEqual(N * 6)
    expect(seen.nodes).toBeLessThanOrEqual(stacked.pick.nodeInfo.length / 2)
  })

  it('many overlapping brushes that the ray misses are the worst case, and it is linear', () => {
    // The same diagonal shape many times: a box the ray is inside of, and planes it never meets.
    const wedge = brushOf(wedgePoints(64))
    const s = build(mapText([worldspawn(Array.from({ length: N }, () => wedge))]))
    const seen = stats()
    expect(cast(s, [48, -32, 48], [0, 1, 0], {}, {}, seen)).toBeNull()
    expect(seen.brushes).toBe(N)
    expect(seen.planes).toBeLessThanOrEqual(N * 5)
    expect(seen.nodes).toBeLessThanOrEqual(s.pick.nodeInfo.length / 2)
  })

  it('has fewer than two nodes per item, and every item once', () => {
    for (const s of [wide, stacked]) {
      const items = s.pick.brushEntity.length + s.markers.entity.length
      expect(s.pick.nodeInfo.length / 2).toBeLessThan(2 * items)
      expect([...s.pick.order].sort((a, b) => a - b)).toEqual(Array.from({ length: items }, (_, i) => i))
    }
  })
})

describe('the pick data', () => {
  it('holds one entry per drawn brush and one plane per drawn face', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64]), brushOf(wedgePoints(64))])]))
    expect(s.pick.brushEntity).toHaveLength(2)
    expect([...s.pick.planeStart]).toEqual([0, 6, 11])
    expect(s.pick.planes).toHaveLength(11 * 4)
    expect(s.pick.planeNeeds).toHaveLength(11)
  })

  it('takes only the markers that are drawn, at most the cap of the viewer', () => {
    const many = Array.from({ length: VIEWER_LIMITS.markers + 5 }, (_, i) => marker('light', [i * 32, 0, 0]))
    const s = build(mapText([worldspawn(), ...many]))
    expect(s.pick.order).toHaveLength(VIEWER_LIMITS.markers)
    expect(cast(s, [0, -64, 0], [0, 1, 0])).toMatchObject({ entity: 1, kind: 'marker' })
  })

  it('moves out of the worker with the other buffers', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])]), marker('light', [0, 200, 0])]))
    const list = transferListOf(s)
    for (const array of Object.values(s.pick)) expect(list).toContain(array.buffer)
    const moved = structuredClone(s, { transfer: list })
    expect(s.pick.planes.length).toBe(0)
    expect(cast(moved, [32, -100, 32], [0, 1, 0])).toMatchObject({ entity: 0 })
  })

  it('is empty, and picks nothing, for a map with nothing to draw', () => {
    const s = build(mapText([worldspawn()]))
    expect(s.pick.order).toHaveLength(0)
    expect(cast(s, [0, 0, 0], [0, 1, 0])).toBeNull()
  })
})
