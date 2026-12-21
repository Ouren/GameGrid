import { describe, expect, it } from 'vitest'

import { AUDIO_HEAD_BYTES, AUDIO_MAX_READ_BYTES, audioAnalyzer, AudioParseError, PEAKS_STREAM_MAX_BYTES } from '@/analysis/audio'
import type { FileDoc } from '@/analysis/types'
import {
  CLIENT_DECODE_MAX_BYTES,
  computeAudioBufferMetrics,
  decodeClientWaveform,
  formatDbfs,
  summarizeServerPeaks,
} from '@/preview/audioWaveform'
import type { FileAccess } from '@/storage/fileAccess'

import {
  aiffFile,
  bextChunk,
  box,
  cat,
  cueChunk,
  flacFile,
  fmtChunk,
  halfLoudFloat,
  le,
  m4aFile,
  mp3File,
  oggPage,
  opusFile,
  pcmWav,
  rf64Wav,
  riffChunk,
  smplChunk,
  str,
  vorbisComments,
  vorbisFile,
  vorbisIdent,
  wavFile,
  zeros,
} from '../helpers/fixturesAudio'

// ---------- fake FileAccess: refuses any read past the end, counts bytes ----------

interface Source {
  size: number
  read(start: number, end: number): Uint8Array
}
const memory = (bytes: Uint8Array): Source => ({ size: bytes.length, read: (s, e) => bytes.subarray(s, e + 1) })

/** A huge file that is zero except for the given parts. */
function sparse(size: number, parts: [at: number, bytes: Uint8Array][]): Source {
  return {
    size,
    read(start, end) {
      const out = new Uint8Array(end - start + 1)
      for (const [at, b] of parts) {
        const from = Math.max(start, at)
        const to = Math.min(end + 1, at + b.length)
        if (to > from) out.set(b.subarray(from - at, to - at), from - start)
      }
      return out
    },
  }
}

function run(src: Source, name = 'a.wav', signal?: AbortSignal) {
  const reads: number[] = []
  const access = {
    openRead: async (_id: unknown, range: { start: number; end: number }) => {
      if (!(range.start >= 0 && range.end >= range.start && range.end <= src.size - 1)) throw new Error(`read out of bounds: ${range.start}-${range.end} of ${src.size}`)
      const part = src.read(range.start, range.end)
      reads.push(part.length)
      return new ReadableStream<Uint8Array>({
        start(c) {
          if (part.length) c.enqueue(part.slice())
          c.close()
        },
      })
    },
  } as unknown as FileAccess
  const file = { id: 1, name, ext: name.split('.').pop(), size: src.size } as unknown as FileDoc
  return { reads, result: audioAnalyzer.analyze({ file, access, signal }) }
}
const analyze = (bytes: Uint8Array, name?: string) => run(memory(bytes), name).result
const total = (reads: number[]) => reads.reduce((a, b) => a + b, 0)
const isWebp = (b: Uint8Array | undefined) => !!b && Buffer.from(b.subarray(0, 4)).toString() === 'RIFF' && Buffer.from(b.subarray(8, 12)).toString() === 'WEBP'

describe('audioAnalyzer: extensions', () => {
  it('accepts the audio extensions and nothing else', () => {
    const doc = (name: string) => ({ name, ext: name.split('.').pop() }) as unknown as FileDoc
    for (const n of ['a.wav', 'a.WAVE', 'a.ogg', 'a.opus', 'a.mp3', 'a.flac', 'a.aif', 'a.aiff', 'a.aifc', 'a.m4a']) expect(audioAnalyzer.accepts(doc(n)), n).toBe(true)
    for (const n of ['a.mp4', 'a.webm', 'a.mid', 'a.bank', 'a.wem', 'a.gd', 'a.png']) expect(audioAnalyzer.accepts(doc(n)), n).toBe(false)
  })
})

