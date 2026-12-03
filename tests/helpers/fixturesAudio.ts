/**
 * Audio files built byte by byte for the audio analyzer's tests. No real or sample audio is committed,
 * so there are no licences to check. Each builder writes only what the analyzer reads; the sample data
 * is a known pattern so the waveform can be checked.
 */
export const cat = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p))
export const str = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))
export const zeros = (n: number) => new Uint8Array(n)
export const be = (n: number, bytes: number) => {
  const out = new Uint8Array(bytes)
  for (let i = bytes - 1; i >= 0; i--, n = Math.floor(n / 256)) out[i] = n % 256
  return out
}
export const le = (n: number, bytes: number) => be(n, bytes).reverse()

// ---------- PCM sample data ----------

/** `frames` frames: the first half silent, the second half at full scale (alternating sign). */
export function halfLoud(frames: number, channels: number, bits: 8 | 16 | 24 | 32, bigEndian = false): Uint8Array {
  const bytes = bits / 8
  const out = new Uint8Array(frames * channels * bytes)
  const dv = new DataView(out.buffer)
  for (let f = 0; f < frames; f++) {
    const loud = f >= frames / 2
    for (let c = 0; c < channels; c++) {
      const o = (f * channels + c) * bytes
      const sign = f % 2 ? -1 : 1
      if (bits === 8) out[o] = loud ? (sign > 0 ? 255 : 0) : 128
      else if (bits === 16) dv.setInt16(o, loud ? sign * 32767 : 0, !bigEndian)
      else if (bits === 32) dv.setInt32(o, loud ? sign * 2147483647 : 0, !bigEndian)
      else {
        const v = loud ? sign * 8388607 : 0
        const u = v < 0 ? v + 0x1000000 : v
        const trio = [u & 0xff, (u >> 8) & 0xff, (u >> 16) & 0xff]
        if (bigEndian) trio.reverse()
        out.set(trio, o)
      }
    }
  }
  return out
}

export function halfLoudFloat(frames: number, channels: number): Uint8Array {
  const out = new Uint8Array(frames * channels * 4)
  const dv = new DataView(out.buffer)
  for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) dv.setFloat32((f * channels + c) * 4, f >= frames / 2 ? (f % 2 ? -1 : 1) : 0, true)
  return out
}

// ---------- WAV / RF64 ----------

export const riffChunk = (id: string, body: Uint8Array) => cat(str(id), le(body.length, 4), body, body.length % 2 ? zeros(1) : zeros(0))

export function fmtChunk(o: { tag?: number; channels?: number; rate?: number; bits?: number; blockAlign?: number; byteRate?: number; extensibleTag?: number }) {
  const channels = o.channels ?? 2
  const rate = o.rate ?? 44100
  const bits = o.bits ?? 16
  const blockAlign = o.blockAlign ?? (channels * bits) / 8
  const byteRate = o.byteRate ?? rate * blockAlign
  const base = cat(le(o.extensibleTag !== undefined ? 0xfffe : (o.tag ?? 1), 2), le(channels, 2), le(rate, 4), le(byteRate, 4), le(blockAlign, 2), le(bits, 2))
  if (o.extensibleTag === undefined) return riffChunk('fmt ', base)
  // cbSize 22, valid bits, channel mask, then the sub-format GUID (its first two bytes are the format tag).
  return riffChunk('fmt ', cat(base, le(22, 2), le(bits, 2), le(3, 4), le(o.extensibleTag, 2), str('\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71')))
}

export function smplChunk(loops: [start: number, end: number][]) {
  const head = cat(zeros(28), le(loops.length, 4), le(0, 4))
  return riffChunk('smpl', cat(head, ...loops.map(([s, e], i) => cat(le(i, 4), le(0, 4), le(s, 4), le(e, 4), le(0, 4), le(0, 4)))))
}

export const cueChunk = (count: number) => riffChunk('cue ', cat(le(count, 4), ...Array.from({ length: count }, (_, i) => cat(le(i, 4), le(i * 100, 4), str('data'), zeros(12)))))

export const bextChunk = (timeReference: number) => riffChunk('bext', cat(zeros(338), le(timeReference % 2 ** 32, 4), le(Math.floor(timeReference / 2 ** 32), 4), zeros(256)))

export const wavFile = (...chunks: Uint8Array[]) => {
  const body = cat(str('WAVE'), ...chunks)
  return cat(str('RIFF'), le(body.length, 4), body)
}

