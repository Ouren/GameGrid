/** The plain-words side of the GameMaker file page: labels and project-path resolution. Pure, no database. */
import { describe, expect, it } from 'vitest'

import { gmEventText, gmIdeTreePaths, gmOriginText, gmResolveProjectPath, gmSpeedText } from '@/lib/gamemakerView'
import { describeGameMakerView } from '@/model/gamemakerView'

describe('gamemaker view labels', () => {
  it('names the origin and shows the stored pixel position', () => {
    expect(gmOriginText(4, 32, 16)).toBe('Centre (32, 16)')
    expect(gmOriginText(9, 3, 4)).toBe('Custom (3, 4)')
    expect(gmOriginText(undefined, 1, 2)).toBe('(1, 2)')
    expect(gmOriginText(99, undefined, undefined)).toBeNull()
  })

  it('says frames per second only for type 0 and claims no rate for frames per game step', () => {
    expect(gmSpeedText(30, 0)).toBe('30 frames per second')
    expect(gmSpeedText(1, 1)).toBe('One image per game step')
    expect(gmSpeedText(0.5, 1)).toBe('0.5 images per game step')
    expect(gmSpeedText(12, undefined)).toBe('12')
    expect(gmSpeedText('x', 0)).toBeNull()
  })

  it('names the events it is sure of and falls back for the rest', () => {
    expect(gmEventText({ type: 0, num: 0 })).toBe('Create')
    expect(gmEventText({ type: 3, num: 1 })).toBe('Begin step')
    expect(gmEventText({ type: 3, num: 0 })).toBe('Step')
    expect(gmEventText({ type: 2, num: 3 })).toBe('Alarm 3')
    expect(gmEventText({ type: 4, num: 0, collision: 'o_wall' })).toBe('Collision with o_wall')
    expect(gmEventText({ type: 12, num: 0 })).toBe('Clean up')
    expect(gmEventText({ type: 7, num: 4 })).toBe('Room start')
    expect(gmEventText({ type: 7, num: 12 })).toBe('User event 2')
    expect(gmEventText({ type: 9, num: 32 })).toBe('Key press 32')
    expect(gmEventText({ type: 99, num: 0 })).toBe('Event 99')
  })

  it('resolves a project path next to the resource, and refuses anything that leaves the project', () => {
    const own = 'games/bnb/Game.yyp/objects/o_a/o_a.yy'
    expect(gmResolveProjectPath(own, 'sprites/s_a/s_a.yy')).toBe('games/bnb/Game.yyp/sprites/s_a/s_a.yy')
    expect(gmResolveProjectPath('objects/o_a/o_a.yy', 'sprites/s/s.yy')).toBe('sprites/s/s.yy')
    for (const bad of ['../x.yy', 'a/../../x.yy', '/abs/x.yy', 'C:/x.yy', 'a\\b.yy', '', 'a//b.yy', 5, null]) expect(gmResolveProjectPath(own, bad), String(bad)).toBeNull()
    expect(gmResolveProjectPath('o.yy', 'sprites/s/s.yy')).toBeNull()
  })
})

describe('gamemaker view: event names and the IDE tree', () => {
  it('names the draw events by number and shows unknown numbers as events', () => {
    const t = (num: number) => gmEventText({ type: 8, num })
    expect([0, 64, 65, 72, 73, 74, 75, 76, 77].map(t)).toEqual(['Draw', 'Draw GUI', 'Window resize', 'Draw begin', 'Draw end', 'Draw GUI begin', 'Draw GUI end', 'Pre-draw', 'Post-draw'])
    expect(t(99)).toBe('Event 8 (99)')
    expect(gmEventText({ type: 3, num: 7 })).toBe('Step')
  })

  it('looks nothing up on plain objects: odd numbers and names never reach Object.prototype', () => {
    for (const type of [Number.NaN, -1, 0.5, 1e9]) expect(typeof gmEventText({ type, num: 0 })).toBe('string')
    expect(gmEventText({ type: 4, num: 0, collision: '__proto__' })).toBe('Collision with __proto__')
  })

  const row = (id: number, relPath: string, sourceId = 's') => ({ id, sourceId, relPath })
  it('moves a resource folder under its IDE folder: the .yy into the folder, the rest under <name>/', () => {
    const rows = [row(1, 'p/sounds/snd/snd.yy'), row(2, 'p/sounds/snd/snd'), row(3, 'p/sprites/s/layers/g/g.png'), row(4, 'p/sprites/s/s.yy'), row(5, 'p/options/main/options_main.yy'), row(6, 'p/Game.yyp'), row(7, 'p/datafiles/a.txt')]
    const m = gmIdeTreePaths(rows, new Map([[1, 'Sounds/music'], [4, 'Sprites']]))
    expect(m.get(1)).toBe('p/Sounds/music/snd.yy')
    expect(m.get(2)).toBe('p/Sounds/music/snd/snd')
    expect(m.get(3)).toBe('p/Sprites/s/layers/g/g.png')
    expect(m.get(4)).toBe('p/Sprites/s.yy')
    for (const id of [5, 6, 7]) expect(m.has(id), String(id)).toBe(false) // no analysis, or not in a resource: disk path
  })

  it('puts a resource at the IDE root in the project folder', () => {
    const m = gmIdeTreePaths([row(1, 'p/rooms/r/r.yy'), row(2, 'r/rooms/x/x.yy')], new Map([[1, ''], [2, '']]))
    expect(m.get(1)).toBe('p/r.yy')
    expect(m.get(2)).toBe('r/x.yy')
  })

  it('keeps sources apart and ignores a folder with no matching .yy name', () => {
    const rows = [row(1, 'p/sounds/a/a.yy', 's'), row(2, 'p/sounds/a/a', 't'), row(3, 'p/sounds/b/other.yy', 's')]
    const m = gmIdeTreePaths(rows, new Map([[1, 'Sounds'], [3, 'Sounds']]))
    expect(m.get(1)).toBe('p/Sounds/a.yy')
    expect(m.has(2)).toBe(false) // another source's file is not in this resource's folder
    expect(m.has(3)).toBe(false) // not <name>/<name>.yy
  })
})