describe('audioAnalyzer: WAV', () => {
  it('reads a 16-bit stereo PCM WAV, with peaks and a waveform thumbnail', async () => {
    const r = await analyze(pcmWav({ frames: 44100 }))
    expect(r.metadata).toMatchObject({ container: 'wav', codec: 'pcm', sampleRate: 44100, channels: 2, bitDepth: 16, durationS: 1, lossless: true })
    expect(r.tags).toEqual(['audio', 'stereo', 'lossless', 'short'])
    const peaks = r.metadata.peaks as number[]
    expect(peaks).toHaveLength(256)
    expect(peaks[0]).toBe(0)
    expect(peaks[127]).toBe(0)
    expect(peaks[128]).toBe(255)
    expect(peaks[255]).toBe(255)
    expect(r.metadata.peaksSampled).toBeUndefined()
    expect(isWebp(r.thumbnail)).toBe(true)
  })

  it.each([8, 24, 32] as const)('reads %i-bit PCM peaks', async (bits) => {
    const r = await analyze(pcmWav({ frames: 2048, bits, channels: 1 }))
    expect(r.metadata).toMatchObject({ bitDepth: bits, channels: 1 })
    expect(r.tags).toContain('mono')
    const peaks = r.metadata.peaks as number[]
    expect(peaks[0]).toBe(0)
    expect(peaks[255]).toBeGreaterThanOrEqual(254)
  })

  it('reads float WAV through WAVE_FORMAT_EXTENSIBLE', async () => {
    const r = await analyze(wavFile(fmtChunk({ extensibleTag: 3, channels: 2, bits: 32, rate: 48000 }), riffChunk('data', halfLoudFloat(4800, 2))))
    expect(r.metadata).toMatchObject({ codec: 'float', bitDepth: 32, sampleRate: 48000, durationS: 0.1, lossless: true })
    expect((r.metadata.peaks as number[])[255]).toBe(255)
  })

  it('reads ADPCM facts without peaks (compressed: never decoded)', async () => {
    const r = await analyze(wavFile(fmtChunk({ tag: 0x11, channels: 1, bits: 4, rate: 22050, blockAlign: 512, byteRate: 11100 }), riffChunk('fact', le(22050 * 3, 4)), riffChunk('data', zeros(4096))))
    expect(r.metadata).toMatchObject({ codec: 'adpcm-ima', durationS: 3, lossless: false, bitrateKbps: 89 })
    expect(r.metadata.peaks).toBeUndefined()
    expect(r.thumbnail).toBeUndefined()
    expect(r.tags).toEqual(['audio', 'mono', 'lossy'])
  })

  it('reads smpl loops and cue points that follow the data', async () => {
    const r = await analyze(pcmWav({ frames: 44100, after: [smplChunk([[1000, 40999], [5, 10]]), cueChunk(3)] }))
    expect(r.metadata.loop).toEqual({ startSample: 1000, endSample: 41000, startS: 0.023, endS: 0.93, source: 'smpl' })
    expect(r.metadata.loopCount).toBe(2)
    expect(r.metadata.cueCount).toBe(3)
    expect(r.tags).toEqual(['audio', 'stereo', 'lossless', 'looping', 'has-cues', 'short'])
  })

  it('drops a loop that ends past the file or does not move forward', async () => {
    expect((await analyze(pcmWav({ frames: 1000, after: [smplChunk([[10, 5000]])] }))).metadata.loop).toBeUndefined()
    expect((await analyze(pcmWav({ frames: 1000, after: [smplChunk([[500, 400]])] }))).metadata.loop).toBeUndefined()
  })

  it('reads BWF time reference', async () => {
    const r = await analyze(pcmWav({ before: [bextChunk(48000 * 3600)] }))
    expect(r.metadata.timeReference).toBe(48000 * 3600)
  })

  it('reads RF64 sizes from ds64', async () => {
    const r = await analyze(rf64Wav(4800))
    expect(r.metadata).toMatchObject({ container: 'rf64', codec: 'pcm', sampleRate: 48000, channels: 1, durationS: 0.1 })
  })

  it('clamps a data size that claims more than the file holds', async () => {
    const bad = pcmWav({ frames: 1000, channels: 1 }).slice()
    bad.set(le(0x7ffffff0, 4), 40) // the data chunk's size field
    const { result, reads } = run(memory(bad))
    const r = await result
    expect(r.metadata.durationS).toBeCloseTo(1000 / 44100, 3)
    expect(total(reads)).toBeLessThanOrEqual(bad.length * 2)
  })

  it('walks a 900 MB WAV with smpl after the data in under 6 MiB of reads, with sampled peaks', async () => {
    const dataLen = 900 * 1024 * 1024
    const head = cat(str('RIFF'), le(0, 4), str('WAVE'), fmtChunk({ channels: 2, bits: 16, rate: 48000 }), str('data'), le(dataLen, 4))
    const smpl = smplChunk([[48000, 96000]])
    // The last bucket's window starts at frame floor(255 * frames / 256): make it loud there.
    const frames = dataLen / 4
    const loudAt = head.length + Math.floor((255 * frames) / 256) * 4
    const src = sparse(head.length + dataLen + smpl.length, [
      [0, head],
      [loudAt, new Uint8Array(4096).fill(0x7f)],
      [head.length + dataLen, smpl],
    ])
    const { result, reads } = run(src)
    const r = await result
    expect(r.metadata.loop).toMatchObject({ startSample: 48000, endSample: 96001 })
    expect(r.metadata.peaksSampled).toBe(true)
    expect((r.metadata.peaks as number[])[255]).toBeGreaterThan(200)
    expect((r.metadata.peaks as number[])[0]).toBe(0)
    expect(reads[0]).toBe(AUDIO_HEAD_BYTES)
    expect(total(reads)).toBeLessThan(6 * 1024 * 1024)
  })

  it('streams the whole data chunk for peaks up to the cap', async () => {
    const frames = 3 * 1024 * 1024 // 12 MiB of 16-bit stereo
    expect(frames * 4).toBeLessThan(PEAKS_STREAM_MAX_BYTES)
    const head = cat(str('RIFF'), le(0, 4), str('WAVE'), fmtChunk({ channels: 2, bits: 16 }), str('data'), le(frames * 4, 4))
    const { result } = run(sparse(head.length + frames * 4, [[0, head], [head.length + 1000 * 4, new Uint8Array([0xff, 0x7f])]]))
    const r = await result
    expect(r.metadata.peaksSampled).toBeUndefined()
    // One loud sample in the first bucket: a full pass finds it, a sampled one would miss it.
    expect((r.metadata.peaks as number[])[0]).toBe(255)
  })
})

