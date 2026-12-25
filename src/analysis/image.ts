import { inflateSync } from 'node:zlib'

import exifr from 'exifr'
import sharp from 'sharp'

import { decodeAseprite, MAX_ASE_BYTES } from '@/engine/image/aseprite'
import { HEADER_ONLY_IMAGE_EXTS, HDR_IMAGE_EXTS } from '@/engine/image/exts'
import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from '@/engine/image/hdrExr'
import { decodePsdComposite, MAX_PSD_DECODE_BYTES } from '@/engine/image/psd'
import { PRODUCTION_HEADER_MAX_BYTES, readProductionImageInfo } from '@/engine/image/productionHeaders'
import type { FileAccess } from '@/storage/fileAccess'

import { IMAGE_ANALYSIS_EXTS, openImage } from './imageDecode'
import { readRange } from './readRange'
import type { Analyzer, FileDoc } from './types'

const MAX_READ_BYTES = 256 * 1024 * 1024
const OVERSIZE = 4096
const THUMB = 256
/** Selected, non-GPS EXIF fields only. */
const EXIF_FIELDS = ['Make', 'Model', 'Orientation', 'DateTimeOriginal', 'Software', 'ColorSpace', 'XResolution', 'YResolution']

const isPot = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

function sizeTags(width: number, height: number, hasAlpha: boolean): string[] {
  const tags = ['image']
  if (hasAlpha) tags.push('alpha')
  if (isPot(width) && isPot(height)) tags.push('power-of-two')
  if (width > OVERSIZE || height > OVERSIZE) tags.push('oversize')
  return tags
}

async function readBoundedHeader(access: FileAccess, file: FileDoc, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const cap = typeof file.size === 'number' && file.size > 0 ? Math.min(file.size, maxBytes) : maxBytes
  if (typeof access.openRead === 'function') return readRange(access, file.id, 0, cap, signal)
  return (await access.readBytes(file.id, MAX_READ_BYTES)).subarray(0, maxBytes)
}

/**
 * BMP, TGA, PCX and DDS: facts from the header, alpha from the decoded pixels. A DDS whose pixels
 * are not decoded here (BC7, float formats, ...) is still described, without a thumbnail.
 */
