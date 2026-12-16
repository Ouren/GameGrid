/**
 * Clean-room, bounded metadata readers for audio middleware formats:
 * - Wwise WorkUnits (`.wwu`) & SoundBanks (`.bnk`)
 * - FMOD Studio projects (`.fspro`) & compiled banks (`.bank` RIFF/FEV + FSB5)
 * Zero external XML or SDK dependencies. Browser-safe (`Uint8Array` only).
 */

export const MAX_AUDIO_MW_BYTES = 8 * 1024 * 1024
const MAX_ITEMS = 64
const MAX_AUDIO_REFS = 250

export interface WwiseWwuMeta {
  middleware: 'wwise'
  kind: 'work-unit'
  workUnitType?: string
  schemaVersion?: string
  counts: {
    sounds: number
    events: number
    soundBanks: number
    containers: number
    streamingSounds: number
  }
  eventNames: string[]
  bankNames: string[]
  audioFiles: string[]
  truncated: boolean
}

export interface WwiseBnkMeta {
  middleware: 'wwise'
  kind: 'soundbank'
  bankVersion?: number
  soundbankId?: number
  embeddedWems: number
  mediaBytes: number
  hircObjects: number
  bankNames: string[]
  truncated: boolean
}

export interface FmodFsproMeta {
  middleware: 'fmod'
  kind: 'project'
  serializationModel?: string
  counts: {
    events: number
    banks: number
    audioFiles: number
  }
  audioFiles: string[]
  truncated: boolean
}

export interface FmodBankMeta {
  middleware: 'fmod'
  kind: 'bank'
  fsbVersion?: number
  sampleCount: number
  codec?: string
  sampleDataBytes: number
  sampleNames: string[]
  truncated: boolean
}

export type AudioMiddlewareMeta = WwiseWwuMeta | WwiseBnkMeta | FmodFsproMeta | FmodBankMeta

const ASCII = (u: Uint8Array, start: number, len: number): string => {
  let out = ''
  const end = Math.min(u.length, start + len)
  for (let i = start; i < end; i++) out += String.fromCharCode(u[i]!)
  return out
}

const FSB5_CODECS: Readonly<Record<number, string>> = {
  1: 'PCM8',
  2: 'PCM16',
  3: 'PCM24',
  4: 'PCM32',
  5: 'PCMFloat',
  6: 'GCADPCM',
  7: 'IMAADPCM',
  8: 'VAG',
  9: 'HEVAG',
  10: 'XMA',
  11: 'MPEG',
  12: 'CELT',
  13: 'AT9',
  14: 'XWMA',
  15: 'VORBIS',
  16: 'FADPCM',
  17: 'OPUS',
}

const ATTR_NAME_RE = /\bName="([^"]{1,160})"/
const WWU_TYPE_RE = /<WwiseDocument\b[^>]*Type="([^"]{1,64})"/
const WWU_VER_RE = /<WwiseDocument\b[^>]*SchemaVersion="([^"]{1,32})"/
const STREAM_RE = /<Property\b[^>]*Name="IsStreamingEnabled"[^>]*Value="True"/i
const AUDIO_EXT_RE = /\.(?:wav|ogg|opus|flac|mp3|aif|aiff|wem)$/i

function cleanXmlText(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim()
}

