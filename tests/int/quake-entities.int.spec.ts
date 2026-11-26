/**
 * The .map viewer's entity data (docs/engines/quake.md §2.7, §4.5), in node: what crosses from the
 * worker and what is hidden or cut on the way, the list's filter and pages, where "Go to" puts the
 * camera, when the crosshair readout is worked out, and what the screen reader status says. Paths and
 * names here are made up.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EntityPanel } from '@/components/preview/quake/EntityPanel'
import { classnameOf, crosshairText, ENTITY_PAGE, goToNote, listSummary, notShown, entityDetails, familyText, filterEntities, lowerClassnames, noGoToReason, pageOf } from '@/components/preview/quake/entityList'
import { forwardOf, toQuake, type FlyEvent, type Pose } from '@/components/preview/quake/flyController'
import { announceFly, SILENT, sayText, type Said } from '@/components/preview/quake/flyAnnounce'
import { GO_TO, goToEntity, goToPose } from '@/components/preview/quake/goTo'
import { applyPose } from '@/components/preview/quake/level'
import { createReadout, readoutAt, READOUT } from '@/components/preview/quake/readout'
import { buildEntityTable, ENTITY_LIMITS, TARGET, type EntityTable } from '@/engine/quake/entities'
import { buildGeometry } from '@/engine/quake/geometry'
import { parseMap } from '@/engine/quake/map'
import { pickFilter } from '@/engine/quake/pick'
import { HIDDEN_PATH, shownValue, storedFreeText } from '@/engine/quake/storedText'
import { mapStructure } from '@/engine/quake/structure'
import { buildViewerScene, defaultView, MARKER_FAMILY, transferListOf, VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { boxBrush, entity, mapText, tbGroup, tbLayer, utf8, worldspawn, type Pair, type Vec3 } from '../helpers/fixturesQuake'
import { GALLERY_EYE, GALLERY_GO_TO, GALLERY_SECRET, galleryMap } from '../helpers/fixturesQuakeRoom'

const build = (text: string) => buildViewerScene(utf8(text), [])
const box = (min: Vec3, max: Vec3, texture = 'wall') => boxBrush({ min, max, texture })
const point = (name: string, at: string, extra: Pair[] = []) => entity([['classname', name], ['origin', at], ...extra])
const view = (s: ViewerScene) => ({ ...defaultView(s), showMarkers: true })

/** The row of the first entity with this classname. */
const rowOf = (t: EntityTable, classname: string) => t.classIndex.findIndex((c) => t.classnames[c] === classname)
const names = (t: EntityTable, rows: ArrayLike<number>) => Array.from(rows, (r) => t.classnames[t.classIndex[r]!]!)
const pairsOf = (t: EntityTable, classname: string) => Object.fromEntries(entityDetails(t, rowOf(t, classname)).pairs.map((p) => [p.key, p.value]))

describe('hiding paths in a value that is shown', () => {
  it.each([
    'C:/Users/ada/maps/secret.txt',
    'c:\\Users\\ada\\wads\\x.wad',
    '\\\\server\\share\\file',
    '/home/ada/thing',
    'external:C:/Users/ada/defs/mine.fgd',
    'see D:\\ada\\notes for more',
    'file:///tmp/a',
  ])('hides all of %s', (value) => {
    expect(shownValue('message', value)).toEqual({ text: HIDDEN_PATH, cut: false })
  })

  it.each(['A quiet room', 'maps/next', 'http://example.invalid/page', '64 128 56', '*3'])('keeps %s', (value) => {
    expect(shownValue('message', value).text).toBe(value)
  })

  it.each(['wad', 'WAD', '_tb_textures'])('keeps only the file names of %s', (key) => {
    expect(shownValue(key, 'C:/Users/ada/q/one.wad;\\\\srv\\ada\\two.wad;three.wad').text).toBe('one.wad; two.wad; three.wad')
  })

  it('cuts to 200 characters, after looking at the whole value for a path', () => {
    expect(shownValue('note', 'a'.repeat(201))).toEqual({ text: 'a'.repeat(200), cut: true })
    expect(shownValue('note', 'a'.repeat(200))).toEqual({ text: 'a'.repeat(200), cut: false })
    expect(shownValue('note', `${'a'.repeat(300)} C:/Users/ada/x`).text).toBe(HIDDEN_PATH)
  })

  it('replaces control characters and never cuts a character in half', () => {
    expect(shownValue('note', 'a\u0007b\nc').text).toBe('a b c')
    expect(shownValue('note', `${'a'.repeat(199)}\u{1F600}`).text).toBe('a'.repeat(199))
  })
})

