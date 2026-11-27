/**
 * The top-down overview of the .map viewer (docs/engines/quake.md §2.7), the pure half: the
 * projection (equal scales, north up, not mirrored, against the viewer's three = (x, z, -y) / 32),
 * what is drawn at a floor cut, what hidden layers and surface classes leave out, the pixel budget,
 * and where a click lands.
 */
import { describe, expect, it } from 'vitest'

import {
  createOverviewDrawing,
  fromOverview,
  landingPoint,
  OVERVIEW,
  overviewFrame,
  toOverview,
  type OverviewFrame,
  type OverviewOptions,
  type OverviewPicture,
} from '@/engine/quake/overview'
import { pickFilter } from '@/engine/quake/pick'
import { buildViewerScene, defaultView, VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { boxBrush, entity, mapText, tbLayer, utf8, worldspawn, type Vec3 } from '../helpers/fixturesQuake'
import { ROOM_EYE, roomMap } from '../helpers/fixturesQuakeRoom'

const build = (text: string) => buildViewerScene(utf8(text), [])
const box = (min: Vec3, max: Vec3, texture = 'wall') => boxBrush({ min, max, texture })

/** A map point as the viewer places it. */
const viewerAt = (scene: ViewerScene, [x, y, z]: Vec3): Vec3 => [(x - scene.origin[0]) / VIEWER_UNIT, (z - scene.origin[2]) / VIEWER_UNIT, (scene.origin[1] - y) / VIEWER_UNIT]
/** A viewer height from a map height. */
const height = (scene: ViewerScene, z: number) => (z - scene.origin[2]) / VIEWER_UNIT

function frameFor(scene: ViewerScene): OverviewFrame {
  const frame = overviewFrame(scene.framingBounds!)
  if (!frame) throw new Error('no frame')
  return frame
}

function optionsFor(scene: ViewerScene, more: Partial<OverviewOptions> = {}): OverviewOptions {
  const filter = pickFilter(scene, { ...defaultView(scene), showMarkers: true })
  return { hidden: filter.hidden, showTools: false, cut: null, ...more }
}

function draw(scene: ViewerScene, more: Partial<OverviewOptions> = {}, work = Infinity): OverviewPicture {
  const job = createOverviewDrawing(scene, frameFor(scene), optionsFor(scene, more))
  while (!job.step(work));
  return job.picture
}

/** The pixel under a map point (x, y): its height, or null where nothing was filled. */
function heightAt(scene: ViewerScene, picture: OverviewPicture, x: number, y: number): number | null {
  const frame = frameFor(scene)
  const at = viewerAt(scene, [x, y, 0])
  const [px, py] = toOverview(frame, at[0], at[2])
  const value = picture.heights[Math.floor(py) * frame.size + Math.floor(px)]!
  return Number.isFinite(value) ? value : null
}

/** Three floor tiles in an L: nothing in the north-west. */
const L_SHAPE = mapText([worldspawn([box([0, 0, 0], [256, 256, 16]), box([256, 0, 0], [768, 256, 16]), box([256, 256, 0], [768, 512, 16])])])

describe('the projection', () => {
  const scene = build(L_SHAPE)
  const frame = frameFor(scene)
  const pixelOf = (x: number, y: number) => {
    const at = viewerAt(scene, [x, y, 0])
    return toOverview(frame, at[0], at[2])
  }

  it('has one scale for both axes, with east to the right and north (+Y) up', () => {
    const base = pixelOf(100, 100)
    const east = pixelOf(228, 100)
    const north = pixelOf(100, 228)
    expect(east[0] - base[0]).toBeGreaterThan(0)
    expect(east[1]).toBeCloseTo(base[1], 6)
    expect(north[1] - base[1]).toBeLessThan(0)
    expect(north[0]).toBeCloseTo(base[0], 6)
    expect(base[1] - north[1]).toBeCloseTo(east[0] - base[0], 6)
  })

  it('fits the framing box inside the picture with its margin, centred', () => {
    // 768 x 512 map units: the wider side fills the picture but for the margin.
    const west = pixelOf(0, 0)[0]
    const east = pixelOf(768, 0)[0]
    const south = pixelOf(0, 0)[1]
    const north = pixelOf(0, 512)[1]
    expect(west).toBeCloseTo(OVERVIEW.size * OVERVIEW.margin, 3)
    expect(east).toBeCloseTo(OVERVIEW.size * (1 - OVERVIEW.margin), 3)
    expect((south + north) / 2).toBeCloseTo(OVERVIEW.size / 2, 3)
  })

  it('goes back from a pixel to the same viewer point', () => {
    const [px, py] = toOverview(frame, 3.5, -2.25)
    const [x, z] = fromOverview(frame, px, py)
    expect([x, z]).toEqual([expect.closeTo(3.5, 9), expect.closeTo(-2.25, 9)])
  })

  it('draws the level the right way round: the empty corner of the L is in the north-west', () => {
    const picture = draw(scene)
    expect(picture.status).toBe('drawn')
    expect(heightAt(scene, picture, 128, 128), 'south-west').not.toBeNull()
    expect(heightAt(scene, picture, 640, 128), 'south-east').not.toBeNull()
    expect(heightAt(scene, picture, 640, 384), 'north-east').not.toBeNull()
    expect(heightAt(scene, picture, 128, 384), 'north-west').toBeNull()
  })

  it('gives no frame for numbers it cannot fit', () => {
    expect(overviewFrame({ min: [NaN, 0, 0], max: [1, 1, 1] })).toBeNull()
    expect(overviewFrame({ min: [0, 0, 0], max: [Infinity, 1, 1] })).toBeNull()
    // A level with no width at all still has a frame: a single marker is framed.
    expect(overviewFrame({ min: [1, 1, 1], max: [1, 1, 1] })).not.toBeNull()
  })
})

describe('what is drawn', () => {
  const room = build(roomMap())

  it('shows the roof with no cut, and the floor below a cut under the roof', () => {
    expect(heightAt(room, draw(room), 192, 64)).toBeCloseTo(height(room, 112), 4)
    expect(heightAt(room, draw(room, { cut: height(room, 80) }), 192, 64)).toBeCloseTo(height(room, 16), 4)
  })

  it('draws the outline of the walls that the cut goes through', () => {
    const picture = draw(room, { cut: height(room, 80) })
    const frame = frameFor(room)
    // The inner face of the west wall is at x = 0.
    const at = viewerAt(room, [0, 128, 0])
    const [px, py] = toOverview(frame, at[0], at[2])
    const row = Math.floor(py)
    const colour = (column: number) => Array.from(picture.pixels.subarray((row * frame.size + column) * 4, (row * frame.size + column) * 4 + 3))
    const near = [-1, 0, 1].map((d) => colour(Math.floor(px) + d))
    expect(near).toContainEqual([...OVERVIEW.section])
    // Without a cut there is no outline.
    const open = draw(room)
    expect(Array.from(open.pixels).some((_, i) => i % 4 === 0 && OVERVIEW.section.every((v, k) => open.pixels[i + k] === v))).toBe(false)
  })

  it('draws nothing below a cut that is under everything, and says so', () => {
    const picture = draw(room, { cut: height(room, -100) })
    expect(picture.status).toBe('empty')
    expect(picture.heights.some((h) => Number.isFinite(h))).toBe(false)
  })

  it('leaves out hidden layers', () => {
    const cut = height(room, 80)
    expect(heightAt(room, draw(room, { cut }), 128, 128)).toBeCloseTo(height(room, 64), 4)
    const hidden = pickFilter(room, { ...defaultView(room), hidden: new Uint8Array(room.parents.length).fill(0), showMarkers: true }).hidden
    const layer = room.items.find((i) => i.kind === 'layer')!.entity
    hidden[layer] = 1
    expect(heightAt(room, draw(room, { cut, hidden }), 128, 128)).toBeCloseTo(height(room, 16), 4)
  })

  it('leaves out tool and trigger brushes unless they are shown, and sky always', () => {
    const scene = build(
      mapText([
        worldspawn([box([0, 0, 0], [512, 512, 16]), box([0, 0, 200], [128, 128, 216], 'clip'), box([192, 0, 200], [320, 128, 216], 'sky1')]),
        entity([['classname', 'trigger_once']], [box([384, 0, 200], [512, 128, 216])]),
      ]),
    )
    const floor = height(scene, 16)
    const top = height(scene, 216)
    const plain = draw(scene)
    for (const x of [64, 256, 448]) expect(heightAt(scene, plain, x, 64), String(x)).toBeCloseTo(floor, 4)
    const tools = draw(scene, { showTools: true })
    expect(heightAt(scene, tools, 64, 64)).toBeCloseTo(top, 4)
    expect(heightAt(scene, tools, 256, 64), 'sky').toBeCloseTo(floor, 4)
    expect(heightAt(scene, tools, 448, 64)).toBeCloseTo(top, 4)
  })

  it('needs no player start', () => {
    const scene = build(L_SHAPE)
    expect(scene.spawn).toBeNull()
    expect(draw(scene).status).toBe('drawn')
  })
})

describe('bounds on the work', () => {
  const room = build(roomMap())

  it('gives the same picture in small steps as in one', () => {
    const whole = draw(room, { cut: height(room, 80) })
    const job = createOverviewDrawing(room, frameFor(room), optionsFor(room, { cut: height(room, 80) }))
    let steps = 1
    while (!job.step(50)) steps++
    expect(steps).toBeGreaterThan(20)
    expect(job.picture.pixels).toEqual(whole.pixels)
    expect(job.picture.heights).toEqual(whole.heights)
  })

  it('spends no more than its pixel budget, and says the picture is incomplete', () => {
    // 400 floors, each filling the picture.
    const scene = build(mapText([worldspawn(Array.from({ length: 400 }, (_, i) => box([0, 0, i * 20], [1024, 1024, i * 20 + 8])))]))
    const job = createOverviewDrawing(scene, frameFor(scene), optionsFor(scene, { budget: 1_000_000 }))
    while (!job.step(10_000));
    expect(job.picture.status).toBe('partial')
    expect(job.picture.pixelTests).toBeLessThanOrEqual(1_000_000)
    expect(draw(scene).pixelTests).toBeLessThanOrEqual(OVERVIEW.pixelTests)
    // A budget given by a caller never raises the limit.
    const raised = draw(scene, { budget: 1e12 })
    expect(raised.status).toBe('partial')
    expect(raised.pixelTests).toBeLessThanOrEqual(OVERVIEW.pixelTests)
  })

  it('ends a step after about the work it was given, whatever one triangle costs', () => {
    const scene = build(mapText([worldspawn(Array.from({ length: 100 }, (_, i) => box([0, 0, i * 20], [1024, 1024, i * 20 + 8])))]))
    const job = createOverviewDrawing(scene, frameFor(scene), optionsFor(scene))
    let before = 0
    while (!job.step(10_000)) {
      expect(job.picture.pixelTests - before).toBeLessThan(10_000 + OVERVIEW.size * OVERVIEW.size)
      before = job.picture.pixelTests
    }
  })

  it('ends on positions that are not numbers, or are huge', () => {
    const scene = build(L_SHAPE)
    const frame = frameFor(scene)
    for (const value of [NaN, Infinity, -Infinity, 1e30]) {
      const positions = scene.positions.slice()
      for (let i = 0; i < positions.length; i += 5) positions[i] = value
      const job = createOverviewDrawing({ ...scene, positions }, frame, { ...optionsFor(scene), cut: 0.1 })
      let steps = 0
      while (!job.step(10_000)) if (++steps > 10_000) throw new Error('does not end')
      expect(job.picture.pixelTests).toBeLessThanOrEqual(OVERVIEW.pixelTests)
    }
  })
})

describe('where a click lands', () => {
  const room = build(roomMap())
  const picture = draw(room, { cut: height(room, 88) })
  const frame = frameFor(room)
  const pixelOf = (x: number, y: number) => {
    const at = viewerAt(room, [x, y, 0])
    return toOverview(frame, at[0], at[2])
  }
  const toMap = ([x, y, z]: readonly number[]): Vec3 => [x! * VIEWER_UNIT + room.origin[0], room.origin[1] - z! * VIEWER_UNIT, y! * VIEWER_UNIT + room.origin[2]]

  it('is at eye height above the surface seen there', () => {
    const landed = toMap(landingPoint(room, frame, picture, ...pixelOf(64, 192), height(room, 88)))
    expect(landed).toEqual([expect.closeTo(64, 4), expect.closeTo(192, 4), expect.closeTo(16 + OVERVIEW.eyeUnits, 4)])
    // As high above the floor as the camera starts at the player start.
    expect(landed[2]).toBeCloseTo(ROOM_EYE[2], 4)
    // On the pillar, whose top is what is seen there.
    expect(toMap(landingPoint(room, frame, picture, ...pixelOf(128, 128), height(room, 88)))[2]).toBeCloseTo(64 + OVERVIEW.eyeUnits, 4)
  })

  it('is at the cut where nothing is drawn, and at the middle of the level with no cut', () => {
    const outside = toMap(landingPoint(room, frame, picture, 1, 1, height(room, 88)))
    expect(outside[2]).toBeCloseTo(88, 4)
    const nothing = draw(room, { cut: height(room, -100) })
    expect(toMap(landingPoint(room, frame, nothing, 1, 1, null))[2]).toBeCloseTo(56, 4)
  })

  it('keeps a pixel outside the picture on its edge', () => {
    const inside = landingPoint(room, frame, picture, 0, 0, null)
    expect(landingPoint(room, frame, picture, -50, -50, null)).toEqual(inside)
    for (const v of landingPoint(room, frame, picture, NaN, Infinity, null)) expect(Number.isFinite(v)).toBe(true)
  })
})

describe('layers that start hidden', () => {
  it('are left out through the same filter as picking uses', () => {
    const scene = build(mapText([worldspawn([box([0, 0, 0], [256, 256, 16])]), tbLayer('1', 'Kept back', [['_tb_layer_hidden', '1']], [box([64, 64, 64], [192, 192, 80])])]))
    expect(heightAt(scene, draw(scene), 128, 128)).toBeCloseTo(height(scene, 16), 4)
  })
})
