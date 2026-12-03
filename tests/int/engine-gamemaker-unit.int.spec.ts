import { describe, expect, it, vi } from 'vitest'

import { gamemakerAnalyzer } from '@/analysis/gamemaker'
import type { FileDoc } from '@/analysis/types'
import { EngineParseError } from '@/engine/errors'
import { parseYy } from '@/engine/gamemaker/yy'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    return new TextEncoder().encode(files[p])
  })
  const openRead = vi.fn(async (id: string | number, range?: { start: number; end?: number }) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    const all = new TextEncoder().encode(files[p])
    const part = all.slice(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1)
    return new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(part)
        c.close()
      },
    })
  })
  const access = {
    readBytes,
    openRead,
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, readBytes, openRead, docOf, ids }
}

const OLD_SPRITE = `{
  "bboxMode": 0,
  "width": 32,
  "height": 16,
  "origin": 4,
  "frames": [
    {"compositeImage": {"FrameId": {"name": "f1", "path": "sprites/spr_a/spr_a.yy",}, "LayerId": null,}, "images": [], "name": "f1", "resourceType": "GMSpriteFrame",},
    {"compositeImage": {"FrameId": {"name": "f2", "path": "sprites/spr_a/spr_a.yy",}, "LayerId": null,}, "images": [], "name": "f2", "resourceType": "GMSpriteFrame",},
    {"compositeImage": {"FrameId": {"name": "f3", "path": "sprites/spr_a/spr_a.yy",}, "LayerId": null,}, "images": [], "name": "f3", "resourceType": "GMSpriteFrame",},
  ],
  "sequence": {"playbackSpeed": 12.0, "xorigin": 16, "yorigin": 8, "resourceType": "GMSequence",},
  "name": "spr_a",
  "resourceType": "GMSprite",
}
`
const NEW_SPRITE = `{
  "$GMSprite":"v2",
  "%Name":"spr_b",
  "width":8,
  "height":8,
  "frames":[
    {"$GMSpriteFrame":"","%Name":"g1","name":"g1","resourceType":"GMSpriteFrame",},
    {"$GMSpriteFrame":"","%Name":"g2","name":"g2","resourceType":"GMSpriteFrame",},
  ],
  "sequence":{"$GMSequence":"v1","playbackSpeed":30.0,"xorigin":0,"yorigin":0,},
  "name":"spr_b",
  "resourceType":"GMSprite",
}`

const files = {
  'g/sprites/spr_a/spr_a.yy': OLD_SPRITE,
  'g/sprites/spr_a/f1.png': 'p',
  'g/sprites/spr_a/f2.png': 'p',
  'g/sprites/spr_a/f3.png': 'p',
  'g/sprites/spr_b/spr_b.yy': NEW_SPRITE,
  'g/sprites/spr_b/g1.png': 'p',
  'g/rooms/room1/room1.yy': '{"$GMRoom":"v1","%Name":"room1","name":"room1","roomSettings":{"Width":1366,"Height":768,},"layers":[{"resourceType":"GMRInstanceLayer","instances":[{"name":"i1"},{"name":"i2"}],},{"resourceType":"GMRLayer","layers":[{"resourceType":"GMRBackgroundLayer"}],},],"resourceType":"GMRoom",}',
  'g/objects/obj_a/obj_a.yy':
    '{"spriteId":{"name":"spr_a","path":"sprites/spr_a/spr_a.yy",},"parentObjectId":null,"eventList":[{"eventType":0,"resourceType":"GMEvent"},{"eventType":3}],"name":"obj_a","resourceType":"GMObject",}',
  'g/obj_a_create.gml': 'x = 1;',
  'g/game.yyp':
    '{"resources":[{"id":{"name":"spr_a","path":"sprites/spr_a/spr_a.yy",},},{"id":{"name":"obj_a","path":"objects/obj_a/obj_a.yy",},},{"id":{"name":"room1","path":"rooms/room1/room1.yy",},},{"id":{"name":"s","path":"scripts/s/s.yy",},},],"name":"game","resourceType":"GMProject",}',
}

