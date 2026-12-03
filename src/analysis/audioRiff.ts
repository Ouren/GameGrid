// WAV / RF64 / BW64 (little-endian RIFF chunks) and AIFF / AIFC (big-endian IFF chunks). Chunk headers
// are walked with small ranged reads, because `smpl` and `cue ` often come after a large `data` chunk.
// A size that claims more than the file holds is cut to the file's end.
import {
  ascii,
  bitDepth,
  channelCount,
  CHUNK_BODY_MAX,
  fail,
  i16be,
  kbps,
  makeLoop,
  need,
  sampleRate,
  seconds,
  u16be,
  u16le,
  u32be,
  u32le,
  u64le,
  u8,
  type AudioInfo,
  type AudioLoop,
  type Parsed,
  type Pcm,
  type Source,
} from './audioBytes'

const MAX_CHUNKS = 256
const MAX_LOOPS = 16

interface Chunk {
  id: string
  /** Where the body starts, and its length cut to the file's end. */
  body: number
  length: number
}

/** Walks the chunk headers after the form header, calling `visit` for each. */
async function walk(src: Source, bigEndian: boolean, visit: (c: Chunk, declared: number) => Promise<void> | void, sizeOf?: (id: string, declared: number) => number) {
  let off = 12
  for (let i = 0; i < MAX_CHUNKS && off + 8 <= src.size; i++) {
    src.signal?.throwIfAborted()
    const h = await src.read(off, 8)
    const id = ascii(h, 0, 4)
    let declared = bigEndian ? u32be(h, 4) : u32le(h, 4)
    if (sizeOf) declared = sizeOf(id, declared)
    const body = off + 8
    const length = Math.min(declared, src.size - body)
    await visit({ id, body, length }, declared)
    off = body + declared + (declared % 2)
  }
}

const bodyOf = (src: Source, c: Chunk, max: number) => src.read(c.body, Math.min(c.length, max))

// ---------- WAV ----------

const WAV_CODECS: Record<number, string> = { 1: 'pcm', 2: 'adpcm-ms', 3: 'float', 6: 'alaw', 7: 'mulaw', 0x11: 'adpcm-ima', 0x55: 'mp3' }

export async function parseWav(src: Source): Promise<Parsed> {
  const head = src.head
  need(head, 0, 12)
  const form = ascii(head, 0, 4)
  if (ascii(head, 8, 4) !== 'WAVE') throw fail('not a WAVE file')
  const container: AudioInfo['container'] = form === 'RIFF' ? 'wav' : 'rf64'

  let ds64Data: number | undefined
  let fmt: Uint8Array | undefined
  let factFrames: number | undefined
  let data: { offset: number; length: number } | undefined
  let smpl: Uint8Array | undefined
  let cueCount: number | undefined
  let timeReference: number | undefined

  await walk(
    src,
    false,
    async (c) => {
      if (c.id === 'ds64' && c.length >= 16) ds64Data = u64le(await bodyOf(src, c, 28), 8)
      else if (c.id === 'fmt ' && !fmt) fmt = await bodyOf(src, c, 40)
      else if (c.id === 'fact' && c.length >= 4) factFrames = u32le(await bodyOf(src, c, 4), 0)
      else if (c.id === 'data' && !data) data = { offset: c.body, length: c.length }
      else if (c.id === 'smpl' && !smpl) smpl = await bodyOf(src, c, 36 + MAX_LOOPS * 24)
      else if (c.id === 'cue ' && c.length >= 4) cueCount = Math.min(u32le(await bodyOf(src, c, 4), 0), Math.floor((c.length - 4) / 24))
      else if (c.id === 'bext' && c.length >= 346) timeReference = u64le(await src.read(c.body + 338, 8), 0)
    },
    (id, declared) => (id === 'data' && container === 'rf64' && declared === 0xffffffff && ds64Data !== undefined ? ds64Data : declared),
  )

  if (!fmt) throw fail('no fmt chunk')
  if (fmt.length < 16) throw fail('fmt chunk too short')
  if (!data) throw fail('no data chunk')
  let tag = u16le(fmt, 0)
  if (tag === 0xfffe && fmt.length >= 26) tag = u16le(fmt, 24)
  const channels = channelCount(u16le(fmt, 2))
  const rate = sampleRate(u32le(fmt, 4))
  if (!channels) throw fail('bad channel count')
  if (!rate) throw fail('bad sample rate')
  const byteRate = u32le(fmt, 8)
  const blockAlign = u16le(fmt, 12)
  const bits = u16le(fmt, 14)
  const codec = WAV_CODECS[tag] ?? `0x${tag.toString(16).padStart(4, '0')}`
  const uncompressed = codec === 'pcm' || codec === 'float'
  const sizedFrames = uncompressed || codec === 'alaw' || codec === 'mulaw'

  let frames: number | undefined
  if (sizedFrames && blockAlign > 0) frames = Math.floor(data.length / blockAlign)
  else if (factFrames !== undefined && factFrames > 0) frames = factFrames
  const durationS = frames !== undefined ? seconds(frames / rate) : byteRate > 0 ? seconds(data.length / byteRate) : undefined

  const info: AudioInfo = { container, codec, durationS, sampleRate: rate, channels, lossless: uncompressed }
  if (sizedFrames) info.bitDepth = bitDepth(bits)
  else info.bitrateKbps = kbps((byteRate * 8) / 1000)
  if (smpl && smpl.length >= 36) {
    const listed = Math.min(u32le(smpl, 28), Math.floor((smpl.length - 36) / 24))
    if (listed > 0) {
      info.loopCount = listed
      // smpl ends are inclusive.
      info.loop = makeLoop(u32le(smpl, 36 + 8), u32le(smpl, 36 + 12) + 1, rate, frames, 'smpl')
    }
  }
  if (cueCount !== undefined && cueCount > 0) info.cueCount = cueCount
  if (timeReference !== undefined) info.timeReference = timeReference

  const pcmOk = uncompressed && blockAlign === (channels * bits) / 8 && (codec === 'float' ? bits === 32 || bits === 64 : [8, 16, 24, 32].includes(bits))
  const pcm: Pcm | undefined =
    pcmOk && frames ? { offset: data.offset, length: frames * blockAlign, channels, bits, float: codec === 'float', bigEndian: false, unsigned8: true } : undefined
  return { info, pcm }
}

