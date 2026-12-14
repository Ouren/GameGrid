import { describe, expect, it } from 'vitest'

import type { FileDoc } from '@/analysis/types'
import { VIDEO_HEAD_BYTES, VIDEO_MOOV_MAX_BYTES, videoAnalyzer, VideoParseError } from '@/analysis/video'
import type { FileAccess } from '@/storage/fileAccess'

// ---------- byte builders (no real or sample video is committed) ----------

const cat = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p))
const str = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))
const be = (n: number, bytes: number) => {
  const out = new Uint8Array(bytes)
  for (let i = bytes - 1; i >= 0; i--, n = Math.floor(n / 256)) out[i] = n % 256
  return out
}
const zeros = (n: number) => new Uint8Array(n)
const box = (type: string, ...body: Uint8Array[]) => {
  const b = cat(...body)
  return cat(be(b.length + 8, 4), str(type), b)
}

const mvhd = (timescale: number, duration: number) => box('mvhd', zeros(12), be(timescale, 4), be(duration, 4), zeros(80))
const mdhd = (timescale: number) => box('mdhd', zeros(12), be(timescale, 4), be(0, 4), zeros(4))
const hdlr = (type: string) => box('hdlr', zeros(8), str(type), zeros(13))
const stsd = (fourcc: string, w: number, h: number) =>
  box('stsd', zeros(4), be(1, 4), be(86, 4), str(fourcc), zeros(24), be(w, 2), be(h, 2), zeros(50))
const stts = (count: number, delta: number) => box('stts', zeros(4), be(1, 4), be(count, 4), be(delta, 4))
const i32be = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n, 0)
  return new Uint8Array(b)
}
const tkhd = (w: number, h: number, matrix: [number, number, number, number] = [1, 0, 0, 1]) => {
  const [a, b, c, d] = matrix
  const mat = cat(i32be(a * 65536), i32be(b * 65536), i32be(0), i32be(c * 65536), i32be(d * 65536), i32be(0), i32be(0), i32be(0), i32be(0x40000000))
  return box('tkhd', zeros(40), mat, be(w * 65536, 4), be(h * 65536, 4))
}
const videoTrak = () => box('trak', box('mdia', mdhd(30000), hdlr('vide'), box('minf', box('stbl', stsd('avc1', 1280, 720), stts(60, 1001)))))
const audioTrak = () => box('trak', box('mdia', mdhd(48000), hdlr('soun')))
const ftyp = (brand = 'isom') => box('ftyp', str(brand), zeros(4))
const moov = (audio = true) => box('moov', mvhd(1000, 2002), videoTrak(), ...(audio ? [audioTrak()] : []))
const mp4 = (audio = true) => cat(ftyp(), moov(audio), box('mdat', zeros(64)))

const idBytes = (id: number) => be(id, id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1)
const el = (id: number, ...body: Uint8Array[]) => {
  const b = cat(...body)
  return cat(idBytes(id), new Uint8Array([0x10]), be(b.length, 3), b) // 4-byte size
}
const f64 = (n: number) => {
  const b = Buffer.alloc(8)
  b.writeDoubleBE(n)
  return new Uint8Array(b)
}
const webmTracks = (audio: boolean) =>
  el(
    0x1654ae6b,
    el(0xae, el(0x83, be(1, 1)), el(0x86, str('V_VP9')), el(0x23e383, be(40_000_000, 4)), el(0xe0, el(0xb0, be(640, 2)), el(0xba, be(360, 2)))),
    ...(audio ? [el(0xae, el(0x83, be(2, 1)), el(0x86, str('A_OPUS')))] : []),
  )
const ebmlHead = el(0x1a45dfa3, el(0x4282, str('webm')))
const webmBody = (audio: boolean) => cat(el(0x1549a966, el(0x2ad7b1, be(1_000_000, 3)), el(0x4489, f64(5000))), webmTracks(audio))
const webm = (audio = true) => cat(ebmlHead, el(0x18538067, webmBody(audio), el(0x1f43b675, zeros(32))))
/** As MediaRecorder writes it: segment and cluster of unknown size. */
const liveWebm = () => {
  const unknown = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
  return cat(ebmlHead, idBytes(0x18538067), unknown, webmBody(false), idBytes(0x1f43b675), unknown, zeros(100))
}

