// FLAC: STREAMINFO (rate, channels, bits, total samples), VORBIS_COMMENT (loop comments) and CUESHEET
// (track count). Metadata block headers are walked with small ranged reads, so a large embedded
// picture is skipped, not read.
import {
  ascii,
  bitDepth,
  channelCount,
  CHUNK_BODY_MAX,
  fail,
  loopComments,
  loopFromComments,
  need,
  sampleRate,
  seconds,
  u24be,
  u32be,
  u8,
  type AudioInfo,
  type Parsed,
  type Source,
} from './audioBytes'

const MAX_BLOCKS = 64

/** `start`: where `fLaC` is (after an ID3v2 tag, if the file has one). */
export async function parseFlac(src: Source, start: number): Promise<Parsed> {
  if (ascii(await src.read(start, 4), 0, 4) !== 'fLaC') throw fail('not a FLAC file')
  let streamInfo: Uint8Array | undefined
  let comments: Map<string, string> | undefined
  let tracks: number | undefined

  let off = start + 4
  for (let i = 0; i < MAX_BLOCKS; i++) {
    src.signal?.throwIfAborted()
    const h = await src.read(off, 4)
    const last = (h[0]! & 0x80) !== 0
    const type = h[0]! & 0x7f
    const length = u24be(h, 1)
    const body = off + 4
    if (type === 127) throw fail('invalid metadata block')
    if (body + length > src.size) throw fail('metadata block overruns the file')
    if (type === 0 && !streamInfo) {
      if (length < 34) throw fail('STREAMINFO too short')
      streamInfo = await src.read(body, 34)
    } else if (type === 4 && !comments && length <= CHUNK_BODY_MAX) comments = loopComments(await src.read(body, length), 0)
    else if (type === 5 && tracks === undefined && length >= 396) tracks = u8(await src.read(body + 395, 1), 0)
    off = body + length
    if (last) break
  }
  if (!streamInfo) throw fail('no STREAMINFO')

  const s = streamInfo
  need(s, 0, 18)
  const rate = sampleRate((s[10]! << 12) | (s[11]! << 4) | (s[12]! >> 4))
  const channels = channelCount(((s[12]! >> 1) & 7) + 1)
  const bits = bitDepth((((s[12]! & 1) << 4) | (s[13]! >> 4)) + 1)
  const total = (s[13]! & 0xf) * 2 ** 32 + u32be(s, 14)
  if (!rate) throw fail('bad sample rate')
  const frames = total > 0 ? total : undefined

  const info: AudioInfo = { container: 'flac', codec: 'flac', durationS: frames ? seconds(frames / rate) : undefined, sampleRate: rate, channels, bitDepth: bits, lossless: true }
  if (tracks !== undefined && tracks > 1) info.cueCount = tracks - 1 // the lead-out is a track too
  if (comments) {
    const loop = loopFromComments(comments, rate, frames)
    if (loop) info.loop = loop
  }
  return { info }
}
