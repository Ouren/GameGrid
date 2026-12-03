// MPEG audio (MP3, and MP1/MP2 by the same header): the first frame that a second frame confirms, then
// a Xing/Info or VBRI header in it for the exact length, and the LAME tag's encoder delay and padding.
// Without such a header the duration is estimated from the size and the first frame's bitrate.
import { ascii, channelCount, fail, kbps, sampleRate, seconds, u32be, type AudioInfo, type Parsed, type Source } from './audioBytes'

const SEARCH_BYTES = 64 * 1024

const BITRATES: Record<string, readonly number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const RATES: Record<number, readonly number[]> = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] }

interface Frame {
  /** 1, 2 or 25 (MPEG-2.5). */
  version: number
  layer: number
  kbps: number
  rate: number
  mono: boolean
  length: number
  samples: number
}

/** The frame header at `o`, or null when the four bytes are not one. */
function frameAt(b: Uint8Array, o: number): Frame | null {
  if (o < 0 || o + 4 > b.length || b[o] !== 0xff || (b[o + 1]! & 0xe0) !== 0xe0) return null
  const v = (b[o + 1]! >> 3) & 3
  const l = (b[o + 1]! >> 1) & 3
  const bi = b[o + 2]! >> 4
  const ri = (b[o + 2]! >> 2) & 3
  if (v === 1 || l === 0 || bi === 0 || bi === 15 || ri === 3) return null
  const version = v === 3 ? 1 : v === 2 ? 2 : 25
  const layer = 4 - l
  const rate = RATES[version]![ri]!
  const kbps = BITRATES[`${version === 1 ? 1 : 2}-${layer}`]![bi]!
  const pad = (b[o + 2]! >> 1) & 1
  const samples = layer === 1 ? 384 : layer === 3 && version !== 1 ? 576 : 1152
  const length = layer === 1 ? (Math.floor((12 * kbps * 1000) / rate) + pad) * 4 : Math.floor(((samples / 8) * kbps * 1000) / rate) + pad
  return { version, layer, kbps, rate, mono: b[o + 3]! >> 6 === 3, length, samples }
}

const sameStream = (a: Frame, b: Frame) => a.version === b.version && a.layer === b.layer && a.rate === b.rate

/** `start`: the first byte after any ID3v2 tag. */
export async function parseMp3(src: Source, start: number): Promise<Parsed> {
  const window = await src.read(start, Math.min(SEARCH_BYTES, src.size - start))
  let at = -1
  let frame: Frame | null = null
  for (let i = 0; i + 4 <= window.length; i++) {
    const f = frameAt(window, i)
    if (!f) continue
    const next = i + f.length
    const second = frameAt(window, next)
    // A second frame must follow, unless this one ends exactly at the end of the file.
    if ((second && sameStream(f, second)) || (next === window.length && start + next === src.size)) {
      at = i
      frame = f
      break
    }
  }
  if (!frame) throw fail('no MPEG audio frame')
  const rate = sampleRate(frame.rate)!
  const channels = channelCount(frame.mono ? 1 : 2)
  const info: AudioInfo = { container: 'mp3', codec: frame.layer === 3 ? 'mp3' : `mp${frame.layer}`, sampleRate: rate, channels, lossless: false }
  const audioStart = start + at

  // Xing / Info: after the side information.
  const side = frame.version === 1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17
  const frameEnd = Math.min(window.length, at + frame.length)
  const inFrame = (o: number, n: number) => o + n <= frameEnd
  let frames: number | undefined
  let bytes: number | undefined
  const x = at + 4 + side
  const xtag = inFrame(x, 8) ? ascii(window, x, 4) : ''
  if (xtag === 'Xing' || xtag === 'Info') {
    info.vbr = xtag === 'Xing'
    const flags = u32be(window, x + 4)
    let p = x + 8
    if (flags & 1 && inFrame(p, 4)) {
      frames = u32be(window, p)
      p += 4
    }
    if (flags & 2 && inFrame(p, 4)) {
      bytes = u32be(window, p)
      p += 4
    }
    if (flags & 4) p += 100
    if (flags & 8) p += 4
    if (inFrame(p, 24) && /^(LAME|Lavc|Lavf)/.test(ascii(window, p, 4))) {
      const d0 = window[p + 21]!
      const d1 = window[p + 22]!
      const d2 = window[p + 23]!
      info.encoderDelay = (d0 << 4) | (d1 >> 4)
      info.encoderPadding = ((d1 & 0xf) << 8) | d2
    }
  } else {
    const v = at + 36
    if (inFrame(v, 18) && ascii(window, v, 4) === 'VBRI') {
      info.vbr = true
      bytes = u32be(window, v + 10)
      frames = u32be(window, v + 14)
    }
  }

  if (frames && frames > 0) {
    info.durationS = seconds((frames * frame.samples) / rate)
    const stream = bytes && bytes > 0 ? bytes : src.size - audioStart
    if (info.durationS) info.bitrateKbps = kbps((stream * 8) / info.durationS / 1000)
  } else {
    // No length header: size over the first frame's bitrate, less an ID3v1 tag at the end.
    let end = src.size
    if (end - 128 > audioStart && ascii(await src.read(end - 128, 3), 0, 3) === 'TAG') end -= 128
    info.durationS = seconds(((end - audioStart) * 8) / (frame.kbps * 1000))
    if (info.durationS) info.durationEstimated = true
    info.bitrateKbps = kbps(frame.kbps)
  }
  for (const k of ['durationS', 'bitrateKbps'] as const) if (info[k] === undefined) delete info[k]
  return { info }
}

/** The length of an ID3v2 tag at the start of `head`, header and footer included; 0 when there is none. */
export function id3v2Length(head: Uint8Array, fileSize: number): number {
  if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') return 0
  const ss = head.subarray(6, 10)
  if (ss.some((x) => x >= 0x80)) throw fail('bad ID3 size')
  const size = (ss[0]! << 21) | (ss[1]! << 14) | (ss[2]! << 7) | ss[3]!
  const total = 10 + size + (head[5]! & 0x10 ? 10 : 0)
  if (total >= fileSize) throw fail('ID3 tag runs past the end')
  return total
}
