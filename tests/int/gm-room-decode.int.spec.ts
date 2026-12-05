/**
 * Unit tests for GameMaker room decoding (RLE + uncompressed tiles, bitflags, nested layers, depth
 * sorting, decompression-bomb protection) and pure path/curve/colour helpers.
 */
import { describe, expect, it } from 'vitest'

import { evalGmCurve } from '@/components/preview/gamemaker/GmCurveViewer'
import { sampleGmPath } from '@/components/preview/gamemaker/GmPathViewer'
import { EngineParseError } from '@/engine/errors'
import { gmAbgrToCss, gmAbgrToRgba } from '@/engine/gamemaker/helpers'
import { decodeRoomForRender, decodeTileCell, decodeTileData, MAX_ROOM_TILES } from '@/engine/gamemaker/roomDecode'

describe('decodeTileCell', () => {
  it('unpacks tile index and mirror/flip/rotate bitflags', () => {
    expect(decodeTileCell(0)).toEqual({ index: 0, mirror: false, flip: false, rotate: false })
    expect(decodeTileCell(42)).toEqual({ index: 42, mirror: false, flip: false, rotate: false })
    const raw = 17 | 0x10000000 | 0x20000000 | 0x40000000
    expect(decodeTileCell(raw)).toEqual({ index: 17, mirror: true, flip: true, rotate: true })
  })
})

describe('decodeTileData', () => {
  it('reads uncompressed TileSerialiseData', () => {
    const r = decodeTileData({ SerialiseWidth: 3, SerialiseHeight: 2, TileSerialiseData: [1, 0, 2, 3, 4, 5] })
    expect(r.cols).toBe(3)
    expect(r.rows).toBe(2)
    expect([...r.data]).toEqual([1, 0, 2, 3, 4, 5])
  })

  it('decompresses GameMaker RLE TileCompressedData (repeat and literal runs)', () => {
    // -3, 7 -> [7, 7, 7]; +2, 1, 2 -> [1, 2]; -1, 9 -> [9]
    const r = decodeTileData({ SerialiseWidth: 3, SerialiseHeight: 2, TileCompressedData: [-3, 7, 2, 1, 2, -1, 9] })
    expect([...r.data]).toEqual([7, 7, 7, 1, 2, 9])
  })

  it('refuses decompression bombs and malformed runs with EngineParseError', () => {
    expect(() => decodeTileData({ SerialiseWidth: 5000, SerialiseHeight: 5000, TileCompressedData: [-1, 0] })).toThrow(EngineParseError)
    expect(5000 * 5000).toBeGreaterThan(MAX_ROOM_TILES)
    expect(() => decodeTileData({ SerialiseWidth: 2, SerialiseHeight: 2, TileCompressedData: [-10, 1] })).toThrow(EngineParseError)
    expect(() => decodeTileData({ SerialiseWidth: 2, SerialiseHeight: 2, TileCompressedData: [5, 1, 2] })).toThrow(EngineParseError)
    expect(() => decodeTileData({ SerialiseWidth: 2, SerialiseHeight: 2, TileCompressedData: [0, 1] })).toThrow(EngineParseError)
  })
})