/** A plain PCM WAV: fmt, then data, then any `after` chunks (smpl and cue often come after the data). */
export function pcmWav(o: { channels?: number; rate?: number; bits?: 8 | 16 | 24 | 32; frames?: number; after?: Uint8Array[]; before?: Uint8Array[] } = {}) {
  const channels = o.channels ?? 2
  const bits = o.bits ?? 16
  return wavFile(fmtChunk({ channels, rate: o.rate ?? 44100, bits }), ...(o.before ?? []), riffChunk('data', halfLoud(o.frames ?? 1024, channels, bits)), ...(o.after ?? []))
}

export function rf64Wav(frames: number) {
  const data = halfLoud(frames, 1, 16)
  const ds64 = riffChunk('ds64', cat(le(0, 8), le(data.length, 8), le(frames, 8), le(0, 4)))
  const dataChunk = cat(str('data'), le(0xffffffff, 4), data)
  return cat(str('RF64'), le(0xffffffff, 4), str('WAVE'), ds64, fmtChunk({ channels: 1, rate: 48000, bits: 16 }), dataChunk)
}

// ---------- AIFF / AIFC ----------

export const iffChunk = (id: string, body: Uint8Array) => cat(str(id), be(body.length, 4), body, body.length % 2 ? zeros(1) : zeros(0))

/** 80-bit IEEE extended, for whole numbers (sample rates). */
export function ext80(n: number): Uint8Array {
  if (n === 0) return zeros(10)
  const exp = Math.floor(Math.log2(n))
  const mant = n * 2 ** (63 - exp)
  return cat(be(16383 + exp, 2), be(Math.floor(mant / 2 ** 32), 4), be(mant % 2 ** 32, 4))
}

export function aiffFile(o: { aifc?: string; channels?: number; rate?: number; bits?: 16 | 24; frames?: number; markers?: [id: number, pos: number, name: string][]; sustain?: [mode: number, begin: number, end: number]; littleEndian?: boolean } = {}) {
  const channels = o.channels ?? 2
  const bits = o.bits ?? 16
  const frames = o.frames ?? 1024
  const comm = cat(be(channels, 2), be(frames, 4), be(bits, 2), ext80(o.rate ?? 44100), ...(o.aifc ? [str(o.aifc), str('\x00\x00')] : []))
  const data = halfLoud(frames, channels, bits, !o.littleEndian)
  const chunks = [iffChunk('COMM', comm)]
  if (o.markers) {
    const ms = o.markers.map(([id, pos, name]) => {
      const p = cat(new Uint8Array([name.length]), str(name))
      return cat(be(id, 2), be(pos, 4), p, p.length % 2 ? zeros(1) : zeros(0))
    })
    chunks.push(iffChunk('MARK', cat(be(o.markers.length, 2), ...ms)))
  }
  if (o.sustain) chunks.push(iffChunk('INST', cat(new Uint8Array([60, 0, 0, 127, 1, 127]), be(0, 2), be(o.sustain[0], 2), be(o.sustain[1], 2), be(o.sustain[2], 2), be(0, 6))))
  chunks.push(iffChunk('SSND', cat(be(0, 4), be(0, 4), data)))
  const body = cat(str(o.aifc ? 'AIFC' : 'AIFF'), ...chunks)
  return cat(str('FORM'), be(body.length, 4), body)
}

// ---------- Ogg (Vorbis, Opus) ----------

/** One Ogg page holding whole packets, or with `openLast` a last packet that goes on in the next page. */
export function oggPage(o: { serial?: number; seq?: number; granule?: number; bos?: boolean; eos?: boolean; continued?: boolean; packets: Uint8Array[]; openLast?: boolean }) {
  const lacing: number[] = []
  o.packets.forEach((p, i) => {
    let n = p.length
    while (n >= 255) {
      lacing.push(255)
      n -= 255
    }
    if (!(o.openLast && i === o.packets.length - 1)) lacing.push(n)
    else if (n > 0) throw new Error('an open packet must end on a 255 boundary in this builder')
  })
  const flags = (o.continued ? 1 : 0) | (o.bos ? 2 : 0) | (o.eos ? 4 : 0)
  const granule = o.granule ?? 0
  const g = granule < 0 ? new Uint8Array(8).fill(0xff) : le(granule, 8)
  return cat(str('OggS'), new Uint8Array([0, flags]), g, le(o.serial ?? 1, 4), le(o.seq ?? 0, 4), zeros(4), new Uint8Array([lacing.length]), new Uint8Array(lacing), ...o.packets)
}

export function vorbisComments(magic: Uint8Array, comments: string[], framing = true) {
  return cat(magic, le(6, 4), str('vendor'), le(comments.length, 4), ...comments.map((c) => cat(le(Buffer.byteLength(c, 'utf8'), 4), new Uint8Array(Buffer.from(c, 'utf8')))), framing ? new Uint8Array([1]) : zeros(0))
}

