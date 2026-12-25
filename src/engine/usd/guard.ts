/**
 * Clean-room bounded OpenUSD (`.usd`, `.usda`, `.usdc`, `.usdz`) pre-parse guard.
 * Validates raw size caps and inspects USDZ ZIP Central Directory headers BEFORE handing bytes
 * to `three`'s `USDLoader` (`fflate.unzipSync`), blocking ZIP bombs and path traversal entries.
 */

export const MAX_USD_PREVIEW_BYTES = 64 * 1024 * 1024
export const MAX_USDZ_ENTRIES = 512
export const MAX_USDZ_UNCOMPRESSED_BYTES = 128 * 1024 * 1024

export interface UsdValidationResult {
  format: 'usdz' | 'usdc' | 'usda'
  entryCount?: number
  uncompressedBytes?: number
}

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50
const CRATE_MAGIC = [0x50, 0x58, 0x52, 0x2d, 0x55, 0x53, 0x44, 0x43] // "PXR-USDC"
const ZIP64_SENTINEL_32 = 0xffffffff
const ZIP64_SENTINEL_16 = 0xffff

function hasBytes(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.byteLength < magic.length) return false
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false
  }
  return true
}

function validateZipEntryName(name: string): void {
  if (!name || name.includes('\0')) throw new Error('USDZ archive contains an invalid entry name.')
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) {
    throw new Error('USDZ archive contains an absolute entry path.')
  }
  const segments = name.split(/[\\/]/)
  if (segments.some((s) => s === '..')) {
    throw new Error('USDZ archive contains a path traversal entry.')
  }
}

function findEocdOffset(bytes: Uint8Array, dv: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65_557)
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      const commentLen = dv.getUint16(i + 20, true)
      if (i + 22 + commentLen === bytes.byteLength) return i
    }
  }
  return -1
}

