/**
 * The Quake map thumbnail rasterizer (docs/engines/quake.md §2.10): an angled orthographic view from
 * the south-west and above. The scenes are maps we write here. A box that is "left out" is still part
 * of the geometry, so the framing is the same with and without it and two pictures can be compared
 * pixel by pixel.
 */
import { describe, expect, it } from 'vitest'

import { analyzeQuakeMap, buildGeometry, drawThumbnail, mapStructure, parseMap, QUAKE_THUMBNAIL, thumbnailHidden } from '@/engine/quake'
import type { QuakeGeometry, ThumbnailResult } from '@/engine/quake'

import { boxBrush, brushOf, entity, mapText, prismPoints, tbLayer, utf8, wedgePoints, worldspawn, type Vec3 } from '../helpers/fixturesQuake'

const SIZE: number = QUAKE_THUMBNAIL.size

const build = (text: string) => {
  const map = parseMap(utf8(text))
  const structure = mapStructure(map)
  return { map, structure, geometry: buildGeometry(map, structure) }
}

/** One brush entity per brush, so each can be left out: entity i + 1 holds brush i. */
const scene = (brushes: string[]) => build(mapText([worldspawn([]), ...brushes.map((b) => entity([['classname', 'func_wall']], [b]))]))

/** Draws only the boxes whose indices are in `shown`, framed on all of them. */
function drawOnly(s: ReturnType<typeof scene>, shown: number[]): ThumbnailResult {
  const hidden = new Uint8Array(s.map.entities.length).fill(1)
  for (const i of shown) hidden[i + 1] = 0
  return drawThumbnail(s.geometry, { hiddenEntities: hidden, frameBounds: s.geometry.framingBounds! })
}

const box = (min: Vec3, side = 64, texture: string | string[] = 'wall') => boxBrush({ min, max: [min[0] + side, min[1] + side, min[2] + side], texture })

interface Shape {
  count: number
  /** Mean column and row of the drawn pixels. Rows grow downwards. */
  x: number
  y: number
  width: number
  height: number
}

const background = (pixels: Uint8Array, at: number) => pixels[at * 4] === QUAKE_THUMBNAIL.background[0] && pixels[at * 4 + 1] === QUAKE_THUMBNAIL.background[1] && pixels[at * 4 + 2] === QUAKE_THUMBNAIL.background[2]

function shapeOf(result: ThumbnailResult): Shape {
  expect(result.status).toBe('drawn')
  const pixels = result.pixels!
  let count = 0
  let sx = 0
  let sy = 0
  let minX = SIZE
  let maxX = -1
  let minY = SIZE
  let maxY = -1
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (background(pixels, y * SIZE + x)) continue
      count++
      sx += x
      sy += y
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  return { count, x: sx / count, y: sy / count, width: maxX - minX + 1, height: maxY - minY + 1 }
}

const differing = (a: Uint8Array, b: Uint8Array): number => {
  let n = 0
  for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++
  return n
}

/** Rows of a convex silhouette are single runs: a gap would be a crack or a hole. */
function gaps(pixels: Uint8Array): number {
  let found = 0
  for (let y = 0; y < SIZE; y++) {
    let first = -1
    let last = -1
    let count = 0
    for (let x = 0; x < SIZE; x++) {
      if (background(pixels, y * SIZE + x)) continue
      if (first < 0) first = x
      last = x
      count++
    }
    if (count > 0) found += last - first + 1 - count
  }
  return found
}

