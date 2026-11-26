/**
 * Mip 0 of a WAD2 or WAD3 miptex to RGBA (docs/engines/quake.md §1.2, §2.6, §2.7, §6). Pure and
 * browser-safe. The lump is untrusted: every length comes from the checked 40-byte header and must
 * fit the lump and the file. The directory's size only ever bounds a read; it never sizes one.
 * Everything is checked before anything is allocated.
 */
import { EngineParseError } from '../errors'
import { QUAKE_LIMITS } from './limits'
import { checkPalette, parseWad3Palette, PALETTE_COLOURS, placeholderPalette, WAD3_PALETTE_MAX_BYTES, type QuakePalette } from './palette'
import type { MiptexResult, WadEntry, WadKind } from './types'
import { parseMiptexHeader } from './wad'

/** What a reader fetches first, at the start of the lump. */
export const MIPTEX_HEADER_BYTES = 40
/** The index that is see-through in a texture whose name starts with `{`. */
const CUTOUT_INDEX = 255

/** `offset` is from the start of the file. */
export interface ByteRange {
  offset: number
  length: number
}

export interface MiptexPlan {
  kind: WadKind
  /** From the miptex header. A texture is looked up by its directory name (see textureName). */
  name: string
  width: number
  height: number
  /** Exactly width x height bytes. */
  mip0: ByteRange
  /**
   * WAD3 only: from the u16 colour count after mip 3. At most 770 bytes, fewer when the lump ends
   * sooner; hand all of them to parseWad3Palette.
   */
  wad3Palette: ByteRange | null
}

export type DecodedTexture =
  | {
      ok: true
      width: number
      height: number
      /** width x height x 4 bytes, first row first, not premultiplied. */
      rgba: Uint8ClampedArray<ArrayBuffer>
      /** True for a `{` texture: pixels of index 255 are (0, 0, 0, 0). */
      cutout: boolean
      colours: 'embedded' | 'palette' | 'placeholder'
    }
  /** The shared budget has no room: draw the missing-texture checker. */
  | { ok: false; reason: 'over-budget' }

function fail(reason: string): never {
  throw new EngineParseError('quake', reason)
}

/**
 * The decoded bytes that one preview may hold, shared by all its textures. Lumps may overlap, so each
 * decode is charged for its own output.
 */
export class TextureBudget {
  readonly limit: number
  used = 0

  /** `limit` can only lower the cap. */
  constructor(limit: number = QUAKE_LIMITS.textureDecodedBytes) {
    this.limit = limit >= 0 ? Math.min(limit, QUAKE_LIMITS.textureDecodedBytes) : 0
  }

  /** Charges `bytes` if they fit, else charges nothing. */
  take(bytes: number): boolean {
    if (!(bytes >= 0) || bytes > this.limit - this.used) return false
    this.used += bytes
    return true
  }
}

const REJECTED: Record<Extract<MiptexResult, { ok: false }>['reason'], string> = {
  short: 'miptex header is truncated',
  'bad-size': 'miptex has no pixels',
  'too-large': 'texture is too large',
  'mip-out-of-bounds': 'miptex data does not fit its lump',
}

/** `header` is at least the first 40 bytes of the lump of `entry`. */
export function planMiptex(header: Uint8Array, entry: WadEntry, fileSize: number, kind: WadKind): MiptexPlan {
  if (entry.kind !== 'miptex') fail('this WAD entry is not a texture')
  const checked = parseMiptexHeader(header, entry, fileSize, kind)
  if (!checked.ok) fail(REJECTED[checked.reason])
  const { width, height, name } = checked
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const mipOffset = (level: number) => view.getUint32(24 + level * 4, true)

  // parseMiptexHeader has checked that all four mips lie inside the lump, and the lump inside the file.
  const mip0 = { offset: entry.offset + mipOffset(0), length: width * height }
  let wad3Palette: ByteRange | null = null
  if (kind === 'WAD3') {
    const at = mipOffset(3) + (width >>> 3) * (height >>> 3)
    const length = Math.min(WAD3_PALETTE_MAX_BYTES, entry.diskSize - at)
    if (!(length >= 2)) fail('WAD3 palette is truncated')
    wad3Palette = { offset: entry.offset + at, length }
  }
  return { kind, name, width, height, mip0, wad3Palette }
}