describe('parseYy', () => {
  it('accepts trailing commas and BOM', () => {
    expect(parseYy('﻿{"a":[1,2,],"b":{"c":null,},}')).toEqual({ a: [1, 2], b: { c: null } })
  })

  it('rejects what JSON rejects, comments and single quotes included', () => {
    const bad = ['', '{', '{"a":}', "{'a':1}", '{"a":NaN}', '{"a":1} x', '// c\n{}', '{"a":1e999}', '{"a":"\\q"}', '[1,,2]', '{"a" 1}', '"unterminated']
    for (const b of bad) expect(() => parseYy(b)).toThrow(EngineParseError)
  })

  it('refuses deep nesting without overflowing the stack', () => {
    expect(() => parseYy('['.repeat(100_000))).toThrow(EngineParseError)
    expect(() => parseYy('{"a":'.repeat(100_000))).toThrow(EngineParseError)
  })

  it('does not pollute prototypes', () => {
    parseYy('{"__proto__":{"x":1}}')
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })

  it('survives truncation and byte flips with EngineParseError only', () => {
    let seed = 11
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    for (let n = 0; n <= OLD_SPRITE.length; n += 2) {
      try {
        parseYy(OLD_SPRITE.slice(0, n))
      } catch (e) {
        expect(e).toBeInstanceOf(EngineParseError)
      }
    }
    for (let k = 0; k < 200; k++) {
      const chars = OLD_SPRITE.split('')
      for (let f = 0; f < 5; f++) chars[Math.floor(rnd() * chars.length)] = String.fromCharCode(Math.floor(rnd() * 128))
      try {
        parseYy(chars.join(''))
      } catch (e) {
        expect(e).toBeInstanceOf(EngineParseError)
      }
    }
  })
})