describe('audioAnalyzer: AIFF', () => {
  it('reads AIFF with an INST sustain loop and markers', async () => {
    const r = await analyze(aiffFile({ frames: 44100, markers: [[1, 100, 'start'], [2, 44000, 'end'], [3, 500, 'x']], sustain: [1, 1, 2] }), 'a.aiff')
    expect(r.metadata).toMatchObject({ container: 'aiff', codec: 'pcm', sampleRate: 44100, channels: 2, bitDepth: 16, durationS: 1, cueCount: 3 })
    expect(r.metadata.loop).toEqual({ startSample: 100, endSample: 44000, startS: 0.002, endS: 0.998, source: 'inst' })
    expect((r.metadata.peaks as number[])[255]).toBe(255)
    expect(r.tags).toEqual(['audio', 'stereo', 'lossless', 'looping', 'has-cues', 'short'])
  })

  it('reads AIFC sowt (little-endian PCM) and ignores a loop with play mode 0', async () => {
    const r = await analyze(aiffFile({ aifc: 'sowt', littleEndian: true, markers: [[1, 0, 'a'], [2, 10, 'b']], sustain: [0, 1, 2], rate: 22050 }), 'a.aifc')
    expect(r.metadata).toMatchObject({ container: 'aifc', codec: 'pcm', sampleRate: 22050 })
    expect(r.metadata.loop).toBeUndefined()
    expect((r.metadata.peaks as number[])[255]).toBe(255)
  })

  it('names an AIFC codec it does not read, without peaks', async () => {
    const r = await analyze(aiffFile({ aifc: 'ima4' }), 'a.aifc')
    expect(r.metadata).toMatchObject({ codec: 'adpcm-ima', lossless: false })
    expect(r.metadata.peaks).toBeUndefined()
  })
})