export interface DecodeOptions {
  /** The name the texture is looked up by: it decides cut-out and the placeholder tint. */
  name: string
  /** The WAD3 lump's own palette, or the user's for WAD2. Null: placeholder colours. */
  palette: QuakePalette | null
  budget: TextureBudget
}

/** `indices` is exactly the bytes of `plan.mip0`. */
export function decodeMiptex(plan: MiptexPlan, indices: Uint8Array, options: DecodeOptions): DecodedTexture {
  const { width, height } = plan
  const { name, palette, budget } = options
  // A plan may come back from another thread, so its size is checked again.
  const side = (n: number) => Number.isInteger(n) && n > 0 && n <= QUAKE_LIMITS.textureSide
  if (!side(width) || !side(height) || width * height > QUAKE_LIMITS.texturePixels) fail('texture is too large or empty')
  const pixels = width * height
  if (indices.length !== pixels) fail('mip data has the wrong length')
  if (palette) checkPalette(palette)
  if (!budget.take(pixels * 4)) return { ok: false, reason: 'over-budget' }

  const colours: Extract<DecodedTexture, { ok: true }>['colours'] = !palette ? 'placeholder' : plan.kind === 'WAD3' ? 'embedded' : 'palette'
  const source = palette ?? placeholderPalette(name)
  const cutout = name.startsWith('{')

  // One RGBA word per index. Indices past a short palette stay opaque black.
  const table = new Uint8Array(PALETTE_COLOURS * 4)
  for (let index = 0; index < PALETTE_COLOURS; index++) {
    if (index < source.count) table.set(source.rgb.subarray(index * 3, index * 3 + 3), index * 4)
    table[index * 4 + 3] = 255
  }
  // See-through pixels keep no colour, so none can bleed into their neighbours when filtered.
  if (cutout) table.fill(0, CUTOUT_INDEX * 4, CUTOUT_INDEX * 4 + 4)

  const rgba = new Uint8ClampedArray(pixels * 4)
  // Both word views share the byte order of their buffers, whatever the machine's is.
  const words = new Uint32Array(table.buffer)
  const out = new Uint32Array(rgba.buffer)
  for (let i = 0; i < pixels; i++) out[i] = words[indices[i]!]!

  return { ok: true, width, height, rgba, cutout, colours }
}

/** The directory name; the miptex header name only when that is empty (as in analyzeWad). */
export const textureName = (entry: WadEntry, plan: MiptexPlan): string => entry.name || plan.name

export interface DecodeLumpOptions {
  budget: TextureBudget
  /** The user's palette, for WAD2. A WAD3 lump always uses its own. */
  palette?: QuakePalette | null
  /** Defaults to textureName. */
  name?: string
}

/** Decodes a lump that is already in memory; `lump` starts where the lump starts. */
export function decodeMiptexLump(lump: Uint8Array, entry: WadEntry, fileSize: number, kind: WadKind, options: DecodeLumpOptions): DecodedTexture {
  const plan = planMiptex(lump, entry, fileSize, kind)
  const slice = (range: ByteRange): Uint8Array => {
    const start = range.offset - entry.offset
    if (range.length > lump.length - start) fail('miptex lump is truncated')
    return lump.subarray(start, start + range.length)
  }
  const indices = slice(plan.mip0)
  const palette = plan.wad3Palette ? parseWad3Palette(slice(plan.wad3Palette)) : (options.palette ?? null)
  return decodeMiptex(plan, indices, { name: options.name ?? textureName(entry, plan), palette, budget: options.budget })
}