describe('gamemakerAnalyzer', () => {
  it('accepts yy and yyp only', () => {
    const { docOf } = fakeAccess(files)
    expect(gamemakerAnalyzer.accepts(docOf('g/game.yyp'))).toBe(true)
    expect(gamemakerAnalyzer.accepts(docOf('g/rooms/room1/room1.yy'))).toBe(true)
    expect(gamemakerAnalyzer.accepts(docOf('g/obj_a_create.gml'))).toBe(false)
  })

  it('reads an older-style sprite and resolves its 3 frames', async () => {
    const { access, docOf, ids } = fakeAccess(files)
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/sprites/spr_a/spr_a.yy'), access })
    expect(r.metadata).toMatchObject({ resourceType: 'sprite', name: 'spr_a', width: 32, height: 16, frames: 3, playbackSpeed: 12, origin: 4, xorigin: 16, yorigin: 8 })
    expect(r.metadata.frameFiles).toEqual([
      { ref: 'f1.png', fileRecordId: ids.get('g/sprites/spr_a/f1.png') },
      { ref: 'f2.png', fileRecordId: ids.get('g/sprites/spr_a/f2.png') },
      { ref: 'f3.png', fileRecordId: ids.get('g/sprites/spr_a/f3.png') },
    ])
    expect(r.tags).toEqual(['gamemaker', 'gm-sprite', 'animated'])
  })

  it('reads a newer-style sprite; a missing frame file stays null', async () => {
    const { access, docOf, ids } = fakeAccess(files)
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/sprites/spr_b/spr_b.yy'), access })
    expect(r.metadata).toMatchObject({ name: 'spr_b', frames: 2, playbackSpeed: 30 })
    expect(r.metadata.frameFiles).toEqual([
      { ref: 'g1.png', fileRecordId: ids.get('g/sprites/spr_b/g1.png') },
      { ref: 'g2.png', fileRecordId: null },
    ])
  })

  it('never resolves frame names that escape the folder', async () => {
    const evil = '{"name":"e","resourceType":"GMSprite","frames":[{"name":"../../secret"},{"name":"/abs"},{"name":"a\\\\b"},{"name":"c:d"}]}'
    const { access, docOf } = fakeAccess({ 'g/sprites/e/e.yy': evil, 'g/secret.png': 'x' })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/sprites/e/e.yy'), access })
    expect((r.metadata.frameFiles as { fileRecordId: unknown }[]).every((f) => f.fileRecordId === null)).toBe(true)
  })

  it('reads a room, an object and a project', async () => {
    const { access, docOf } = fakeAccess(files)
    const room = await gamemakerAnalyzer.analyze({ file: docOf('g/rooms/room1/room1.yy'), access })
    expect(room.metadata).toMatchObject({ resourceType: 'room', width: 1366, height: 768, layers: 3, instances: 2 })
    expect(room.tags).toEqual(['gamemaker', 'gm-room'])
    const obj = await gamemakerAnalyzer.analyze({ file: docOf('g/objects/obj_a/obj_a.yy'), access })
    expect(obj.metadata).toMatchObject({ resourceType: 'object', sprite: 'spr_a', parent: null, events: 2 })
    const proj = await gamemakerAnalyzer.analyze({ file: docOf('g/game.yyp'), access })
    expect(proj.metadata).toMatchObject({ resourceType: 'project', resources: { sprites: 1, objects: 1, rooms: 1, scripts: 1 } })
    expect(proj.tags).toEqual(['gamemaker', 'gm-project'])
  })

  it('never reads event code files', async () => {
    const { access, docOf, ids, readBytes } = fakeAccess(files)
    await gamemakerAnalyzer.analyze({ file: docOf('g/objects/obj_a/obj_a.yy'), access })
    expect(readBytes.mock.calls.map((c) => c[0])).toEqual([ids.get('g/objects/obj_a/obj_a.yy')])
  })

  it('reports unknown resource types as raw strings and rejects non-GameMaker JSON', async () => {
    const { access, docOf } = fakeAccess({ 'a.yy': '{"resourceType":"GMFoo","name":"f"}', 'b.yy': '{"hello":1}', 'c.yy': '{"resourceType":"GMSprite","width":"wide"}' })
    const a = await gamemakerAnalyzer.analyze({ file: docOf('a.yy'), access })
    expect(a.metadata).toMatchObject({ resourceType: 'GMFoo' })
    await expect(gamemakerAnalyzer.analyze({ file: docOf('b.yy'), access })).rejects.toBeInstanceOf(EngineParseError)
    await expect(gamemakerAnalyzer.analyze({ file: docOf('c.yy'), access })).rejects.toBeInstanceOf(EngineParseError)
  })
})

