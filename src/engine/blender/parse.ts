/**
 * Clean-room, bounded binary reader for Blender `.blend` files (`src/engine/blender/parse.ts`).
 * Supports classic 12-byte headers (Blender <= 4.x) and extended 17-byte headers (Blender 5.0+).
 * Walks `BHead` datablock records without decoding geometry or allocating large buffers. Browser-safe.
 */

export const MAX_BLEND_BYTES = 16 * 1024 * 1024
export const MAX_BLEND_BLOCKS = 250_000
const MAX_LISTED = 64

export interface BlenderCounts {
  scenes: number
  objects: number
  meshes: number
  materials: number
  images: number
  armatures: number
  actions: number
  cameras: number
  lights: number
  collections: number
  libraries: number
  nodeTrees: number
}

export interface BlenderMeta {
  format: 'blend'
  version: string
  pointerSize: 4 | 8
  endian: 'little' | 'big'
  compressed?: boolean
  blockCount: number
  counts: BlenderCounts
  scenes: string[]
  materials?: string[]
  libraries: string[]
  externalImages: string[]
  packedImages: number
  truncated: boolean
}

const ASCII = (u: Uint8Array, start: number, len: number): string => {
  let out = ''
  const end = Math.min(u.length, start + len)
  for (let i = start; i < end; i++) out += String.fromCharCode(u[i]!)
  return out
}

const CODE_FIELD: Record<string, keyof BlenderCounts> = {
  SC: 'scenes',
  OB: 'objects',
  ME: 'meshes',
  MA: 'materials',
  IM: 'images',
  LI: 'libraries',
  AR: 'armatures',
  AC: 'actions',
  CA: 'cameras',
  LA: 'lights',
  GR: 'collections',
  NT: 'nodeTrees',
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

function readCString(u: Uint8Array, start: number, maxLen: number): string {
  const end = Math.min(u.length, start + maxLen)
  let nul = end
  for (let i = start; i < end; i++) {
    const b = u[i]!
    if (b === 0) {
      nul = i
      break
    }
    if (b < 0x20 || b === 0x7f) return ''
  }
  if (nul <= start) return ''
  try {
    return UTF8_DECODER.decode(u.subarray(start, nul)).trim()
  } catch {
    return ''
  }
}

function readIdName(u: Uint8Array, payloadStart: number, payloadLen: number, ptrSize: 4 | 8, prefix: string): string {
  // Blender ID struct starts with pointers (next, prev, newid, lib, and asset_data since 3.0) before char name[].
  const candidates = [2 * ptrSize, 3 * ptrSize, 4 * ptrSize, 5 * ptrSize]
  for (const rel of candidates) {
    if (rel + 4 > payloadLen) continue
    const s = readCString(u, payloadStart + rel, Math.min(66, payloadLen - rel))
    if (s.startsWith(prefix) && s.length > prefix.length) return s.slice(prefix.length)
  }
  return ''
}

const PATH_EXT_RE = /\.(?:blend|png|jpe?g|webp|tga|bmp|dds|pcx|tiff?|exr|hdr|psd|kra|mp4|mov)$/i

function extractPathsFromBlock(u: Uint8Array, start: number, len: number): string[] {
  const scanLen = Math.min(len, 4096)
  const found: string[] = []
  let cur = ''
  const flush = () => {
    const t = cur.trim()
    cur = ''
    if (t.length >= 4 && t.length <= 512 && (t.startsWith('//') || t.includes('/') || t.includes('\\')) && PATH_EXT_RE.test(t)) {
      found.push(t)
    }
  }
  for (let i = 0; i < scanLen; i++) {
    const b = u[start + i]!
    if (b >= 0x20 && b < 0x7f) cur += String.fromCharCode(b)
    else if (cur) flush()
  }
  if (cur) flush()
  return found
}

function formatVersion(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 3) {
    const maj = Number(digits[0])
    const min = Number(digits.slice(1))
    return `${maj}.${min}`
  }
  if (digits.length >= 4) {
    const maj = Number(digits.slice(0, 2))
    const min = Number(digits.slice(2, 4))
    return `${maj}.${min}`
  }
  return digits || 'unknown'
}

export function isBlenderMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && ASCII(bytes, 0, 7) === 'BLENDER'
}

/**
 * Parses an uncompressed Blender `.blend` buffer into bounded metadata. Throws an Error if the
 * header is not valid `BLENDER` magic.
 */
