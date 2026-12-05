/**
 * Shared pure helpers and limits for GameMaker .yy/.yyp readers. Safe in both Node and browser
 * workers: no fs or DOM imports.
 */
import type { z } from 'zod'

import { EngineParseError } from '../errors'

export const MAX_ROOM_OBJECTS = 500
export const MAX_EVENTS = 64
export const MAX_REFS = 1000
export const MAX_SPRITE_LAYERS = 64
export const MAX_PROPERTIES = 64
export const MAX_ROOM_VIEWS = 8
export const MAX_ROOM_ORDER = 500
export const MAX_PROJECT_GROUPS = 128
export const MAX_PATH_POINTS = 2048
export const MAX_CURVE_CHANNELS = 32
export const MAX_CURVE_POINTS = 512
export const MAX_GLYPHS = 2048
export const MAX_TILESET_ANIMS = 128
export const MAX_TILESET_ANIM_FRAMES = 64
export const MAX_SEQUENCE_TRACKS = 256
export const MAX_PARTICLE_EMITTERS = 64
export const MAX_TIMELINE_MOMENTS = 256

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export const finiteNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export const strOf = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

export const boolOf = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

export const nameOf = (root: Record<string, unknown>): string | null =>
  typeof root.name === 'string' ? root.name : typeof root['%Name'] === 'string' ? root['%Name'] : null

/**
 * Resource type of any GameMaker JSON object (root resource, room layer, track, asset, etc.).
 * Checks explicit `resourceType` first, then falls back to any `$GM...` marker key used by 2023+ IDEs.
 */
export function resourceTypeOf(obj: Record<string, unknown>): string | null {
  if (typeof obj.resourceType === 'string' && obj.resourceType.length > 0) return obj.resourceType
  for (const k of Object.keys(obj)) {
    if (k.startsWith('$GM') && k.length > 3) return k.slice(1)
  }
  return null
}

/**
 * The IDE folder a resource sits in ("Sprites/tilesets/backgrounds"), from its `parent.path`
 * ("folders/Sprites/tilesets/backgrounds.yy"); '' at the IDE root.
 */
export function ideFolderOf(root: Record<string, unknown>): string | undefined {
  const parent = root.parent
  const path = isObj(parent) && typeof parent.path === 'string' ? parent.path.replace(/\\/g, '/') : null
  // A resource at the IDE root names the project file as its parent ("Game.yyp"): the root, shown as ''.
  if (path !== null && /^[A-Za-z0-9 _()-][A-Za-z0-9 ._()-]{0,120}\.yyp$/.test(path)) return ''
  if (path === null || !path.startsWith('folders/') || !path.endsWith('.yy')) return undefined
  const folder = path.slice('folders/'.length, -'.yy'.length)
  return folder && folder.length <= 400 && !folder.split('/').some((seg) => seg === '' || seg === '..' || seg === '.') ? folder : undefined
}

export function parseWith<T extends z.ZodType>(schema: T, v: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(v)
  if (!r.success) throw new EngineParseError('gamemaker', `invalid ${what}`)
  return r.data
}

/**
 * Converts a GameMaker 32-bit unsigned ABGR integer colour (0xAABBGGRR, or 0xBBGGRR when alpha is
 * omitted) to RGBA components (0..255 each).
 */
export function gmAbgrToRgba(colour: number, hasAlpha = true): { r: number; g: number; b: number; a: number } {
  const u = colour >>> 0
  return {
    r: u & 0xff,
    g: (u >>> 8) & 0xff,
    b: (u >>> 16) & 0xff,
    a: hasAlpha ? (u >>> 24) & 0xff : 255,
  }
}

export function gmAbgrToCss(colour: number, hasAlpha = true): string {
  const { r, g, b, a } = gmAbgrToRgba(colour, hasAlpha)
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`
}
