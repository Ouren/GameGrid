/**
 * The pixel size of a PNG, JPEG, WebP or BMP file, read from its header so that a picture over the
 * caps is refused before anything decodes it (docs/engines/quake.md §6). Pure, linear, never throws.
 * The bytes are untrusted: a size is only what the header says, so check the decoded picture again.
 */
export interface ImageSize {
  format: 'png' | 'jpeg' | 'webp' | 'bmp'
  width: number
  height: number
}

const size = (format: ImageSize['format'], width: number, height: number): ImageSize | null => (width > 0 && height > 0 ? { format, width, height } : null)

const holds = (bytes: Uint8Array, at: number, text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false
  return true
}

function png(bytes: Uint8Array, view: DataView): ImageSize | null {
  // The IHDR chunk comes first: length at 8, name at 12, width and height from 16.
  if (bytes.length < 24 || !holds(bytes, 12, 'IHDR')) return null
  return size('png', view.getUint32(16), view.getUint32(20))
}

/** Walks the segments to the first frame header. Every step moves forward, so it ends. */
function jpeg(bytes: Uint8Array, view: DataView): ImageSize | null {
  let at = 2
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]!
    if (marker === 0xff) {
      at++ // a fill byte
      continue
    }
    // Markers without a length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2
      continue
    }
    // The end of the picture, or the start of its data: there was no frame header.
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda || at + 3 >= bytes.length) return null
    const length = view.getUint16(at + 2)
    if (length < 2) return null
    // Frame headers are C0 to CF, except the tables C4 and CC and the reserved C8.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // length (2), precision (1), height (2), width (2)
      if (length < 7 || at + 9 > bytes.length) return null
      return size('jpeg', view.getUint16(at + 7), view.getUint16(at + 5))
    }
    at += 2 + length
  }
  return null
}

const uint24 = (view: DataView, at: number): number => view.getUint16(at, true) + view.getUint8(at + 2) * 65536

function webp(bytes: Uint8Array, view: DataView): ImageSize | null {
  // 'RIFF' size 'WEBP', then the first chunk: name at 12, size at 16, body from 20.
  if (bytes.length < 25) return null
  if (holds(bytes, 12, 'VP8X')) {
    // The canvas, which is what a decoder returns: width - 1 and height - 1, 24 bits each.
    return bytes.length < 30 ? null : size('webp', uint24(view, 24) + 1, uint24(view, 27) + 1)
  }
  if (holds(bytes, 12, 'VP8L')) {
    if (bytes[20] !== 0x2f) return null
    const bits = view.getUint32(21, true)
    return size('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
  }
  if (holds(bytes, 12, 'VP8 ')) {
    // A 3-byte frame tag, the start code, then 14 bits each of width and height.
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    return size('webp', view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
  }
  return null
}

function bmp(bytes: Uint8Array, view: DataView): ImageSize | null {
  if (bytes.length < 22) return null
  const header = view.getUint32(14, true)
  // The old 12-byte header has 16-bit sizes.
  if (header === 12) return size('bmp', view.getUint16(18, true), view.getUint16(20, true))
  if (![40, 52, 56, 64, 108, 124].includes(header) || bytes.length < 26) return null
  // A negative height means the rows run from the top.
  return size('bmp', view.getInt32(18, true), Math.abs(view.getInt32(22, true)))
}

/** Null when the bytes are not one of the four formats, or the header is cut or unusable. */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 4) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (holds(bytes, 0, '\x89PNG\r\n\x1a\n')) return png(bytes, view)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes, view)
  if (holds(bytes, 0, 'RIFF') && holds(bytes, 8, 'WEBP')) return webp(bytes, view)
  if (holds(bytes, 0, 'BM')) return bmp(bytes, view)
  return null
}