async function analyzeLegacy(opened: ReturnType<typeof openImage>, signal?: AbortSignal) {
  const info = opened.legacy!
  const hasAlpha = opened.pipeline ? opened.transparent === true : info.hasAlpha
  const metadata: Record<string, unknown> = {
    width: info.width,
    height: info.height,
    format: info.format,
    channels: hasAlpha ? 4 : 3,
    hasAlpha,
    frames: 1,
    bitsPerPixel: info.bitsPerPixel,
    compression: info.compression,
  }
  if (info.mipmaps !== undefined) metadata.mipmaps = info.mipmaps
  if (info.cubemap) metadata.cubemap = true
  if (info.depth !== undefined) metadata.depth = info.depth
  if (info.arraySize !== undefined) metadata.arraySize = info.arraySize
  if (info.dxgiFormat !== undefined) metadata.dxgiFormat = info.dxgiFormat
  if (!info.decodable) metadata.decodable = false

  const tags = sizeTags(info.width, info.height, hasAlpha)
  if (info.cubemap) tags.push('cubemap')
  if ((info.mipmaps ?? 1) > 1) tags.push('mipmaps')
  if (!opened.pipeline) return { tags, metadata }

  signal?.throwIfAborted()
  let pipeline = opened.pipeline().resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
  if (!hasAlpha) pipeline = pipeline.removeAlpha()
  const thumbnail = await pipeline.webp().toBuffer()
  return { tags, metadata, thumbnail: new Uint8Array(thumbnail) }
}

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
  accepts: (file) => IMAGE_ANALYSIS_EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file)
    if (HDR_IMAGE_EXTS.has(ext)) {
      const headerBytes = await readBoundedHeader(access, file, HDR_HEADER_MAX_BYTES, signal)
      const info = readHdrExrInfo(headerBytes, ext)
      const metadata: Record<string, unknown> = {
        width: info.width,
        height: info.height,
        format: info.format,
        channels: info.channels,
        hasAlpha: info.hasAlpha,
        frames: 1,
        bitsPerPixel: info.bitsPerPixel,
        compression: info.compression,
        pixelFormat: info.pixelFormat,
        hdr: true,
      }
      if (info.channelNames) metadata.channelNames = info.channelNames
      if (info.exposure !== undefined) metadata.exposure = info.exposure
      if (info.tiled) metadata.tiled = true
      if (info.multipart) metadata.multipart = true
      if (info.deep) metadata.deep = true
      return { tags: [...sizeTags(info.width, info.height, info.hasAlpha), 'hdr'], metadata }
    }
    if (HEADER_ONLY_IMAGE_EXTS.has(ext)) {
      const headerBytes = await readBoundedHeader(access, file, PRODUCTION_HEADER_MAX_BYTES, signal)
      const info = readProductionImageInfo(headerBytes, ext)
      const metadata: Record<string, unknown> = {
        width: info.width,
        height: info.height,
        format: info.format,
        channels: info.channels,
        hasAlpha: info.hasAlpha,
        frames: info.frames,
      }
      if (info.bitsPerPixel !== undefined) metadata.bitsPerPixel = info.bitsPerPixel
      if (info.bitDepth !== undefined) metadata.bitDepth = info.bitDepth
      if (info.compression !== undefined) metadata.compression = info.compression
      if (info.pixelFormat !== undefined) metadata.pixelFormat = info.pixelFormat
      if (info.colorMode !== undefined) metadata.colorMode = info.colorMode
      if (info.mipmaps !== undefined) metadata.mipmaps = info.mipmaps
      if (info.cubemap) metadata.cubemap = true
      if (info.depth !== undefined) metadata.depth = info.depth
      if (info.arraySize !== undefined) metadata.arraySize = info.arraySize
      if (info.layerCount !== undefined) metadata.layerCount = info.layerCount
      if (info.colorCount !== undefined) metadata.colorCount = info.colorCount
      if (info.gridWidth !== undefined) metadata.gridWidth = info.gridWidth
      if (info.gridHeight !== undefined) metadata.gridHeight = info.gridHeight

      const tags = sizeTags(info.width, info.height, info.hasAlpha)
      tags.push(info.tag)
      if (info.frames > 1) tags.push('animated')
      if (info.cubemap) tags.push('cubemap')
      if ((info.mipmaps ?? 1) > 1) tags.push('mipmaps')

      let thumbnail: Uint8Array | undefined
      if (typeof access.readBytes === 'function') {
        const isPsd = ext === 'psd' || ext === 'psb'
        const isAse = ext === 'ase' || ext === 'aseprite'
        const sizeCap = isPsd ? MAX_PSD_DECODE_BYTES : MAX_ASE_BYTES
        if ((isPsd || isAse) && (typeof file.size !== 'number' || file.size <= sizeCap)) {
          try {
            const fullBytes = await access.readBytes(file.id, sizeCap)
            signal?.throwIfAborted()
            if (isPsd) {
              const psd = decodePsdComposite(fullBytes)
              if (psd) {
                metadata.compositeDecoded = true
                if (psd.layers.length > 0) {
                  metadata.layerCount = psd.layers.length
                  metadata.layerNames = psd.layers.slice(0, 64).map((l) => l.name)
                }
                const raw = Buffer.from(psd.data.buffer, psd.data.byteOffset, psd.data.byteLength)
                let pipe = sharp(raw, { raw: { width: psd.width, height: psd.height, channels: 4 } })
                  .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
                if (!psd.hasAlpha) pipe = pipe.removeAlpha()
                thumbnail = new Uint8Array(await pipe.webp().toBuffer())
              } else {
                metadata.compositeDecoded = false
              }
            } else if (isAse) {
              const ase = decodeAseprite(
                fullBytes,
                (comp, maxOut) => new Uint8Array(inflateSync(comp, { maxOutputLength: maxOut })),
                { maxFrames: 1 },
              )
              if (ase.layers.length > 0) {
                metadata.layerCount = ase.layers.length
                metadata.layerNames = ase.layers.slice(0, 64).map((l) => l.name)
              }
              if (ase.tags.length > 0) {
                metadata.tagNames = ase.tags.slice(0, 64).map((t) => t.name)
              }
              const f0 = ase.frames[0]
              if (f0) {
                const raw = Buffer.from(f0.rgba.buffer, f0.rgba.byteOffset, f0.rgba.byteLength)
                let pipe = sharp(raw, { raw: { width: ase.width, height: ase.height, channels: 4 } })
                  .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
                if (!ase.hasAlpha) pipe = pipe.removeAlpha()
                thumbnail = new Uint8Array(await pipe.webp().toBuffer())
              }
            }
          } catch (err) {
            if (signal?.aborted) throw err
            // Header-only metadata stays valid even if composite decoding fails.
          }
        }
      }
      return thumbnail ? { tags, metadata, thumbnail } : { tags, metadata }
    }
    const bytes = await access.readBytes(file.id, MAX_READ_BYTES)
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const opened = openImage(bytes, ext)
    if (opened.legacy) return analyzeLegacy(opened, signal)
    const meta = await opened.pipeline!().metadata()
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

    const tags = sizeTags(width, height, hasAlpha)
    if (frames > 1) tags.push('animated')

    signal?.throwIfAborted()
    const thumbnail = await opened.pipeline!()
      .rotate()
      .resize(THUMB, THUMB, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer()
    return { tags, metadata, thumbnail: new Uint8Array(thumbnail) }
  },
}