describe('the entity table', () => {
  const scene = build(
    mapText([
      worldspawn([box([0, 0, 0], [64, 64, 64])], [['wad', 'C:/Users/ada/one.wad'], ['message', 'secret world']]),
      tbLayer('1', 'Layer', [['_tb_layer_hidden', '1']], [box([96, 0, 0], [128, 32, 32])]),
      tbGroup('2', 'Group'),
      point('monster_probe', '10 20 30', [['note', 'C:/Users/ada/secret.txt'], ['wad', 'C:/Users/ada/two.wad'], ['_tb_layer', '1']]),
      entity([['classname', 'func_door']], [box([128, 64, 0], [192, 128, 96]), box([192, 64, 0], [256, 96, 32])]),
      point('light', '1 2 3'),
      entity([['classname', 'trigger_relay']]),
      point('item_bad', 'nowhere'),
      point('weapon_far', '99999999 0 0'),
      point('info_player_start', '0 0 24', [['angle', '180']]),
      entity([['classname', 'func_ghost'], ['origin', '5 6 7']], ['{\npatchDef2\n{\nx\n( 3 3 0 0 0 )\n(\n)\n}\n}']),
    ]),
  )
  const t = scene.entities

  it('lists point and brush entities only, in file order: never the world, a layer or a group', () => {
    expect(names(t, [...t.entity.keys()])).toEqual(['monster_probe', 'func_door', 'light', 'trigger_relay', 'item_bad', 'weapon_far', 'info_player_start', 'func_ghost'])
    expect([...t.entity]).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
    expect([...t.rowOfEntity]).toEqual([-1, -1, -1, 0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('names the marker family in words, and says when it is a brush entity', () => {
    expect(familyText(t, rowOf(t, 'monster_probe'))).toBe('Point entity, monster marker')
    expect(familyText(t, rowOf(t, 'light'))).toBe('Point entity, light marker')
    expect(familyText(t, rowOf(t, 'weapon_far'))).toBe('Point entity, without a marker')
    expect(familyText(build(mapText([worldspawn(), point('ammo_shells', '0 0 0')])).entities, 0)).toBe('Point entity, item, weapon or ammo marker')
    expect(familyText(t, rowOf(t, 'info_player_start'))).toBe('Point entity, info marker, its arrow faces 180° (west)')
    // Without a usable origin there is no marker to name.
    expect(familyText(t, rowOf(t, 'item_bad'))).toBe('Point entity, without a marker')
    expect(familyText(t, rowOf(t, 'trigger_relay'))).toBe('Point entity, without a marker')
    expect(familyText(t, rowOf(t, 'func_door'))).toBe('Brush entity')
    expect(t.family[rowOf(t, 'monster_probe')]).toBe(MARKER_FAMILY.monster)
  })

  it('hides paths in every value, so that none crosses from the worker', () => {
    expect(pairsOf(t, 'monster_probe')).toMatchObject({ note: HIDDEN_PATH, wad: 'two.wad', classname: 'monster_probe', origin: '10 20 30' })
    const everything = JSON.stringify([t.classnames, t.pairs])
    expect(everything).not.toMatch(/ada|Users|secret world/)
  })

  it('gives a brush entity the box of its drawn brushes, a point entity its origin, and says when there is neither', () => {
    const door = rowOf(t, 'func_door')
    expect(t.target[door]).toBe(TARGET.bounds)
    const min = [...t.targetBox.subarray(door * 6, door * 6 + 3)]
    const max = [...t.targetBox.subarray(door * 6 + 3, door * 6 + 6)]
    // In viewer space north is -z: the low z end is the north end.
    expect(toQuake([min[0]!, min[1]!, max[2]!], scene.origin).map(Math.round)).toEqual([128, 64, 0])
    expect(toQuake([max[0]!, max[1]!, min[2]!], scene.origin).map(Math.round)).toEqual([256, 128, 96])
    const light = rowOf(t, 'light')
    expect(t.target[light]).toBe(TARGET.origin)
    expect(toQuake([...t.targetBox.subarray(light * 6, light * 6 + 3)], scene.origin).map(Math.round)).toEqual([1, 2, 3])
    // Its only content is a patch, which is not drawn: the origin is what is left.
    expect(t.target[rowOf(t, 'func_ghost')]).toBe(TARGET.origin)
  })

  it('has no Go to without geometry or a usable origin, and says why', () => {
    expect(noGoToReason(t, rowOf(t, 'light'))).toBeNull()
    expect(noGoToReason(t, rowOf(t, 'trigger_relay'))).toBe('it has no origin and no brushes')
    expect(noGoToReason(t, rowOf(t, 'item_bad'))).toBe('its origin is not three numbers within the map limits')
    expect(noGoToReason(t, rowOf(t, 'weapon_far'))).toBe('its origin is not three numbers within the map limits')
    const empty = build(mapText([worldspawn(), entity([['classname', 'func_flat']], ['{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) t 0 0 0 1 1\n}'])])).entities
    expect(noGoToReason(empty, 0)).toBe('none of its brushes are drawn and it has no origin')
  })

  it('moves its typed arrays out of the worker', () => {
    const list = transferListOf(scene)
    for (const array of [t.entity, t.classIndex, t.family, t.brush, t.facing, t.keyCount, t.pairStart, t.pairCut, t.target, t.targetBox, t.rowOfEntity]) expect(list).toContain(array.buffer)
  })

  it('shows at most 32 keys and 200 characters of a key or value, and says what is cut', () => {
    const props: Pair[] = [['classname', 'light'], ['k'.repeat(300), 'v'.repeat(300)]]
    for (let i = 0; i < 40; i++) props.push([`key${i}`, String(i)])
    const table = build(mapText([worldspawn(), entity(props)])).entities
    const got = entityDetails(table, 0)
    expect(got.pairs).toHaveLength(ENTITY_LIMITS.keys)
    expect(got.pairs[1]).toEqual({ key: 'k'.repeat(200), value: 'v'.repeat(200), keyCut: true, valueCut: true })
    expect(got.pairs[2]).toEqual({ key: 'key0', value: '0', keyCut: false, valueCut: false })
    expect(got.leftOut).toBe(42 - 32)
    expect(got.sizeCut).toBe(false)
  })

  it('cuts a classname and keeps only the last part of one that is a path', () => {
    const table = build(mapText([worldspawn(), entity([['classname', 'c'.repeat(250)]]), entity([['classname', 'C:/Users/ada/thing']])])).entities
    expect(names(table, [0, 1])).toEqual(['c'.repeat(200), 'thing'])
  })

  it('caps all the text that crosses, keeping every classname first, and says which entities lost keys', () => {
    expect(ENTITY_LIMITS.textBudget).toBe(8_000_000)
    const map = parseMap(utf8(mapText([worldspawn(), ...Array.from({ length: 50 }, (_, i) => entity([['classname', `thing_${i}`], ['note', 'n'.repeat(100)]]))])))
    const structure = mapStructure(map)
    const geometry = buildGeometry(map, structure)
    const table = buildEntityTable(map, structure, geometry, { textBudget: 2000 })
    expect(table.entity).toHaveLength(50)
    expect(names(table, [0, 49])).toEqual(['thing_0', 'thing_49'])
    const sent = table.classnames.reduce((n, c) => n + c.length + ENTITY_LIMITS.textCost, 0) + table.pairs.reduce((n, s) => n + s.length, 0) + (table.pairs.length / 2) * ENTITY_LIMITS.textCost
    expect(sent).toBeLessThanOrEqual(2000)
    expect(entityDetails(table, 0).sizeCut).toBe(false)
    expect(entityDetails(table, 49)).toMatchObject({ pairs: [], sizeCut: true, leftOut: 2 })
    expect(table.rowsCut).toBeGreaterThan(30)
    // An override can only make it smaller.
    expect(buildEntityTable(map, structure, geometry, { textBudget: 1e12 }).rowsCut).toBe(0)
  })
})

describe('hiding paths that something unseen stands before', () => {
  const unseen = [1, 0x7f, 0x200b, 0x202e, 0xfeff].map((code) => `x${String.fromCharCode(code)}/home/ada/thing`)
  it.each([...unseen, 'see `/home/ada/thing`'])('hides all of %j', (value) => {
    expect(shownValue('message', value)).toEqual({ text: HIDDEN_PATH, cut: false })
    expect(storedFreeText(value).text).toBeNull()
  })

  it('says a classname was left out, not that the entity has none', () => {
    const text = mapText([worldspawn([box([0, 0, 0], [64, 64, 16])]), point('a_rather_long_classname', '1 2 3'), point('another_long_classname', '4 5 6')])
    const map = parseMap(utf8(text))
    const structure = mapStructure(map)
    const table = buildEntityTable(map, structure, buildGeometry(map, structure), { textBudget: 20 })
    expect(table.rowsCut).toBe(2)
    expect(classnameOf(table, 0)).toBe('(classname left out: too much entity text)')
  })

  it('hides a path in the name of a layer', () => {
    const scene = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 16])]), tbLayer('1', 'C:/Users/ada/levels', [], [box([0, 0, 32], [16, 16, 48])])]))
    expect(scene.items.map((item) => item.name)).toEqual([HIDDEN_PATH])
  })
})