describe('audioAnalyzer: Ogg', () => {
  it('reads Vorbis with loop comments and a duration from the last page', async () => {
    const r = await analyze(vorbisFile({ rate: 44100, lastGranule: 44100 * 75, comments: ['TITLE=Theme', 'LOOPSTART=44100', 'LOOPLENGTH=2205000'] }), 'a.ogg')
    expect(r.metadata).toMatchObject({ container: 'ogg', codec: 'vorbis', sampleRate: 44100, channels: 2, durationS: 75, bitrateKbps: 128, lossless: false })
    expect(r.metadata.loop).toEqual({ startSample: 44100, endSample: 2249100, startS: 1, endS: 51, source: 'comments' })
    expect(r.tags).toEqual(['audio', 'stereo', 'lossy', 'looping', 'long'])
  })

  it('accepts LOOPEND, ignores loop values that are not plain sample counts', async () => {
    expect((await analyze(vorbisFile({ comments: ['loopstart=10', 'LoopEnd=20'] }), 'a.ogg')).metadata.loop).toMatchObject({ startSample: 10, endSample: 20 })
    expect((await analyze(vorbisFile({ comments: ['LOOPSTART=0:01', 'LOOPEND=99'] }), 'a.ogg')).metadata.loop).toBeUndefined()
  })

  it('reads a comment packet that spans two pages', async () => {
    const comments = vorbisComments(str('\x03vorbis'), ['LOOPSTART=5', 'LOOPEND=50', `PAD=${'x'.repeat(600)}`])
    const bytes = cat(
      oggPage({ bos: true, packets: [vorbisIdent(1, 8000)] }),
      oggPage({ seq: 1, granule: -1, packets: [comments.subarray(0, 510)], openLast: true }),
      oggPage({ seq: 2, continued: true, packets: [comments.subarray(510), str('\x05vorbis')] }),
      oggPage({ seq: 3, eos: true, granule: 16000, packets: [zeros(50)] }),
    )
    const r = await analyze(bytes, 'a.ogg')
    expect(r.metadata).toMatchObject({ channels: 1, durationS: 2 })
    expect(r.metadata.loop).toMatchObject({ startSample: 5, endSample: 50 })
  })

  it('reads Opus: 48 kHz, duration net of pre-skip', async () => {
    const r = await analyze(opusFile({ channels: 6, preSkip: 312, lastGranule: 48000 * 2 + 312, comments: ['LOOPSTART=0', 'LOOPEND=48000'] }), 'a.opus')
    expect(r.metadata).toMatchObject({ container: 'ogg', codec: 'opus', sampleRate: 48000, channels: 6, durationS: 2 })
    expect(r.metadata.loop).toMatchObject({ startS: 0, endS: 1 })
    expect(r.tags).toContain('multichannel')
  })

  it('refuses an Ogg with no audio stream', async () => {
    const theora = cat(oggPage({ bos: true, packets: [cat(str('\x80theora'), zeros(40))] }), oggPage({ seq: 1, eos: true, granule: 10, packets: [zeros(20)] }))
    await expect(analyze(theora, 'a.ogg')).rejects.toThrow(/no audio stream/)
  })
})

describe('audioAnalyzer: FLAC', () => {
  it('reads STREAMINFO, loop comments and a cuesheet', async () => {
    const r = await analyze(flacFile({ rate: 48000, channels: 2, bps: 24, total: 48000 * 90, comments: ['LOOPSTART=480', 'LOOPEND=4320000'], tracks: 4 }), 'a.flac')
    expect(r.metadata).toMatchObject({ container: 'flac', codec: 'flac', sampleRate: 48000, channels: 2, bitDepth: 24, durationS: 90, lossless: true, cueCount: 3 })
    expect(r.metadata.loop).toMatchObject({ startSample: 480, endSample: 4320000, startS: 0.01, endS: 90 })
    expect(r.tags).toEqual(['audio', 'stereo', 'lossless', 'looping', 'has-cues', 'long'])
    expect(r.metadata.peaks).toBeUndefined()
  })

  it('skips an ID3v2 tag in front and a large picture block', async () => {
    const r = await analyze(flacFile({ id3: true, picture: 2 * 1024 * 1024, comments: ['LOOPSTART=1', 'LOOPEND=2'] }), 'a.flac')
    expect(r.metadata).toMatchObject({ codec: 'flac', durationS: 90 })
    expect(r.metadata.loop).toMatchObject({ startSample: 1, endSample: 2 })
  })
})

