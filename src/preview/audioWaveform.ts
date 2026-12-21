/**
 * On-demand client-side Web Audio waveform and peak/clipping analysis for compressed audio
 * (`.ogg`, `.mp3`, `.flac`, `.m4a`, etc.). Keeps the server strictly free of compressed audio
 * decoding while giving every playable audio file a waveform and clipping meter.
 */

export const CLIENT_WAVEFORM_BINS = 128
export const CLIENT_DECODE_MAX_BYTES = 24 * 1024 * 1024
export const CLIP_SAMPLE_THRESHOLD = 0.995

export interface ClientAudioMetrics {
  peaks: number[]
  clippedBins: number[]
  clippedSamples: number
  peakLinear: number
  peakDbfs: number | null
  rmsDbfs: number | null
}

/** Computes waveform peak bins, clipped bin indices, peak dBFS, and integrated RMS dBFS. */
export function computeAudioBufferMetrics(
  channels: readonly Float32Array[],
  binCount = CLIENT_WAVEFORM_BINS,
): ClientAudioMetrics {
  const numChannels = channels.length
  const totalFrames = numChannels > 0 ? Math.min(...channels.map((c) => c.length)) : 0
  if (numChannels === 0 || totalFrames <= 0 || binCount <= 0) {
    return { peaks: [], clippedBins: [], clippedSamples: 0, peakLinear: 0, peakDbfs: null, rmsDbfs: null }
  }

  const bins = Math.max(1, Math.min(256, Math.floor(binCount)))
  const peaks = new Array<number>(bins).fill(0)
  const clippedSet = new Set<number>()
  let clippedSamples = 0
  let peakLinear = 0
  let sumSq = 0
  let sampleCount = 0

  for (let b = 0; b < bins; b++) {
    const start = Math.floor((b * totalFrames) / bins)
    const end = Math.max(start + 1, Math.floor(((b + 1) * totalFrames) / bins))
    let binPeak = 0
    for (let ch = 0; ch < numChannels; ch++) {
      const data = channels[ch]!
      for (let i = start; i < end && i < totalFrames; i++) {
        const s = data[i]!
        const abs = Math.abs(s)
        if (abs > binPeak) binPeak = abs
        if (abs > peakLinear) peakLinear = abs
        if (abs >= CLIP_SAMPLE_THRESHOLD) {
          clippedSet.add(b)
          clippedSamples++
        }
        sumSq += s * s
        sampleCount++
      }
    }
    peaks[b] = Math.min(255, Math.round(binPeak * 255))
  }

  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0
  return {
    peaks,
    clippedBins: [...clippedSet].sort((a, b) => a - b),
    clippedSamples,
    peakLinear,
    peakDbfs: peakLinear > 0 ? 20 * Math.log10(peakLinear) : null,
    rmsDbfs: rms > 0 ? 20 * Math.log10(rms) : null,
  }
}

/** Extracts clipped bin indices and approximate peak dBFS from 0..255 server PCM peaks. */
export function summarizeServerPeaks(peaks: readonly number[]): { clippedBins: number[]; peakDbfs: number | null } {
  const clippedBins: number[] = []
  let maxPeak = 0
  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i]!
    if (p > maxPeak) maxPeak = p
    if (p >= 255) clippedBins.push(i)
  }
  return {
    clippedBins,
    peakDbfs: maxPeak > 0 ? 20 * Math.log10(maxPeak / 255) : null,
  }
}

export function formatDbfs(db: number | null): string {
  if (db === null || !Number.isFinite(db)) return '-∞ dBFS'
  return `${db >= -0.05 ? '0.0' : db.toFixed(1)} dBFS`
}

/** Fetches and decodes an audio file in the browser via Web Audio API, bounded by 24 MiB. */
export async function decodeClientWaveform(url: string, signal: AbortSignal): Promise<ClientAudioMetrics | null> {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null

  let res: Response
  try {
    res = await fetch(url, { signal })
  } catch {
    return null
  }
  if (!res.ok) return null

  const cl = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(cl) && cl > CLIENT_DECODE_MAX_BYTES) {
    void res.body?.cancel().catch(() => undefined)
    return null
  }

  let buf: ArrayBuffer
  try {
    buf = await res.arrayBuffer()
  } catch {
    return null
  }
  if (signal.aborted || buf.byteLength === 0 || buf.byteLength > CLIENT_DECODE_MAX_BYTES) return null

  let ctx: AudioContext | null = null
  try {
    ctx = new Ctor()
    const audioBuf = await ctx.decodeAudioData(buf)
    if (signal.aborted) return null
    const channels: Float32Array[] = []
    for (let ch = 0; ch < audioBuf.numberOfChannels; ch++) {
      channels.push(audioBuf.getChannelData(ch))
    }
    return computeAudioBufferMetrics(channels, CLIENT_WAVEFORM_BINS)
  } catch {
    return null
  } finally {
    if (ctx) void ctx.close().catch(() => undefined)
  }
}
