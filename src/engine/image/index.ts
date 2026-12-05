/**
 * Older image formats (BMP, TGA, PCX, DDS): format sniffing, header reads and decoding to RGBA.
 * The content decides, not the name: a `.bmp` that is really a PNG is not ours (sharp reads it),
 * and TGA, which has no magic number, is only tried when the name says TGA.
 */
import { decodeBmp, isBmp, readBmpInfo } from './bmp'
import { decodeDds, isDds, readDdsInfo } from './dds'
import { decodePcx, isPcx, readPcxInfo } from './pcx'
import { decodeTga, readTgaInfo } from './tga'
import type { DecodedImage, LegacyImageFormat, LegacyImageInfo } from './types'

export { anyTransparent, ImageDecodeError, LEGACY_IMAGE_LIMITS } from './types'
export type { DecodedImage, LegacyImageFormat, LegacyImageInfo } from './types'
export { decodeBmp, decodeDds, decodePcx, decodeTga, readBmpInfo, readDdsInfo, readPcxInfo, readTgaInfo }
export { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS, IMAGE_ANALYSIS_EXTS, LEGACY_IMAGE_EXTS } from './exts'

/** Formats sharp reads itself: when the bytes are one of these, the name does not matter. */
export function sniffSharpFormat(b: Uint8Array): 'png' | 'jpeg' | 'gif' | 'webp' | 'tiff' | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  if (b.length >= 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a))) return 'tiff'
  return null
}

const TGA_EXTS = new Set(['tga', 'targa', 'icb', 'vda', 'vst'])

/** Which of our decoders fits these bytes; `ext` only breaks the tie for TGA. null: none of ours. */
export function sniffLegacyFormat(b: Uint8Array, ext: string): LegacyImageFormat | null {
  if (isBmp(b)) return 'bmp'
  if (isDds(b)) return 'dds'
  const e = ext.toLowerCase().replace(/^\./, '')
  if (e === 'pcx' && isPcx(b)) return 'pcx'
  if (TGA_EXTS.has(e) && sniffSharpFormat(b) === null) return 'tga'
  return null
}

export function readLegacyImageInfo(format: LegacyImageFormat, b: Uint8Array): LegacyImageInfo {
  switch (format) {
    case 'bmp':
      return readBmpInfo(b)
    case 'tga':
      return readTgaInfo(b)
    case 'pcx':
      return readPcxInfo(b)
    case 'dds':
      return readDdsInfo(b)
  }
}

/** RGBA, rows top to bottom. Throws ImageDecodeError on bad or unsupported input. */
export function decodeLegacyImage(format: LegacyImageFormat, b: Uint8Array): DecodedImage {
  switch (format) {
    case 'bmp':
      return decodeBmp(b)
    case 'tga':
      return decodeTga(b)
    case 'pcx':
      return decodePcx(b)
    case 'dds':
      return decodeDds(b)
  }
}