describe('an entity that is not drawn says so (UX/UI)', () => {
  const scene = () =>
    build(
      mapText([
        worldspawn([box([0, 0, 0], [64, 64, 16])]),
        entity([['classname', 'func_door']], [box([100, 0, 0], [132, 32, 32])]),
        entity([['classname', 'trigger_once']], [box([200, 0, 0], [232, 32, 32])]),
        entity([['classname', 'func_clip']], [box([300, 0, 0], [332, 32, 32], 'clip')]),
        entity([['classname', 'func_sky']], [box([400, 0, 0], [432, 32, 32], 'sky1')]),
        point('light', '1 2 3'),
        tbLayer('1', 'Kept back', [['_tb_layer_hidden', '1']]),
        entity([['classname', 'item_hidden'], ['origin', '1 2 3'], ['_tb_layer', '1']]),
      ]),
    )
  const filterOf = (s: ViewerScene, over: Partial<{ showTools: boolean; showSky: boolean; showMarkers: boolean }> = {}) => pickFilter(s, { ...view(s), showTools: false, showSky: true, ...over })
  const note = (s: ViewerScene, classname: string, over = {}) => notShown(s, rowOf(s.entities, classname), filterOf(s, over))

  it('says nothing about what is drawn', () => {
    const s = scene()
    for (const name of ['func_door', 'func_sky', 'light']) expect(note(s, name)).toBeNull()
    expect(note(s, 'trigger_once', { showTools: true })).toBeNull()
  })

  it.each<[string, object, string]>([
    ['trigger_once', {}, 'turn on Show trigger and tool brushes'],
    ['func_clip', {}, 'turn on Show trigger and tool brushes'],
    ['func_sky', { showSky: false }, 'turn on Show sky'],
    ['light', { showMarkers: false }, 'turn on Show point entity markers'],
    ['item_hidden', {}, 'turn on its layer or group'],
    ['item_hidden', { showMarkers: false }, 'turn on its layer or group and Show point entity markers'],
  ])('%s with %j: %s', (name, over, remedy) => {
    expect(note(scene(), name, over)).toEqual({ kind: 'off', remedy })
  })

  it('asks for both switches for sky faces of a trigger, which need both to be drawn', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 16])]), entity([['classname', 'trigger_once']], [box([100, 0, 0], [132, 32, 32], 'sky1')])]))
    const noteOf = (over: object) => notShown(s, rowOf(s.entities, 'trigger_once'), pickFilter(s, { ...view(s), showTools: false, showSky: true, ...over }))
    expect(noteOf({ showTools: true, showSky: true })).toBeNull()
    expect(noteOf({ showTools: true, showSky: false })).toEqual({ kind: 'off', remedy: 'turn on Show sky' })
    expect(noteOf({ showTools: false, showSky: true })).toEqual({ kind: 'off', remedy: 'turn on Show trigger and tool brushes' })
    expect(noteOf({ showTools: false, showSky: false })).toEqual({ kind: 'off', remedy: 'turn on Show trigger and tool brushes and Show sky' })
  })

  it('promises nothing for an entity that no switch or layer could draw', () => {
    const s = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 16])]), tbLayer('1', 'Kept back', [['_tb_layer_hidden', '1']]), entity([['classname', 'trigger_relay'], ['_tb_layer', '1']])]))
    expect(notShown(s, rowOf(s.entities, 'trigger_relay'), pickFilter(s, { ...view(s), showTools: false, showSky: true }))).toBeNull()
  })

  it('says which point entities are past the marker limit', () => {
    const s = scene()
    const row = rowOf(s.entities, 'light')
    const capped = { ...s, markers: { ...s.markers, entity: s.markers.entity.filter((e) => e !== s.entities.entity[row]) } }
    expect(notShown(capped, row, filterOf(s))).toEqual({ kind: 'no-marker' })
  })

  it('puts it in the row and in what Go to announces', () => {
    const s = scene()
    const html = renderToStaticMarkup(createElement(EntityPanel, { table: s.entities, notShown: (row: number) => notShown(s, row, filterOf(s)), onGoTo: () => {} }))
    expect(html).toContain('Not shown: turn on Show trigger and tool brushes.')
    expect(html).toContain('Hidden: its layer or group is switched off')
    expect(goToNote({ kind: 'off', remedy: 'turn on Show sky' })).toBe('It is not shown: turn on Show sky.')
    expect(goToNote({ kind: 'no-marker' })).toBe('It has no marker: the viewer draws at most 20,000.')
    expect(goToNote(null)).toBe('')
    expect(announceFly(SILENT, { type: 'goto', name: 'trigger_once', entered: false, note: 'It is not shown: turn on Show sky.' }).text).toBe('Looking at trigger_once. It is not shown: turn on Show sky.')
  })

  it('says the preview is paused when Go to has no picture', () => {
    expect(announceFly(SILENT, { type: 'unavailable' }).text).toBe('The preview is paused: use Reload preview.')
  })
})

