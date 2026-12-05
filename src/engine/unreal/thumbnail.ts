// Pure binary reader for Unreal 5 embedded thumbnail tables (FThumbnailTable) and thumbnail image
// records (FObjectThumbnail). Never touches the disk or image codecs; only slices validated bytes.
//
// Layout reference: Unreal Engine FThumbnailTable / FObjectThumbnail serialization as documented by
// UAssetAPI (https://github.com/atenfyr/UAssetAPI, MIT license). No code is copied.
//   FThumbnailTable at ThumbnailTableOffset:
//     int32 Count
//     Count entries of: FString ObjectClassName, FString ObjectPathWithoutPackageName, int32 FileOffset
//   FObjectThumbnail at FileOffset:
//     int32 ImageWidth
//     int32 ImageHeight   (negative height indicates JPEG compression; positive indicates PNG or raw)
//     int32 CompressedSize
//     uint8[CompressedSize] CompressedImageData

import { EngineParseError } from '../errors'

export const UNREAL_THUMBNAIL_LIMITS = {
  /** Maximum bytes read from ThumbnailTableOffset. */
  maxTableBytes: 256 * 1024,
  /** Maximum entries in a package's thumbnail table. */
  maxEntries: 256,
  /** Maximum compressed (or raw) payload bytes for a single FObjectThumbnail. */
  maxImageBytes: 4 * 1024 * 1024,
  /** Maximum pixel width or height of an embedded thumbnail. */
  maxDimension: 2048,
  /** Maximum string length kept from a thumbnail table entry. */
  maxStringLen: 1024,
} as const

export interface ThumbnailTableEntry {
  objectClassName: string
  objectPath: string
  fileOffset: number
}

export type UnrealThumbnailFormat = 'png' | 'jpeg' | 'bgra'

export interface ParsedObjectThumbnail {
  width: number
  height: number
  format: UnrealThumbnailFormat
  data: Uint8Array
}

const INT32_MIN = -2147483648
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

function sanitize(s: string): string {
  const clean = s.replace(CONTROL_CHARS, '')
  return clean.length > UNREAL_THUMBNAIL_LIMITS.maxStringLen ? clean.slice(0, UNREAL_THUMBNAIL_LIMITS.maxStringLen) : clean
}

class ThumbReader {
  private readonly dv: DataView
  pos = 0
  constructor(readonly bytes: Uint8Array) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  fail(reason: string, at = this.pos): never {
    throw new EngineParseError('unreal', reason, at)
  }
  remaining(): number {
    return this.bytes.byteLength - this.pos
  }
  need(n: number): void {
    if (!Number.isInteger(n) || n < 0 || n > this.remaining()) this.fail('read past end of thumbnail data')
  }
  i32(): number {
    this.need(4)
    const v = this.dv.getInt32(this.pos, true)
    this.pos += 4
    return v
  }
  fstring(): string {
    const len = this.i32()
    if (len === 0) return ''
    if (len === INT32_MIN) this.fail('thumbnail FString length out of range')
    const cap = UNREAL_THUMBNAIL_LIMITS.maxStringLen
    if (len > 0) {
      this.need(len)
      let s = ''
      for (let i = 0; i < Math.min(len - 1, cap); i++) s += String.fromCharCode(this.bytes[this.pos + i]!)
      this.pos += len
      return sanitize(s)
    }
    const units = -len
    this.need(units * 2)
    let s = ''
    for (let i = 0; i < Math.min(units - 1, cap); i++) s += String.fromCharCode(this.dv.getUint16(this.pos + i * 2, true))
    this.pos += units * 2
    return sanitize(s)
  }
}

