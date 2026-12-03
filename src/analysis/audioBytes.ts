// Shared parts of the audio analyzer (docs/areas/audio.md): the error type, the facts, bounds-checked
// byte reads, the bounded file reader every parser goes through, and loop and comment helpers.
// The input is untrusted: every read is checked, and anything unexpected throws AudioParseError.
import { readRange } from './readRange'
import type { FileDoc } from './types'
import type { FileAccess } from '@/storage/fileAccess'

export class AudioParseError extends Error {
  constructor(why: string) {
    super(`Audio header could not be read: ${why}`)
    this.name = 'AudioParseError'
  }
}
export const fail = (why: string) => new AudioParseError(why)

/** The first read; most headers sit inside it. */
export const AUDIO_HEAD_BYTES = 1024 * 1024
/** Whole `data` chunks up to this size are read for the waveform; larger ones are sampled. */
export const PEAKS_STREAM_MAX_BYTES = 32 * 1024 * 1024
/** Everything one analysis may read, all reads together. Past it the file fails, never reads on. */
export const AUDIO_MAX_READ_BYTES = 40 * 1024 * 1024
/** One metadata chunk or block body (smpl, MARK, comments ...). */
export const CHUNK_BODY_MAX = 256 * 1024

export interface AudioLoop {
  startSample: number
  /** Exclusive. */
  endSample: number
  startS: number
  endS: number
  source: 'smpl' | 'comments' | 'inst'
}

export interface AudioInfo {
  container: 'wav' | 'rf64' | 'ogg' | 'mp3' | 'flac' | 'aiff' | 'aifc' | 'm4a'
  codec: string
  durationS?: number
  durationEstimated?: true
  sampleRate?: number
  channels?: number
  bitDepth?: number
  bitrateKbps?: number
  vbr?: boolean
  lossless: boolean
  loop?: AudioLoop
  loopCount?: number
  cueCount?: number
  encoderDelay?: number
  encoderPadding?: number
  timeReference?: number
}

/** Where uncompressed samples sit, for the waveform. */
export interface Pcm {
  offset: number
  length: number
  channels: number
  bits: number
  float: boolean
  bigEndian: boolean
  /** WAV 8-bit is unsigned; AIFF 8-bit is signed. */
  unsigned8: boolean
}

export interface Parsed {
  info: AudioInfo
  pcm?: Pcm
}

// ---------- byte reads ----------

export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export function need(b: Uint8Array, offset: number, length: number): void {
  if (!(offset >= 0 && length >= 0 && offset + length <= b.length)) throw fail('truncated')
}
export const u8 = (b: Uint8Array, o: number) => (need(b, o, 1), b[o]!)
export const u16le = (b: Uint8Array, o: number) => (need(b, o, 2), view(b).getUint16(o, true))
export const u32le = (b: Uint8Array, o: number) => (need(b, o, 4), view(b).getUint32(o, true))
export const u16be = (b: Uint8Array, o: number) => (need(b, o, 2), view(b).getUint16(o))
export const i16be = (b: Uint8Array, o: number) => (need(b, o, 2), view(b).getInt16(o))
export const u24be = (b: Uint8Array, o: number) => (need(b, o, 3), b[o]! * 65536 + b[o + 1]! * 256 + b[o + 2]!)
export const u32be = (b: Uint8Array, o: number) => (need(b, o, 4), view(b).getUint32(o))

/** A 64-bit little-endian size; one too large to be exact fails. */
export function u64le(b: Uint8Array, o: number): number {
  const n = u32le(b, o + 4) * 2 ** 32 + u32le(b, o)
  if (!Number.isSafeInteger(n)) throw fail('size too large')
  return n
}

export function ascii(b: Uint8Array, o: number, n: number): string {
  need(b, o, n)
  let s = ''
  for (let i = o; i < o + n; i++) s += b[i]! >= 0x20 && b[i]! < 0x7f ? String.fromCharCode(b[i]!) : '?'
  return s
}

/** Whether the bytes at `o` are exactly `s` (one byte per character, so control bytes compare too). */
export const bytesAre = (b: Uint8Array, o: number, s: string) => o >= 0 && b.length >= o + s.length && [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0))

// ---------- checked facts: out of range means left out ----------