describe('the count above the list, in one and in many (UX/UI)', () => {
  const first = (matches: number) => pageOf(Uint32Array.from({ length: matches }, (_, i) => i), 0)
  it.each<[number, number, string]>([
    [1, 7, '1 entity shown. 6 of 7 do not match the filter.'],
    [6, 7, '6 entities shown. 1 of 7 does not match the filter.'],
    [0, 7, 'No entity matches the filter.'],
    [51, 51, 'Showing 1 to 50 of 51 entities: 1 is on another page.'],
    [52, 52, 'Showing 1 to 50 of 52 entities: 2 are on other pages.'],
  ])('%d of %d', (matches, total, text) => {
    expect(listSummary(first(matches), matches, total)).toBe(text)
  })

  it('draws a page button that cannot be used as one', () => {
    const many = build(mapText([worldspawn([box([0, 0, 0], [64, 64, 16])]), ...Array.from({ length: 60 }, (_, i) => point('light', `${i} 0 0`))]))
    const html = renderToStaticMarkup(createElement(EntityPanel, { table: many.entities, notShown: () => null, onGoTo: () => {} }))
    const button = (id: string) => new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(html)![0]
    // Text and border only: fading the whole button would fade its focus ring too.
    expect(button('quake-entity-previous')).toContain('color:GrayText;border-color:GrayText;cursor:default')
    expect(button('quake-entity-previous')).not.toContain('opacity')
    expect(button('quake-entity-next')).not.toContain('GrayText')
  })
})