/** Parses an FThumbnailTable slice starting at ThumbnailTableOffset. Throws EngineParseError on malformed data. */
export function parseThumbnailTable(input: Uint8Array): ThumbnailTableEntry[] {
  const bytes = input.byteLength > UNREAL_THUMBNAIL_LIMITS.maxTableBytes ? input.subarray(0, UNREAL_THUMBNAIL_LIMITS.maxTableBytes) : input
  const r = new ThumbReader(bytes)
  const count = r.i32()
  if (count < 0 || count > UNREAL_THUMBNAIL_LIMITS.maxEntries) r.fail('thumbnail table count out of range')
  // Minimum entry size: two empty FStrings (4 + 4) + int32 fileOffset (4) = 12 bytes.
  if (count * 12 > r.remaining()) r.fail('thumbnail table truncated')
  const entries: ThumbnailTableEntry[] = []
  for (let i = 0; i < count; i++) {
    const objectClassName = r.fstring()
    const objectPath = r.fstring()
    const fileOffset = r.i32()
    entries.push({ objectClassName, objectPath, fileOffset })
  }
  return entries
}

function tailSegment(objectPath: string): string {
  const dot = Math.max(objectPath.lastIndexOf('.'), objectPath.lastIndexOf(':'), objectPath.lastIndexOf('/'))
  return dot >= 0 ? objectPath.slice(dot + 1) : objectPath
}

/** Picks the best thumbnail entry for a package's primary asset, or null if none has a positive offset. */
export function pickThumbnailEntry(
  entries: readonly ThumbnailTableEntry[],
  assetClass: string | null,
  assetName?: string | null,
): ThumbnailTableEntry | null {
  const valid = entries.filter((e) => e.fileOffset > 0)
  if (valid.length === 0) return null
  if (assetClass && assetName) {
    const exact = valid.find((e) => e.objectClassName === assetClass && tailSegment(e.objectPath) === assetName)
    if (exact) return exact
  }
  if (assetClass) {
    const byClass = valid.find((e) => e.objectClassName === assetClass)
    if (byClass) return byClass
  }
  if (assetName) {
    const byName = valid.find((e) => tailSegment(e.objectPath) === assetName)
    if (byName) return byName
  }
  return valid[0]!
}

function isPng(data: Uint8Array): boolean {
  return (
    data.byteLength >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  )
}

function isJpeg(data: Uint8Array): boolean {
  return data.byteLength >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
}

/**
 * Parses an FObjectThumbnail slice starting at `entry.fileOffset`.
 * Returns `null` for an empty placeholder thumbnail (0x0 or compressedSize === 0).
 * Throws EngineParseError on malformed dimensions, truncated data, or unrecognized image payloads.
 */
export function parseObjectThumbnail(input: Uint8Array): ParsedObjectThumbnail | null {
  const maxSlice = 12 + UNREAL_THUMBNAIL_LIMITS.maxImageBytes
  const bytes = input.byteLength > maxSlice ? input.subarray(0, maxSlice) : input
  const r = new ThumbReader(bytes)
  const rawWidth = r.i32()
  const rawHeight = r.i32()
  const compressedSize = r.i32()

  if (rawWidth === 0 && rawHeight === 0 && compressedSize === 0) return null
  if (rawWidth === INT32_MIN || rawHeight === INT32_MIN) r.fail('thumbnail dimensions out of range')
  if (rawWidth <= 0 || rawHeight === 0) r.fail('thumbnail dimensions out of range')
  const height = Math.abs(rawHeight)
  if (rawWidth > UNREAL_THUMBNAIL_LIMITS.maxDimension || height > UNREAL_THUMBNAIL_LIMITS.maxDimension) {
    r.fail('thumbnail dimensions exceed limit')
  }
  if (compressedSize === 0) return null
  if (compressedSize < 0 || compressedSize > UNREAL_THUMBNAIL_LIMITS.maxImageBytes) {
    r.fail('thumbnail payload size out of range')
  }
  r.need(compressedSize)
  const data = bytes.subarray(12, 12 + compressedSize)

  if (isPng(data)) return { width: rawWidth, height, format: 'png', data }
  if (isJpeg(data)) return { width: rawWidth, height, format: 'jpeg', data }
  if (compressedSize === rawWidth * height * 4) return { width: rawWidth, height, format: 'bgra', data }
  return r.fail('unsupported thumbnail image format')
}