export function parseWwiseWwu(text: string): WwiseWwuMeta {
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, 120_000)
  let truncated = lines.length > limit

  let workUnitType: string | undefined
  let schemaVersion: string | undefined
  const counts = { sounds: 0, events: 0, soundBanks: 0, containers: 0, streamingSounds: 0 }
  const eventSet = new Set<string>()
  const bankSet = new Set<string>()
  const audioSet = new Set<string>()

  for (let i = 0; i < limit; i++) {
    const line = lines[i]!
    if (!workUnitType) {
      const tm = WWU_TYPE_RE.exec(line)
      if (tm) workUnitType = cleanXmlText(tm[1]!)
    }
    if (!schemaVersion) {
      const vm = WWU_VER_RE.exec(line)
      if (vm) schemaVersion = cleanXmlText(vm[1]!)
    }

    if (/<Sound\b/.test(line)) counts.sounds++
    if (/<(?:RandomSequenceContainer|SwitchContainer|BlendContainer|ActorMixer)\b/.test(line)) counts.containers++
    if (STREAM_RE.test(line)) counts.streamingSounds++

    if (/<Event\b/.test(line)) {
      counts.events++
      const nm = ATTR_NAME_RE.exec(line)
      if (nm && eventSet.size < MAX_ITEMS) eventSet.add(cleanXmlText(nm[1]!))
    }
    if (/<SoundBank\b/.test(line)) {
      counts.soundBanks++
      const nm = ATTR_NAME_RE.exec(line)
      if (nm && bankSet.size < MAX_ITEMS) bankSet.add(cleanXmlText(nm[1]!))
    }

    const af = /<AudioFile>([^<]{1,512})<\/AudioFile>/.exec(line)
    if (af) {
      const rel = cleanXmlText(af[1]!).replace(/\\/g, '/')
      if (rel && AUDIO_EXT_RE.test(rel)) {
        if (audioSet.size < MAX_AUDIO_REFS) audioSet.add(rel)
        else truncated = true
      }
    }
  }

  return {
    middleware: 'wwise',
    kind: 'work-unit',
    ...(workUnitType ? { workUnitType } : {}),
    ...(schemaVersion ? { schemaVersion } : {}),
    counts,
    eventNames: [...eventSet],
    bankNames: [...bankSet],
    audioFiles: [...audioSet],
    truncated,
  }
}

export function parseWwiseBnk(bytes: Uint8Array): WwiseBnkMeta {
  if (bytes.length < 16 || ASCII(bytes, 0, 4) !== 'BKHD') {
    throw new Error('Not a Wwise SoundBank .bnk file (missing BKHD chunk)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  let bankVersion: number | undefined
  let soundbankId: number | undefined
  let embeddedWems = 0
  let mediaBytes = 0
  let hircObjects = 0
  const bankNames: string[] = []
  let truncated = false

  while (offset + 8 <= bytes.length) {
    const tag = ASCII(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (size > bytes.length - start) {
      truncated = true
      break
    }

    if (tag === 'BKHD' && size >= 8) {
      bankVersion = view.getUint32(start, true)
      soundbankId = view.getUint32(start + 4, true)
    } else if (tag === 'DIDX') {
      embeddedWems = Math.floor(size / 12)
    } else if (tag === 'DATA') {
      mediaBytes += size
    } else if (tag === 'HIRC' && size >= 4) {
      hircObjects = view.getUint32(start, true)
    } else if (tag === 'STID' && size >= 8) {
      // uint32 always_1, uint32 numStrings, repeated (uint32 id, uint8 strLen, char[strLen])
      const num = Math.min(view.getUint32(start + 4, true), MAX_ITEMS)
      let p = start + 8
      for (let i = 0; i < num && p + 5 <= start + size; i++) {
        const len = bytes[p + 4]!
        p += 5
        if (p + len > start + size) break
        const name = ASCII(bytes, p, len).replace(/[\0-\x1f\x7f]/g, '').trim()
        if (name) bankNames.push(name)
        p += len
      }
    }

    offset = start + size
  }

  return {
    middleware: 'wwise',
    kind: 'soundbank',
    ...(bankVersion !== undefined ? { bankVersion } : {}),
    ...(soundbankId !== undefined ? { soundbankId } : {}),
    embeddedWems,
    mediaBytes,
    hircObjects,
    bankNames,
    truncated,
  }
}

export function parseFmodFspro(text: string): FmodFsproMeta {
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, 120_000)
  let truncated = lines.length > limit

  let serializationModel: string | undefined
  const counts = { events: 0, banks: 0, audioFiles: 0 }
  const audioSet = new Set<string>()

  for (let i = 0; i < limit; i++) {
    const line = lines[i]!
    if (!serializationModel) {
      const m = /<objects\b[^>]*serializationModel="([^"]{1,64})"/.exec(line)
      if (m) serializationModel = cleanXmlText(m[1]!)
    }
    if (/<object\b[^>]*class="Event"/.test(line)) counts.events++
    else if (/<object\b[^>]*class="Bank"/.test(line)) counts.banks++
    else if (/<object\b[^>]*class="AudioFile"/.test(line)) counts.audioFiles++

    const ap = /<property\s+name="assetPath">\s*<value>([^<]{1,512})<\/value>/.exec(line)
    if (ap) {
      const rel = cleanXmlText(ap[1]!).replace(/\\/g, '/')
      if (rel) {
        if (audioSet.size < MAX_AUDIO_REFS) audioSet.add(rel)
        else truncated = true
      }
    }
  }

  return {
    middleware: 'fmod',
    kind: 'project',
    ...(serializationModel ? { serializationModel } : {}),
    counts,
    audioFiles: [...audioSet],
    truncated,
  }
}

