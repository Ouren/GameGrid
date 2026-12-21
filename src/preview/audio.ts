/**
 * Audio preview (docs/areas/audio.md §5): the source handed to the player, built from the audio
 * analyzer's row, and the facts list the file page and compare show. Pure: no Payload, no DOM. The
 * analyzer's row is data from an earlier run, so every value is checked again here.
 */
import type { PreviewSource } from './types'
import { formatTime } from './videoTime'

export type AudioSource = Extract<PreviewSource, { kind: 'audio' }>

/** Facts as the page shows them; every field optional. */
export interface AudioFacts {
  container?: string
  codec?: string
  durationS?: number
  durationEstimated?: true
  sampleRate?: number
  channels?: number
  bitDepth?: number
  bitrateKbps?: number
  vbr?: boolean
  lossless?: boolean
  loopStartSample?: number
  loopEndSample?: number
  cueCount?: number
  encoderDelay?: number
  encoderPadding?: number
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, min: number, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined)
const int = (v: unknown, min: number, max: number): number | undefined => (Number.isInteger(v) ? num(v, min, max) : undefined)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v.slice(0, 32) : undefined)

/** Containers and codecs Chromium has no decoder for: the player says so instead of trying. */
const UNPLAYABLE_CONTAINERS = new Set(['aiff', 'aifc'])
const UNPLAYABLE_CODECS = new Set(['adpcm-ima', 'adpcm-ms', 'alac', 'ac3', 'eac3'])
const AIFF_EXTS = new Set(['aif', 'aiff', 'aifc'])

function factsOf(meta: Record<string, unknown>): AudioFacts {
  const f: AudioFacts = {
    container: text(meta.container),
    codec: text(meta.codec),
    durationS: num(meta.durationS, 0.001, 1e8),
    durationEstimated: meta.durationEstimated === true ? true : undefined,
    sampleRate: int(meta.sampleRate, 1, 768_000),
    channels: int(meta.channels, 1, 255),
    bitDepth: int(meta.bitDepth, 1, 64),
    bitrateKbps: int(meta.bitrateKbps, 1, 100_000),
    vbr: typeof meta.vbr === 'boolean' ? meta.vbr : undefined,
    lossless: typeof meta.lossless === 'boolean' ? meta.lossless : undefined,
    cueCount: int(meta.cueCount, 1, 1_000_000),
    encoderDelay: int(meta.encoderDelay, 0, 4095),
    encoderPadding: int(meta.encoderPadding, 0, 4095),
  }
  const loop = isObj(meta.loop) ? meta.loop : undefined
  const start = loop && int(loop.startSample, 0, Number.MAX_SAFE_INTEGER)
  const end = loop && int(loop.endSample, 0, Number.MAX_SAFE_INTEGER)
  if (start !== undefined && end !== undefined && end > start) {
    f.loopStartSample = start
    f.loopEndSample = end
  }
  for (const k of Object.keys(f) as (keyof AudioFacts)[]) if (f[k] === undefined) delete f[k]
  return f
}

/** The player's source. `meta`: the analyzer's data, or null when it has not run or failed. */
export function audioSource(url: string, ext: string, meta: Record<string, unknown> | null, cacheKey?: string): AudioSource {
  const out: AudioSource = { kind: 'audio', url, ...(cacheKey ? { cacheKey } : {}) }
  if (meta) {
    const durationS = num(meta.durationS, 0.001, 1e8)
    if (durationS !== undefined) out.durationS = durationS
    const loop = isObj(meta.loop) ? meta.loop : undefined
    const startS = loop && num(loop.startS, 0, 1e8)
    const endS = loop && num(loop.endS, 0, 1e8)
    if (startS !== undefined && endS !== undefined && endS > startS && (durationS === undefined || endS <= durationS + 0.001)) out.loop = { startS, endS }
    const peaks = meta.peaks
    if (Array.isArray(peaks) && peaks.length > 0 && peaks.length <= 256 && peaks.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)) out.peaks = peaks as number[]
    const facts = factsOf(meta)
    if (Object.keys(facts).length) out.facts = facts
  }
  const container = out.facts?.container
  const codec = out.facts?.codec
  if (AIFF_EXTS.has(ext) || (container && UNPLAYABLE_CONTAINERS.has(container)) || (codec && UNPLAYABLE_CODECS.has(codec))) out.playable = false
  return out
}