// ---------- fake FileAccess ----------

interface Source {
  size: number
  read(start: number, end: number): Uint8Array
}
const memory = (bytes: Uint8Array): Source => ({ size: bytes.length, read: (s, e) => bytes.subarray(s, e + 1) })

function run(src: Source, name = 'a.mp4') {
  const reads: number[] = []
  const access = {
    openRead: async (_id: unknown, range: { start: number; end: number }) => {
      const part = src.read(range.start, Math.min(range.end, src.size - 1))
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
  return { reads, result: videoAnalyzer.analyze({ file, access }) }
}
const analyze = (bytes: Uint8Array, name?: string) => run(memory(bytes), name).result

describe('videoAnalyzer', () => {
  it('accepts only the v1 video extensions', () => {
    const doc = (name: string) => ({ name, ext: name.split('.').pop() }) as unknown as FileDoc
    for (const n of ['a.mp4', 'a.M4V', 'a.mov', 'a.webm']) expect(videoAnalyzer.accepts(doc(n))).toBe(true)
    for (const n of ['a.avi', 'a.mkv', 'a.gif', 'a.glb']) expect(videoAnalyzer.accepts(doc(n))).toBe(false)
  })

  it('reads an MP4 with audio', async () => {
    const r = await analyze(mp4())
    expect(r.metadata).toEqual({ container: 'mp4', durationS: 2.002, width: 1280, height: 720, fps: 29.97, codec: 'avc1', hasAudio: true })
    expect(r.tags).toEqual(['video', 'has-audio'])
    expect(r.thumbnail).toBeUndefined()
  })

  it('tags a silent MOV without has-audio', async () => {
    const r = await analyze(cat(ftyp('qt  '), moov(false)), 'a.mov')
    expect(r.metadata).toMatchObject({ container: 'mov', hasAudio: false })
    expect(r.tags).toEqual(['video'])
  })

  it('finds moov at the end of a large file with small ranged reads', async () => {
    const front = ftyp()
    const tail = moov()
    const mdatSize = 900 * 1024 * 1024
    const parts: [number, Uint8Array][] = [
      [0, cat(front, be(mdatSize, 4), str('mdat'))],
      [front.length + mdatSize, tail],
    ]
    const sparse: Source = {
      size: front.length + mdatSize + tail.length,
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
    const { result, reads } = run(sparse)
    expect((await result).metadata).toMatchObject({ width: 1280, height: 720 })
    expect(reads[0]).toBe(VIDEO_HEAD_BYTES)
    expect(reads.slice(1).reduce((a, b) => a + b, 0)).toBeLessThan(2048)
  })

  it('reads a WebM, sized or live', async () => {
    const r = await analyze(webm(), 'a.webm')
    expect(r.metadata).toEqual({ container: 'webm', durationS: 5, width: 640, height: 360, fps: 25, codec: 'vp09', hasAudio: true })
    expect(r.tags).toEqual(['video', 'has-audio'])
    expect((await analyze(liveWebm(), 'a.webm')).metadata).toMatchObject({ width: 640, hasAudio: false })
  })

  it('handles timescale 0 in mvhd and mdhd without divide-by-zero', async () => {
    const zeroVideoTrak = box('trak', box('mdia', mdhd(0), hdlr('vide'), box('minf', box('stbl', stsd('avc1', 640, 480), stts(60, 1001)))))
    const bytes = cat(ftyp(), box('moov', mvhd(0, 5000), zeroVideoTrak), box('mdat', zeros(16)))
    const r = await analyze(bytes)
    expect(r.metadata).toEqual({ container: 'mp4', width: 640, height: 480, codec: 'avc1', hasAudio: false })
    expect(r.metadata.durationS).toBeUndefined()
    expect(r.metadata.fps).toBeUndefined()
  })

  it('swaps portrait dimensions and records rotation for rotated MP4/MOV tracks', async () => {
    const makeRotated = (matrix: [number, number, number, number]) =>
      cat(
        ftyp(),
        box(
          'moov',
          mvhd(1000, 1000),
          box('trak', tkhd(1920, 1080, matrix), box('mdia', mdhd(30000), hdlr('vide'), box('minf', box('stbl', stsd('avc1', 1920, 1080), stts(30, 1000))))),
        ),
        box('mdat', zeros(16)),
      )

    const upright = await analyze(makeRotated([1, 0, 0, 1]))
    expect(upright.metadata).toMatchObject({ width: 1920, height: 1080 })
    expect(upright.metadata.rotation).toBeUndefined()

    const cw90 = await analyze(makeRotated([0, 1, -1, 0]))
    expect(cw90.metadata).toMatchObject({ width: 1080, height: 1920, rotation: 90 })

    const deg180 = await analyze(makeRotated([-1, 0, 0, -1]))
    expect(deg180.metadata).toMatchObject({ width: 1920, height: 1080, rotation: 180 })

    const ccw90 = await analyze(makeRotated([0, -1, 1, 0]))
    expect(ccw90.metadata).toMatchObject({ width: 1080, height: 1920, rotation: 270 })
  })

  it.each([
    ['empty', new Uint8Array(0)],
    ['garbage', new Uint8Array(200).fill(0x7f)],
    ['no moov', cat(ftyp(), box('mdat', zeros(32)))],
    ['audio only', cat(ftyp(), box('moov', audioTrak()))],
    ['child overrun', cat(ftyp(), box('moov', be(9999, 4), str('trak')))],
    ['undersized box', cat(ftyp(), be(4, 4), str('free'), zeros(32))],
    ['moov too large', cat(ftyp(), zeros(0), box('free', zeros(VIDEO_HEAD_BYTES)), box('moov', zeros(VIDEO_MOOV_MAX_BYTES + 1)))],
    ['truncated mp4', mp4().subarray(0, 120)],
    ['truncated webm', webm().subarray(0, 60)],
    ['wrong doctype', cat(el(0x1a45dfa3, el(0x4282, str('nope'))), el(0x18538067, webmTracks(false)))],
  ])('fails with VideoParseError: %s', async (_label, bytes) => {
    await expect(analyze(bytes)).rejects.toBeInstanceOf(VideoParseError)
  })

  it('survives 600 seeded malformed cases, each within 2 s', async () => {
    let seed = 0x5eed
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    const bases = [mp4(), cat(ftyp(), box('mdat', zeros(64)), moov()), webm(), liveWebm()]
    let threw = 0
    for (let i = 0; i < 600; i++) {
      let bytes = bases[i % bases.length]!.slice()
      const kind = rand(4)
      if (kind === 0) bytes = bytes.subarray(0, rand(bytes.length))
      else if (kind === 1) for (let k = 1 + rand(8); k > 0; k--) bytes[rand(bytes.length)] = rand(256)
      else if (kind === 2) {
        const at = rand(bytes.length - 4)
        for (let k = 0; k < 4; k++) bytes[at + k] = rand(2) ? 0xff : rand(2)
      } else bytes = cat(bytes.subarray(0, rand(32)), new Uint8Array(rand(512)).map(() => rand(256)))

      const started = performance.now()
      try {
        const r = await analyze(bytes)
        expect(r.tags[0], `case ${i}`).toBe('video')
        for (const v of Object.values(r.metadata)) if (typeof v === 'number') expect(Number.isFinite(v), `case ${i}`).toBe(true)
      } catch (e) {
        expect(e, `case ${i} (kind ${kind})`).toBeInstanceOf(VideoParseError)
        threw++
      }
      expect(performance.now() - started, `case ${i}`).toBeLessThan(2000)
    }
    expect(threw).toBeGreaterThan(100)
  })
})
