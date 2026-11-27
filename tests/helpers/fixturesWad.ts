/**
 * Tiny WAD2 and WAD3 files for the texture tests, all written by us. Every palette here is plainly
 * made up: computed from the index. No game's colours or textures. The packaged-app specs use this
 * too, so nothing of the app is imported here.
 */
import { buildWad, concatBytes, miptexHeader, mipLength, type LumpSpec } from './fixturesQuake'

export type Rgb = [number, number, number]

/** Obviously invented: red is the index, green its reverse, blue a fixed step. */
export const madeUpRgb = (i: number): Rgb => [i, 255 - i, (i * 3) % 256]
export const madeUpPaletteLmp = (): Uint8Array => Uint8Array.from({ length: 768 }, (_, k) => madeUpRgb(Math.floor(k / 3))[k % 3]!)

/** A WAD3 tail: a u16 count of 256, then a made-up palette that holds `colours` at their indices. */
export function wad3Tail(colours: Record<number, Rgb> = {}): Uint8Array {
  const out = new Uint8Array(2 + 768)
  new DataView(out.buffer).setUint16(0, 256, true)
  for (let i = 0; i < 256; i++) out.set(colours[i] ?? madeUpRgb(i), 2 + i * 3)
  return out
}

export interface TextureSpec {
  /** The directory name. */
  name: string
  width: number
  height: number
  /** One palette index for every pixel, or a picker. */
  index: number | ((x: number, y: number) => number)
  /** The name in the miptex header; the directory name when left out. */
  headerName?: string
  /** WAD3: the bytes after mip 3. */
  tail?: Uint8Array
}

/** A whole miptex lump with the given mip 0; the smaller mips are zeroes. */
export function textureLump(spec: TextureSpec): Uint8Array {
  const { width, height, index } = spec
  const pixels = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = typeof index === 'number' ? index : index(x, y)
  const rest = new Uint8Array(mipLength(width, height, 1) + mipLength(width, height, 2) + mipLength(width, height, 3))
  return concatBytes(miptexHeader({ name: spec.headerName ?? spec.name, width, height }), pixels, rest, spec.tail ?? new Uint8Array(0))
}

export const textureEntry = (kind: 'WAD2' | 'WAD3', spec: TextureSpec): LumpSpec => ({
  name: spec.name,
  type: kind === 'WAD2' ? 0x44 : 0x43,
  data: textureLump(kind === 'WAD3' ? { ...spec, tail: spec.tail ?? wad3Tail() } : spec),
})

export const textureWad = (kind: 'WAD2' | 'WAD3', specs: readonly TextureSpec[]): Uint8Array => buildWad(kind, specs.map((s) => textureEntry(kind, s)))
