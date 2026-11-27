/**
 * The viewer fixture for the packaged-app specs, all written by us: a closed room with a floor
 * picture of four differently coloured quarters under textures/, a pillar in a second layer, a light,
 * a player start and one texture that does not exist. A second map with no player start, and a
 * gallery with one thing to look at on each side of its player start. And a tiny Godot project with a
 * FuncGodot map and its scene. And two folders of maps whose textures are in WAD files of our own,
 * one with a made-up palette file and one without. No game files.
 */
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'

import { boxPoints, entity, faceLine, mapText, point, tbLayer, worldspawn, boxBrush, type Vec3 } from './fixturesQuake'
import { madeUpPaletteLmp, madeUpRgb, textureWad, wad3Tail } from './fixturesWad'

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
/** For the crosshair and the entity list: see galleryMap. */
export const GALLERY_MAP = 'maps/gallery.map'
/** The gallery's player start, with the eye. It looks north. */
export const GALLERY_EYE: Vec3 = [256, 256, 62]
/** Made-up paths in the gallery's values: neither the readout nor the list may show them. */
export const GALLERY_SECRET = 'nobody'
/** Where "Go to" puts the camera, as the test hooks say it. Worked out in quake-entities.int.spec.ts. */
export const GALLERY_GO_TO = { monster: { position: '256.00,284.77,98.12', yaw: '90.00' }, door: { position: '102.17,256.00,183.31', yaw: '0.00' } }
/** The room map's player start, with the eye 22 units up, in map units. It looks north (+Y). */
export const ROOM_EYE: Vec3 = [192, 128, 62]
export const PILLAR_LAYER = 'Pillar layer'