describe('the output', () => {
  const s = scene([box([0, 0, 0])])

  it('is 512 x 512 opaque RGBA on one plain dark background', () => {
    const { status, pixels } = drawThumbnail(s.geometry)
    expect(status).toBe('drawn')
    expect(SIZE).toBe(512)
    expect(pixels).toHaveLength(512 * 512 * 4)
    for (let i = 3; i < pixels!.length; i += 4) if (pixels![i] !== 255) throw new Error(`alpha at ${i}`)
    expect([...pixels!.subarray(0, 4)]).toEqual([...QUAKE_THUMBNAIL.background, 255])
    expect(Math.max(...QUAKE_THUMBNAIL.background)).toBeLessThan(64)
  })

  it('gives the same bytes for the same input', () => {
    const a = drawThumbnail(s.geometry)
    const b = drawThumbnail(scene([box([0, 0, 0])]).geometry)
    expect(Buffer.from(a.pixels!).equals(Buffer.from(b.pixels!))).toBe(true)
    expect(a.pixelTests).toBe(b.pixelTests)
  })

  it('fills the frame, keeping the aspect, with a small margin', () => {
    const shape = shapeOf(drawThumbnail(s.geometry))
    const longest = Math.max(shape.width, shape.height)
    expect(longest).toBeGreaterThan(SIZE * 0.85)
    expect(longest).toBeLessThan(SIZE * 0.97)
    expect(shape.x).toBeGreaterThan(SIZE * 0.45)
    expect(shape.x).toBeLessThan(SIZE * 0.55)
  })
})

describe('the projection: from the south-west, above, Z up, north-east away', () => {
  // 0 at the origin, 1 further east (+X), 2 further north (+Y), 3 higher (+Z).
  const s = scene([box([0, 0, 0]), box([256, 0, 0]), box([0, 256, 0]), box([0, 0, 256])])
  const [origin, east, north, up] = [0, 1, 2, 3].map((i) => shapeOf(drawOnly(s, [i]))) as [Shape, Shape, Shape, Shape]

  it('+X goes up and to the right', () => {
    expect(east.x - origin.x).toBeGreaterThan(40)
    expect(origin.y - east.y).toBeGreaterThan(20)
  })

  it('+Y goes up and to the left', () => {
    expect(origin.x - north.x).toBeGreaterThan(40)
    expect(origin.y - north.y).toBeGreaterThan(20)
  })

  it('+X and +Y mirror each other: the view is along the diagonal', () => {
    expect(east.x - origin.x).toBeCloseTo(origin.x - north.x, 0)
    expect(east.y).toBeCloseTo(north.y, 0)
  })

  it('+Z goes straight up', () => {
    expect(Math.abs(up.x - origin.x)).toBeLessThan(1)
    expect(origin.y - up.y).toBeGreaterThan(80)
  })

  it('the step sizes are those of an orthographic view 29 degrees above the horizon', () => {
    const elevation = (29 * Math.PI) / 180
    // 256 east: right by 256·cos45, up by 256·sin45·sin29. 256 higher: up by 256·cos29.
    expect((origin.y - east.y) / (east.x - origin.x)).toBeCloseTo(Math.sin(elevation), 2)
    expect((origin.y - up.y) / (east.x - origin.x)).toBeCloseTo(Math.cos(elevation) * Math.SQRT2, 2)
  })

  it('a cube has the outline of that angle', () => {
    const cube = shapeOf(drawThumbnail(scene([box([0, 0, 0])]).geometry))
    const elevation = (29 * Math.PI) / 180
    expect(cube.height / cube.width).toBeCloseTo((Math.cos(elevation) + Math.SQRT2 * Math.sin(elevation)) / Math.SQRT2, 1)
  })

  // Face order of boxPoints: +x, -x, +y, -y, +z, -z. Every other face carries a tool texture.
  const only = (face: number) => drawThumbnail(scene([box([0, 0, 0], 64, Array.from({ length: 6 }, (_, i) => (i === face ? 'wall' : 'clip')))]).geometry)

  it.each([
    [0, 'east (+X)'],
    [2, 'north (+Y)'],
    [5, 'bottom (-Z)'],
  ])('face %i, the %s face, points away and is not drawn', (face) => {
    expect(only(face)).toMatchObject({ status: 'nothing-to-draw', pixels: null, pixelTests: 0 })
  })

  it('the west, south and top faces are seen: west on the left, south on the right, the top above', () => {
    const [west, south, top] = [only(1), only(3), only(4)].map(shapeOf) as [Shape, Shape, Shape]
    // Each picture has the same framing: hidden faces are part of the geometry.
    expect(west.x).toBeLessThan(SIZE / 2 - 40)
    expect(south.x).toBeGreaterThan(SIZE / 2 + 40)
    expect(Math.abs(top.x - SIZE / 2)).toBeLessThan(2)
    expect(top.y).toBeLessThan(Math.min(west.y, south.y) - 40)
  })

  it('shades by direction: the top is brightest, then the west face, then the south face', () => {
    // Two tool boxes far below and above widen the range of heights, so that the colour barely
    // changes with height across the slab in the middle.
    const slab = scene([
      boxBrush({ min: [0, 0, 0], max: [256, 256, 64] }),
      boxBrush({ min: [0, 0, 960], max: [1, 1, 961], texture: 'clip' }),
      boxBrush({ min: [0, 0, -960], max: [1, 1, -959], texture: 'clip' }),
    ])
    const result = drawOnly(slab, [0])
    const { x, y, height } = shapeOf(result)
    const brightness = (column: number, row: number) => {
      const at = (Math.round(row) * SIZE + Math.round(column)) * 4
      return result.pixels![at]! + result.pixels![at + 1]! + result.pixels![at + 2]!
    }
    const top = brightness(x, y - height * 0.25)
    const west = brightness(x - 20, y + height * 0.3)
    const south = brightness(x + 20, y + height * 0.3)
    expect(top).toBeGreaterThan(west)
    expect(west).toBeGreaterThan(south)
  })

  it('colours by height: the same face is a different colour higher up', () => {
    const colourAt = (i: number) => {
      const result = drawOnly(s, [i])
      const shape = shapeOf(result)
      const at = (Math.round(shape.y - shape.height * 0.25) * SIZE + Math.round(shape.x)) * 4
      return [...result.pixels!.subarray(at, at + 3)]
    }
    const low = colourAt(0)
    const high = colourAt(3)
    expect(high).not.toEqual(low)
    expect(high[0]).toBeGreaterThan(low[0]!)
  })
})