export const vorbisIdent = (channels: number, rate: number, nominal = 128000) =>
  cat(str('\x01vorbis'), le(0, 4), new Uint8Array([channels]), le(rate, 4), le(0, 4), le(nominal, 4), le(0, 4), new Uint8Array([0xb8, 1]))

export function vorbisFile(o: { channels?: number; rate?: number; comments?: string[]; lastGranule?: number } = {}) {
  const rate = o.rate ?? 44100
  return cat(
    oggPage({ bos: true, packets: [vorbisIdent(o.channels ?? 2, rate)] }),
    oggPage({ seq: 1, packets: [vorbisComments(str('\x03vorbis'), o.comments ?? []), str('\x05vorbis-setup')] }),
    oggPage({ seq: 2, granule: Math.floor((o.lastGranule ?? rate * 3) / 2), packets: [zeros(200)] }),
    oggPage({ seq: 3, eos: true, granule: o.lastGranule ?? rate * 3, packets: [zeros(100)] }),
  )
}

export const opusHead = (channels: number, preSkip: number, inputRate = 44100) => cat(str('OpusHead'), new Uint8Array([1, channels]), le(preSkip, 2), le(inputRate, 4), le(0, 2), new Uint8Array([0]))

export function opusFile(o: { channels?: number; preSkip?: number; lastGranule?: number; comments?: string[] } = {}) {
  return cat(
    oggPage({ bos: true, packets: [opusHead(o.channels ?? 2, o.preSkip ?? 312)] }),
    oggPage({ seq: 1, packets: [vorbisComments(str('OpusTags'), o.comments ?? [], false)] }),
    oggPage({ seq: 2, eos: true, granule: o.lastGranule ?? 48000 * 2 + 312, packets: [zeros(300)] }),
  )
}

// ---------- FLAC ----------

export const flacBlock = (type: number, body: Uint8Array, last = false) => cat(new Uint8Array([(last ? 0x80 : 0) | type]), be(body.length, 3), body)

export function streamInfo(rate: number, channels: number, bps: number, total: number) {
  const b = zeros(34)
  b.set(be(4096, 2), 0)
  b.set(be(4096, 2), 2)
  b[10] = (rate >> 12) & 0xff
  b[11] = (rate >> 4) & 0xff
  b[12] = ((rate & 0xf) << 4) | (((channels - 1) & 7) << 1) | (((bps - 1) >> 4) & 1)
  b[13] = (((bps - 1) & 0xf) << 4) | (Math.floor(total / 2 ** 32) & 0xf)
  b.set(be(total % 2 ** 32, 4), 14)
  return b
}

export const cuesheet = (tracks: number) => cat(zeros(395), new Uint8Array([tracks]), zeros(tracks * 36))

export function flacFile(o: { rate?: number; channels?: number; bps?: number; total?: number; comments?: string[]; tracks?: number; id3?: boolean; picture?: number } = {}) {
  const blocks = [flacBlock(0, streamInfo(o.rate ?? 48000, o.channels ?? 2, o.bps ?? 24, o.total ?? 48000 * 90))]
  if (o.picture) blocks.push(flacBlock(6, zeros(o.picture)))
  if (o.comments) blocks.push(flacBlock(4, vorbisComments(zeros(0), o.comments, false)))
  if (o.tracks) blocks.push(flacBlock(5, cuesheet(o.tracks)))
  blocks.push(flacBlock(1, zeros(16), true))
  return cat(o.id3 ? id3v2(40) : zeros(0), str('fLaC'), ...blocks, new Uint8Array([0xff, 0xf8]), zeros(500))
}

// ---------- MP3 ----------

/** An ID3v2.4 tag with `size` bytes of body (synchsafe size). */
export function id3v2(size: number) {
  const ss = [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]
  return cat(str('ID3'), new Uint8Array([4, 0, 0, ...ss]), zeros(size))
}

const V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]

/** A Layer III frame of the right length. MPEG-1 at 44.1 kHz unless `mpeg2` (22.05 kHz). */
export function mp3Frame(o: { kbps?: number; mono?: boolean; mpeg2?: boolean; payload?: Uint8Array } = {}) {
  const kbps = o.kbps ?? (o.mpeg2 ? 64 : 128)
  const table = o.mpeg2 ? V2_L3 : V1_L3
  const idx = table.indexOf(kbps)
  if (idx < 1) throw new Error('no such bitrate')
  const rate = o.mpeg2 ? 22050 : 44100
  const len = Math.floor(((o.mpeg2 ? 72 : 144) * kbps * 1000) / rate)
  // Byte 1: sync, version (11 = MPEG-1, 10 = MPEG-2), layer III, no CRC. Byte 2: bitrate, 44.1 / 22.05 kHz.
  const h = new Uint8Array([0xff, o.mpeg2 ? 0xf3 : 0xfb, idx << 4, o.mono ? 0xc0 : 0x00])
  const body = zeros(len - 4)
  if (o.payload) body.set(o.payload.subarray(0, body.length), 0)
  return cat(h, body)
}