/** An axis-aligned box whose top face has its own texture and alignment: one picture over 256 units. */
function floorBrush(min: Vec3, max: Vec3, texture = 'floor'): string {
  const lines = boxPoints(min, max).map((points, face) =>
    // Face 4 is the top (+z). U runs east and V south, so row 0 of the picture is the north edge.
    face === 4 ? `${points.map(point).join(' ')} ${texture} [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 4 4` : faceLine(points, '__TB_empty'),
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

/**
 * From the player start: a monster marker to the north, a door (a brush entity) across the east, a
 * wall of the world to the west, and to the south a light behind a trigger, which is hidden until the
 * tool brushes are shown. Besides: a marker in a layer the file hides, and an entity with nowhere to
 * go.
 */
export function galleryMap(): string {
  const solid = (min: Vec3, max: Vec3) => boxBrush({ min, max, texture: '__TB_empty' })
  return mapText([
    worldspawn([solid([0, 0, 0], [512, 512, 16]), solid([96, 96, 16], [112, 416, 128])], [['wad', `C:/Users/${GALLERY_SECRET}/wads/probe.wad`]]),
    entity([['classname', 'info_player_start'], ['origin', '256 256 40'], ['angle', '90']]),
    entity([['classname', 'monster_probe'], ['origin', '256 384 62'], ['targetname', 'ahead'], ['note', `C:/Users/${GALLERY_SECRET}/secret.txt`]]),
    entity([['classname', 'func_door'], ['targetname', 'east door']], [solid([400, 96, 16], [416, 416, 128])]),
    entity([['classname', 'trigger_once']], [solid([160, 160, 16], [352, 176, 128])]),
    entity([['classname', 'light'], ['origin', '256 128 62'], ['light', '200']]),
    tbLayer('1', 'Kept back', [['_tb_layer_hidden', '1']]),
    entity([['classname', 'item_hidden'], ['origin', '64 64 32'], ['_tb_layer', '1']]),
    entity([['classname', 'trigger_relay']]),
  ])
}

/**
 * A click on the overview of the room at its first floor setting (the player start's floor, under the
 * ceiling): fractions of the picture from its left and top, and where the camera then is, in map
 * units, as the test hooks say it. West of the pillar and near the north wall, on the bare floor.
 * Worked out in quake-views-fixture.int.spec.ts.
 */
export const OVERVIEW_CLICK = { at: [0.04 + (0.92 * 80) / 288, 0.04 + (0.92 * 80) / 288] as const, position: [64, 192, 62] as Vec3 }
/** The colour of a highlighted texture's faces on a floor, seen from above. */
export const HIGHLIGHT_RGB: Rgb = [255, 61, 242]

/**
 * A tiny Godot project of our own, with a FuncGodot map and one scene built from it, as the plugin
 * leaves them: the map's import file has the uid that the scene's node names. The script is a code
 * file, which nothing may open.
 */
export const GODOT_MAP = 'godot/maps/level.map'
export const GODOT_SCENE = 'godot/scenes/level.tscn'
export const GODOT_PLAIN_SCENE = 'godot/scenes/menu.tscn'

const GODOT_FILES: Record<string, string> = {
  'godot/project.godot': 'config_version=5\n',
  'godot/addons/func_godot/func_godot_map.gd': 'extends Node3D\n',
  [`${GODOT_MAP}.import`]: '[remap]\n\nimporter="func_godot.map"\ntype="Resource"\nuid="uid://ggfixture1"\n',
  [GODOT_SCENE]:
    '[gd_scene format=3]\n[ext_resource type="Script" path="res://addons/func_godot/func_godot_map.gd" id="1_s"]\n' +
    '[node name="Level" type="Node3D"]\nscript = ExtResource("1_s")\nlocal_map_file = "uid://ggfixture1"\n',
  [GODOT_PLAIN_SCENE]: '[gd_scene format=3]\n[node name="Menu" type="Control"]\n',
}

/** Reads as a map at first, then breaks: the analyzer stores an error for it. */
export const BROKEN_TEXT = '{\n"classname" "worldspawn"\n{\n( 0 0 0 ) ( 0 1 0 ) ( 1 0 0 ) wall 0 0 0 1 1\n( broken\n'

/**
 * A floor textured from a WAD2 and a pillar from a WAD3, with no player start. `wads/palette/` has
 * the WAD2's palette file (made up: computed from the index); `wads/bare/` has none in or above it.
 */
export const WAD_MAP = 'wads/palette/maps/wads.map'
export const BARE_WAD_MAP = 'wads/bare/maps/wads.map'
export const WAD2_FILE = 'wads/palette/wads/floors.wad'
export const BARE_WAD2_FILE = 'wads/bare/wads/floors.wad'
/** The palette index of every pixel of the WAD2 floor. */
export const WAD_FLOOR_INDEX = 200
export const WAD_FLOOR_COLOUR: Rgb = madeUpRgb(WAD_FLOOR_INDEX)
/** The one colour of the WAD3 pillar, from the WAD's own made-up palette. */
export const WAD_PILLAR_COLOUR: Rgb = [255, 140, 0]

export function wadMap(): string {
  return mapText([
    worldspawn(
      [floorBrush([0, 0, 0], [256, 256, 16], 'wadfloor'), boxBrush({ min: [-16, 0, 0], max: [0, 256, 96], texture: '__TB_empty' }), boxBrush({ min: [104, 104, 16], max: [152, 152, 48], texture: 'WadPillar' })],
      [['wad', 'C:/games/floors.wad;pillars.wad;absent.wad']],
    ),
  ])
}

export const wadFiles = (): { floors: Uint8Array; pillars: Uint8Array } => ({
  floors: textureWad('WAD2', [
    { name: 'wadfloor', width: 64, height: 64, index: WAD_FLOOR_INDEX },
    { name: '{wadbars', width: 32, height: 32, index: (x) => (x % 8 < 4 ? 90 : 255) },
  ]),
  // The map says WadPillar: names are matched without case.
  pillars: textureWad('WAD3', [{ name: 'wadpillar', width: 32, height: 32, index: 7, tail: wad3Tail({ 7: WAD_PILLAR_COLOUR }) }]),
})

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
  const write = (rel: string, data: string | Uint8Array) => {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, data)
  }
  write(ROOM_MAP, roomMap())
  write(OPEN_MAP, openMap())
  write(GALLERY_MAP, galleryMap())
  write('textures/floor.png', await floorPng())
  const [r, g, b] = PILLAR_COLOUR
  write('textures/pillar.png', await sharp({ create: { width: 64, height: 64, channels: 3, background: { r, g, b } } }).png().toBuffer())
  write(BROKEN_MAP, BROKEN_TEXT)
  for (const [rel, text] of Object.entries(GODOT_FILES)) write(rel, text)
  write(GODOT_MAP, openMap())
  const { floors, pillars } = wadFiles()
  for (const folder of ['wads/palette', 'wads/bare']) {
    write(`${folder}/maps/wads.map`, wadMap())
    write(`${folder}/wads/floors.wad`, floors)
    write(`${folder}/wads/pillars.wad`, pillars)
  }
  write('wads/palette/gfx/palette.lmp', madeUpPaletteLmp())
}