describe('the entity list', () => {
  const many = build(mapText([worldspawn(), ...Array.from({ length: 65_535 }, (_, i) => entity([['classname', i % 3 === 0 ? 'Monster_Army' : 'light']]))]))
  const t = many.entities
  const lower = lowerClassnames(t)

  it('lists as many as the parser allows', () => {
    expect(t.entity).toHaveLength(65_535)
    expect(t.classnames).toHaveLength(2)
    expect(t.rowsCut).toBe(0)
  })

  it('filters by classname text, ignoring case, over lower-case names made once', () => {
    expect(filterEntities(t, lower, '')).toHaveLength(65_535)
    expect(filterEntities(t, lower, '  ')).toHaveLength(65_535)
    expect(filterEntities(t, lower, 'monster_a')).toHaveLength(21_845)
    expect(filterEntities(t, lower, 'LIG')).toHaveLength(43_690)
    expect(filterEntities(t, lower, 'zzz')).toHaveLength(0)
    expect(lower).toEqual(['monster_army', 'light'])
  })

  it('filters the longest list quickly, many times over', () => {
    const started = performance.now()
    for (let i = 0; i < 100; i++) filterEntities(t, lower, i % 2 ? 'light' : 'm')
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('puts one page of rows in the document, however long the list', () => {
    const html = renderToStaticMarkup(createElement(EntityPanel, { table: t, notShown: () => null, onGoTo: () => {} }))
    expect(html.match(/data-testid="quake-entity"/g)).toHaveLength(ENTITY_PAGE)
    expect(html).toContain('Showing 1 to 50 of 65535 entities: 65485 are on other pages.')
  })

  it('shows markup in a classname as text', () => {
    const table = build(mapText([worldspawn(), entity([['classname', '<img src=x onerror=alert(1)>']])])).entities
    const html = renderToStaticMarkup(createElement(EntityPanel, { table, notShown: () => null, onGoTo: () => {} }))
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
  })

  it('renders one page at a time and says how many are not shown', () => {
    const rows = filterEntities(t, lower, 'light')
    const first = pageOf(rows, 0)
    expect(ENTITY_PAGE).toBe(50)
    expect(first).toMatchObject({ page: 0, pages: 874, from: 1, to: 50, notShown: 43_640 })
    expect(first.rows).toHaveLength(50)
    expect(first.rows[0]).toBe(1)
    const last = pageOf(rows, 873)
    expect(last).toMatchObject({ page: 873, from: 43_651, to: 43_690, notShown: 43_650 })
    expect(last.rows).toHaveLength(40)
    expect(pageOf(rows, 9999).page).toBe(873)
    expect(pageOf(rows, -3).page).toBe(0)
    expect(pageOf(new Uint32Array(0), 0)).toMatchObject({ page: 0, pages: 1, from: 0, to: 0, notShown: 0 })
  })
})

describe('Go to', () => {
  const angle = (pose: Pose, centre: readonly number[]) => {
    const to = new THREE.Vector3().fromArray(centre).sub(new THREE.Vector3().fromArray(pose.position)).normalize()
    return to.dot(new THREE.Vector3().fromArray(forwardOf(pose)))
  }

  it('stands south of a point, a little above, looking north and down at it', () => {
    const pose = goToPose([2, 1, -3], [2, 1, -3], 70)
    expect(pose.yaw).toBe(90)
    expect(pose.pitch).toBe(-GO_TO.pitchDown)
    expect(angle(pose, [2, 1, -3])).toBeCloseTo(1)
    // North is -z, so south of the target is a larger z.
    expect(pose.position[2]).toBeGreaterThan(-3)
    expect(pose.position[1]).toBeGreaterThan(1)
    const away = Math.hypot(pose.position[0] - 2, pose.position[1] - 1, pose.position[2] + 3) * VIEWER_UNIT
    expect(away).toBeCloseTo(0.3 * VIEWER_UNIT + GO_TO.clearUnits)
  })

  it.each<[string, [number, number, number], [number, number, number]]>([
    ['a door', [0, 0, 0], [4, 6, 1]],
    ['a flat floor', [-50, 0, -50], [50, 0.5, 50]],
    ['a map-sized brush', [-1000, -1000, -1000], [1000, 1000, 1000]],
  ])('stays outside %s, facing its middle, with all of it in view', (_, min, max) => {
    for (const fov of [50, 70, 100]) {
      const pose = goToPose(min, max, fov)
      const centre = min.map((v, a) => (v + max[a]!) / 2)
      expect(angle(pose, centre)).toBeCloseTo(1)
      expect(pose.position.some((v, a) => v < min[a]! || v > max[a]!), 'outside the box').toBe(true)
      const radius = Math.hypot(...max.map((v, a) => v - min[a]!)) / 2
      const distance = Math.hypot(...pose.position.map((v, a) => v - centre[a]!))
      expect(distance).toBeGreaterThanOrEqual(radius / Math.sin((fov * Math.PI) / 360) - 1e-9)
    }
  })

  it('gives a pose the viewer camera agrees with: the target is in the middle of the picture', () => {
    const scene = build(mapText([worldspawn([box([0, 0, 0], [512, 512, 16])]), point('light', '300 400 80')]))
    const row = rowOf(scene.entities, 'light')
    const pose = goToEntity(scene, row, pickFilter(scene, view(scene)), 70)!
    const camera = new THREE.PerspectiveCamera(70, 1.5, 0.1, 1000)
    applyPose(camera, pose)
    camera.updateMatrixWorld()
    const [x, y, z] = [300, 400, 80]
    const seen = new THREE.Vector3((x - scene.origin[0]) / VIEWER_UNIT, (z - scene.origin[2]) / VIEWER_UNIT, (scene.origin[1] - y) / VIEWER_UNIT).project(camera)
    expect(seen.x).toBeCloseTo(0)
    expect(seen.y).toBeCloseTo(0)
    expect(Math.abs(seen.z)).toBeLessThan(1)
    const map = toQuake(pose.position, scene.origin)
    expect(map[0]).toBeCloseTo(300)
    expect(map[1]).toBeLessThan(400)
  })

  it('takes another side when something stands in the way from the south', () => {
    // A wall just south of the light, between it and the first viewpoint.
    const scene = build(mapText([worldspawn([box([200, 350, 0], [400, 366, 256])]), point('light', '300 400 80')]))
    const pose = goToEntity(scene, 0, pickFilter(scene, view(scene)), 70)!
    expect(pose.yaw).not.toBe(90)
    const clear = build(mapText([worldspawn([box([200, 700, 0], [400, 716, 256])]), point('light', '300 400 80')]))
    expect(goToEntity(clear, 0, pickFilter(clear, view(clear)), 70)!.yaw).toBe(90)
  })

  it('takes the first side when every side is blocked, and the target itself blocks nothing', () => {
    const walls = [box([200, 350, 0], [400, 366, 256]), box([200, 434, 0], [400, 450, 256]), box([250, 300, 0], [266, 500, 256]), box([334, 300, 0], [350, 500, 256])]
    const shut = build(mapText([worldspawn(walls), point('light', '300 400 80')]))
    expect(goToEntity(shut, 0, pickFilter(shut, view(shut)), 70)!.yaw).toBe(90)
    const door = build(mapText([worldspawn(), entity([['classname', 'func_door']], [box([0, 0, 0], [64, 64, 64])])]))
    expect(goToEntity(door, 0, pickFilter(door, view(door)), 70)!.yaw).toBe(90)
  })

  it('looks at the wide side of a thin brush first, not along its edge', () => {
    const along = (min: Vec3, max: Vec3) => {
      const scene = build(mapText([worldspawn(), entity([['classname', 'func_door']], [box(min, max)])]))
      return goToEntity(scene, 0, pickFilter(scene, view(scene)), 70)!.yaw
    }
    // Thin from west to east: seen looking east. Thin from south to north: looking north.
    expect(along([400, 0, 0], [416, 320, 112])).toBe(0)
    expect(along([0, 400, 0], [320, 416, 112])).toBe(90)
  })

  it('answers null for an entity with nowhere to go', () => {
    const scene = build(mapText([worldspawn(), entity([['classname', 'trigger_relay']])]))
    expect(goToEntity(scene, 0, pickFilter(scene, view(scene)), 70)).toBeNull()
  })
})

describe('the crosshair readout', () => {
  const scene = build(
    mapText([
      worldspawn([box([-64, 256, -64], [64, 272, 64])], [['wad', 'C:/Users/ada/one.wad']]),
      tbLayer('1', 'Layer', [], [box([200, -64, -64], [216, 64, 64])]),
      point('light', '0 128 0'),
    ]),
  )
  const at = (yaw: number, from: Vec3 = [0, 0, 0]): Pose => ({
    position: [(from[0] - scene.origin[0]) / VIEWER_UNIT, (from[2] - scene.origin[2]) / VIEWER_UNIT, (scene.origin[1] - from[1]) / VIEWER_UNIT],
    yaw,
    pitch: 0,
  })

  it('says the entity, the world for brushes of the world, layers and groups, or nothing', () => {
    const filter = pickFilter(scene, view(scene))
    expect(readoutAt(scene, at(90), filter)).toBe(0)
    expect(scene.entities.entity[0]).toBe(2)
    expect(readoutAt(scene, at(90, [0, 160, 0]), filter)).toBe(READOUT.world)
    expect(readoutAt(scene, at(0), filter)).toBe(READOUT.world)
    expect(readoutAt(scene, at(270), filter)).toBe(READOUT.nothing)
  })

  describe('when it is worked out', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())
    const make = () => {
      const t = { now: 1000, under: 3, picks: 0, shown: [] as number[] }
      const readout = createReadout({
        pick: () => (t.picks++, t.under),
        show: (value) => void t.shown.push(value),
        now: () => t.now,
      })
      const pass = (ms: number) => {
        t.now += ms
        vi.advanceTimersByTime(ms)
      }
      return { t, readout, pass }
    }

    it('picks at once for the first frame, and then at most ten times a second', () => {
      const { t, readout, pass } = make()
      expect(READOUT.everyMs).toBe(100)
      // Two seconds of frames, 16 ms apart.
      for (let i = 0; i < 125; i++) {
        readout.frame()
        pass(16)
      }
      expect(t.picks).toBeGreaterThanOrEqual(15)
      expect(t.picks).toBeLessThanOrEqual(21)
    })

    it('runs no timer while the view is still, and picks once more for the last frame', () => {
      const { t, readout, pass } = make()
      readout.frame()
      expect(vi.getTimerCount()).toBe(0)
      pass(16)
      t.under = 7
      readout.frame()
      readout.frame()
      expect(vi.getTimerCount()).toBe(1)
      pass(100)
      expect([t.picks, vi.getTimerCount()]).toEqual([2, 0])
      expect(t.shown).toEqual([3, 7])
      pass(60_000)
      expect([t.picks, vi.getTimerCount()]).toEqual([2, 0])
    })

    it('shows only a change', () => {
      const { t, readout, pass } = make()
      for (let i = 0; i < 5; i++) {
        readout.frame()
        pass(200)
      }
      expect([t.picks, t.shown]).toEqual([5, [3]])
    })

    it('picks now on request, and forgets and stops on clear', () => {
      const { t, readout, pass } = make()
      readout.frame()
      pass(10)
      t.under = 9
      readout.frame()
      expect(readout.now()).toBe(9)
      expect([t.shown, vi.getTimerCount()]).toEqual([[3, 9], 0])
      readout.frame()
      readout.clear()
      expect([t.shown, vi.getTimerCount()]).toEqual([[3, 9, READOUT.nothing], 0])
      pass(500)
      expect(t.picks).toBe(2)
    })

    it('does nothing once disposed, and lets go of what it picked with', () => {
      const { t, readout, pass } = make()
      readout.frame()
      pass(10)
      readout.frame()
      readout.dispose()
      expect(vi.getTimerCount()).toBe(0)
      readout.frame()
      expect(readout.now()).toBe(READOUT.nothing)
      pass(500)
      expect([t.picks, t.shown]).toEqual([1, [3]])
    })
  })
})