/** The Xing/Info frame: side info, then the tag, then an optional LAME extension with delay and padding. */
export function xingFrame(o: { tag?: 'Xing' | 'Info'; frames: number; bytes?: number; mono?: boolean; delay?: number; padding?: number; mpeg2?: boolean }) {
  const side = o.mpeg2 ? (o.mono ? 9 : 17) : o.mono ? 17 : 32
  const flags = 1 | (o.bytes !== undefined ? 2 : 0)
  let tag = cat(zeros(side), str(o.tag ?? 'Xing'), be(flags, 4), be(o.frames, 4), ...(o.bytes !== undefined ? [be(o.bytes, 4)] : []))
  if (o.delay !== undefined) {
    const d = o.delay
    const p = o.padding ?? 0
    tag = cat(tag, str('LAME3.100'), zeros(12), new Uint8Array([d >> 4, ((d & 0xf) << 4) | (p >> 8), p & 0xff]))
  }
  return mp3Frame({ mono: o.mono, mpeg2: o.mpeg2, payload: tag })
}

export const vbriFrame = (frames: number, bytes: number) => mp3Frame({ payload: cat(zeros(32), str('VBRI'), be(1, 2), be(576, 2), be(75, 2), be(bytes, 4), be(frames, 4)) })

export function mp3File(o: { header?: 'Xing' | 'Info' | 'VBRI' | 'none'; frames?: number; id3?: number; delay?: number; padding?: number; mono?: boolean; mpeg2?: boolean; id3v1?: boolean } = {}) {
  const frames = o.frames ?? 20
  const audio = Array.from({ length: frames }, () => mp3Frame({ mono: o.mono, mpeg2: o.mpeg2 }))
  const kind = o.header ?? 'Xing'
  const bytes = audio.reduce((n, f) => n + f.length, 0)
  const first =
    kind === 'none' ? [] : kind === 'VBRI' ? [vbriFrame(frames, bytes)] : [xingFrame({ tag: kind, frames, bytes, mono: o.mono, mpeg2: o.mpeg2, delay: o.delay, padding: o.padding })]
  return cat(o.id3 ? id3v2(o.id3) : zeros(0), ...first, ...audio, o.id3v1 ? cat(str('TAG'), zeros(125)) : zeros(0))
}

// ---------- M4A ----------

export const box = (type: string, ...body: Uint8Array[]) => {
  const b = cat(...body)
  return cat(be(b.length + 8, 4), str(type), b)
}
const mvhd = (timescale: number, duration: number) => box('mvhd', zeros(12), be(timescale, 4), be(duration, 4), zeros(80))
const mdhd = (timescale: number, duration: number) => box('mdhd', zeros(12), be(timescale, 4), be(duration, 4), zeros(4))
const hdlr = (type: string) => box('hdlr', zeros(8), str(type), zeros(13))
/** AudioSampleEntry: size, format, 6 reserved, data reference, 8 reserved, channels, sample size, 4 reserved, rate in 16.16. */
const soundEntry = (fourcc: string, channels: number, bits: number, rate: number) =>
  cat(be(36, 4), str(fourcc), zeros(6), be(1, 2), zeros(8), be(channels, 2), be(bits, 2), zeros(4), be((rate % 65536) * 65536, 4))
const soundTrak = (fourcc: string, channels: number, bits: number, rate: number, seconds: number) =>
  box('trak', box('mdia', mdhd(rate, rate * seconds), hdlr('soun'), box('minf', box('stbl', box('stsd', zeros(4), be(1, 4), soundEntry(fourcc, channels, bits, rate))))))

export function m4aFile(o: { codec?: string; channels?: number; bits?: number; rate?: number; seconds?: number; noSound?: boolean } = {}) {
  const rate = o.rate ?? 44100
  const seconds = o.seconds ?? 4
  const trak = o.noSound ? box('trak', box('mdia', mdhd(1000, 1000), hdlr('vide'))) : soundTrak(o.codec ?? 'mp4a', o.channels ?? 2, o.bits ?? 16, rate, seconds)
  return cat(box('ftyp', str('M4A '), zeros(4)), box('moov', mvhd(1000, seconds * 1000), trak), box('mdat', zeros(256)))
}