const OWN = 'p/objects/o_a/o_a.yy'

describe('describeGameMakerView: facts only, no links', () => {
  it('says "No sprite" and "No parent" as facts, and has no link sections for an object', () => {
    const v = describeGameMakerView(OWN, { resourceType: 'object', events: 1, eventList: [{ type: 0, num: 0 }] })!
    expect(v.facts).toEqual([{ label: 'Sprite', value: 'No sprite' }, { label: 'Parent object', value: 'No parent' }])
    expect(v.sections.map((s) => s.heading)).toEqual(['Events (1)'])
    const linked = describeGameMakerView(OWN, { resourceType: 'object', sprite: 's_a', spritePath: 'sprites/s_a/s_a.yy', parent: 'o_b', parentPath: 'objects/o_b/o_b.yy', mask: 's_m', maskPath: 'sprites/s_m/s_m.yy', events: 0 })!
    expect(linked.facts).toEqual([])
    expect(linked.sections.map((s) => s.heading)).toEqual(['Events (0)'])
  })

  it('counts a room in a fact line and notes a cut-short list', () => {
    const base = { resourceType: 'room', width: 8, height: 4, instances: 5, layers: 2, objectsUsed: [{ name: 'o_a', path: 'objects/o_a/o_a.yy', count: 5 }] }
    const v = describeGameMakerView(OWN, base)!
    expect(v.facts.find((f) => f.label === 'Instances')?.value).toBe('5 instances of 1 object')
    expect(v.sections).toEqual([])
    expect(v.notes).toEqual([])
    const cut = describeGameMakerView(OWN, { ...base, objectsTruncated: true })!
    expect(cut.facts.find((f) => f.label === 'Instances')?.value).toBe('5 instances of more than 1 object')
    expect(cut.notes).toEqual(['GameGrid stopped at 500 different objects in this room, so more are placed than are counted or listed.'])
  })

  it('keeps a name as a plain fact when its path cannot be resolved (a source added at the objects folder)', () => {
    const data = { resourceType: 'object', sprite: 's_a', spritePath: 'sprites/s_a/s_a.yy', parent: 'o_b', parentPath: 'objects/o_b/o_b.yy', mask: 's_m', maskPath: 'sprites/s_m/s_m.yy', events: 0 }
    const v = describeGameMakerView('o_a/o_a.yy', data)!
    expect(v.facts).toEqual([{ label: 'Sprite', value: 's_a' }, { label: 'Parent object', value: 'o_b' }, { label: 'Collision mask', value: 's_m' }])
    for (const bad of ['', '/abs/x.yy', '../x.yy']) expect(describeGameMakerView(OWN, { ...data, spritePath: bad })!.facts[0]).toEqual({ label: 'Sprite', value: 's_a' })
  })

  it('lists a room object without a usable path as text with its count', () => {
    const v = describeGameMakerView('r.yy', { resourceType: 'room', instances: 4, layers: 1, objectsUsed: [{ name: 'o_a', path: 'objects/o_a/o_a.yy', count: 3 }, { name: 'o_b', path: null, count: 1 }] })!
    expect(v.sections).toEqual([{ heading: 'Objects without a usable path (2)', items: ['o_a ×3', 'o_b ×1'] }])
    const ok = describeGameMakerView('p/rooms/r/r.yy', { resourceType: 'room', instances: 4, layers: 1, objectsUsed: [{ name: 'o_a', path: 'objects/o_a/o_a.yy', count: 3 }, { name: 'o_b', path: null, count: 1 }] })!
    expect(ok.sections[0]!.items).toEqual(['o_b ×1'])
  })
})
