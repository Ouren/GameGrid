/**
 * Palettes for indexed Quake-family textures (docs/engines/quake.md §1.2, §1.6, §2.6). Pure and
 * browser-safe. No game's palette is held here or made here: colours come from the user's own file,
 * from a WAD3 lump, or are placeholders computed from a texture's name.
 */
import { EngineParseError } from '../errors'

/** A `palette.lmp`: 256 RGB triples and nothing else. */
export const PALETTE_LMP_BYTES = 768
/** Most colours of any palette. */
export const PALETTE_COLOURS = 256
/** Most bytes of a WAD3 trailing palette: the u16 count and its triples. */
export const WAD3_PALETTE_MAX_BYTES = 2 + PALETTE_COLOURS * 3

export interface QuakePalette {
  /** `count` RGB triples. */
  rgb: Uint8Array
  /** 0 to 256. */
  count: number
}

function fail(reason: string): never {
  throw new EngineParseError('quake', reason)
}

/** An external palette (WAD2 textures). Any length but 768 is refused. */
export function parsePaletteLmp(bytes: Uint8Array): QuakePalette {
  if (bytes.length !== PALETTE_LMP_BYTES) fail('a palette file must be exactly 768 bytes')
  return { rgb: new Uint8Array(bytes), count: PALETTE_COLOURS }
}

/** A WAD3 palette: `bytes` starts at the u16 count. Bytes after the last colour are tolerated. */
export function parseWad3Palette(bytes: Uint8Array): QuakePalette {
  if (bytes.length < 2) fail('WAD3 palette is truncated')
  const count = bytes[0]! | (bytes[1]! << 8)
  if (count > PALETTE_COLOURS) fail('WAD3 palette has more than 256 colours')
  if (count * 3 > bytes.length - 2) fail('WAD3 palette is truncated')
  return { rgb: new Uint8Array(bytes.subarray(2, 2 + count * 3)), count }
}

/** Throws unless `palette` is what the readers above return. */
export function checkPalette(palette: QuakePalette): void {
  const { count, rgb } = palette
  if (!Number.isInteger(count) || count < 0 || count > PALETTE_COLOURS || rgb.length !== count * 3) fail('invalid palette')
}

/** Characters of a texture name that are hashed; real names have at most 15. */
const HASHED_CHARS = 256
/** Darkest brightness of a placeholder, as a share of the brightest. */
const DARKEST = 0.35

/** 32-bit FNV-1a over the name, ASCII letters folded to lower case. */
function hashName(name: string): number {
  let hash = 0x811c9dc5
  const length = Math.min(name.length, HASHED_CHARS)
  for (let i = 0; i < length; i++) {
    let unit = name.charCodeAt(i)
    if (unit >= 0x41 && unit <= 0x5a) unit += 0x20
    hash = Math.imul(hash ^ (unit & 0xff), 0x01000193)
    hash = Math.imul(hash ^ (unit >>> 8), 0x01000193)
  }
  return hash >>> 0
}

/**
 * Stand-in colours when no palette is known: one tint per texture, taken from a hash of its name, and
 * a straight brightness ramp over the index, so the picture's detail shows and walls differ. It is
 * arithmetic on the name and the index alone, so it cannot look like any game's colours.
 */
export function placeholderPalette(name: string): QuakePalette {
  const hash = hashName(name)
  // Each channel of the tint is 96 to 223: never grey-black, with room to differ.
  const tint = [96 + (hash & 0x7f), 96 + ((hash >>> 8) & 0x7f), 96 + ((hash >>> 16) & 0x7f)]
  // One channel is lifted, so that the tint reads as a colour and not as grey.
  tint[(hash >>> 24) % 3] = 240
  const rgb = new Uint8Array(PALETTE_COLOURS * 3)
  for (let index = 0; index < PALETTE_COLOURS; index++) {
    const shade = DARKEST + ((1 - DARKEST) * index) / (PALETTE_COLOURS - 1)
    for (let channel = 0; channel < 3; channel++) rgb[index * 3 + channel] = Math.round(tint[channel]! * shade)
  }
  return { rgb, count: PALETTE_COLOURS }
}