describe('review fixes (gamemaker)', () => {
  const sprite = (extra: string, frames = '[{"name":"f1"}]') => `{"resourceType":"GMSprite","name":"s","frames":${frames},"sequence":{${extra}}}`

  it('#7 caps name, sprite, parent and frame refs', async () => {
    const big = 'n'.repeat(5000)
    const obj = `{"resourceType":"GMObject","name":"${big}","spriteId":{"name":"${big}"},"parentObjectId":{"name":"${big}"},"eventList":[]}`
    const spr = sprite('', `[{"name":"${big}"}]`)
    const { access, docOf } = fakeAccess({ 'o.yy': obj, 's.yy': spr })
    const o = await gamemakerAnalyzer.analyze({ file: docOf('o.yy'), access })
    for (const k of ['name', 'sprite', 'parent']) expect((o.metadata[k] as string).length).toBeLessThanOrEqual(1024)
    expect(o.metadata.truncated).toBe(true)
    const s = await gamemakerAnalyzer.analyze({ file: docOf('s.yy'), access })
    expect((s.metadata.frameFiles as { ref: string }[])[0].ref.length).toBeLessThanOrEqual(1024)
    expect(s.metadata.truncated).toBe(true)
  })

  it('#8 stores playbackSpeedType raw next to playbackSpeed', async () => {
    const { access, docOf } = fakeAccess({ 's.yy': sprite('"playbackSpeed":15.0,"playbackSpeedType":1') })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('s.yy'), access })
    expect(r.metadata).toMatchObject({ playbackSpeed: 15, playbackSpeedType: 1 })
  })

  it('#9 degrades on odd frames instead of failing the file', async () => {
    const frames = '[{"name":"f1"},"oops",{"compositeImage":{"FrameId":"str"},"name":"bad"},5,{"name":"f2"}]'
    const { access, docOf } = fakeAccess({ 'g/s.yy': sprite('', frames), 'g/f1.png': 'p', 'g/f2.png': 'p' })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/s.yy'), access })
    expect(r.metadata).toMatchObject({ frames: 2, framesSkipped: 3 })
    expect((r.metadata.frameFiles as { ref: string }[]).map((f) => f.ref)).toEqual(['f1.png', 'f2.png'])
    expect(r.tags).toContain('animated')
  })

  it('#10 skips .yy files that are not JSON without reading them whole', async () => {
    const grammar = '%{\n#include <stdio.h>\n%}\n%token NUM\n%%\nexpr: NUM;\n%%\n'
    const { access, docOf, ids, readBytes, openRead } = fakeAccess({ 'g/parser.yy': grammar, 'g/ok.yy': '  \n{"resourceType":"GMFoo"}' })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/parser.yy'), access })
    expect(r.tags).toEqual([])
    expect(readBytes).not.toHaveBeenCalledWith(ids.get('g/parser.yy'), expect.anything())
    expect(openRead).toHaveBeenCalledWith(ids.get('g/parser.yy'), expect.objectContaining({ start: 0 }))
    const ok = await gamemakerAnalyzer.analyze({ file: docOf('g/ok.yy'), access })
    expect(ok.tags).toEqual(['gamemaker'])
  })

  it('#11 Windows device names and names ending in a dot or space stay unresolved', async () => {
    const frames = '[{"name":"CON"},{"name":"nul"},{"name":"a."},{"name":"b "},{"name":"ok"}]'
    const { access, docOf, ids } = fakeAccess({ 'g/s.yy': sprite('', frames), 'g/CON.png': 'p', 'g/nul.png': 'p', 'g/a..png': 'p', 'g/b .png': 'p', 'g/ok.png': 'p' })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g/s.yy'), access })
    expect((r.metadata.frameFiles as { fileRecordId: unknown }[]).map((f) => f.fileRecordId)).toEqual([null, null, null, null, ids.get('g/ok.png')])
  })

  it('#12 counts .yyp resources with backslash paths under the right folder', async () => {
    const bs = String.fromCharCode(92)
    const yyp = JSON.stringify({
      resourceType: 'GMProject',
      resources: [{ id: { path: ['sprites', 'a', 'a.yy'].join(bs) } }, { id: { path: 'sprites/b/b.yy' } }, { id: { path: ['rooms', 'r', 'r.yy'].join(bs) } }],
    })
    const { access, docOf } = fakeAccess({ 'g.yyp': yyp })
    const r = await gamemakerAnalyzer.analyze({ file: docOf('g.yyp'), access })
    expect(r.metadata.resources).toEqual({ sprites: 2, rooms: 1 })
  })
})