// ---------- facts as text ----------

const CONTAINER_NAMES: Record<string, string> = { wav: 'WAV', rf64: 'RF64', ogg: 'Ogg', mp3: 'MP3', flac: 'FLAC', aiff: 'AIFF', aifc: 'AIFC', m4a: 'M4A' }
const CODEC_NAMES: Record<string, string> = {
  pcm: 'PCM',
  float: 'float',
  'adpcm-ima': 'IMA ADPCM',
  'adpcm-ms': 'Microsoft ADPCM',
  mulaw: 'µ-law',
  alaw: 'A-law',
  vorbis: 'Vorbis',
  opus: 'Opus',
  mp3: 'MP3',
  mp2: 'MP2',
  mp1: 'MP1',
  flac: 'FLAC',
  aac: 'AAC',
  alac: 'ALAC',
}
const nameOf = (table: Record<string, string>, v: string) => (Object.hasOwn(table, v) ? table[v]! : v)

export interface FactRow {
  key: string
  label: string
  value: string
}

export function audioFactRows(f: AudioFacts): FactRow[] {
  const rows: FactRow[] = []
  const add = (key: string, label: string, value: string | undefined) => {
    if (value !== undefined) rows.push({ key, label, value })
  }
  add('durationS', 'Duration', f.durationS !== undefined ? `${f.durationEstimated ? 'about ' : ''}${formatTime(f.durationS)}` : undefined)
  const codec = f.codec !== undefined ? nameOf(CODEC_NAMES, f.codec) : undefined
  const container = f.container !== undefined ? nameOf(CONTAINER_NAMES, f.container) : undefined
  add('codec', 'Format', container && codec && container !== codec ? `${container}, ${codec}` : (codec ?? container))
  add('sampleRate', 'Sample rate', f.sampleRate !== undefined ? `${Number((f.sampleRate / 1000).toFixed(3))} kHz` : undefined)
  add('channels', 'Channels', f.channels === undefined ? undefined : f.channels === 1 ? 'Mono' : f.channels === 2 ? 'Stereo' : `${f.channels} channels`)
  add('bitDepth', 'Bit depth', f.bitDepth !== undefined ? `${f.bitDepth}-bit` : undefined)
  add('bitrateKbps', 'Bitrate', f.bitrateKbps !== undefined ? `${f.bitrateKbps} kbps${f.vbr === true ? ' (variable)' : f.vbr === false ? ' (constant)' : ''}` : undefined)
  add('loop', 'Loop', f.loopStartSample !== undefined ? `samples ${f.loopStartSample} to ${f.loopEndSample}` : undefined)
  add('cueCount', 'Cue points', f.cueCount !== undefined ? String(f.cueCount) : undefined)
  add('encoderGap', 'Encoder gap', f.encoderDelay !== undefined ? `${f.encoderDelay} samples at the start, ${f.encoderPadding ?? 0} at the end` : undefined)
  return rows
}

/** The row keys whose values differ between two versions (a row only one side has counts). */
export function audioDifferences(a: AudioFacts, b: AudioFacts): Set<string> {
  const left = new Map(audioFactRows(a).map((r) => [r.key, r.value]))
  const right = new Map(audioFactRows(b).map((r) => [r.key, r.value]))
  const out = new Set<string>()
  for (const k of new Set([...left.keys(), ...right.keys()])) if (left.get(k) !== right.get(k)) out.add(k)
  return out
}