describe('the depth buffer: the nearer box hides the farther one', () => {
  // The farther box is the nearer one moved along the view direction: same outline, behind it.
  const elevation = (29 * Math.PI) / 180
  const step = 400
  const across = step * Math.cos(elevation) * Math.SQRT1_2
  const near: Vec3 = [0, 0, 400]
  const far: Vec3 = [across, across, 400 - step * Math.sin(elevation)]

  it.each<[string, Vec3[], number, number]>([
    ['the nearer one drawn first', [near, far], 0, 1],
    ['the nearer one drawn last', [far, near], 1, 0],
  ])('with %s', (_what, mins, nearIndex, farIndex) => {
    const s = scene(mins.map((min) => box(min, 128)))
    const nearAlone = drawOnly(s, [nearIndex])
    const farAlone = drawOnly(s, [farIndex])
    const both = drawOnly(s, [0, 1])
    const area = shapeOf(nearAlone).count
    expect(Math.abs(shapeOf(farAlone).count - area)).toBeLessThan(area * 0.01)
    // The two look different (their heights differ), and together only the nearer one shows.
    expect(differing(nearAlone.pixels!, farAlone.pixels!)).toBeGreaterThan(area * 0.9)
    expect(differing(both.pixels!, nearAlone.pixels!)).toBeLessThan(area * 0.002)
  })
})