export function parseFmodBank(bytes: Uint8Array): FmodBankMeta {
  if (bytes.length < 12 || ASCII(bytes, 0, 4) !== 'RIFF' || ASCII(bytes, 8, 4) !== 'FEV ') {
    throw new Error('Not an FMOD .bank file (missing RIFF/FEV header)')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let fsbVersion: number | undefined
  let sampleCount = 0
  let codec: string | undefined
  let sampleDataBytes = 0
  const sampleNames: string[] = []
  let truncated = false

  // Walk top-level RIFF chunks safely looking for SND / LIST chunks containing FSB5
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const tag = ASCII(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    const padded = size + (size & 1)
    if (size > bytes.length - start) {
      truncated = true
      break
    }

    if (tag === 'SND ' || tag === 'SNDH') {
      // Search bounded header window for FSB5 magic (often 4- or 16-byte aligned inside SND )
      const scanEnd = Math.min(start + size, start + 64)
      for (let p = start; p + 60 <= scanEnd; p += 4) {
        if (ASCII(bytes, p, 4) === 'FSB5') {
          fsbVersion = view.getUint32(p + 4, true)
          sampleCount = view.getUint32(p + 8, true)
          const shBytes = view.getUint32(p + 12, true)
          const nameBytes = view.getUint32(p + 16, true)
          const dataBytes = view.getUint32(p + 20, true)
          const mode = view.getUint32(p + 24, true)
          codec = FSB5_CODECS[mode] ?? `mode-${mode}`
          sampleDataBytes += dataBytes
          const namesStart = p + 60 + shBytes
          if (nameBytes > 0 && namesStart + nameBytes <= bytes.length && sampleCount > 0) {
            const count = Math.min(sampleCount, MAX_ITEMS)
            for (let s = 0; s < count && namesStart + s * 4 + 4 <= namesStart + nameBytes; s++) {
              const relOff = view.getUint32(namesStart + s * 4, true)
              if (relOff < nameBytes) {
                let name = ''
                for (let k = namesStart + relOff; k < namesStart + nameBytes; k++) {
                  const b = bytes[k]!
                  if (b === 0) break
                  if (b >= 0x20 && b < 0x7f) name += String.fromCharCode(b)
                }
                if (name) sampleNames.push(name)
              }
            }
          }
          break
        }
      }
    }

    offset = start + padded
  }

  return {
    middleware: 'fmod',
    kind: 'bank',
    ...(fsbVersion !== undefined ? { fsbVersion } : {}),
    sampleCount,
    ...(codec ? { codec } : {}),
    sampleDataBytes,
    sampleNames,
    truncated,
  }
}

export function parseAudioMiddlewareBuffer(bytes: Uint8Array, ext: string): AudioMiddlewareMeta {
  const clean = ext.toLowerCase().replace(/^\./, '')
  if (clean === 'bnk') return parseWwiseBnk(bytes)
  if (clean === 'bank') return parseFmodBank(bytes)
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, MAX_AUDIO_MW_BYTES))
  if (clean === 'wwu') return parseWwiseWwu(text)
  if (clean === 'fspro') return parseFmodFspro(text)
  throw new Error(`Unsupported audio middleware extension: .${clean}`)
}
