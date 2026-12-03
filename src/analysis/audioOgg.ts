// Ogg Vorbis and Ogg Opus: the identification and comment packets from the head, and the duration from
// the last page's granule position (one read at the end of the file). Pages are not CRC-checked: a
// damaged page only means fewer facts, and every length is bounds-checked anyway.
import {
  AudioParseError,
  bytesAre,
  channelCount,
  CHUNK_BODY_MAX,
  fail,
  kbps,
  loopComments,
  loopFromComments,
  sampleRate,
  seconds,
  u16le,
  u32le,
  u8,
  type AudioInfo,
  type Parsed,
  type Source,
} from './audioBytes'

const MAX_PAGES = 64
const TAIL_BYTES = 64 * 1024
const MAX_TAIL_PAGES = 4096

interface Page {
  flags: number
  /** -1: no packet ends on this page. */
  granule: number
  serial: number
  lacing: Uint8Array
  /** Offset of the body in the buffer, and the page's whole length. */
  body: number
  length: number
}

function page(b: Uint8Array, o: number): Page {
  if (!bytesAre(b, o, 'OggS')) throw fail('not an Ogg page')
  if (u8(b, o + 4) !== 0) throw fail('unknown Ogg version')
  const lo = u32le(b, o + 6)
  const hi = u32le(b, o + 10)
  const granule = lo === 0xffffffff && hi === 0xffffffff ? -1 : hi < 2 ** 21 ? hi * 2 ** 32 + lo : -1
  const segments = u8(b, o + 26)
  const lacingAt = o + 27
  if (lacingAt + segments > b.length) throw fail('truncated')
  const lacing = b.subarray(lacingAt, lacingAt + segments)
  let bodyLength = 0
  for (const n of lacing) bodyLength += n
  return { flags: u8(b, o + 5), granule, serial: u32le(b, o + 14), lacing, body: lacingAt + segments, length: 27 + segments + bodyLength }
}

type Codec = 'vorbis' | 'opus'
const codecOf = (p: Uint8Array): Codec | undefined => (bytesAre(p, 0, '\x01vorbis') ? 'vorbis' : bytesAre(p, 0, 'OpusHead') ? 'opus' : undefined)

export async function parseOgg(src: Source): Promise<Parsed> {
  const head = src.head
  let serial: number | undefined
  let codec: Codec | undefined
  const packets: Uint8Array[] = []
  let parts: Uint8Array[] = []
  let partBytes = 0
  let tooLong = false
  let lastGranule = -1
  let sawBos = false

  let o = 0
  for (let i = 0; i < MAX_PAGES && o + 27 <= head.length && packets.length < 2; i++) {
    if (o + 27 + head[o + 26]! > head.length) break // the lacing table is cut off by the head
    const p = page(head, o)
    if (o + p.length > head.length) break // cut off by the head
    if (p.flags & 2) {
      sawBos = true
      // A beginning page holds just the stream's first packet: it names the codec.
      if (serial === undefined) {
        const first = head.subarray(p.body, Math.min(p.body + (p.lacing[0] ?? 0), o + p.length))
        const c = codecOf(first)
        if (c) {
          serial = p.serial
          codec = c
        }
      }
    }
    if (serial !== undefined && p.serial === serial) {
      if (p.granule >= 0) lastGranule = Math.max(lastGranule, p.granule)
      let at = p.body
      for (const n of p.lacing) {
        if (!tooLong) {
          if (partBytes + n > CHUNK_BODY_MAX) tooLong = true
          else {
            parts.push(head.subarray(at, at + n))
            partBytes += n
          }
        }
        at += n
        if (n < 255) {
          packets.push(tooLong ? new Uint8Array(0) : new Uint8Array(Buffer.concat(parts)))
          parts = []
          partBytes = 0
          tooLong = false
          if (packets.length >= 2) break
        }
      }
    }
    o += p.length
  }
  if (!sawBos) throw fail('no Ogg stream start')
  if (serial === undefined || !codec) throw fail('no audio stream')
  const ident = packets[0]
  if (!ident) throw fail('no identification header')

  let channels: number | undefined
  let rate: number | undefined
  let nominal = 0
  let preSkip = 0
  if (codec === 'vorbis') {
    channels = channelCount(u8(ident, 11))
    rate = sampleRate(u32le(ident, 12))
    nominal = u32le(ident, 20)
    if (nominal >= 2 ** 31) nominal = 0
  } else {
    channels = channelCount(u8(ident, 9))
    preSkip = u16le(ident, 10)
    rate = 48000 // Opus always decodes at 48 kHz; granule positions count at that rate
  }
  if (!channels) throw fail('bad channel count')
  if (!rate) throw fail('bad sample rate')

  // The end of the file: the highest granule position of our stream.
  const tailStart = Math.max(0, src.size - TAIL_BYTES)
  const tail = await src.read(tailStart, src.size - tailStart)
  let seen = 0
  for (let at = tail.indexOf(0x4f); at >= 0 && at + 27 <= tail.length && seen < MAX_TAIL_PAGES; at = tail.indexOf(0x4f, at + 1)) {
    if (tail[at + 1] !== 0x67 || tail[at + 2] !== 0x67 || tail[at + 3] !== 0x53) continue
    seen++
    try {
      const p = page(tail, at)
      if (p.serial === serial && p.granule >= 0) lastGranule = Math.max(lastGranule, p.granule)
    } catch (e) {
      if (!(e instanceof AudioParseError)) throw e
    }
  }

  const samples = codec === 'opus' ? lastGranule - preSkip : lastGranule
  const frames = lastGranule >= 0 && samples > 0 ? samples : undefined
  const durationS = frames !== undefined ? seconds(frames / rate) : undefined
  const info: AudioInfo = { container: 'ogg', codec, durationS, sampleRate: rate, channels, lossless: false }
  info.bitrateKbps = nominal > 0 ? kbps(nominal / 1000) : durationS ? kbps((src.size * 8) / durationS / 1000) : undefined
  if (info.bitrateKbps === undefined) delete info.bitrateKbps

  const comments = packets[1]
  const magic = codec === 'vorbis' ? '\x03vorbis' : 'OpusTags'
  if (comments && bytesAre(comments, 0, magic)) {
    const loop = loopFromComments(loopComments(comments, magic.length), rate, frames)
    if (loop) info.loop = loop
  }
  return { info }
}