const round3 = (n: number) => Math.round(n * 1000) / 1000
export const seconds = (n: number) => (Number.isFinite(n) && n > 0 && n < 1e8 ? round3(n) : undefined)
export const sampleRate = (n: number) => (Number.isFinite(n) && n >= 1 && n <= 768_000 ? Math.round(n) : undefined)
export const channelCount = (n: number) => (Number.isInteger(n) && n >= 1 && n <= 255 ? n : undefined)
export const bitDepth = (n: number) => (Number.isInteger(n) && n >= 1 && n <= 64 ? n : undefined)
export const kbps = (n: number) => (Number.isFinite(n) && n > 0 && n <= 100_000 ? Math.round(n) : undefined)

/** A loop the file states, in sample frames with an exclusive end. Anything that does not fit is dropped. */
export function makeLoop(start: number, end: number, rate: number | undefined, frames: number | undefined, source: AudioLoop['source']): AudioLoop | undefined {
  if (!rate || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return undefined
  if (frames !== undefined && end > frames) return undefined
  return { startSample: start, endSample: end, startS: round3(start / rate), endS: round3(end / rate), source }
}

const LOOP_KEYS = new Set(['LOOPSTART', 'LOOPEND', 'LOOPLENGTH'])
const MAX_COMMENTS = 1024
const MAX_COMMENT_BYTES = 1024

/**
 * Vorbis comments (Ogg Vorbis, Opus, FLAC) from `o`: only the loop keys are kept. A list cut short
 * ends the reading quietly; the rest of the file's facts stand.
 */
export function loopComments(b: Uint8Array, o: number): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const vendor = u32le(b, o)
    o += 4 + vendor
    const count = Math.min(u32le(b, o), MAX_COMMENTS)
    o += 4
    for (let i = 0; i < count; i++) {
      const len = u32le(b, o)
      o += 4
      if (o + len > b.length) break
      if (len <= MAX_COMMENT_BYTES) {
        const text = ascii(b, o, len)
        const eq = text.indexOf('=')
        const key = eq > 0 ? text.slice(0, eq).toUpperCase() : ''
        if (LOOP_KEYS.has(key)) out.set(key, text.slice(eq + 1))
      }
      o += len
    }
  } catch (e) {
    if (!(e instanceof AudioParseError)) throw e
  }
  return out
}

const count = (v: string | undefined) => (v !== undefined && /^\d{1,15}$/.test(v) ? Number(v) : undefined)

export function loopFromComments(c: Map<string, string>, rate: number | undefined, frames: number | undefined): AudioLoop | undefined {
  const start = count(c.get('LOOPSTART'))
  if (start === undefined) return undefined
  const end = count(c.get('LOOPEND')) ?? (count(c.get('LOOPLENGTH')) !== undefined ? start + count(c.get('LOOPLENGTH'))! : undefined)
  return end === undefined ? undefined : makeLoop(start, end, rate, frames, 'comments')
}

// ---------- the bounded file reader ----------

export interface Source {
  head: Uint8Array
  size: number
  signal?: AbortSignal
  /** Exactly [start, start+length): inside the file, inside the read budget, or AudioParseError. */
  read(start: number, length: number): Promise<Uint8Array>
}

/**
 * Every read the parsers make. Reads inside the head come from it; the rest go through FileAccess as
 * fixed ranges. A file system error becomes fixed text, because its message can hold a path.
 */
export function makeSource(access: FileAccess, id: FileDoc['id'], head: Uint8Array, size: number, signal?: AbortSignal): Source {
  let spent = head.length
  return {
    head,
    size,
    signal,
    async read(start, length) {
      if (!(Number.isSafeInteger(start) && Number.isSafeInteger(length) && start >= 0 && length >= 0 && start + length <= size)) throw fail('truncated')
      if (length === 0) return new Uint8Array(0)
      if (start + length <= head.length) return head.subarray(start, start + length)
      spent += length
      if (spent > AUDIO_MAX_READ_BYTES) throw fail('read limit reached')
      let bytes: Uint8Array
      try {
        bytes = await readRange(access, id, start, length, signal)
      } catch (e) {
        if (signal?.aborted || e instanceof AudioParseError) throw e
        throw new Error('the file could not be read')
      }
      if (bytes.length < length) throw fail('truncated')
      return bytes
    },
  }
}