describe('display metadata (gamemaker)', () => {
  const analyze = async (path: string, text: string) => {
    const { access, docOf } = fakeAccess({ [path]: text })
    return (await gamemakerAnalyzer.analyze({ file: docOf(path), access })).metadata
  }

  it('stores the IDE folder from parent.path for sprites, objects and other resources', async () => {
    const parent = '"parent":{"name":"backgrounds","path":"folders/Sprites/tilesets/backgrounds.yy",},'
    expect((await analyze('g/sprites/s/s.yy', `{"$GMSprite":"v2","resourceType":"GMSprite","name":"s","frames":[],${parent}}`)).folder).toBe('Sprites/tilesets/backgrounds')
    expect((await analyze('g/sounds/m/m.yy', `{"$GMSound":"v2","resourceType":"GMSound","name":"m",${parent}}`)).folder).toBe('Sprites/tilesets/backgrounds')
    // A folder path that climbs out, or is not under folders/, is not stored.
    expect((await analyze('g/objects/o/o.yy', '{"resourceType":"GMObject","name":"o","parent":{"name":"x","path":"folders/../x.yy"}}')).folder).toBeUndefined()
    expect((await analyze('g/objects/o/o.yy', '{"resourceType":"GMObject","name":"o","parent":{"name":"x","path":"elsewhere/x.yy"}}')).folder).toBeUndefined()
  })

  it('stores an object’s sprite and parent paths, mask and event list (numbers only)', async () => {
    const m = await analyze(
      'g/objects/o/o.yy',
      `{"$GMObject":"","resourceType":"GMObject","name":"o","spriteId":{"name":"s_a","path":"sprites/s_a/s_a.yy",},"parentObjectId":{"name":"o_p","path":"objects/o_p/o_p.yy",},"spriteMaskId":{"name":"s_mask","path":"sprites/s_mask/s_mask.yy",},"eventList":[{"eventType":0,"eventNum":0,"collisionObjectId":null,},{"eventType":4,"eventNum":0,"collisionObjectId":{"name":"o_wall","path":"objects/o_wall/o_wall.yy",},},{"eventType":"x"},],}`,
    )
    expect(m).toMatchObject({ sprite: 's_a', spritePath: 'sprites/s_a/s_a.yy', parent: 'o_p', parentPath: 'objects/o_p/o_p.yy', mask: 's_mask', events: 3 })
    expect(m.eventList).toEqual([{ type: 0, num: 0 }, { type: 4, num: 0, collision: 'o_wall' }])
  })

  it('counts room layer kinds and the objects a room places, nested layers included', async () => {
    const inst = (n: string) => `{"objectId":{"name":"${n}","path":"objects/${n}/${n}.yy",},"x":0,"y":0,}`
    const m = await analyze(
      'g/rooms/r/r.yy',
      `{"$GMRoom":"v1","resourceType":"GMRoom","name":"r","roomSettings":{"Width":320,"Height":180,},"layers":[{"resourceType":"GMRInstanceLayer","instances":[${inst('o_a')},${inst('o_a')},${inst('o_b')}],"layers":[],},{"resourceType":"GMRLayerFolder","layers":[{"resourceType":"GMRBackgroundLayer",},{"resourceType":"GMRInstanceLayer","instances":[${inst('o_b')}],}]},],}`,
    )
    expect(m).toMatchObject({ width: 320, height: 180, layers: 4, instances: 4 })
    expect(m.layerKinds).toEqual({ Instance: 2, LayerFolder: 1, Background: 1 })
    expect(m.objectsUsed).toEqual([
      { name: 'o_a', path: 'objects/o_a/o_a.yy', count: 2 },
      { name: 'o_b', path: 'objects/o_b/o_b.yy', count: 2 },
    ])
  })

  it('stores the IDE version of a project', async () => {
    expect((await analyze('g.yyp', '{"$GMProject":"v1","resourceType":"GMProject","name":"g","MetaData":{"IDEVersion":"2026.0.0.16",},"resources":[],}')).ideVersion).toBe('2026.0.0.16')
  })
})

