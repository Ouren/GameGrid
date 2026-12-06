// M4A (AAC, ALAC ...): the video analyzer's MP4 box reader (isoBmff.ts), shared, reading the first
// sound track instead of the first video track.
import { bitDepth, channelCount, fail, sampleRate, seconds, type AudioInfo, type Parsed, type Source } from './audioBytes'
import { isoBmff } from './isoBmff'

const MOOV_MAX_BYTES = 4 * 1024 * 1024
const MAX_ELEMENTS = 20_000

const { u16, u32, ascii, children, find, timing, findMoov } = isoBmff(fail)

const CODECS: Record<string, string> = { mp4a: 'aac', alac: 'alac', fLaC: 'flac', Opus: 'opus', 'ac-3': 'ac3', 'ec-3': 'eac3', '.mp3': 'mp3' }
const LOSSLESS = new Set(['alac', 'flac'])

export async function parseM4a(src: Source): Promise<Parsed> {
  const { moov } = await findMoov(src.head, src.size, (start, length) => src.read(start, length), MOOV_MAX_BYTES)
  const budget = { left: MAX_ELEMENTS }
  const top = children(moov, budget)
  for (const trak of top.filter((x) => x.type === 'trak')) {
    const mdiaBody = find(children(trak.body, budget), 'mdia')
    if (!mdiaBody) continue
    const mdia = children(mdiaBody, budget)
    const hdlr = find(mdia, 'hdlr')
    if (!hdlr || ascii(hdlr, 8, 4) !== 'soun') continue

    const mdhd = find(mdia, 'mdhd')
    const t = mdhd ? timing(mdhd) : undefined
    const minf = find(mdia, 'minf')
    const stblBody = minf && find(children(minf, budget), 'stbl')
    const stsd = stblBody ? find(children(stblBody, budget), 'stsd') : undefined
    // First entry at 8: size, format at 12; AudioSampleEntry: channels at 32, sample size at 34, rate (16.16) at 40.
    const entry = stsd && u32(stsd, 4) > 0 && stsd.length >= 44 ? stsd : undefined
    const format = entry ? ascii(entry, 12, 4) : ''
    const codec = Object.hasOwn(CODECS, format) ? CODECS[format]! : format.replace(/[^\w.-]/g, '?') || 'unknown'
    // The track's timescale is the sample rate in practice; the entry's 16-bit field cannot hold 96 kHz.
    const rate = (t?.timescale ? sampleRate(t.timescale) : undefined) || (entry ? sampleRate(Math.floor(u32(entry, 40) / 65536)) : undefined)
    let durationS = t?.timescale && t.duration !== undefined ? seconds(t.duration / t.timescale) : undefined
    if (durationS === undefined) {
      const mvhd = find(top, 'mvhd')
      const m = mvhd ? timing(mvhd) : undefined
      if (m?.timescale && m.duration !== undefined) durationS = seconds(m.duration / m.timescale)
    }
    const info: AudioInfo = { container: 'm4a', codec, durationS, sampleRate: rate, channels: entry ? channelCount(u16(entry, 32)) : undefined, lossless: LOSSLESS.has(codec) }
    if (info.lossless && entry) info.bitDepth = bitDepth(u16(entry, 34))
    return { info }
  }
  throw fail('no audio track')
}
