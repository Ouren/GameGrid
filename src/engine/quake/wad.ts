/**
 * WAD2 / WAD3 readers (docs/engines/quake.md §1.2). All integers are little-endian. These work on the
 * header, the directory and the first 40 bytes of a lump, so callers can use ranged reads.
 */
import { EngineParseError } from '../errors'
import { QUAKE_LIMITS } from './limits'
import { decodeRawText } from './text'
import type { MiptexResult, WadEntry, WadHeader, WadKind } from './types'

const HEADER_BYTES = 12
const ENTRY_BYTES = 32
const NAME_BYTES = 16
const MIPTEX_HEADER_BYTES = 40
const MIP_LEVELS = 4
/** `CONCHARS` is a headerless 128x128 block typed like a texture. */
const CONCHARS_BYTES = 16_384

function fail(reason: string, offset?: number): never {
  throw new EngineParseError('quake', reason, offset)
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function checkFileSize(fileSize: number): void {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) fail('invalid file size')
}

/** A 16-byte name field: cut at the first NUL, may be unterminated or empty. */
function readName(bytes: Uint8Array, start: number): string {
  const limit = start + NAME_BYTES
  let end = start
  let ascii = ''
  let plain = true
  while (end < limit && bytes[end] !== 0) {
    const byte = bytes[end]
    if (byte < 0x80) ascii += String.fromCharCode(byte)
    else plain = false
    end++
  }
  // Other bytes are decoded like `.map` text, so texture names from both files can be matched.
  return plain ? ascii : decodeRawText(bytes.subarray(start, end))
}

export function sniffWad(head: Uint8Array): WadKind | null {
  // "WAD2" or "WAD3"
  if (head.length < 4 || head[0] !== 0x57 || head[1] !== 0x41 || head[2] !== 0x44) return null
  if (head[3] === 0x32) return 'WAD2'
  if (head[3] === 0x33) return 'WAD3'
  return null
}

export function parseWadHeader(head: Uint8Array, fileSize: number): WadHeader {
  checkFileSize(fileSize)
  if (head.length < HEADER_BYTES || fileSize < HEADER_BYTES) fail('WAD header is truncated')
  const kind = sniffWad(head)
  if (kind === null) fail('not a WAD2 or WAD3 file', 0)
  const view = viewOf(head)
  const entryCount = view.getInt32(4, true)
  const directoryOffset = view.getInt32(8, true)
  if (entryCount < 0) fail('negative WAD entry count', 4)
  if (entryCount > QUAKE_LIMITS.wadEntries) fail('too many WAD entries', 4)
  if (directoryOffset < HEADER_BYTES || directoryOffset > fileSize) {
    fail('WAD directory offset is out of bounds', 8)
  }
  if (entryCount > Math.floor((fileSize - directoryOffset) / ENTRY_BYTES)) {
    fail('WAD directory does not fit in the file', 4)
  }
  return { kind, entryCount, directoryOffset, directoryBytes: entryCount * ENTRY_BYTES }
}

/** True when the whole lump lies between the end of the file header and the end of the file. */
function lumpInBounds(offset: number, diskSize: number, fileSize: number): boolean {
  return offset >= HEADER_BYTES && offset <= fileSize && diskSize >= 0 && diskSize <= fileSize - offset
}

function isMiptexType(type: number, kind: WadKind): boolean {
  return kind === 'WAD2' ? type === 0x44 : type === 0x43 || type === 0x40
}

export function parseWadDirectory(directory: Uint8Array, header: WadHeader, fileSize: number): WadEntry[] {
  checkFileSize(fileSize)
  const { entryCount, directoryBytes, kind } = header
  if (
    !Number.isInteger(entryCount) ||
    entryCount < 0 ||
    entryCount > QUAKE_LIMITS.wadEntries ||
    directoryBytes !== entryCount * ENTRY_BYTES
  ) {
    fail('invalid WAD header')
  }
  if (directory.length !== directoryBytes) fail('WAD directory has the wrong length')

  const view = viewOf(directory)
  const entries: WadEntry[] = []
  for (let index = 0; index < entryCount; index++) {
    const at = index * ENTRY_BYTES
    const offset = view.getInt32(at, true)
    const diskSize = view.getInt32(at + 4, true)
    const size = view.getInt32(at + 8, true)
    const type = view.getUint8(at + 12)
    const compression = view.getUint8(at + 13)
    const name = readName(directory, at + 16)

    let entryKind: WadEntry['kind'] = 'other'
    if (compression !== 0) entryKind = 'unsupported-compression'
    else if (!lumpInBounds(offset, diskSize, fileSize)) entryKind = 'out-of-bounds'
    else if (diskSize === CONCHARS_BYTES && name.toUpperCase() === 'CONCHARS') entryKind = 'other'
    else if (isMiptexType(type, kind)) entryKind = 'miptex'

    entries.push({ offset, diskSize, size, type, compression, name, kind: entryKind })
  }
  return entries
}

/**
 * Checks one miptex header. Both WAD flavours share the 40-byte layout, and the WAD3 palette after the
 * last mip is not read here, so `kind` changes nothing yet.
 */
export function parseMiptexHeader(
  bytes: Uint8Array,
  entry: WadEntry,
  fileSize: number,
  kind: WadKind,
): MiptexResult {
  void kind
  checkFileSize(fileSize)
  if (bytes.length < MIPTEX_HEADER_BYTES || entry.diskSize < MIPTEX_HEADER_BYTES) {
    return { ok: false, reason: 'short' }
  }
  if (!lumpInBounds(entry.offset, entry.diskSize, fileSize)) {
    return { ok: false, reason: 'mip-out-of-bounds' }
  }

  const view = viewOf(bytes)
  const width = view.getUint32(16, true)
  const height = view.getUint32(20, true)
  if (width === 0 || height === 0) return { ok: false, reason: 'bad-size' }
  if (
    width > QUAKE_LIMITS.textureSide ||
    height > QUAKE_LIMITS.textureSide ||
    width * height > QUAKE_LIMITS.texturePixels
  ) {
    return { ok: false, reason: 'too-large' }
  }

  // Mips need not be packed or in order: check each offset on its own.
  for (let level = 0; level < MIP_LEVELS; level++) {
    const mipOffset = view.getUint32(24 + level * 4, true)
    const length = (width >>> level) * (height >>> level)
    if (mipOffset < MIPTEX_HEADER_BYTES || length > entry.diskSize - mipOffset) {
      return { ok: false, reason: 'mip-out-of-bounds' }
    }
  }

  return { ok: true, name: readName(bytes, 0), width, height }
}