describe('audioAnalyzer: MP3', () => {
  const spf = 1152 / 44100

  it('reads a VBR file with a Xing header and the LAME delay and padding', async () => {
    const r = await analyze(mp3File({ header: 'Xing', frames: 100, delay: 576, padding: 1200, id3: 300 }), 'a.mp3')
    expect(r.metadata).toMatchObject({ container: 'mp3', codec: 'mp3', sampleRate: 44100, channels: 2, vbr: true, encoderDelay: 576, encoderPadding: 1200, lossless: false })
    expect(r.metadata.durationS).toBeCloseTo(100 * spf, 3)
    expect(r.metadata.bitrateKbps).toBe(128)
    expect(r.metadata.durationEstimated).toBeUndefined()
  })

  it('reads an Info (CBR) header, a VBRI header, and MPEG-2 mono', async () => {
    expect((await analyze(mp3File({ header: 'Info', frames: 50 }), 'a.mp3')).metadata).toMatchObject({ vbr: false })
    const vbri = await analyze(mp3File({ header: 'VBRI', frames: 50 }), 'a.mp3')
    expect(vbri.metadata).toMatchObject({ vbr: true })
    expect(vbri.metadata.durationS).toBeCloseTo(50 * spf, 3)
    const m2 = await analyze(mp3File({ header: 'Xing', frames: 40, mpeg2: true, mono: true }), 'a.mp3')
    expect(m2.metadata).toMatchObject({ sampleRate: 22050, channels: 1 })
    expect(m2.metadata.durationS).toBeCloseTo((40 * 576) / 22050, 3)
  })

  it('estimates the duration without a header, net of an ID3v1 tag', async () => {
    const r = await analyze(mp3File({ header: 'none', frames: 30, id3v1: true }), 'a.mp3')
    expect(r.metadata).toMatchObject({ durationEstimated: true, bitrateKbps: 128 })
    expect(r.metadata.durationS).toBeCloseTo(30 * spf, 2)
  })

  it('does not take a lone sync pattern for a frame', async () => {
    const id3 = cat(str('ID3'), new Uint8Array([4, 0, 0, 0, 0, 0, 0]))
    await expect(analyze(cat(id3, new Uint8Array([0xff, 0xfb, 0x90, 0x00]), zeros(10)), 'a.mp3')).rejects.toBeInstanceOf(AudioParseError)
  })
})

describe('audioAnalyzer: M4A', () => {
  it('reads AAC and ALAC from the sound track, with the shared box reader', async () => {
    const aac = await analyze(m4aFile({ codec: 'mp4a', rate: 44100, seconds: 4 }), 'a.m4a')
    expect(aac.metadata).toMatchObject({ container: 'm4a', codec: 'aac', sampleRate: 44100, channels: 2, durationS: 4, lossless: false })
    const alac = await analyze(m4aFile({ codec: 'alac', rate: 96000, bits: 24, seconds: 70 }), 'a.m4a')
    expect(alac.metadata).toMatchObject({ codec: 'alac', sampleRate: 96000, bitDepth: 24, durationS: 70, lossless: true })
    expect(alac.tags).toContain('long')
  })

  it('refuses an MP4 with no sound track', async () => {
    await expect(analyze(m4aFile({ noSound: true }), 'a.m4a')).rejects.toThrow(/no audio track/)
  })

  it('handles timescale 0 in m4a mdhd and mvhd without divide-by-zero', async () => {
    // Build an M4A where mdhd timescale = 0 and mvhd timescale = 0; rate falls back to stsd (44100), durationS is omitted.
    const raw = m4aFile({ codec: 'mp4a', rate: 44100, seconds: 4 }).slice()
    // Zero out timescales in mvhd (version 0: +12 after box header) and mdhd (version 0: +12 after box header)
    const zeroTimescale = (type: string) => {
      const marker = str(type)
      for (let i = 0; i <= raw.length - 20; i++) {
        if (raw[i] === marker[0] && raw[i + 1] === marker[1] && raw[i + 2] === marker[2] && raw[i + 3] === marker[3]) {
          raw.fill(0, i + 16, i + 20)
        }
      }
    }
    zeroTimescale('mvhd')
    zeroTimescale('mdhd')
    const r = await analyze(raw, 'a.m4a')
    expect(r.metadata).toMatchObject({ container: 'm4a', codec: 'aac', sampleRate: 44100, channels: 2 })
    expect(r.metadata.durationS).toBeUndefined()
  })
})

describe('audioAnalyzer: content decides the parser', () => {
  it('reads a WAV named .mp3 as WAV', async () => {
    expect((await analyze(pcmWav(), 'a.mp3')).metadata.container).toBe('wav')
  })

  it('stops when the job is cancelled', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(run(memory(pcmWav()), 'a.wav', ac.signal).result).rejects.not.toBeInstanceOf(AudioParseError)
  })
})

// ---------- broken headers ----------