describe('no cracks', () => {
  it.each<[string, string]>([
    ['a box', box([0, 0, 0])],
    ['a long thin slab', boxBrush({ min: [3, 7, 1], max: [1003, 20, 5] })],
    ['a wedge', brushOf(wedgePoints(64))],
    ['a 7-sided prism', brushOf(prismPoints(7, 97, 31, [3.3, -8.1, 2.2]))],
    ['a 64-sided prism', brushOf(prismPoints(64, 512, 100))],
  ])('between the triangles and faces of %s', (_what, brush) => {
    const result = drawThumbnail(build(mapText([worldspawn([brush])])).geometry)
    expect(result.status).toBe('drawn')
    expect(gaps(result.pixels!)).toBe(0)
  })

  it('between the two triangles of many quads at odd sizes', () => {
    for (let i = 0; i < 25; i++) {
      const brush = boxBrush({ min: [i * 0.37, -i * 1.13, i], max: [64 + i * 7.77, 40 + i * 3.1, i + 1 + i * 0.5] })
      const result = drawThumbnail(build(mapText([worldspawn([brush])])).geometry)
      expect(gaps(result.pixels!), `quad ${i}`).toBe(0)
    }
  })
})

describe('what is left out', () => {
  const status = (text: string) => analyzeQuakeMap(utf8(text)).metadata.thumbnail
  const imageOf = (text: string) => analyzeQuakeMap(utf8(text)).image
  const one = (texture: string, classname = 'worldspawn') => mapText([entity([['classname', classname]], [boxBrush({ texture })])])

  it.each(['clip', 'CLIP', 'skip', 'trigger', 'hint', 'hintskip', 'origin', 'special/clip', 'sky1', 'SKY_day'])('the %s texture', (texture) => {
    expect(status(one(texture))).toBe('nothing-to-draw')
    expect(imageOf(one(texture))).toBeNull()
  })

  it.each(['wall', '__TB_empty', '*water', '{fence'])('a trigger entity textured %s', (texture) => {
    expect(status(one(texture, 'trigger_once'))).toBe('nothing-to-draw')
  })

  it.each(['wall', '__TB_empty', '*water', '{fence'])('but %s elsewhere is drawn', (texture) => {
    expect(status(one(texture))).toBe('drawn')
  })

  it('brush entities, movers too, are drawn', () => {
    expect(status(one('wall', 'func_door'))).toBe('drawn')
  })

  const layered = (extra: readonly (readonly [string, string])[]) =>
    mapText([worldspawn([boxBrush()]), tbLayer('1', 'L', extra, [boxBrush({ min: [128, 0, 0], max: [192, 64, 64] })])])

  it('a hidden layer, with what it contains: the picture is that of the map without it', () => {
    const shown = analyzeQuakeMap(utf8(layered([]))).image!
    const hidden = analyzeQuakeMap(utf8(layered([['_tb_layer_hidden', '1']]))).image!
    const without = analyzeQuakeMap(utf8(mapText([worldspawn([boxBrush()])]))).image!
    expect(Buffer.from(hidden).equals(Buffer.from(without))).toBe(true)
    expect(Buffer.from(hidden).equals(Buffer.from(shown))).toBe(false)
  })

  it('but an omit-from-export layer is drawn (§2.7)', () => {
    const shown = analyzeQuakeMap(utf8(layered([]))).image!
    const omitted = analyzeQuakeMap(utf8(layered([['_tb_layer_omit_from_export', '1']]))).image!
    expect(Buffer.from(omitted).equals(Buffer.from(shown))).toBe(true)
  })

  it('thumbnailHidden marks hidden layers and trigger entities only', () => {
    const { map, structure } = build(
      mapText([
        worldspawn([boxBrush()]),
        tbLayer('1', 'L', [['_tb_layer_hidden', '1']]),
        entity([['classname', 'func_door'], ['_tb_layer', '1']], [boxBrush()]),
        entity([['classname', 'TRIGGER_multiple']], [boxBrush()]),
        entity([['classname', 'func_door']], [boxBrush()]),
      ]),
    )
    expect([...thumbnailHidden(map, structure)]).toEqual([0, 1, 1, 1, 0])
  })

  it.each([
    ['no brushes at all', mapText([worldspawn([])])],
    ['only broken brushes', mapText([worldspawn([brushOf(wedgePoints().slice(0, 3))])])],
  ])('a map with %s has nothing to draw', (_what, text) => {
    expect(status(text)).toBe('nothing-to-draw')
    expect(imageOf(text)).toBeNull()
  })
})