// ---------- AIFF / AIFC ----------

/** 80-bit IEEE extended (COMM's sample rate). */
function ext80(b: Uint8Array, o: number): number {
  const exp = u16be(b, o) & 0x7fff
  const mant = u32be(b, o + 2) * 2 ** 32 + u32be(b, o + 6)
  if (exp === 0 || mant === 0) return 0
  return mant * 2 ** (exp - 16383 - 63)
}

const AIFC_CODECS: Record<string, { codec: string; float?: boolean; littleEndian?: boolean }> = {
  NONE: { codec: 'pcm' },
  twos: { codec: 'pcm' },
  sowt: { codec: 'pcm', littleEndian: true },
  fl32: { codec: 'float', float: true },
  FL32: { codec: 'float', float: true },
  fl64: { codec: 'float', float: true },
  FL64: { codec: 'float', float: true },
  ulaw: { codec: 'mulaw' },
  ULAW: { codec: 'mulaw' },
  alaw: { codec: 'alaw' },
  ALAW: { codec: 'alaw' },
  ima4: { codec: 'adpcm-ima' },
}

export async function parseAiff(src: Source): Promise<Parsed> {
  const head = src.head
  need(head, 0, 12)
  const kind = ascii(head, 8, 4)
  if (kind !== 'AIFF' && kind !== 'AIFC') throw fail('not an AIFF file')

  let comm: Uint8Array | undefined
  let ssnd: { offset: number; length: number } | undefined
  const markers = new Map<number, number>()
  let markerCount = 0
  let sustain: { mode: number; begin: number; end: number } | undefined

  await walk(src, true, async (c) => {
    if (c.id === 'COMM' && !comm) comm = await bodyOf(src, c, 24)
    else if (c.id === 'SSND' && !ssnd && c.length >= 8) {
      const offset = u32be(await src.read(c.body, 8), 0)
      ssnd = { offset: c.body + 8 + offset, length: Math.max(0, c.length - 8 - offset) }
    } else if (c.id === 'MARK' && markerCount === 0 && c.length >= 2) {
      const b = await bodyOf(src, c, CHUNK_BODY_MAX)
      const n = u16be(b, 0)
      let o = 2
      for (let i = 0; i < n && o + 7 <= b.length; i++) {
        const id = u16be(b, o)
        const pos = u32be(b, o + 2)
        const nameLen = u8(b, o + 6)
        markers.set(id, pos)
        markerCount++
        o += 6 + 1 + nameLen
        if ((1 + nameLen) % 2) o++
      }
    } else if (c.id === 'INST' && c.length >= 14) {
      const b = await bodyOf(src, c, 20)
      sustain = { mode: i16be(b, 8), begin: u16be(b, 10), end: u16be(b, 12) }
    }
  })

  if (!comm) throw fail('no COMM chunk')
  if (comm.length < 18) throw fail('COMM chunk too short')
  const channels = channelCount(u16be(comm, 0))
  const frames = u32be(comm, 2)
  const bits = u16be(comm, 6)
  const rate = sampleRate(ext80(comm, 8))
  if (!channels) throw fail('bad channel count')
  if (!rate) throw fail('bad sample rate')
  const type = kind === 'AIFC' && comm.length >= 22 ? ascii(comm, 18, 4) : 'NONE'
  const known = Object.hasOwn(AIFC_CODECS, type) ? AIFC_CODECS[type]! : { codec: type.replace(/[^\w-]/g, '?') }
  const uncompressed = known.codec === 'pcm' || known.codec === 'float'

  const info: AudioInfo = { container: kind === 'AIFF' ? 'aiff' : 'aifc', codec: known.codec, durationS: seconds(frames / rate), sampleRate: rate, channels, lossless: uncompressed }
  if (uncompressed) info.bitDepth = bitDepth(known.float ? (type.endsWith('64') ? 64 : 32) : bits)
  if (markerCount > 0) info.cueCount = markerCount
  if (sustain && sustain.mode !== 0) {
    const start = markers.get(sustain.begin)
    const end = markers.get(sustain.end)
    const loop: AudioLoop | undefined = start !== undefined && end !== undefined ? makeLoop(start, end, rate, frames, 'inst') : undefined
    if (loop) info.loop = loop
  }

  const sampleBits = info.bitDepth ?? 0
  const blockAlign = (channels * sampleBits) / 8
  const pcmOk = uncompressed && (known.float ? sampleBits === 32 || sampleBits === 64 : [8, 16, 24, 32].includes(sampleBits))
  const pcm: Pcm | undefined =
    pcmOk && ssnd && frames > 0
      ? { offset: ssnd.offset, length: Math.min(frames * blockAlign, ssnd.length), channels, bits: sampleBits, float: !!known.float, bigEndian: !known.littleEndian, unsigned8: false }
      : undefined
  return { info, pcm }
}