describe('decodeRoomForRender', () => {
  it('decodes modern $GMR* layers without resourceType, flattens nested folders, and sorts back-to-front by depth', () => {
    const json = JSON.stringify({
      $GMRoom: 'v1',
      '%Name': 'rm_test',
      roomSettings: { Width: 640, Height: 360 },
      viewSettings: { enableViews: true },
      views: [{ visible: true, xview: 0, yview: 0, wview: 320, hview: 180 }],
      layers: [
        {
          $GMRInstanceLayer: '',
          '%Name': 'Instances',
          depth: 100,
          visible: true,
          instances: [
            {
              $GMRInstance: '',
              '%Name': 'inst_1',
              objectId: { name: 'obj_hero', path: 'objects/obj_hero/obj_hero.yy' },
              x: 64,
              y: 80,
              scaleX: 2,
              scaleY: 2,
              rotation: 15,
              creationCodeFile: 'rooms/rm_test/InstanceCreationCode_inst_1.gml',
            },
          ],
        },
        {
          $GMRLayer: '',
          '%Name': 'HiddenGroup',
          visible: false,
          x: 10,
          y: 20,
          layers: [
            {
              $GMRTileLayer: '',
              '%Name': 'Tiles_1',
              depth: 200,
              visible: true,
              tilesetId: { name: 'ts_world', path: 'tilesets/ts_world/ts_world.yy' },
              tiles: { SerialiseWidth: 2, SerialiseHeight: 2, TileCompressedData: [-2, 1, 2, 3, 4] },
            },
          ],
        },
        {
          $GMRBackgroundLayer: '',
          '%Name': 'Background',
          depth: 500,
          visible: true,
          colour: 0xff332211,
          htiled: true,
          vtiled: false,
          stretch: false,
          spriteId: { name: 'spr_sky', path: 'sprites/spr_sky/spr_sky.yy' },
        },
        {
          $GMRAssetLayer: '',
          '%Name': 'Decals',
          depth: 150,
          visible: true,
          assets: [
            {
              $GMRSpriteGraphic: '',
              '%Name': 'g_tree',
              spriteId: { name: 'spr_tree', path: 'sprites/spr_tree/spr_tree.yy' },
              x: 120,
              y: 200,
              scaleX: 1,
              scaleY: 1,
              angle: 0,
            },
          ],
        },
      ],
    })

    const room = decodeRoomForRender(json)
    expect(room.name).toBe('rm_test')
    expect(room.width).toBe(640)
    expect(room.height).toBe(360)
    expect(room.views).toEqual([{ visible: true, xview: 0, yview: 0, wview: 320, hview: 180 }])
    // Back-to-front: depth 500 -> 200 -> 150 -> 100
    expect(room.layers.map((l) => [l.name, l.kind, l.depth, l.visible])).toEqual([
      ['Background', 'Background', 500, true],
      ['Tiles_1', 'Tile', 200, false], // inherits hidden parent folder
      ['Decals', 'Asset', 150, true],
      ['Instances', 'Instance', 100, true],
    ])
    const tileLayer = room.layers[1]!
    expect(tileLayer.kind === 'Tile' ? [...tileLayer.data] : []).toEqual([1, 1, 3, 4])
    expect(tileLayer.x).toBe(10)
    expect(tileLayer.y).toBe(20)
    const instLayer = room.layers[3]!
    expect(instLayer.kind === 'Instance' ? instLayer.instances[0] : null).toMatchObject({
      name: 'inst_1',
      objectName: 'obj_hero',
      objectPath: 'objects/obj_hero/obj_hero.yy',
      x: 64,
      y: 80,
      hasCreationCode: true,
    })
  })

  it('rejects non-room or zero-dimension rooms', () => {
    expect(() => decodeRoomForRender('{"resourceType":"GMSprite","name":"s"}')).toThrow(EngineParseError)
    expect(() => decodeRoomForRender('{"resourceType":"GMRoom","roomSettings":{"Width":0,"Height":100}}')).toThrow(EngineParseError)
  })
})

describe('GameMaker colour, path, and curve helpers', () => {
  it('converts GameMaker ABGR integers to RGBA and CSS strings', () => {
    expect(gmAbgrToRgba(0x80332211)).toEqual({ r: 0x11, g: 0x22, b: 0x33, a: 0x80 })
    expect(gmAbgrToCss(0xff0080ff)).toBe('rgb(255, 128, 0)')
  })

  it('samples straight and smooth paths cleanly', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]
    expect(sampleGmPath(pts, false, false, 4)).toHaveLength(3)
    expect(sampleGmPath(pts, true, false, 4)).toHaveLength(4)
    expect(sampleGmPath(pts, false, true, 4).length).toBeGreaterThan(3)
    expect(sampleGmPath(pts, true, true, 4).length).toBeGreaterThan(6)
  })

  it('evaluates linear and smooth animation curves', () => {
    const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 0 }]
    expect(evalGmCurve(pts, 0, 0)).toBe(0)
    expect(evalGmCurve(pts, 0.25, 0)).toBeCloseTo(0.5)
    expect(evalGmCurve(pts, 0.5, 0)).toBe(1)
    expect(evalGmCurve(pts, 0.5, 1)).toBeCloseTo(1)
    expect(evalGmCurve(pts, 1, 1)).toBeCloseTo(0)
  })
})