describe('framing', () => {
  const rooms = Array.from({ length: 100 }, (_, i) => box([(i % 10) * 128, Math.floor(i / 10) * 128, 0], 96))

  const drawnShape = (brushes: string[]) => shapeOf(drawThumbnail(build(mapText([worldspawn(brushes)])).geometry))
  /** The first and last picture row and column with something drawn. */
  const extent = (result: ThumbnailResult) => {
    let top = SIZE
    let bottom = -1
    let left = SIZE
    let right = -1
    for (let at = 0; at < SIZE * SIZE; at++) {
      if (background(result.pixels!, at)) continue
      top = Math.min(top, Math.floor(at / SIZE))
      bottom = Math.max(bottom, Math.floor(at / SIZE))
      left = Math.min(left, at % SIZE)
      right = Math.max(right, at % SIZE)
    }
    return { top, bottom, left, right }
  }

  it.each(['hidden', 'clip'])('brushes that are never drawn do not set the frame (%s ones parked far away)', (how) => {
    // More than the 2% the percentiles drop.
    const far = Array.from({ length: 10 }, (_, i) => box([200_000 + i * 128, 200_000, 0], 96, how === 'clip' ? 'clip' : 'wall'))
    const s = scene([...rooms, ...far])
    const hidden = new Uint8Array(s.map.entities.length)
    if (how === 'hidden') hidden.fill(1, rooms.length + 1)
    const plain = drawnShape(rooms)
    expect(shapeOf(drawThumbnail(s.geometry, { hiddenEntities: hidden })).count).toBeGreaterThan(plain.count * 0.95)
  })

  it.each([
    ['far above and to one side', [900_000, -900_000, 500_000]],
    ['far to the west', [-100_000, 0, 0]],
  ] as const)('one stray brush does not shrink a small level either: %s', (_where, at) => {
    const few = rooms.slice(0, 40)
    expect(drawnShape([...few, box([at[0], at[1], at[2]], 64)]).count).toBeGreaterThan(drawnShape(few).count * 0.8)
  })

  it('a tall tower on a small level is part of the level, not a stray: it stays inside the picture', () => {
    const tower = boxBrush({ min: [0, 0, 96], max: [96, 96, 700] })
    const picture = drawThumbnail(build(mapText([worldspawn([...rooms.slice(0, 40), tower])])).geometry)
    const margin = Math.floor(QUAKE_THUMBNAIL.margin * SIZE) - 1
    const { top, bottom, left, right } = extent(picture)
    expect(top).toBeGreaterThanOrEqual(margin)
    expect(left).toBeGreaterThanOrEqual(margin)
    expect(bottom).toBeLessThanOrEqual(SIZE - 1 - margin)
    expect(right).toBeLessThanOrEqual(SIZE - 1 - margin)
  })

  it('a level where nothing may be drawn has no picture', () => {
    expect(drawThumbnail(build(mapText([worldspawn([box([0, 0, 0], 64, 'clip')])])).geometry)).toMatchObject({ status: 'nothing-to-draw', pixels: null })
  })

  it('one stray brush far away does not shrink the level to a dot', () => {
    const plain = shapeOf(drawThumbnail(build(mapText([worldspawn(rooms)])).geometry))
    const stray = shapeOf(drawThumbnail(build(mapText([worldspawn([...rooms, box([900_000, -900_000, 500_000], 64)])])).geometry))
    expect(stray.count).toBeGreaterThan(plain.count * 0.8)
  })
})