describe('what the screen reader status says', () => {
  const say = (...events: FlyEvent[]) => events.reduce<Said>(announceFly, SILENT)
  const lost: FlyEvent = { type: 'suspended', suspended: true, mode: 'fly-paused' }

  it('says the mode', () => {
    expect(say({ type: 'mode', mode: 'fly-paused' }).text).toContain('Press Enter')
    expect(say({ type: 'mode', mode: 'orbit' }).text).toBe('Orbit view.')
  })

  it('is a new announcement each time, also with the same words: a second reset is spoken again', () => {
    const spawn: FlyEvent = { type: 'spawn', index: 0, count: 2, entered: false }
    const once = say(spawn)
    const twice = announceFly(once, spawn)
    expect(twice.text).toBe(once.text)
    expect(twice.text).toBe('At player start 1 of 2.')
    expect(twice.count).toBeGreaterThan(once.count)
  })

  it('after a lost graphics context, never says to press Enter: it does nothing until the reload', () => {
    const paused = say({ type: 'mode', mode: 'fly-paused' }, lost)
    expect(paused.text).toBe('')
    for (const event of [
      { type: 'mode', mode: 'fly-paused' },
      { type: 'mode', mode: 'fly-locked' },
      { type: 'spawn', index: 0, count: 1, entered: true },
      { type: 'goto', name: 'light', entered: true },
    ] as FlyEvent[]) {
      expect(announceFly(paused, event).text, event.type).not.toMatch(/Enter/)
    }
    const back = announceFly(paused, { type: 'suspended', suspended: false, mode: 'fly-paused' })
    expect(back.text).toContain('Press Enter')
  })

  it('says a refused capture, and takes it back when a new request starts', () => {
    const refused = say({ type: 'refused', refused: true })
    expect(refused.text).toContain('could not be captured')
    expect(announceFly(refused, { type: 'refused', refused: false }).text).toBe('')
    const other = say({ type: 'mode', mode: 'orbit' }, { type: 'refused', refused: false })
    expect(other.text).toBe('Orbit view.')
  })

  it('says where Go to went, and that the camera now flies when it was orbiting', () => {
    expect(say({ type: 'goto', name: 'func_door', entered: false }).text).toBe('Looking at func_door.')
    expect(say({ type: 'goto', name: 'func_door', entered: true }).text).toMatch(/^Fly camera, paused\..* Looking at func_door\.$/)
  })

  it('says that the camera is at a place picked on the overview: it looks level there, not at it', () => {
    expect(say({ type: 'place', entered: false }).text).toBe('At the place picked on the overview.')
    expect(say({ type: 'place', entered: true }).text).toMatch(/^Fly camera, paused\..* At the place picked on the overview\.$/)
  })

  it('says nothing for what changes often, and what is asked for', () => {
    const before = say({ type: 'mode', mode: 'orbit' })
    for (const event of [{ type: 'draw' }, { type: 'speed', speed: 2 }, { type: 'identify' }] as FlyEvent[]) expect(announceFly(before, event)).toBe(before)
    expect(sayText(before, 'Under the crosshair: light.')).toMatchObject({ text: 'Under the crosshair: light.', count: before.count + 1 })
  })
})

