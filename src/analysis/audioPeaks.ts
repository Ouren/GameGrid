// The waveform of uncompressed PCM (WAV, RF64, AIFF): the loudest sample in each of up to 256 buckets.
// These are plain integers or floats at known offsets: no codec runs. `data` up to
// PEAKS_STREAM_MAX_BYTES is read whole in 1 MiB ranges; larger data is sampled with one 16 KiB window
// per bucket. The length is cut to the file's end first, so a corrupt size cannot drive reads past it.
import sharp from 'sharp'

import { PEAKS_STREAM_MAX_BYTES, view, type Pcm, type Source } from './audioBytes'

export const PEAK_BUCKETS = 256
const STREAM_CHUNK = 1024 * 1024
const WINDOW = 16 * 1024

type SampleReader = (dv: DataView, o: number) => number

function sampleReader(pcm: Pcm): SampleReader {
  const le = !pcm.bigEndian
  if (pcm.float) return pcm.bits === 64 ? (dv, o) => Math.abs(dv.getFloat64(o, le)) : (dv, o) => Math.abs(dv.getFloat32(o, le))
  switch (pcm.bits) {
    case 8:
      return pcm.unsigned8 ? (dv, o) => Math.abs(dv.getUint8(o) - 128) / 128 : (dv, o) => Math.abs(dv.getInt8(o)) / 128
    case 16:
      return (dv, o) => Math.abs(dv.getInt16(o, le)) / 32768
    case 24:
      return (dv, o) => {
        const lo = le ? dv.getUint16(o, true) : dv.getUint8(o + 2) | (dv.getUint8(o + 1) << 8)
        const hi = le ? dv.getInt8(o + 2) : dv.getInt8(o)
        return Math.abs(hi * 65536 + lo) / 8388608
      }
    default:
      return (dv, o) => Math.abs(dv.getInt32(o, le)) / 2147483648
  }
}

export async function peaksOf(pcm: Pcm, src: Source): Promise<{ peaks: number[]; sampled: boolean } | undefined> {
  const block = (pcm.channels * pcm.bits) / 8
  if (!Number.isInteger(block) || block <= 0) return undefined
  const available = Math.max(0, Math.min(pcm.length, src.size - pcm.offset))
  const frames = Math.floor(available / block)
  if (frames < 1) return undefined
  const buckets = Math.min(PEAK_BUCKETS, frames)
  const peak = new Float64Array(buckets)
  const sample = sampleReader(pcm)
  const scan = (bytes: Uint8Array, firstFrame: number, count: number, bucket?: number) => {
    const dv = view(bytes)
    for (let f = 0; f < count; f++) {
      const b = bucket ?? Math.floor(((firstFrame + f) * buckets) / frames)
      let top = peak[b]!
      for (let c = 0; c < pcm.channels; c++) {
        const v = sample(dv, f * block + c * (pcm.bits / 8))
        if (v > top) top = v // NaN never wins
      }
      peak[b] = top
    }
  }

  const sampled = frames * block > PEAKS_STREAM_MAX_BYTES
  if (!sampled) {
    const per = Math.max(1, Math.floor(STREAM_CHUNK / block))
    for (let f0 = 0; f0 < frames; f0 += per) {
      src.signal?.throwIfAborted()
      const n = Math.min(per, frames - f0)
      scan(await src.read(pcm.offset + f0 * block, n * block), f0, n)
    }
  } else {
    const per = Math.max(1, Math.floor(WINDOW / block))
    for (let b = 0; b < buckets; b++) {
      src.signal?.throwIfAborted()
      const first = Math.floor((b * frames) / buckets)
      const n = Math.min(per, Math.floor(((b + 1) * frames) / buckets) - first)
      if (n > 0) scan(await src.read(pcm.offset + first * block, n * block), first, n, b)
    }
  }
  return { peaks: Array.from(peak, (v) => Math.round(Math.min(1, v) * 255)), sampled }
}

const THUMB_W = 256
const THUMB_H = 128

/** The waveform drawn by our own code into RGBA, then encoded to WebP. sharp only sees these pixels. */
export async function waveformThumbnail(peaks: number[]): Promise<Uint8Array> {
  const px = new Uint8Array(THUMB_W * THUMB_H * 4)
  const mid = THUMB_H / 2
  for (let x = 0; x < THUMB_W; x++) {
    const p = peaks[Math.floor((x * peaks.length) / THUMB_W)] ?? 0
    const h = Math.max(1, Math.round((p / 255) * (mid - 2)))
    for (let y = mid - h; y < mid + h; y++) px.set([86, 128, 214, 255], (y * THUMB_W + x) * 4)
  }
  const webp = await sharp(Buffer.from(px.buffer), { raw: { width: THUMB_W, height: THUMB_H, channels: 4 } }).webp().toBuffer()
  return new Uint8Array(webp)
}