describe('the pixel budget', () => {
  const s = scene([box([0, 0, 0])])
  const full = drawThumbnail(s.geometry)

  it('is 50 million pixel tests', () => {
    expect(QUAKE_THUMBNAIL.pixelTests).toBe(50_000_000)
    expect(full.pixelTests).toBeGreaterThan(10_000)
    expect(full.pixelTests).toBeLessThan(QUAKE_THUMBNAIL.pixelTests)
  })

  it('exactly enough draws the same picture; one less gives none', () => {
    const exact = drawThumbnail(s.geometry, { pixelBudget: full.pixelTests })
    expect(exact).toMatchObject({ status: 'drawn', pixelTests: full.pixelTests })
    expect(Buffer.from(exact.pixels!).equals(Buffer.from(full.pixels!))).toBe(true)
    const short = drawThumbnail(s.geometry, { pixelBudget: full.pixelTests - 1 })
    expect(short).toMatchObject({ status: 'budget', pixels: null })
    expect(short.pixelTests).toBeLessThan(full.pixelTests)
  })

  it.each([Infinity, 1e15, Number.NaN])('a budget of %s is never above the limit', (pixelBudget) => {
    const many = build(mapText([worldspawn(Array.from({ length: 600 }, () => box([0, 0, 0])))]))
    const result = drawThumbnail(many.geometry, { pixelBudget })
    expect(result).toMatchObject({ status: 'budget', pixels: null })
    expect(result.pixelTests).toBeLessThanOrEqual(QUAKE_THUMBNAIL.pixelTests)
  })

  it('reaches the stored result, and the map is still analyzed', () => {
    const { metadata, image } = analyzeQuakeMap(utf8(mapText([worldspawn([boxBrush()])])), { pixelBudget: 10 })
    expect(metadata).toMatchObject({ thumbnail: 'budget', brushes: 1, bounds: { min: [0, 0, 0], max: [64, 64, 64] } })
    expect(image).toBeNull()
  })
})

describe('bad geometry', () => {
  const good = scene([box([0, 0, 0])]).geometry

  it('a drawing error gives no thumbnail, never a throw', () => {
    const broken = { ...good, positions: null } as unknown as QuakeGeometry
    expect(drawThumbnail(broken)).toEqual({ status: 'error', pixels: null, pixelTests: 0 })
  })

  it.each([Number.NaN, Infinity, -Infinity, 3e38])('positions of %s end quickly', (value) => {
    for (const geometry of [
      { ...good, positions: new Float32Array(good.positions.length).fill(value) },
      { ...good, positions: Float32Array.from(good.positions, (v, i) => (i % 7 === 0 ? value : v)) },
      { ...good, brushBounds: new Float32Array(good.brushBounds.length).fill(value) },
    ]) {
      const started = performance.now()
      const result = drawThumbnail(geometry)
      expect(performance.now() - started).toBeLessThan(1000)
      expect(result.pixelTests).toBeLessThanOrEqual(QUAKE_THUMBNAIL.pixelTests)
    }
  })

  it('a tiny frame with far vertices clamps each triangle to the picture', () => {
    const frameBounds = { min: [0, 0, 0] as [number, number, number], max: [1e-9, 1e-9, 1e-9] as [number, number, number] }
    const started = performance.now()
    const result = drawThumbnail(good, { frameBounds })
    expect(performance.now() - started).toBeLessThan(2000)
    expect(result.pixelTests).toBeLessThanOrEqual(6 * SIZE * SIZE)
  })

  it('overlapping or oversized ranges walk each index once', () => {
    const doubled = new Uint32Array(good.ranges.length * 2000)
    for (let i = 0; i < doubled.length; i += good.ranges.length) doubled.set(good.ranges, i)
    doubled[1] = 0xffffffff
    expect(drawThumbnail({ ...good, ranges: doubled }).pixelTests).toBeLessThanOrEqual(drawThumbnail(good).pixelTests)
  })
})
