/**
 * Builds HTTP responses for file bytes (contract step 7 §2). Used by the /files/:id/raw and
 * /files/:id/sibling routes. Nothing here puts an absolute path, a folder name or an OS error
 * message into a response: failures map to fixed, generic bodies.
 */
import type { Payload } from 'payload'

import sharp from 'sharp'

import { DECODED_IMAGE_EXTS, openImage } from '../analysis/imageDecode'
import { decodePsdComposite, MAX_PSD_DECODE_BYTES } from '../engine/image/psd'
import { thumbnailKeyFor } from '../lib/thumbnailKeys'
import { TEXT_PREVIEW_SLICE_BYTES } from '../preview/textDocument'
import {
  CodeFileExcludedError,
  FileNotFoundError,
  OffLimitsRefError,
  RootUnavailableError,
} from '../storage'
import type { FileAccess, FileDoc } from '../storage'
import { sharedCache, sharedFileAccess } from './shared'
import { resolveGodotSpriteFramesThumbnail, resolveThumbnailBytes } from './thumbnails'

export { resolveGodotSpriteFramesThumbnail, thumbnailKeyFor }

const TYPES: Record<string, string> = {
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  // The <video> player picks its demuxer from this; opaque bytes with nosniff do not play.
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  // The <audio> player likewise (docs/areas/audio.md §5).
  wav: 'audio/wav',
  wave: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  aifc: 'audio/aiff',
  // Fonts for FontFace preview specimens.
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

/** Anything not listed (SVG, HTML, scripts, ...) is served as opaque bytes so a browser never runs it. */
export const contentTypeFor = (ext: string): string => TYPES[ext.toLowerCase()] ?? 'application/octet-stream'

const fail = (status: number, error: string, extra: HeadersInit = {}) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra } })

const errorCodeOf = (e: unknown): string | undefined =>
  e && typeof e === 'object' && 'code' in e && typeof (e as { code?: unknown }).code === 'string'
    ? (e as { code: string }).code
    : undefined

/** Maps any error to a fixed response. The error text is never forwarded. */
export function errorResponse(e: unknown): Response {
  const code = errorCodeOf(e)
  if (e instanceof CodeFileExcludedError || code === 'CODE_FILE_EXCLUDED' || code === 'CODE_FILE_REFUSED') return fail(403, 'code files are not served')
  if (e instanceof OffLimitsRefError || code === 'OFF_LIMITS_REF' || code === 'OUTSIDE_ROOT' || code === 'INVALID_REL_PATH') return fail(400, 'that reference is not allowed')
  if (e instanceof FileNotFoundError || code === 'FILE_NOT_FOUND') return fail(404, 'not found')
  if (e instanceof RootUnavailableError || code === 'ROOT_UNAVAILABLE') return fail(503, 'the folder is not available')
  console.error('[files] unexpected error while serving a file:', e instanceof Error ? e.name : 'unknown')
  return fail(500, 'could not read the file')
}

export const parseId = (raw: string): number | null => (/^\d{1,15}$/.test(raw) ? Number(raw) : null)

/** `bytes=a-b`, `bytes=a-`, `bytes=-n`. null = no usable Range header (serve everything); 'invalid' = 416. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null // other units and multiple ranges: ignored, whole file is sent
  const [, a, b] = m
  if (size <= 0 || (a === '' && b === '')) return 'invalid'
  if (a === '') {
    const n = Number(b)
    if (n === 0) return 'invalid'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(a)
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  return start >= size || end < start ? 'invalid' : { start, end }
}

/** Passes through at most `length` bytes, and fails the stream if the file turned out shorter than promised. */
function exactly(length: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0
  return new TransformStream({
    transform(chunk, controller) {
      const room = length - seen
      if (room <= 0) return
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk
      seen += part.length
      controller.enqueue(part)
    },
    flush(controller) {
      if (seen < length) controller.error(new Error('file shorter than expected'))
    },
  })
}