describe('what is said when asked for the crosshair', () => {
  const t = build(mapText([worldspawn(), point('light', '0 0 0')])).entities

  it('names the entity and where its keys are, the world, or nothing', () => {
    expect(crosshairText(t, 0)).toBe('Under the crosshair: light. Point entity, light marker. Its keys are listed beside the view.')
    expect(crosshairText(t, READOUT.world)).toBe('Under the crosshair: the world.')
    expect(crosshairText(t, READOUT.nothing)).toBe('Nothing under the crosshair.')
  })
})

// The packaged-app specs can only be run on a built app: what they expect is worked out here too.
describe('the gallery of the packaged-app specs', () => {
  const scene = build(galleryMap())
  const t = scene.entities
  const start: Pose = { position: [...scene.spawns[0]!.position], yaw: 90, pitch: 0 }
  start.position[1] += 22 / VIEWER_UNIT
  const facing = (yaw: number, showTools = false) => {
    const under = readoutAt(scene, { ...start, yaw }, pickFilter(scene, { ...view(scene), showTools }))
    return under === READOUT.world ? 'The world' : under === READOUT.nothing ? 'Nothing' : t.classnames[t.classIndex[under]!]
  }
  const rounded = (values: readonly number[]) => values.map((n) => (Math.round(n * 100) / 100 + 0).toFixed(2)).join(',')

  it('starts where the spec says', () => {
    expect(toQuake(start.position, scene.origin).map(Math.round)).toEqual([...GALLERY_EYE])
    expect(scene.notices).toEqual([])
  })

  it('has one thing on each side, the trigger hidden until the tool brushes are shown', () => {
    expect([90, 0, 180, 270].map((yaw) => facing(yaw))).toEqual(['monster_probe', 'func_door', 'The world', 'light'])
    expect(facing(270, true)).toBe('trigger_once')
  })

  it('still shows the door well off its middle, so that a turn can overshoot', () => {
    for (const yaw of [40, 20, 340, 320]) expect(facing(yaw), `yaw ${yaw}`).toBe('func_door')
  })

  it('lists seven entities, hides the paths, and has no Go to for the one with nowhere to go', () => {
    expect(names(t, [...t.entity.keys()])).toEqual(['info_player_start', 'monster_probe', 'func_door', 'trigger_once', 'light', 'item_hidden', 'trigger_relay'])
    expect(JSON.stringify(t.pairs)).not.toContain(GALLERY_SECRET)
    expect(names(t, [...t.entity.keys()].filter((row) => noGoToReason(t, row) !== null))).toEqual(['trigger_relay'])
    expect(pickFilter(scene, view(scene)).hidden[t.entity[rowOf(t, 'item_hidden')]!]).toBe(1)
  })

  it.each([
    ['monster_probe', GALLERY_GO_TO.monster],
    ['func_door', GALLERY_GO_TO.door],
  ])('Go to %s puts the camera where the spec expects it, looking at it', (classname, expected) => {
    const row = rowOf(t, classname)
    const pose = goToEntity(scene, row, pickFilter(scene, view(scene)), 70)!
    expect({ position: rounded(toQuake(pose.position, scene.origin)), yaw: pose.yaw.toFixed(2) }).toEqual(expected)
    expect(readoutAt(scene, pose, pickFilter(scene, view(scene)))).toBe(row)
  })
})
