/**
 * Our own decoders for older image formats that sharp (libvips) cannot read: BMP, TGA, PCX and DDS.
 * Pure TypeScript with no fs and no DOM, so the server (analysis, the decoded-image route) and the
 * browser (3D model textures) share them. Input is untrusted: every size is checked against the
 * bytes there are before anything is allocated or read.
 */

export type LegacyImageFormat = 'bmp' | 'tga' | 'pcx' | 'dds'

/** What the header says, read without decoding the pixels. */
export interface LegacyImageInfo {
  format: LegacyImageFormat
  width: number
  height: number
  /** Bits per pixel as stored (DDS block formats: per pixel of the decoded block). */
  bitsPerPixel: number
  /** The file stores alpha the decoder will use (a 32-bit BMP or TGA may still turn out all opaque). */
  hasAlpha: boolean
  /** 'none', 'rle', 'bitfields', 'BC1 (DXT1)', ... */
  compression: string
  /** DDS only: mip levels in the file (1 when there are none). */
  mipmaps?: number
  /** DDS only. */
  cubemap?: boolean
  /** DDS only: a volume texture's depth. */
  depth?: number
  /** DDS only: DX10 texture arrays. */
  arraySize?: number
  /** DDS only: the DXGI format number of a DX10 header. */
  dxgiFormat?: number
  /** False when the format is known but its pixels are not decoded here (DDS BC6H, BC7, float formats, ...). */
  decodable: boolean
}

/** RGBA, 8 bits a channel, rows top to bottom. The first mip, the first face. */
export interface DecodedImage {
  width: number
  height: number
  data: Uint8Array
  /** At least one pixel has alpha below 255. */
  hasAlpha: boolean
  info: LegacyImageInfo
}

/** The only error the decoders throw on bad input. The message is fixed text: no path, no file content. */
export class ImageDecodeError extends Error {
  readonly format: LegacyImageFormat | 'unknown'
  constructor(format: LegacyImageFormat | 'unknown', reason: string) {
    super(`${format}: ${reason}`)
    this.name = 'ImageDecodeError'
    this.format = format
  }
}

export const LEGACY_IMAGE_LIMITS = {
  /** Largest image decoded: 8192 x 8192. Its RGBA output is 256 MiB. */
  maxPixels: 8192 * 8192,
  /** Longest side accepted at all (the header is still read beyond `maxPixels`, for metadata). */
  maxSide: 65535,
} as const

/** Throws when the image is too big to decode. Header-only reads do not call it. */
export function checkDecodeSize(info: LegacyImageInfo): void {
  if (info.width <= 0 || info.height <= 0) throw new ImageDecodeError(info.format, 'the image has no size')
  if (info.width * info.height > LEGACY_IMAGE_LIMITS.maxPixels) throw new ImageDecodeError(info.format, 'the image is too large to decode')
}

/** True when any pixel has alpha below 255. */
export function anyTransparent(rgba: Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true
  return false
}

/** Expands an n-bit channel value to 8 bits. */
export function expandBits(value: number, bits: number): number {
  if (bits <= 0) return 0
  if (bits >= 8) return value >>> (bits - 8)
  const max = (1 << bits) - 1
  return Math.round((value * 255) / max)
}