const BASES: [string, Uint8Array, string][] = [
  ['wav', pcmWav({ frames: 300, after: [smplChunk([[1, 200]]), cueChunk(2)], before: [bextChunk(5)] }), 'a.wav'],
  ['rf64', rf64Wav(300), 'a.wav'],
  ['aiff', aiffFile({ frames: 300, markers: [[1, 1, 'a'], [2, 200, 'b']], sustain: [1, 1, 2] }), 'a.aiff'],
  ['aifc', aiffFile({ aifc: 'sowt', littleEndian: true, frames: 300 }), 'a.aifc'],
  ['vorbis', vorbisFile({ comments: ['LOOPSTART=1', 'LOOPEND=99'] }), 'a.ogg'],
  ['opus', opusFile({ comments: ['LOOPSTART=1'] }), 'a.opus'],
  ['flac', flacFile({ comments: ['LOOPSTART=1', 'LOOPEND=9'], tracks: 2 }), 'a.flac'],
  ['mp3', mp3File({ header: 'Xing', frames: 12, delay: 576, padding: 100, id3: 64 }), 'a.mp3'],
  ['mp3-vbri', mp3File({ header: 'VBRI', frames: 12 }), 'a.mp3'],
  ['m4a', m4aFile(), 'a.m4a'],
]

describe('audioAnalyzer: broken headers', () => {
  it.each([
    ['empty', new Uint8Array(0)],
    ['garbage', new Uint8Array(200).fill(0x7f)],
    ['riff without fmt', wavFile(riffChunk('data', zeros(100)))],
    ['fmt with zero channels', wavFile(fmtChunk({ channels: 0 }), riffChunk('data', zeros(100)))],
    ['fmt too short', wavFile(riffChunk('fmt ', zeros(8)), riffChunk('data', zeros(100)))],
    ['riff not wave', cat(str('RIFF'), le(4, 4), str('AVI '))],
    ['aiff without COMM', cat(str('FORM'), le(0, 4), str('AIFF'))],
    ['ogg page cut', vorbisFile().subarray(0, 20)],
    ['flac without streaminfo', cat(str('fLaC'), new Uint8Array([0x84, 0, 0, 4]), zeros(4))],
    ['id3 larger than the file', cat(str('ID3'), new Uint8Array([4, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f]), zeros(32))],
    ['id3 size not synchsafe', cat(str('ID3'), new Uint8Array([4, 0, 0, 0x80, 0, 0, 0]), zeros(32))],
    ['m4a without moov', cat(box('ftyp', str('M4A '), zeros(4)), box('mdat', zeros(32)))],
  ])('fails with AudioParseError: %s', async (_label, bytes) => {
    await expect(analyze(bytes, 'a.wav')).rejects.toBeInstanceOf(AudioParseError)
  })

  it.each(BASES)('%s: 200 seeded malformed cases only ever fail with AudioParseError, within the read cap and 2 s each', async (label, base, name) => {
    let seed = 0x5eed ^ (label.length * 7919)
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    let threw = 0
    for (let i = 0; i < 200; i++) {
      let bytes = base.slice()
      const kind = rand(5)
      if (kind === 0) bytes = bytes.subarray(0, rand(bytes.length))
      else if (kind === 1) for (let k = 1 + rand(8); k > 0; k--) bytes[rand(bytes.length)] = rand(256)
      else if (kind === 2) {
        // A size or count field turned huge or tiny.
        const at = rand(Math.min(bytes.length - 4, 600))
        for (let k = 0; k < 4; k++) bytes[at + k] = rand(2) ? 0xff : rand(2)
      } else if (kind === 3) bytes = cat(bytes.subarray(0, rand(48)), new Uint8Array(rand(512)).map(() => rand(256)))
      else bytes = cat(bytes.subarray(0, 64 + rand(64)), bytes)

      const { result, reads } = run(memory(bytes), name)
      const started = performance.now()
      try {
        const r = await result
        expect(r.tags[0], `case ${i}`).toBe('audio')
        for (const [k, v] of Object.entries(r.metadata)) if (typeof v === 'number') expect(Number.isFinite(v) && v >= 0, `case ${i} ${k}=${v}`).toBe(true)
      } catch (e) {
        expect(e, `case ${i} (kind ${kind})`).toBeInstanceOf(AudioParseError)
        threw++
      }
      expect(performance.now() - started, `case ${i}`).toBeLessThan(2000)
      expect(total(reads), `case ${i}`).toBeLessThanOrEqual(AUDIO_MAX_READ_BYTES)
    }
    expect(threw).toBeGreaterThan(20)
  })
})