function validateUsdzZip(bytes: Uint8Array): { entryCount: number; uncompressedBytes: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder('utf-8')
  const eocd = findEocdOffset(bytes, dv)

  if (eocd >= 0) {
    const totalEntries = dv.getUint16(eocd + 10, true)
    const cdSize = dv.getUint32(eocd + 12, true)
    const cdOffset = dv.getUint32(eocd + 16, true)
    if (totalEntries === ZIP64_SENTINEL_16 || cdSize === ZIP64_SENTINEL_32 || cdOffset === ZIP64_SENTINEL_32) {
      throw new Error('USDZ ZIP64 archives are not supported for browser preview.')
    }
    if (totalEntries > MAX_USDZ_ENTRIES) {
      throw new Error(`USDZ archive exceeds the ${MAX_USDZ_ENTRIES} entry cap.`)
    }
    if (cdOffset + cdSize > bytes.byteLength) {
      throw new Error('USDZ central directory is truncated.')
    }

    let pos = cdOffset
    let uncompressedBytes = 0
    for (let i = 0; i < totalEntries; i++) {
      if (pos + 46 > cdOffset + cdSize || dv.getUint32(pos, true) !== CD_SIG) {
        throw new Error('USDZ central directory entry is invalid or truncated.')
      }
      const flags = dv.getUint16(pos + 8, true)
      const method = dv.getUint16(pos + 10, true)
      const compSize = dv.getUint32(pos + 20, true)
      const uncompSize = dv.getUint32(pos + 24, true)
      const nameLen = dv.getUint16(pos + 28, true)
      const extraLen = dv.getUint16(pos + 30, true)
      const commentLen = dv.getUint16(pos + 32, true)
      const localHeaderOffset = dv.getUint32(pos + 42, true)
      if ((flags & 0x08) !== 0) {
        throw new Error('USDZ entries with data descriptors are not supported for browser preview.')
      }
      if (method !== 0) {
        throw new Error('USDZ archive entries must be uncompressed (STORE).')
      }
      if (compSize === ZIP64_SENTINEL_32 || uncompSize === ZIP64_SENTINEL_32 || localHeaderOffset === ZIP64_SENTINEL_32) {
        throw new Error('USDZ ZIP64 entry size is not supported for browser preview.')
      }
      if (compSize !== uncompSize) {
        throw new Error('USDZ archive entry compressed and uncompressed sizes do not match.')
      }
      const nameEnd = pos + 46 + nameLen
      if (nameEnd > cdOffset + cdSize) throw new Error('USDZ entry name is truncated.')
      const name = decoder.decode(bytes.subarray(pos + 46, nameEnd))
      validateZipEntryName(name)
      uncompressedBytes += uncompSize
      if (uncompressedBytes > MAX_USDZ_UNCOMPRESSED_BYTES) {
        throw new Error('USDZ uncompressed size exceeds the 128 MiB cap.')
      }
      pos = nameEnd + extraLen + commentLen
    }
    return { entryCount: totalEntries, uncompressedBytes }
  }

  // Fallback: scan local file headers when EOCD is absent.
  let pos = 0
  let entryCount = 0
  let uncompressedBytes = 0
  while (pos + 30 <= bytes.byteLength && dv.getUint32(pos, true) === LOCAL_SIG) {
    if (++entryCount > MAX_USDZ_ENTRIES) {
      throw new Error(`USDZ archive exceeds the ${MAX_USDZ_ENTRIES} entry cap.`)
    }
    const flags = dv.getUint16(pos + 6, true)
    const method = dv.getUint16(pos + 8, true)
    const compSize = dv.getUint32(pos + 18, true)
    const uncompSize = dv.getUint32(pos + 22, true)
    const nameLen = dv.getUint16(pos + 26, true)
    const extraLen = dv.getUint16(pos + 28, true)
    if ((flags & 0x08) !== 0) {
      throw new Error('USDZ entries with data descriptors are not supported for browser preview.')
    }
    if (method !== 0) {
      throw new Error('USDZ archive entries must be uncompressed (STORE).')
    }
    if (compSize === ZIP64_SENTINEL_32 || uncompSize === ZIP64_SENTINEL_32) {
      throw new Error('USDZ ZIP64 entry size is not supported for browser preview.')
    }
    if (compSize !== uncompSize) {
      throw new Error('USDZ archive entry compressed and uncompressed sizes do not match.')
    }
    const nameEnd = pos + 30 + nameLen
    if (nameEnd > bytes.byteLength) throw new Error('USDZ entry header is truncated.')
    const name = decoder.decode(bytes.subarray(pos + 30, nameEnd))
    validateZipEntryName(name)
    uncompressedBytes += uncompSize
    if (uncompressedBytes > MAX_USDZ_UNCOMPRESSED_BYTES) {
      throw new Error('USDZ uncompressed size exceeds the 128 MiB cap.')
    }
    pos = nameEnd + extraLen + compSize
  }
  if (entryCount === 0) throw new Error('USDZ archive contains no readable entries.')
  return { entryCount, uncompressedBytes }
}

/** Validates an OpenUSD buffer before passing it to Three.js `USDLoader`. */
export function validateUsdForPreview(bytes: Uint8Array): UsdValidationResult {
  if (bytes.byteLength === 0) throw new Error('USD file is empty.')
  if (bytes.byteLength > MAX_USD_PREVIEW_BYTES) throw new Error('USD file exceeds the 64 MiB preview cap.')

  if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const zipStats = validateUsdzZip(bytes)
    return { format: 'usdz', ...zipStats }
  }
  if (hasBytes(bytes, CRATE_MAGIC)) {
    return { format: 'usdc' }
  }
  const headLen = Math.min(bytes.byteLength, 256)
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, headLen)).replace(/^\uFEFF/, '').trimStart()
  if (head.startsWith('#usda')) {
    return { format: 'usda' }
  }
  throw new Error('File does not have a valid USDZ, USDC, or USDA header.')
}
