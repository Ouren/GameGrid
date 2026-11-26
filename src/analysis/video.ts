// Video container headers only (MP4/MOV box tree, WebM/Matroska EBML). No media is decoded.
// All bytes come through FileAccess; the input is untrusted, so every read is bounds-checked,
// depth and element counts are capped, and anything unexpected throws VideoParseError.
// Ranged openRead (not readBytes) because readBytes refuses any file larger than its cap.
import type { FileAccess } from '@/storage/fileAccess'

import type { Analyzer, FileDoc } from './types'

export const VIDEO_HEAD_BYTES = 4 * 1024 * 1024
/** Largest `moov` box read when it sits past the head (moov-at-end). */
export const VIDEO_MOOV_MAX_BYTES = 4 * 1024 * 1024

const EXTS = new Set(['mp4', 'm4v', 'mov', 'webm'])
const MAX_TOP_BOXES = 64
const MAX_ELEMENTS = 20_000

export class VideoParseError extends Error {
  constructor(why: string) {
    super(`Video header could not be read: ${why}`)
    this.name = 'VideoParseError'
  }
}

interface VideoInfo {
  container: 'mp4' | 'mov' | 'webm' | 'matroska'
  durationS?: number
  width?: number
  height?: number
  fps?: number
  codec?: string
  hasAudio: boolean
}

type Budget = { left: number }

