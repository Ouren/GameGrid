/**
 * The viewer fixture for the packaged-app specs, all written by us: a closed room with a floor
 * picture of four differently coloured quarters under textures/, a pillar in a second layer, a light,
 * a player start and one texture that does not exist. And a second map with no player start. No game
 * files.
 */
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'

import { boxPoints, entity, faceLine, mapText, point, tbLayer, worldspawn, boxBrush, type Vec3 } from './fixturesQuake'

type Rgb = [number, number, number]

/**
 * The floor picture's quarters, as seen in an image editor. On the floor, the top of the picture is
 * north and its left is west, so the preview's first view (from the south, north up) shows them in
 * these same places. A mirrored level or a flipped texture moves them.
 */
export const FLOOR_COLOURS = {
  topLeft: [255, 0, 0] as Rgb,
  topRight: [0, 190, 0] as Rgb,
  bottomLeft: [0, 0, 255] as Rgb,
  bottomRight: [230, 210, 0] as Rgb,
}
/** The pillar of the second layer. */
export const PILLAR_COLOUR: Rgb = [0, 220, 220]

export const ROOM_MAP = 'maps/room.map'
export const BROKEN_MAP = 'maps/broken.map'
/** No player start: the preview opens it in orbit. */
export const OPEN_MAP = 'maps/open.map'
/** The room map's player start, with the eye 22 units up, in map units. It looks north (+Y). */
export const ROOM_EYE: Vec3 = [192, 128, 62]
export const PILLAR_LAYER = 'Pillar layer'

/** An axis-aligned box whose top face has its own texture and alignment: one picture over 256 units. */
function floorBrush(min: Vec3, max: Vec3): string {
  const lines = boxPoints(min, max).map((points, face) =>
    // Face 4 is the top (+z). U runs east and V south, so row 0 of the picture is the north edge.
    face === 4 ? `${points.map(point).join(' ')} floor [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 4 4` : faceLine(points, '__TB_empty'),
  )
  return `{\n${lines.join('\n')}\n}`
}

export function roomMap(): string {
  const wall = (min: Vec3, max: Vec3) => boxBrush({ min, max, texture: '__TB_empty' })
  return mapText([
    worldspawn(
      [
        floorBrush([0, 0, 0], [256, 256, 16]),
        wall([-16, -16, 0], [0, 272, 96]),
        wall([256, -16, 0], [272, 272, 96]),
        wall([0, -16, 0], [256, 0, 96]),
        wall([0, 256, 0], [256, 272, 96]),
        // The roof: without the ceiling cut it hides everything inside.
        wall([-16, -16, 96], [272, 272, 112]),
        boxBrush({ min: [8, 232, 16], max: [24, 248, 32], texture: 'nothere' }),
      ],
      [['wad', 'unused.wad']],
    ),
    tbLayer('1', PILLAR_LAYER, [], [boxBrush({ min: [104, 104, 16], max: [152, 152, 64], texture: 'pillar' })]),
    entity([['classname', 'light'], ['origin', '64 128 56']]),
    entity([['classname', 'info_player_start'], ['origin', '192 128 40'], ['angle', '90']]),
  ])
}

/** A floor, one wall and a light, and nowhere to start. */
export function openMap(): string {
  return mapText([
    worldspawn([floorBrush([0, 0, 0], [256, 256, 16]), boxBrush({ min: [-16, 0, 0], max: [0, 256, 96], texture: '__TB_empty' })]),
    entity([['classname', 'light'], ['origin', '64 128 56']]),
  ])
}

/** Reads as a map at first, then breaks: the analyzer stores an error for it. */
export const BROKEN_TEXT = '{\n"classname" "worldspawn"\n{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) wall 0 0 0 1 1\n( broken\n'

async function floorPng(): Promise<Buffer> {
  const pixels = Buffer.alloc(64 * 64 * 3)
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const key = `${y < 32 ? 'top' : 'bottom'}${x < 32 ? 'Left' : 'Right'}` as keyof typeof FLOOR_COLOURS
      pixels.set(FLOOR_COLOURS[key], (y * 64 + x) * 3)
    }
  }
  return sharp(pixels, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer()
}

export async function writeQuakeRoom(root: string): Promise<void> {
  const write = (rel: string, data: string | Buffer) => {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, data)
  }
  write(ROOM_MAP, roomMap())
  write(OPEN_MAP, openMap())
  write('textures/floor.png', await floorPng())
  const [r, g, b] = PILLAR_COLOUR
  write('textures/pillar.png', await sharp({ create: { width: 64, height: 64, channels: 3, background: { r, g, b } } }).png().toBuffer())
  write(BROKEN_MAP, BROKEN_TEXT)
}
