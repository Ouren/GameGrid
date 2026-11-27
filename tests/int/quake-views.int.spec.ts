/**
 * The views for people who do not build levels (docs/engines/quake.md §2.7), what needs no browser:
 * the level facts, the texture contact sheet's list and pages, the view modes on the viewer's
 * three.js objects, the overview's cache and drawing loop, and the arrow's place.
 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createCameraHooks } from '@/components/preview/quake/cameraHooks'
import { applyCeiling, applyLook, applyView, buildLevel, HIGHLIGHT_COLOUR } from '@/components/preview/quake/level'
import { FACTS, levelFacts } from '@/components/preview/quake/levelFacts'
import type { DecodedImage } from '@/components/preview/quake/loadTextures'
import { arrowPlace, createOverviewCache, defaultFloorStep, FLOOR_STEPS, floorCut, overviewKey, overviewStatus, runOverview } from '@/components/preview/quake/overviewModel'
import { filterSheet, fitInside, highlightNote, SHEET_PAGE, sheetPage, sheetTextures } from '@/components/preview/quake/textureSheet'
import { createOverviewDrawing, overviewFrame } from '@/engine/quake/overview'
import { pickFilter } from '@/engine/quake/pick'
import { buildViewerScene, defaultView, VIEWER_LIMITS, VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { boxBrush, entity, mapText, tbGroup, tbLayer, utf8, worldspawn, type Vec3 } from '../helpers/fixturesQuake'
import { openMap, roomMap } from '../helpers/fixturesQuakeRoom'

const box = (min: Vec3, max: Vec3, texture: string | string[] = 'wall') => boxBrush({ min, max, texture })
const build = (text: string, sizes: string[] = []) => buildViewerScene(utf8(text), sizes.map((name) => ({ name, width: 64, height: 32 })))
const image = (width = 64, height = 32) => ({ width, height, close() {} }) as DecodedImage
const images = (...names: string[]) => new Map(names.map((name) => [name, image()]))

describe('the level facts', () => {
  it('takes the title from the message, and the file name without one', () => {
    expect(levelFacts(build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])], [['message', 'The Old Keep']])])), 'keep.map')).toMatchObject({ name: 'The Old Keep', nameFrom: 'title' })
    expect(levelFacts(build(roomMap()), 'room.map')).toMatchObject({ name: 'room.map', nameFrom: 'file' })
  })

  it('never shows a title that holds a path, and cuts and cleans a hostile one', () => {
    for (const bad of ['C:/Users/someone/keep', 'see /home/someone/x', '\\\\server\\share\\a']) {
      const scene = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])], [['message', bad]])]))
      expect(scene.title).toBeNull()
      expect(levelFacts(scene, 'keep.map')).toMatchObject({ name: 'keep.map', nameFrom: 'file' })
      expect(JSON.stringify(levelFacts(scene, 'keep.map'))).not.toContain('someone')
    }
    const long = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 64])], [['message', `a${String.fromCharCode(7)}b${'x'.repeat(5000)}`]])]))
    expect(long.title!.length).toBeLessThanOrEqual(200)
    expect(long.title).toMatch(/^a bx/)
  })

  it('counts point and brush entities by class, most first, and never the world, layers or groups', () => {
    const scene = build(
      mapText([
        worldspawn([box([0, 0, 0], [64, 64, 64])]),
        entity([['classname', 'light'], ['origin', '0 0 0']]),
        entity([['classname', 'func_door']], [box([100, 0, 0], [164, 64, 64])]),
        entity([['classname', 'light'], ['origin', '1 0 0']]),
        entity([['classname', 'ammo'], ['origin', '1 0 0']]),
        tbLayer('1', 'One'),
        tbLayer('2', 'Two'),
        tbGroup('3', 'A group'),
      ]),
    )
    const facts = levelFacts(scene, 'a.map')
    expect(facts.classes).toEqual([
      { name: 'light', count: 2 },
      { name: 'ammo', count: 1 },
      { name: 'func_door', count: 1 },
    ])
    expect(facts).toMatchObject({ entities: 4, layers: 2, groups: 1, moreClasses: 0, moreEntities: 0 })
  })

  it('lists a bounded number of classes and says what is left out', () => {
    const scene = build(mapText([worldspawn([]), ...Array.from({ length: FACTS.classes + 30 }, (_, i) => entity([['classname', `thing_${i}`], ['origin', '0 0 0']]))]))
    const facts = levelFacts(scene, 'a.map')
    expect(facts.classes).toHaveLength(FACTS.classes)
    expect(facts).toMatchObject({ moreClasses: 30, moreEntities: 30, entities: FACTS.classes + 30 })
  })

  it('counts every layer and group, also those past the listed ones', () => {
    const scene = build(mapText([worldspawn([]), ...Array.from({ length: VIEWER_LIMITS.listedItems + 20 }, (_, i) => tbGroup(String(i + 1), 'g'))]))
    expect(levelFacts(scene, 'a.map').groups).toBe(VIEWER_LIMITS.listedItems + 20)
  })

  it('gives the size in map units, east-west, north-south and up', () => {
    const facts = levelFacts(build(mapText([worldspawn([box([0, 0, 0], [640, 320, 96])])])), 'a.map')
    expect(facts.size).toEqual({ east: 640, north: 320, up: 96 })
    expect(facts.sizeOf).toBe('brushes')
    expect(levelFacts(build(mapText([worldspawn([]), entity([['classname', 'light'], ['origin', '0 0 0']]), entity([['classname', 'light'], ['origin', '64 32 16']])])), 'a.map')).toMatchObject({
      size: { east: 64, north: 32, up: 16 },
      sizeOf: 'markers',
    })
    expect(levelFacts(build(mapText([worldspawn([])])), 'a.map').size).toBeNull()
  })

  it('counts the textures drawn with a picture and those without one', () => {
    const scene = build(roomMap(), ['floor', 'pillar'])
    expect(levelFacts(scene, 'room.map')).toMatchObject({ texturesFound: 2, texturesMissing: 1 })
  })
})

describe('the texture contact sheet', () => {
  const scene = build(
    mapText([
      worldspawn([box([0, 0, 0], [64, 64, 64], 'wall'), box([100, 0, 0], [164, 64, 64], ['gone', 'wall', 'wall', 'wall', 'wall', 'wall']), box([200, 0, 0], [264, 64, 64], 'clip'), box([300, 0, 0], [364, 64, 64], '__TB_empty')]),
      entity([['classname', 'trigger_once']], [box([400, 0, 0], [464, 64, 64], 'trig_only')]),
    ]),
    ['wall'],
  )
  const list = sheetTextures(scene, images('wall'))
  const named = (name: string) => list.find((t) => t.name === name)!

  it('lists every texture once, by name, with the faces the file gives it', () => {
    expect(list.map((t) => [t.name, t.faces])).toEqual([
      ['__TB_empty', 6],
      ['clip', 6],
      ['gone', 1],
      ['trig_only', 6],
      ['wall', 11],
    ])
  })

  it('gives the pixel size of a loaded picture, and keeps a slot for one that is not there', () => {
    expect(named('wall')).toMatchObject({ state: 'picture', size: { width: 64, height: 32 } })
    expect(named('gone')).toMatchObject({ state: 'failed', size: null })
    expect(named('clip')).toMatchObject({ state: 'not-shown', size: null })
    expect(named('trig_only')).toMatchObject({ state: 'not-shown' })
    expect(named('__TB_empty')).toMatchObject({ state: 'placeholder', size: null })
    // A picture the viewer was told about but does not hold is a failed one.
    expect(sheetTextures(scene, new Map()).find((t) => t.name === 'wall')).toMatchObject({ state: 'failed' })
  })

  it('says when a texture cannot be highlighted, or its faces are hidden', () => {
    expect(named('wall')).toMatchObject({ canHighlight: true, hiddenAs: null })
    expect(named('clip')).toMatchObject({ canHighlight: true, hiddenAs: 'tool' })
    expect(named('trig_only')).toMatchObject({ hiddenAs: 'tool' })
    expect(highlightNote(named('clip'), { showTools: false, showSky: true })).toContain('Show trigger and tool brushes')
    expect(highlightNote(named('clip'), { showTools: true, showSky: true })).toBeNull()
    expect(highlightNote(named('wall'), { showTools: false, showSky: false })).toBeNull()
    // Past the batch cap textures share one batch, which cannot be told apart.
    const shared: ViewerScene = { ...scene, batches: scene.batches.map((b) => ({ ...b, texture: scene.textures[b.texture]?.name === 'gone' ? -1 : b.texture })) }
    const gone = sheetTextures(shared, images('wall')).find((t) => t.name === 'gone')!
    expect(gone.canHighlight).toBe(false)
  })

  it('shows one bounded page of thousands of textures, and filters by name', () => {
    const many: ViewerScene = { ...scene, textures: Array.from({ length: 5000 }, (_, i) => ({ name: `t${String(i).padStart(4, '0')}`, source: null, faces: 1 })), batches: [] }
    const all = sheetTextures(many, new Map())
    expect(all).toHaveLength(5000)
    const first = sheetPage(all, 0)
    expect(first.shown).toHaveLength(SHEET_PAGE)
    expect(first).toMatchObject({ page: 0, pages: Math.ceil(5000 / SHEET_PAGE), from: 1, to: SHEET_PAGE })
    expect(sheetPage(all, 1e9).shown.at(-1)!.name).toBe('t4999')
    expect(sheetPage(all, -3).page).toBe(0)
    expect(filterSheet(all, 'T49').length).toBe(100)
    expect(sheetPage([], 0)).toMatchObject({ shown: [], pages: 1, from: 0, to: 0 })
  })

  it('fits a picture into its tile without stretching it, also a very long one', () => {
    expect(fitInside(64, 32, 64)).toEqual({ width: 64, height: 32 })
    expect(fitInside(16, 16, 64)).toEqual({ width: 64, height: 64 })
    expect(fitInside(4096, 1, 64)).toEqual({ width: 64, height: 1 })
  })
})

describe('view modes', () => {
  const scene = build(
    mapText([
      worldspawn([box([0, 0, 0], [64, 64, 64], 'wall'), box([100, 0, 0], [164, 64, 64], 'other'), box([200, 0, 0], [264, 64, 64], 'clip'), box([300, 0, 0], [364, 64, 64], '*water'), box([400, 0, 0], [464, 64, 64], 'sky1')]),
    ]),
    ['wall', 'other'],
  )
  const make = () => {
    const level = buildLevel(scene, images('wall', 'other'))
    applyView(level, scene, { ...defaultView(scene), highlight: false, showMarkers: true })
    return level
  }
  const shown = (level: ReturnType<typeof make>) => level.mesh!.material as THREE.MeshBasicMaterial[]
  const batchOf = (name: string) => scene.batches.findIndex((b) => scene.textures[b.texture]?.name === name)

  it('flat shaded takes the pictures away, wireframe draws lines, and textured brings the same materials back', () => {
    const level = make()
    const textured = [...shown(level)]
    const maps = textured.map((m) => m.map)
    applyLook(level, scene, { mode: 'flat', highlight: null })
    expect(shown(level).every((m) => m.map === null && !m.wireframe)).toBe(true)
    // Surfaces stay told apart: tool and sky keep colours of their own.
    expect(shown(level)[batchOf('clip')]!.color.getHex()).not.toBe(shown(level)[batchOf('wall')]!.color.getHex())
    applyLook(level, scene, { mode: 'wireframe', highlight: null })
    expect(shown(level).every((m) => m.wireframe && m.map === null)).toBe(true)
    applyLook(level, scene, { mode: 'textured', highlight: null })
    expect(shown(level)).toEqual(textured)
    shown(level).forEach((m, i) => expect(m).toBe(textured[i]))
    expect(shown(level).map((m) => m.map)).toEqual(maps)
    expect(textured.every((m) => !m.wireframe)).toBe(true)
    level.dispose()
  })

  it('makes no material, texture, geometry or buffer on switching', () => {
    const level = make()
    const buffers = [level.index.array, level.color.array, level.geometry.getAttribute('position').array]
    const versions = () => [level.index.version, level.color.version]
    const before = versions()
    const seen = new Set<THREE.Material>()
    const wall = scene.textures.findIndex((t) => t.name === 'wall')
    for (let round = 0; round < 20; round++) {
      for (const mode of ['textured', 'flat', 'wireframe'] as const) {
        applyLook(level, scene, { mode, highlight: round % 2 ? wall : null })
        for (const m of shown(level)) seen.add(m)
      }
    }
    // The textured ones, four flat, three wire and one highlight, however often.
    expect(seen.size).toBeLessThanOrEqual(level.materials.length + 8)
    expect([level.index.array, level.color.array, level.geometry.getAttribute('position').array].map((a, i) => a === buffers[i])).toEqual([true, true, true])
    expect(versions()).toEqual(before)
    level.dispose()
  })

  it('disposes every material it made, whichever mode is on', () => {
    const level = make()
    const made = new Set<THREE.Material>()
    for (const mode of ['textured', 'flat', 'wireframe'] as const) {
      applyLook(level, scene, { mode, highlight: 0 })
      for (const m of shown(level)) made.add(m)
    }
    const disposed = new Set<THREE.Material>()
    for (const m of made) m.addEventListener('dispose', () => disposed.add(m))
    level.dispose()
    expect(disposed.size).toBe(made.size)
  })

  it('highlights the faces of one texture only, in every mode, and clears again', () => {
    const level = make()
    const wall = scene.textures.findIndex((t) => t.name === 'wall')
    for (const mode of ['textured', 'flat', 'wireframe'] as const) {
      applyLook(level, scene, { mode, highlight: null })
      const plain = [...shown(level)]
      applyLook(level, scene, { mode, highlight: wall })
      shown(level).forEach((m, batch) => {
        if (scene.batches[batch]!.texture === wall) {
          expect(`#${m.color.getHexString()}`).toBe(HIGHLIGHT_COLOUR)
          expect(m.map).toBeNull()
        } else expect(m).toBe(plain[batch])
      })
      applyLook(level, scene, { mode, highlight: null })
      shown(level).forEach((m, batch) => expect(m).toBe(plain[batch]))
    }
    level.dispose()
  })

  it('says whether anything is now drawn otherwise, so that nothing else asks for a frame', () => {
    const level = make()
    expect(applyLook(level, scene, { mode: 'textured', highlight: null })).toBe(false)
    // A texture with no batch of its own changes nothing in the picture.
    expect(applyLook(level, scene, { mode: 'textured', highlight: 999 })).toBe(false)
    expect(applyLook(level, scene, { mode: 'textured', highlight: 0 })).toBe(true)
    expect(applyLook(level, scene, { mode: 'textured', highlight: 0 })).toBe(false)
    expect(applyLook(level, scene, { mode: 'flat', highlight: 0 })).toBe(true)
    level.dispose()
  })

  it('keeps the ceiling cut on every material', () => {
    const level = make()
    applyCeiling(level, 1)
    for (const mode of ['textured', 'flat', 'wireframe'] as const) {
      applyLook(level, scene, { mode, highlight: 0 })
      for (const m of shown(level)) expect(m.clippingPlanes).toEqual([level.plane])
    }
    level.dispose()
  })

  it('does nothing on a map with no geometry', () => {
    const empty = build(mapText([worldspawn([]), entity([['classname', 'light'], ['origin', '0 0 0']])]))
    const level = buildLevel(empty, new Map())
    expect(() => applyLook(level, empty, { mode: 'flat', highlight: 3 })).not.toThrow()
    level.dispose()
  })
})

describe('the overview in the page', () => {
  const room = build(roomMap())

  it('starts with the floor of the player start, under its ceiling', () => {
    const cut = floorCut(room, defaultFloorStep(room))!
    const mapZ = cut * VIEWER_UNIT + room.origin[2]
    // The player start is at z 40, the roof from 96.
    expect(mapZ).toBeGreaterThan(64)
    expect(mapZ).toBeLessThan(96)
  })

  it('starts three quarters up with no player start, and the top step cuts nothing', () => {
    const open = build(openMap())
    expect(defaultFloorStep(open)).toBe(Math.round(FLOOR_STEPS * 0.75))
    expect(floorCut(open, FLOOR_STEPS)).toBeNull()
    expect(floorCut(open, 0)).toBeCloseTo(open.framingBounds!.min[1], 9)
  })

  it('names a picture by its floor and by what is switched on, not by what it does not show', () => {
    const view = { ...defaultView(room), showMarkers: true }
    const key = (more: Partial<typeof view>, step = 10) => overviewKey(pickFilter(room, { ...view, ...more }), step)
    expect(key({})).toBe(key({}))
    expect(key({ showMarkers: false, showSky: false })).toBe(key({}))
    expect(key({}, 11)).not.toBe(key({}))
    expect(key({ showTools: true })).not.toBe(key({}))
    const hidden = view.hidden.slice()
    hidden[room.items[0]!.entity] = 1
    expect(key({ hidden })).not.toBe(key({}))
  })

  it('keeps a bounded number of pictures, the ones used last', () => {
    const cache = createOverviewCache<number>(3)
    for (const n of [1, 2, 3]) cache.set(String(n), n)
    expect(cache.get('1')).toBe(1)
    cache.set('4', 4)
    expect([cache.get('1'), cache.get('2'), cache.get('3'), cache.get('4')]).toEqual([1, undefined, 3, 4])
  })

  it('draws in slices of time with a pause between them, and stops when cancelled', () => {
    const job = () => createOverviewDrawing(room, overviewFrame(room.framingBounds!)!, { hidden: new Uint8Array(room.parents.length), showTools: false, cut: null })
    const waiting: (() => void)[] = []
    let clock = 0
    const done = vi.fn()
    // Every look at the clock is 5 ms later: a slice holds one or two steps.
    runOverview(job(), done, { schedule: (next) => (waiting.push(next), () => {}), now: () => (clock += 5), sliceMs: 8, work: 200 })
    expect(done, 'nothing is drawn before the page has had a turn').not.toHaveBeenCalled()
    let slices = 0
    while (waiting.length) {
      waiting.shift()!()
      slices++
    }
    expect(slices).toBeGreaterThan(3)
    expect(done).toHaveBeenCalledTimes(1)
    expect(done.mock.calls[0]![0].status).toBe('drawn')

    const cancelled = vi.fn()
    const unscheduled = vi.fn()
    const later: (() => void)[] = []
    const cancel = runOverview(job(), cancelled, { schedule: (next) => (later.push(next), unscheduled), now: () => (clock += 5), sliceMs: 8, work: 200 })
    cancel()
    expect(unscheduled).toHaveBeenCalled()
    for (const next of later) next()
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('puts the arrow where the camera is, turned its way, and on the edge when it is outside', () => {
    const frame = overviewFrame(room.framingBounds!)!
    const middle: [number, number, number] = [(room.framingBounds!.min[0] + room.framingBounds!.max[0]) / 2, 0, (room.framingBounds!.min[2] + room.framingBounds!.max[2]) / 2]
    // The map point of the viewer's middle, as the camera hooks give it.
    const quake: [number, number, number] = [middle[0] * VIEWER_UNIT + room.origin[0], room.origin[1] - middle[2] * VIEWER_UNIT, 0]
    expect(arrowPlace(frame, room.origin, quake, 90)).toEqual({ left: 50, top: 50, turn: -90, outside: false })
    const east = arrowPlace(frame, room.origin, [quake[0] + 64, quake[1], 0], 0)
    expect(east.left).toBeGreaterThan(50)
    expect(east.top).toBeCloseTo(50, 5)
    expect(arrowPlace(frame, room.origin, [quake[0], quake[1] + 64, 0], 0).top, 'north is up').toBeLessThan(50)
    expect(arrowPlace(frame, room.origin, [1e9, -1e9, 0], 0)).toMatchObject({ left: 100, top: 100, outside: true })
  })

  it('is told where the camera is at the throttled rate of the test hooks, the last place included', () => {
    vi.useFakeTimers()
    try {
      let clock = 1000
      const told: [number[], number][] = []
      const hooks = createCameraHooks(
        () => ({ dataset: {} }),
        () => clock,
        (position, yaw) => told.push([position, yaw]),
      )
      for (let frame = 0; frame < 60; frame++) {
        hooks.sample([frame, 0, 0], 90)
        clock += 16
        vi.advanceTimersByTime(16)
      }
      vi.advanceTimersByTime(500)
      expect(told.length).toBeLessThanOrEqual(12)
      expect(told.at(-1)).toEqual([[59, 0, 0], 90])
      hooks.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})


describe('the overview\'s first floor on a very tall level', () => {
  // A start whose floor is a little above a step of the slider: rounding down would cut below it.
  it.each([
    [8192, 1030],
    [6144, 200],
    [40_000, 1900],
  ])('keeps the floor of the player start in view (level %d, floor %d)', (top, floor) => {
    const slab = (z: number) => boxBrush({ min: [0, 0, z - 16], max: [256, 256, z], texture: 'wall' })
    const scene = buildViewerScene(utf8(mapText([worldspawn([slab(16), slab(floor), slab(top)]), entity([['classname', 'info_player_start'], ['origin', `128 128 ${floor + 24}`]])])), [])
    const cut = floorCut(scene, defaultFloorStep(scene))!
    expect(cut * VIEWER_UNIT + scene.origin[2]).toBeCloseTo(floor + 24 + 48, 0)
  })
})

describe('what the overview\'s status says', () => {
  // "Drawing…" is not among these: it is shown beside the plan and never spoken (quake-ui.int.spec.ts).
  it.each<[Parameters<typeof overviewStatus>, string]>([
    [[undefined, '', false], ''],
    [['drawn', 'Pointer at X 1, Y 2.', false], 'Pointer at X 1, Y 2.'],
    [['partial', 'Pointer at X 1, Y 2.', false], 'This level is too large to draw whole: parts of the overview are missing. Pointer at X 1, Y 2.'],
    [['partial', '', true], 'This level is too large to draw whole: parts of the overview are missing.'],
    [['empty', 'Pointer at X 1, Y 2.', false], 'Nothing is at or below this height. Pointer at X 1, Y 2.'],
    [['empty', '', false], 'Nothing is at or below this height.'],
    // With no cut, height is not the reason.
    [['empty', '', true], 'Nothing is drawn here: the plan leaves out switched-off layers, hidden tool brushes and sky.'],
  ])('%j', (args, text) => {
    expect(overviewStatus(...args)).toBe(text)
  })
})