export function parseBlenderBuffer(bytes: Uint8Array, compressed = false): BlenderMeta {
  if (!isBlenderMagic(bytes)) {
    throw new Error('Not a Blender .blend file (missing BLENDER header)')
  }

  let pointerSize: 4 | 8 = 8
  let littleEndian = true
  let version = 'unknown'
  let offset = 12
  let extendedBHead = false

  const b7 = bytes[7]!
  const b8 = bytes[8]!
  if (b7 >= 0x30 && b7 <= 0x39 && b8 >= 0x30 && b8 <= 0x39 && bytes.length >= 17) {
    // Blender 5.0+ extended header: BLENDER<2-digit-hdrSize><ptr:-/_><fmt:2><endian:v/V><4-digit-ver>
    const hdrSize = Number(ASCII(bytes, 7, 2))
    if (!Number.isFinite(hdrSize) || hdrSize < 17 || hdrSize > 64 || hdrSize > bytes.length) {
      throw new Error('Invalid Blender extended header size')
    }
    pointerSize = bytes[9] === 0x5f ? 4 : 8
    littleEndian = bytes[12] === 0x76
    version = formatVersion(ASCII(bytes, 13, 4))
    offset = hdrSize
    extendedBHead = true
  } else {
    if (b7 !== 0x5f && b7 !== 0x2d) throw new Error('Invalid Blender pointer width marker')
    if (b8 !== 0x76 && b8 !== 0x56) throw new Error('Invalid Blender endianness marker')
    pointerSize = b7 === 0x5f ? 4 : 8
    littleEndian = b8 === 0x76
    version = formatVersion(ASCII(bytes, 9, 3))
    offset = 12
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const bheadSize = extendedBHead ? 32 : pointerSize === 4 ? 20 : 24
  const counts: BlenderCounts = {
    scenes: 0,
    objects: 0,
    meshes: 0,
    materials: 0,
    images: 0,
    armatures: 0,
    actions: 0,
    cameras: 0,
    lights: 0,
    collections: 0,
    libraries: 0,
    nodeTrees: 0,
  }

  const scenes: string[] = []
  const materials: string[] = []
  const libSet = new Set<string>()
  const extImgSet = new Set<string>()
  let blockCount = 0
  let packedImages = 0
  let truncated = false

  while (offset + bheadSize <= bytes.length) {
    if (blockCount >= MAX_BLEND_BLOCKS) {
      truncated = true
      break
    }
    const code = ASCII(bytes, offset, 4).replace(/\0/g, '')
    if (code === 'ENDB') break

    let payloadLen: number
    if (extendedBHead) {
      const lenLo = view.getUint32(offset + (littleEndian ? 16 : 20), littleEndian)
      const lenHi = view.getUint32(offset + (littleEndian ? 20 : 16), littleEndian)
      payloadLen = lenHi * 0x1_0000_0000 + lenLo
    } else {
      payloadLen = view.getInt32(offset + 4, littleEndian)
    }

    const payloadStart = offset + bheadSize
    if (payloadLen < 0 || payloadLen > MAX_BLEND_BYTES || payloadStart + payloadLen > bytes.length) {
      truncated = true
      break
    }

    blockCount++
    const two = code.slice(0, 2)
    const countKey = CODE_FIELD[two]
    if (countKey && code.length <= 2) {
      counts[countKey]++
    }

    if (two === 'SC' && code.length <= 2 && scenes.length < MAX_LISTED) {
      const name = readIdName(bytes, payloadStart, payloadLen, pointerSize, 'SC')
      if (name) scenes.push(name)
    } else if (two === 'MA' && code.length <= 2 && materials.length < MAX_LISTED) {
      const name = readIdName(bytes, payloadStart, payloadLen, pointerSize, 'MA')
      if (name) materials.push(name)
    } else if (two === 'LI' && code.length <= 2) {
      for (const p of extractPathsFromBlock(bytes, payloadStart, payloadLen)) {
        if (libSet.size < MAX_LISTED) libSet.add(p)
      }
    } else if (two === 'IM' && code.length <= 2) {
      const paths = extractPathsFromBlock(bytes, payloadStart, payloadLen)
      if (paths.length === 0) packedImages++
      for (const p of paths) {
        if (extImgSet.size < MAX_LISTED) extImgSet.add(p)
      }
    }

    offset = payloadStart + payloadLen
  }

  return {
    format: 'blend',
    version,
    pointerSize,
    endian: littleEndian ? 'little' : 'big',
    ...(compressed ? { compressed: true } : {}),
    blockCount,
    counts,
    scenes,
    ...(materials.length > 0 ? { materials } : {}),
    libraries: [...libSet],
    externalImages: [...extImgSet],
    packedImages,
    truncated,
  }
}