/** Streams one indexed file, honouring a single Range and If-None-Match. */
export async function serveFileDoc(access: FileAccess, doc: FileDoc, req: Request): Promise<Response> {
  if (doc.class === 'code') return fail(403, 'code files are not served')
  const size = doc.size
  const etag = doc.checksum ? `"${doc.checksum}"` : null
  const headers: Record<string, string> = {
    'Content-Type': contentTypeFor(doc.ext ?? ''),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  }
  if (etag) headers.ETag = etag
  if (etag && req.headers.get('if-none-match')?.split(',').some((t) => t.trim() === etag)) return new Response(null, { status: 304, headers })

  const range = parseRange(req.headers.get('range'), size)
  if (range === 'invalid') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })

  const part = range ?? { start: 0, end: size - 1 }
  const length = size === 0 ? 0 : part.end - part.start + 1
  headers['Content-Length'] = String(length)
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`
  if (length === 0) return new Response(null, { status: 200, headers })

  const stream = await access.openRead(doc.id, range ? { start: range.start, end: range.end } : undefined)
  return new Response(stream.pipeThrough(exactly(length)), { status: range ? 206 : 200, headers })
}

/** GET /files/:id/raw */
export async function handleRaw(payload: Payload, rawId: string, req: Request): Promise<Response> {
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  try {
    const access = sharedFileAccess(payload)
    const doc = await access.get(id)
    if (!doc) return fail(404, 'not found')
    return await serveFileDoc(access, doc, req)
  } catch (e) {
    return errorResponse(e)
  }
}

/**
 * GET /files/:id/text-preview
 * Viewer-only bounded leading slice (`TEXT_PREVIEW_SLICE_BYTES`) for text and listed script previews.
 * Keeps `/files/:id/raw` refusing code files with 403.
 */
export async function handleTextPreview(
  payload: Payload,
  rawId: string,
  _req: Request,
  access: FileAccess = sharedFileAccess(payload),
): Promise<Response> {
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  try {
    if (!access.readTextPreviewSlice) return fail(404, 'not found')
    const { bytes, totalBytes } = await access.readTextPreviewSlice(id, TEXT_PREVIEW_SLICE_BYTES)
    const truncated = totalBytes > bytes.length && bytes.length > 0
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Accept-Ranges': 'none',
      'Content-Length': String(bytes.length),
    }
    if (truncated) headers['Content-Range'] = `bytes 0-${bytes.length - 1}/${totalBytes}`
    return new Response(new Uint8Array(bytes), { status: truncated ? 206 : 200, headers })
  } catch (e) {
    return errorResponse(e)
  }
}

/** GET /files/:id/sibling?ref=<uri> */
export async function handleSibling(payload: Payload, rawId: string, req: Request): Promise<Response> {
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  const ref = new URL(req.url).searchParams.get('ref')
  if (!ref) return fail(400, 'a ref is required')
  try {
    const access = sharedFileAccess(payload)
    const sibling = await access.resolveSibling(id, ref)
    if (!sibling) return fail(404, 'not found')
    return await serveFileDoc(access, sibling, req)
  } catch (e) {
    return errorResponse(e)
  }
}

/** GET /files/:id/thumbnail: the cached WebP, or 404. For GameMaker .yy assets, serves cached room overviews or delegates to the underlying sprite/atlas image's cached thumbnail. */
export async function handleThumbnail(payload: Payload, rawId: string, req: Request): Promise<Response> {
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  try {
    const access = sharedFileAccess(payload)
    const doc = await access.get(id) // refuses code files (403) and files that are not present (404)
    if (!doc) return fail(404, 'not found')
    const cache = sharedCache()
    if (!cache) return fail(404, 'no thumbnail')

    const resolved = await resolveThumbnailBytes(payload, cache, doc, { access })
    if (!resolved) return fail(404, 'no thumbnail')
    const { bytes, etag } = resolved
    const headers: Record<string, string> = {
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'private, max-age=0, must-revalidate',
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    }
    if (req.headers.get('if-none-match')?.split(',').some((t) => t.trim() === etag)) {
      return new Response(null, { status: 304, headers: { ...headers, 'Content-Length': '0' } })
    }
    return new Response(bytes as BodyInit, { status: 200, headers })
  } catch (e) {
    return errorResponse(e)
  }
}

/** Largest file /files/:id/image decodes (same cap as the image analyzer). */
export const DECODED_IMAGE_MAX_BYTES = 256 * 1024 * 1024
/** Tighter cap for SVG rasterization so complex XML documents cannot stall sharp/librsvg. */
export const SVG_DECODE_MAX_BYTES = 16 * 1024 * 1024
/** Caps simultaneous large image decodes so concurrent requests cannot spike RSS unboundedly. */
export const MAX_CONCURRENT_IMAGE_DECODES = 4

let activeDecodes = 0
const decodeWaiters: (() => void)[] = []

async function withDecodeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDecodes >= MAX_CONCURRENT_IMAGE_DECODES) {
    await new Promise<void>((resolve) => decodeWaiters.push(resolve))
  } else {
    activeDecodes++
  }
  try {
    return await fn()
  } finally {
    const next = decodeWaiters.shift()
    if (next) next()
    else activeDecodes--
  }
}

/**
 * GET /files/:id/image: a PNG of an image the browser cannot show itself (TGA, DDS, PCX, TIFF, and
 * BMP so every variant shows). Decoded on request from the file's bytes and never stored; the ETag
 * is the file's checksum, so a browser revalidates for free. Damaged or unsupported files get 415.
 */
export async function handleDecodedImage(payload: Payload, rawId: string, req: Request): Promise<Response> {
  const id = parseId(rawId)
  if (id === null) return fail(404, 'not found')
  try {
    const access = sharedFileAccess(payload)
    const doc = await access.get(id) // refuses code files (403) and files that are not present (404)
    if (!doc) return fail(404, 'not found')
    const ext = (doc.ext ?? '').replace(/^\./, '').toLowerCase()
    const isPsd = ext === 'psd' || ext === 'psb'
    if (!DECODED_IMAGE_EXTS.has(ext) && !isPsd) return fail(415, 'not an image this route decodes')
    const maxBytes = ext === 'svg' ? SVG_DECODE_MAX_BYTES : isPsd ? MAX_PSD_DECODE_BYTES : DECODED_IMAGE_MAX_BYTES
    if (doc.size > maxBytes) return fail(413, 'too large to decode')
    const etag = doc.checksum ? `"${doc.checksum}-png"` : null
    const headers: Record<string, string> = {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    }
    if (etag) headers.ETag = etag
    if (etag && req.headers.get('if-none-match')?.split(',').some((t) => t.trim() === etag)) return new Response(null, { status: 304, headers })

    const decoded = await withDecodeSlot(async (): Promise<{ png?: Buffer; unsupported?: boolean }> => {
      const bytes = await access.readBytes(doc.id, maxBytes)
      try {
        if (isPsd) {
          const psd = decodePsdComposite(bytes)
          if (!psd) return { unsupported: true }
          const raw = Buffer.from(psd.data.buffer, psd.data.byteOffset, psd.data.byteLength)
          let pipeline = sharp(raw, { raw: { width: psd.width, height: psd.height, channels: 4 } })
          if (!psd.hasAlpha) pipeline = pipeline.removeAlpha()
          return { png: await pipeline.png({ compressionLevel: 2 }).toBuffer() }
        }
        const opened = openImage(bytes, ext)
        if (!opened.pipeline) return { unsupported: true }
        let pipeline = opened.pipeline()
        if (!opened.legacy && ext !== 'svg') pipeline = pipeline.rotate() // TIFF orientation
        else if (opened.legacy && !opened.transparent) pipeline = pipeline.removeAlpha()
        return { png: await pipeline.png({ compressionLevel: 2 }).toBuffer() }
      } catch {
        return {}
      }
    })
    if (decoded.unsupported) return fail(415, 'this image format is not decoded')
    if (!decoded.png) return fail(415, 'the image could not be decoded')
    headers['Content-Length'] = String(decoded.png.length)
    return new Response(new Uint8Array(decoded.png), { status: 200, headers })
  } catch (e) {
    return errorResponse(e)
  }
}