function spend(b: Budget): void {
  if (--b.left < 0) throw new VideoParseError('too many elements')
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

function need(b: Uint8Array, offset: number, length: number): void {
  if (offset < 0 || offset + length > b.length) throw new VideoParseError('truncated')
}
const u16 = (b: Uint8Array, o: number) => (need(b, o, 2), view(b).getUint16(o))
const u32 = (b: Uint8Array, o: number) => (need(b, o, 4), view(b).getUint32(o))
const u64 = (b: Uint8Array, o: number) => u32(b, o) * 2 ** 32 + u32(b, o + 4)

function ascii(b: Uint8Array, o: number, n: number): string {
  need(b, o, n)
  let s = ''
  for (let i = o; i < o + n; i++) s += b[i]! >= 0x20 && b[i]! < 0x7f ? String.fromCharCode(b[i]!) : '?'
  return s
}

const dimension = (n: number) => (Number.isInteger(n) && n > 0 && n <= 65535 ? n : undefined)
const frameRate = (n: number) => (Number.isFinite(n) && n > 0 && n <= 1000 ? Math.round(n * 1000) / 1000 : undefined)
const seconds = (n: number) => (Number.isFinite(n) && n > 0 && n < 1e8 ? Math.round(n * 1000) / 1000 : undefined)

// ---------- MP4 / MOV ----------

interface Box {
  type: string
  body: Uint8Array
}

function boxHeader(b: Uint8Array, o: number, available: number): { type: string; header: number; size: number } {
  let size = u32(b, o)
  const type = ascii(b, o + 4, 4)
  let header = 8
  if (size === 1) {
    size = u64(b, o + 8)
    header = 16
  } else if (size === 0) size = available // runs to the end of its parent
  if (!Number.isSafeInteger(size) || size < header) throw new VideoParseError(`bad size for box ${type}`)
  return { type, header, size }
}

/** One level of the tree. The parsers below name each level, so depth is fixed by the code. */
function children(b: Uint8Array, budget: Budget): Box[] {
  const out: Box[] = []
  let o = 0
  while (o + 8 <= b.length) {
    spend(budget)
    const h = boxHeader(b, o, b.length - o)
    if (o + h.size > b.length) throw new VideoParseError(`box ${h.type} overruns its parent`)
    out.push({ type: h.type, body: b.subarray(o + h.header, o + h.size) })
    o += h.size
  }
  return out
}

const find = (boxes: Box[], type: string): Uint8Array | undefined => boxes.find((x) => x.type === type)?.body

/** mvhd and mdhd share the layout up to the duration. */
function timing(b: Uint8Array): { timescale: number; duration: number | undefined } {
  need(b, 0, 4)
  const v1 = b[0] === 1
  const timescale = u32(b, v1 ? 20 : 12)
  const raw = v1 ? u64(b, 24) : u32(b, 16)
  const unknown = v1 ? raw >= 2 ** 63 : raw === 0xffffffff
  return { timescale, duration: unknown ? undefined : raw }
}

/** Mean rate from the sample timing table: samples divided by their total duration. */
function sttsRate(b: Uint8Array, timescale: number, signal?: AbortSignal): number | undefined {
  const entries = u32(b, 4)
  need(b, 8, entries * 8) // bounds the loop by the box size (at most the moov cap)
  signal?.throwIfAborted()
  let samples = 0
  let ticks = 0
  const dv = view(b)
  for (let i = 0; i < entries; i++) {
    const count = dv.getUint32(8 + i * 8)
    samples += count
    ticks += count * dv.getUint32(12 + i * 8)
  }
  return ticks > 0 && timescale > 0 ? frameRate((samples * timescale) / ticks) : undefined
}

function parseMoov(moov: Uint8Array, container: 'mp4' | 'mov', signal?: AbortSignal): VideoInfo {
  const budget: Budget = { left: MAX_ELEMENTS }
  const top = children(moov, budget)
  const info: VideoInfo = { container, hasAudio: false }
  const mvhd = find(top, 'mvhd')
  if (mvhd) {
    const t = timing(mvhd)
    if (t.timescale > 0 && t.duration !== undefined) info.durationS = seconds(t.duration / t.timescale)
  }
  let sawVideo = false
  for (const trak of top.filter((x) => x.type === 'trak')) {
    const parts = children(trak.body, budget)
    const mdiaBody = find(parts, 'mdia')
    if (!mdiaBody) continue
    const mdia = children(mdiaBody, budget)
    const hdlr = find(mdia, 'hdlr')
    if (!hdlr) continue
    const handler = ascii(hdlr, 8, 4)
    if (handler === 'soun') info.hasAudio = true
    if (handler !== 'vide' || sawVideo) continue
    sawVideo = true

    const minf = find(mdia, 'minf')
    const stblBody = minf && find(children(minf, budget), 'stbl')
    const stbl = stblBody ? children(stblBody, budget) : []
    const stsd = find(stbl, 'stsd')
    if (stsd && u32(stsd, 4) > 0) {
      // First entry starts at 8: size, fourcc at 12, ..., width at 40, height at 42.
      info.codec = ascii(stsd, 12, 4)
      if (stsd.length >= 44) {
        info.width = dimension(u16(stsd, 40))
        info.height = dimension(u16(stsd, 42))
      }
    }
    const tkhd = find(parts, 'tkhd')
    if (tkhd && (!info.width || !info.height)) {
      // Display size, 16.16 fixed point, is the last 8 bytes.
      info.width = dimension(Math.round(u32(tkhd, tkhd.length - 8) / 65536))
      info.height = dimension(Math.round(u32(tkhd, tkhd.length - 4) / 65536))
    }
    const mdhd = find(mdia, 'mdhd')
    const stts = find(stbl, 'stts')
    if (mdhd && stts) info.fps = sttsRate(stts, timing(mdhd).timescale, signal)
  }
  if (!sawVideo) throw new VideoParseError('no video track')
  return info
}

type ReadRange = (start: number, length: number) => Promise<Uint8Array>

/** Walks the top-level boxes (headers only) to `moov`, wherever it is in the file. */
async function parseMp4(head: Uint8Array, fileSize: number, ext: string, read: ReadRange, signal?: AbortSignal): Promise<VideoInfo> {
  let offset = 0
  let brand = ''
  for (let i = 0; i < MAX_TOP_BOXES && offset + 8 <= fileSize; i++) {
    const want = Math.min(16, fileSize - offset)
    const hb = offset + want <= head.length ? head.subarray(offset, offset + want) : await read(offset, want)
    const h = boxHeader(hb, 0, fileSize - offset)
    if (h.type === 'ftyp' && offset + 12 <= head.length) brand = ascii(head, offset + 8, 4)
    if (h.type === 'moov') {
      if (offset + h.size > fileSize) throw new VideoParseError('moov is truncated')
      const length = h.size - h.header
      let body: Uint8Array
      if (offset + h.size <= head.length) body = head.subarray(offset + h.header, offset + h.size)
      else {
        if (length > VIDEO_MOOV_MAX_BYTES) throw new VideoParseError('moov is too large')
        body = await read(offset + h.header, length)
        if (body.length < length) throw new VideoParseError('moov is truncated')
      }
      return parseMoov(body, ext === 'mov' || brand === 'qt  ' ? 'mov' : 'mp4', signal)
    }
    offset += h.size
  }
  throw new VideoParseError('no moov box')
}

// ---------- WebM / Matroska ----------

const ID = {
  ebml: 0x1a45dfa3,
  docType: 0x4282,
  segment: 0x18538067,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackType: 0x83,
  codecId: 0x86,
  defaultDuration: 0x23e383,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cluster: 0x1f43b675,
} as const

/** EBML variable-length integer. IDs keep the length marker; sizes drop it (all ones = unknown). */
function vint(b: Uint8Array, o: number, isId: boolean): { value: number; length: number; unknown: boolean } {
  need(b, o, 1)
  const first = b[o]!
  const length = Math.clz32(first) - 23
  if (first === 0 || length > (isId ? 4 : 8)) throw new VideoParseError('bad EBML integer')
  need(b, o, length)
  const mask = 0xff >> length
  let value = isId ? first : first & mask
  let ones = (first & mask) === mask
  for (let i = 1; i < length; i++) {
    value = value * 256 + b[o + i]!
    ones &&= b[o + i] === 0xff
  }
  return { value, length, unknown: !isId && ones }
}

interface Element {
  id: number
  body: Uint8Array
  /** False when the buffer ends before the element does (only possible with `partial`). */
  complete: boolean
}

/** `partial`: the buffer is the start of a larger file, so a trailing element may be cut off. */
function* elements(b: Uint8Array, budget: Budget, partial: boolean): Generator<Element> {
  let o = 0
  while (o < b.length) {
    spend(budget)
    let header: { id: number; start: number; size: number; unknown: boolean }
    try {
      const i = vint(b, o, true)
      const s = vint(b, o + i.length, false)
      header = { id: i.value, start: o + i.length + s.length, size: s.value, unknown: s.unknown }
    } catch (e) {
      if (partial) return
      throw e
    }
    const end = header.unknown ? b.length : header.start + header.size
    const complete = !header.unknown && end <= b.length
    if (!complete && !partial && !header.unknown) throw new VideoParseError('element overruns its parent')
    yield { id: header.id, body: b.subarray(header.start, Math.min(end, b.length)), complete }
    o = end
  }
}

function uint(b: Uint8Array): number {
  if (b.length > 8) throw new VideoParseError('integer too long')
  let n = 0
  for (const byte of b) n = n * 256 + byte
  return n
}

function float(b: Uint8Array): number {
  if (b.length === 4) return view(b).getFloat32(0)
  if (b.length === 8) return view(b).getFloat64(0)
  throw new VideoParseError('bad float')
}

/** An EBML string, without its zero padding. */
const text = (b: Uint8Array, max: number) => ascii(b, 0, Math.min(b.length, max)).replace(/\?+$/, '')

const WEBM_FOURCC: Record<string, string> = { V_VP8: 'vp08', V_VP9: 'vp09', V_AV1: 'av01', 'V_MPEG4/ISO/AVC': 'avc1', 'V_MPEGH/ISO/HEVC': 'hvc1' }

function parseTracks(body: Uint8Array, info: VideoInfo, budget: Budget, seen: { video: boolean }): void {
  for (const entry of elements(body, budget, false)) {
    if (entry.id !== ID.trackEntry) continue
    let type = 0
    let codec = ''
    let defaultDuration = 0
    let video: Uint8Array | undefined
    for (const f of elements(entry.body, budget, false)) {
      if (f.id === ID.trackType) type = uint(f.body)
      else if (f.id === ID.codecId) codec = text(f.body, 32)
      else if (f.id === ID.defaultDuration) defaultDuration = uint(f.body)
      else if (f.id === ID.video) video = f.body
    }
    if (type === 2) info.hasAudio = true
    if (type !== 1 || seen.video) continue
    seen.video = true
    if (codec) info.codec = Object.hasOwn(WEBM_FOURCC, codec) ? WEBM_FOURCC[codec] : codec
    if (defaultDuration > 0) info.fps = frameRate(1e9 / defaultDuration)
    if (video) {
      for (const f of elements(video, budget, false)) {
        if (f.id === ID.pixelWidth) info.width = dimension(uint(f.body))
        else if (f.id === ID.pixelHeight) info.height = dimension(uint(f.body))
      }
    }
  }
}

function parseWebm(head: Uint8Array): VideoInfo {
  const budget: Budget = { left: MAX_ELEMENTS }
  let docType = ''
  for (const top of elements(head, budget, true)) {
    if (top.id === ID.ebml) {
      for (const f of elements(top.body, budget, false)) if (f.id === ID.docType) docType = text(f.body, 16)
      continue
    }
    if (top.id !== ID.segment) continue
    if (docType !== 'webm' && docType !== 'matroska') throw new VideoParseError('not a WebM or Matroska file')
    const info: VideoInfo = { container: docType, hasAudio: false }
    const seen = { video: false }
    for (const el of elements(top.body, budget, true)) {
      if (el.id === ID.cluster) break // media data starts; headers come before it
      if (!el.complete) continue
      if (el.id === ID.info) {
        let scale = 1_000_000
        let duration: number | undefined
        for (const f of elements(el.body, budget, false)) {
          if (f.id === ID.timestampScale) scale = uint(f.body)
          else if (f.id === ID.duration) duration = float(f.body)
        }
        if (duration !== undefined) info.durationS = seconds((duration * scale) / 1e9)
      } else if (el.id === ID.tracks) parseTracks(el.body, info, budget, seen)
    }
    if (!seen.video) throw new VideoParseError('no video track')
    return info
  }
  throw new VideoParseError('no segment')
}

// ---------- analyzer ----------

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/**
 * Reads [start, start+length) and never keeps more than `length` bytes. Every caller's length is
 * capped (VIDEO_HEAD_BYTES, VIDEO_MOOV_MAX_BYTES, a box header), so a cancel waits for the range:
 * cancelling a file stream mid-read crashed Node on Windows (see gamemaker.ts).
 */
async function readRange(access: FileAccess, id: FileDoc['id'], start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const reader = (await access.openRead(id, { start, end: start + length - 1 })).getReader()
  const out = new Uint8Array(length)
  let got = 0
  try {
    while (got < length) {
      const { done, value } = await reader.read()
      if (done) break
      const part = value.subarray(0, length - got)
      out.set(part, got)
      got += part.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  signal?.throwIfAborted()
  return out.subarray(0, got)
}

export const videoAnalyzer: Analyzer = {
  id: 'video',
  version: 1,
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const size = file.size
    if (!Number.isSafeInteger(size) || size < 12) throw new VideoParseError('file is too small')
    const read: ReadRange = (start, length) => readRange(access, file.id, start, length, signal)
    const head = await read(0, Math.min(size, VIDEO_HEAD_BYTES))
    // The content decides the parser, not the extension.
    const info = u32(head, 0) === ID.ebml ? parseWebm(head) : await parseMp4(head, size, extOf(file), read, signal)

    const metadata: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(info)) if (v !== undefined) metadata[k] = v
    return { tags: info.hasAudio ? ['video', 'has-audio'] : ['video'], metadata }
  },
}
