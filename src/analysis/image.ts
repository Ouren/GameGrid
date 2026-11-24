import exifr from 'exifr'
import sharp from 'sharp'

import type { Analyzer, FileDoc } from './types'

const EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const MAX_READ_BYTES = 256 * 1024 * 1024
const OVERSIZE = 4096
const THUMB = 256
/** Selected, non-GPS EXIF fields only. */
const EXIF_FIELDS = ['Make', 'Model', 'Orientation', 'DateTimeOriginal', 'Software', 'ColorSpace', 'XResolution', 'YResolution']

const isPot = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

async function readExif(bytes: Uint8Array): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = (await exifr.parse(bytes as Buffer, { gps: false, pick: EXIF_FIELDS, translateValues: true })) as Record<string, unknown> | undefined
    if (!raw) return undefined
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (/gps/i.test(k) || v === undefined) continue
      out[k] = v instanceof Date ? v.toISOString() : v
    }
    return Object.keys(out).length ? out : undefined
  } catch {
    return undefined // unreadable EXIF is not a failure of the image
  }
}

export const imageAnalyzer: Analyzer = {
  id: 'image',
  version: 1,
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, MAX_READ_BYTES)
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // limitInputPixels stays at sharp's default (268,402,689); failOn 'error' rejects damaged files.
    const meta = await sharp(input, { failOn: 'error' }).metadata()
    const width = meta.width
    const height = meta.pageHeight ?? meta.height
    if (!width || !height) throw new Error('Image has no readable dimensions')
    const frames = meta.pages && meta.pages > 1 ? meta.pages : 1
    const hasAlpha = meta.hasAlpha === true

    const metadata: Record<string, unknown> = {
      width,
      height,
      format: meta.format,
      channels: meta.channels,
      hasAlpha,
      frames,
    }
    const exif = await readExif(input)
    if (exif) metadata.exif = exif

    const tags = ['image']
    if (frames > 1) tags.push('animated')
    if (hasAlpha) tags.push('alpha')
    if (isPot(width) && isPot(height)) tags.push('power-of-two')
    if (width > OVERSIZE || height > OVERSIZE) tags.push('oversize')

    signal?.throwIfAborted()
    const thumbnail = await sharp(input, { failOn: 'error' })
      .rotate()
      .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer()
    return { tags, metadata, thumbnail: new Uint8Array(thumbnail) }
  },
}