describe('references (gamemaker)', () => {
  const run = async (path: string, text: string) => {
    const { access, docOf } = fakeAccess({ [path]: text })
    return gamemakerAnalyzer.analyze({ file: docOf(path), access })
  }

  it('an object refers to its sprite, mask, parent and collision targets, in the same source folder', async () => {
    const r = await run(
      'src/Game.yyp/objects/o/o.yy',
      `{"$GMObject":"","resourceType":"GMObject","name":"o","spriteId":{"name":"s_a","path":"sprites/s_a/s_a.yy",},"spriteMaskId":{"name":"s_m","path":"sprites/s_m/s_m.yy",},"parentObjectId":{"name":"o_p","path":"objects/o_p/o_p.yy",},"eventList":[{"eventType":4,"eventNum":0,"collisionObjectId":{"name":"o_w","path":"objects/o_w/o_w.yy",},},{"eventType":4,"eventNum":0,"collisionObjectId":{"name":"o_w","path":"objects/o_w/o_w.yy",},},],}`,
    )
    expect(r.references).toEqual([
      { kind: 'sprite', targetPath: 'src/Game.yyp/sprites/s_a/s_a.yy' },
      { kind: 'mask', targetPath: 'src/Game.yyp/sprites/s_m/s_m.yy' },
      { kind: 'parent-object', targetPath: 'src/Game.yyp/objects/o_p/o_p.yy' },
      { kind: 'collision', targetPath: 'src/Game.yyp/objects/o_w/o_w.yy' },
    ])
  })

  it('a room refers to each object once, plus background sprites and tilesets; null references are skipped', async () => {
    const inst = (n: string) => `{"objectId":{"name":"${n}","path":"objects/${n}/${n}.yy",},}`
    const r = await run(
      'g/rooms/r/r.yy',
      `{"resourceType":"GMRoom","name":"r","layers":[{"resourceType":"GMRInstanceLayer","instances":[${inst('o_a')},${inst('o_a')},${inst('o_b')}],},{"resourceType":"GMRBackgroundLayer","spriteId":{"name":"bg","path":"sprites/bg/bg.yy",},},{"resourceType":"GMRBackgroundLayer","spriteId":null,},{"resourceType":"GMRTileLayer","tilesetId":{"name":"t","path":"tilesets/t/t.yy",},},],}`,
    )
    expect(r.references).toEqual([
      { kind: 'instance', targetPath: 'g/objects/o_a/o_a.yy' },
      { kind: 'instance', targetPath: 'g/objects/o_b/o_b.yy' },
      { kind: 'background', targetPath: 'g/sprites/bg/bg.yy' },
      { kind: 'tileset', targetPath: 'g/tilesets/t/t.yy' },
    ])
  })

  it('refuses reference paths that leave the project, and returns an empty list for other resources', async () => {
    const r = await run('g/objects/o/o.yy', '{"resourceType":"GMObject","name":"o","spriteId":{"name":"x","path":"../../etc/x.yy"},"parentObjectId":{"name":"y","path":"C:/y.yy"}}')
    expect(r.references).toEqual([])
    expect((await run('g/sprites/s/s.yy', '{"resourceType":"GMSprite","name":"s","frames":[]}')).references).toEqual([])
  })
})

describe('IDE root and odd parents (gamemaker)', () => {
  const folderOf = async (parentPath: string) => {
    const path = 'g/sprites/s/s.yy'
    const { access, docOf } = fakeAccess({ [path]: `{"resourceType":"GMSprite","name":"s","frames":[],"parent":{"name":"x","path":${JSON.stringify(parentPath)}}}` })
    return (await gamemakerAnalyzer.analyze({ file: docOf(path), access })).metadata.folder
  }
  it('treats the project file as the parent of a resource at the IDE root', async () => {
    expect(await folderOf('Game.yyp')).toBe('')
    expect(await folderOf('My Game (2).yyp')).toBe('')
  })
  it('refuses any other parent that is not under folders/', async () => {
    for (const bad of ['../Game.yyp', 'a/Game.yyp', '/Game.yyp', 'C:/Game.yyp', 'Game.yy', '.yyp', 'Game.yyp/../x', 'folders/../Game.yyp']) expect(await folderOf(bad), bad).toBeUndefined()
  })
})
