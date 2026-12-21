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

  // Stride-sample very long buffers (> 4,096 frames per bin) so 20-minute compressed audio stays responsive.
  const framesPerBin = totalFrames / bins
  const step = framesPerBin > 4096 ? Math.max(1, Math.floor(framesPerBin / 4096)) : 1
  for (let i = 0; i < totalFrames; i += step) {
    const bin = Math.min(bins - 1, Math.floor((i * bins) / totalFrames))
    for (let ch = 0; ch < numChannels; ch++) {
      const s = channels[ch]![i]!
      if (!Number.isFinite(s)) continue
      const abs = Math.abs(s)
      const q = Math.min(255, Math.round(abs * 255))
      if (q > peaks[bin]!) peaks[bin] = q
      if (abs > peakLinear) peakLinear = abs
      if (abs >= CLIP_SAMPLE_THRESHOLD) {
        clippedSet.add(bin)
        clippedSamples++
      }
      sumSq += s * s
      sampleCount++
    }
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
  if (db >= -0.05 && db < 0.05) return '0.0 dBFS'
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dBFS`
}

async function readCappedArrayBuffer(res: Response, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer | null> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer()
    if (signal.aborted || buf.byteLength === 0 || buf.byteLength > maxBytes) return null
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      if (signal.aborted) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } catch {
    void reader.cancel().catch(() => undefined)
    return null
  }
  if (total === 0) return null
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return out.buffer
}

/** Fetches and decodes an audio file in the browser via Web Audio API, bounded by 24 MiB. */
export async function decodeClientWaveform(url: string, signal: AbortSignal): Promise<ClientAudioMetrics | null> {
  if (typeof window === 'undefined') return null
  const OfflineCtor =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext
  const LiveCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!OfflineCtor && !LiveCtor) return null

  let res: Response
  try {
    res = await fetch(url, { signal })
  } catch {
    return null
  }
  if (!res.ok) return null

  const clHeader = res.headers.get('content-length')
  if (clHeader !== null && clHeader.trim() !== '') {
    const cl = Number(clHeader)
    if (Number.isFinite(cl) && cl > CLIENT_DECODE_MAX_BYTES) {
      void res.body?.cancel().catch(() => undefined)
      return null
    }
  }

  let buf: ArrayBuffer | null
  try {
    buf = await readCappedArrayBuffer(res, CLIENT_DECODE_MAX_BYTES, signal)
  } catch {
    return null
  }
  if (!buf || signal.aborted) return null

  let liveCtx: AudioContext | null = null
  try {
    const decoder: BaseAudioContext = OfflineCtor ? new OfflineCtor(1, 1, 44100) : (liveCtx = new LiveCtor!())
    const audioBuf = await decoder.decodeAudioData(buf)
    if (signal.aborted) return null
    const channels: Float32Array[] = []
    for (let ch = 0; ch < audioBuf.numberOfChannels; ch++) {
      channels.push(audioBuf.getChannelData(ch))
    }
    return computeAudioBufferMetrics(channels, CLIENT_WAVEFORM_BINS)
  } catch {
    return null
  } finally {
    if (liveCtx) void liveCtx.close().catch(() => undefined)
  }
}