describe('client-side audio waveform & clipping metrics', () => {
  it('computes peaks, peak dBFS, and RMS dBFS on a clean quiet sine wave', () => {
    const samples = new Float32Array(4000)
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin((2 * Math.PI * 440 * i) / 8000) * 0.25
    const metrics = computeAudioBufferMetrics([samples], 64)
    expect(metrics.peaks).toHaveLength(64)
    expect(metrics.peaks.every((p) => p > 0 && p < 100)).toBe(true)
    expect(metrics.clippedBins).toEqual([])
    expect(metrics.clippedSamples).toBe(0)
    expect(metrics.peakDbfs).toBeCloseTo(20 * Math.log10(0.25), 1)
    expect(metrics.rmsDbfs).toBeCloseTo(20 * Math.log10(0.25 / Math.SQRT2), 1)
    expect(formatDbfs(metrics.peakDbfs)).toBe('-12.0 dBFS')
  })

  it('detects clipped samples and clipped bins across multiple channels', () => {
    const left = new Float32Array(100)
    const right = new Float32Array(100)
    left[5] = 1.0
    right[75] = -0.998
    const metrics = computeAudioBufferMetrics([left, right], 4)
    expect(metrics.clippedBins).toEqual([0, 3])
    expect(metrics.clippedSamples).toBe(2)
    expect(metrics.peakDbfs).toBeCloseTo(0, 1)
    expect(formatDbfs(metrics.peakDbfs)).toBe('0.0 dBFS')
  })

  it('handles silence and empty buffers cleanly', () => {
    const empty = computeAudioBufferMetrics([], 16)
    expect(empty).toEqual({ peaks: [], clippedBins: [], clippedSamples: 0, peakLinear: 0, peakDbfs: null, rmsDbfs: null })
    const silent = computeAudioBufferMetrics([new Float32Array(128)], 8)
    expect(silent.peakDbfs).toBeNull()
    expect(silent.rmsDbfs).toBeNull()
    expect(formatDbfs(null)).toBe('-∞ dBFS')
  })

  it('summarizes server PCM peak arrays for clipping indicators', () => {
    const summary = summarizeServerPeaks([100, 255, 128, 255])
    expect(summary.clippedBins).toEqual([1, 3])
    expect(summary.peakDbfs).toBeCloseTo(0, 2)
    expect(summarizeServerPeaks([0, 0]).peakDbfs).toBeNull()
  })

  it('regression: formats positive dBFS overshoots, guards NaN/Infinity samples, avoids short-buffer double counting, and stream-caps missing Content-Length', async () => {
    expect(formatDbfs(20 * Math.log10(1.5))).toBe('+3.5 dBFS')

    const withNan = computeAudioBufferMetrics([new Float32Array([0.5, Number.NaN, 0.5])], 2)
    expect(withNan.rmsDbfs).not.toBeNull()
    expect(Number.isFinite(withNan.rmsDbfs!)).toBe(true)

    const withInf = computeAudioBufferMetrics([new Float32Array([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])], 2)
    expect(withInf.peakDbfs).toBeNull()
    expect(withInf.clippedSamples).toBe(0)

    const short = computeAudioBufferMetrics([new Float32Array([1.0, 0, 0, 0])], 128)
    expect(short.clippedSamples).toBe(1)
    expect(short.rmsDbfs).toBeCloseTo(-6.02, 1)

    const origWindow = (globalThis as { window?: unknown }).window
    const origFetch = globalThis.fetch
    let cancelled = false
    const fakeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(Math.floor(CLIENT_DECODE_MAX_BYTES / 2) + 1024))
      },
      cancel() {
        cancelled = true
      },
    })
    ;(globalThis as { window?: unknown }).window = { OfflineAudioContext: class {} }
    globalThis.fetch = (async () => new Response(fakeStream, { status: 200 })) as typeof fetch
    try {
      const res = await decodeClientWaveform('/files/huge/raw', new AbortController().signal)
      expect(res).toBeNull()
      expect(cancelled).toBe(true)
    } finally {
      if (origWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = origWindow
      globalThis.fetch = origFetch
    }
  })
})
