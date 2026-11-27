/**
 * WAD textures in the viewer, what needs no browser (docs/engines/quake.md "As built (1b-3)"): the
 * worker's two steps run by the page's own runner, the order and the shared budget against loose
 * images, what is released, the three.js textures, the sheet's lists and what is said.
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildLevel } from '@/components/preview/quake/level'
import { loadMapScene } from '@/components/preview/quake/loadMapScene'
import { TEXTURE_LOAD_LIMITS, type DecodedImage } from '@/components/preview/quake/loadTextures'
import { createWorkerSession } from '@/components/preview/quake/quakeViewer.worker'
import { QUAKE_WORKER_WATCHDOG_MS, runQuakeWorker, runWadSheetWorker, type QuakeWorkerMessage, type QuakeWorkerReply, type WorkerLike } from '@/components/preview/quake/runQuakeWorker'
import { sheetTextures, wadSheetTextures } from '@/components/preview/quake/textureSheet'
import { isPixelImage, PixelImage, shrinkRgba } from '@/components/preview/quake/wadImages'
import { mapWadNotes, messageText, paletteBanner, wadSheetNotes } from '@/components/preview/quake/wadNotes'
import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { WAD_READ_LIMITS } from '@/engine/quake/wadFetch'
import type { MapWadTextures, WadOutcome, WadSheet } from '@/engine/quake/wadTextures'
import type { PreviewSource } from '@/preview/types'

import { boxBrush, mapText, utf8, worldspawn, type Vec3 } from '../helpers/fixturesQuake'
import { madeUpPaletteLmp, madeUpRgb, textureWad } from '../helpers/fixturesWad'
import { rawRoute } from '../helpers/rawRoute'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>

const BASE = 'http://127.0.0.1:3000/files/7'
const at = (id: number) => `http://127.0.0.1:3000/files/${id}/raw`
const cube = (x: number, texture: string) => boxBrush({ min: [x, 0, 0] as Vec3, max: [x + 64, 64, 64] as Vec3, texture })
const MAP = mapText([worldspawn(['floor', 'FLOOR', '{bars', 'loose', 'both', 'gone', 'sky1', 'clip'].map((n, i) => cube(i * 100, n)))])

const wad = textureWad('WAD2', [
  { name: 'floor', width: 32, height: 16, index: 200 },
  { name: '{bars', width: 16, height: 16, index: (x) => (x % 2 ? 255 : 40) },
  { name: 'both', width: 16, height: 16, index: 3 },
  { name: 'sky1', width: 16, height: 16, index: 3 },
  { name: 'unused', width: 16, height: 16, index: 3 },
])
const FILES = { '/files/1/raw': { bytes: wad }, '/files/9/raw': { bytes: madeUpPaletteLmp() } }
/** The raw route, keyed by the whole URL: the worker is given absolute ones. */
const route = () => rawRoute(Object.fromEntries(Object.entries(FILES).map(([url, f]) => [`http://127.0.0.1:3000${url}`, f])))

const source = (more: Partial<MapSource> = {}): MapSource => ({
  kind: 'quake-map',
  name: 'a.map',
  url: '/files/7/raw',
  fileRecordId: 7,
  textures: [
    { name: 'loose', url: '/files/2/raw' },
    { name: 'both', url: '/files/3/raw' },
    { name: 'FLOOR', url: '/files/4/raw' },
  ],
  wads: [{ name: 'one.wad', url: '/files/1/raw' }],
  paletteUrl: '/files/9/raw',
  missingWads: [],
  unsearchedWads: [],
  ...more,
})

/** A worker in this process: the real session, behind messages that are really cloned and moved. */
class InlineWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  onmessageerror: WorkerLike['onmessageerror'] = null
  terminated = 0
  readonly received: QuakeWorkerMessage[] = []
  readonly replies: QuakeWorkerReply[] = []
  /** The worker's own pixel arrays: how long each is after its message has gone. */
  readonly left: number[] = []
  private readonly session: (message: QuakeWorkerMessage) => Promise<void>

  constructor(fetchImpl: typeof fetch) {
    this.session = createWorkerSession(
      (reply, transfer) => {
        const own = 'wadTextures' in reply ? reply.wadTextures.textures.map((t) => t.rgba) : []
        const moved = structuredClone(reply, { transfer: transfer as ArrayBuffer[] })
        this.left.push(...own.map((rgba) => rgba.length))
        this.replies.push(moved)
        queueMicrotask(() => {
          if (!this.terminated) this.onmessage?.({ data: moved } as MessageEvent<QuakeWorkerReply>)
        })
      },
      { fetchImpl },
    )
  }
  postMessage(message: QuakeWorkerMessage, transfer: Transferable[]) {
    const moved = structuredClone(message, { transfer: transfer as ArrayBuffer[] })
    this.received.push(moved)
    void this.session(moved)
  }
  terminate() {
    this.terminated++
  }
}

interface Fake extends DecodedImage {
  closed: number
}

function loose(sizes: Record<string, [number, number]> = {}) {
  const asked: string[] = []
  const made: Fake[] = []
  const png = (width: number, height: number) => {
    const bytes = new Uint8Array(33)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    new DataView(bytes.buffer).setUint32(16, width)
    new DataView(bytes.buffer).setUint32(20, height)
    return bytes
  }
  const fetchImpl = (async (url: string) => {
    asked.push(url)
    return new Response(png(...(sizes[url] ?? [8, 8])))
  }) as typeof fetch
  const decode = async (blob: Blob): Promise<DecodedImage> => {
    const view = new DataView(await blob.arrayBuffer())
    const image: Fake = { width: view.getUint32(16), height: view.getUint32(20), closed: 0, close: () => void image.closed++ }
    made.push(image)
    return image
  }
  return { asked, made, fetchImpl, decode }
}

async function load(src: MapSource = source(), extra: { signal?: AbortSignal; images?: ReturnType<typeof loose> } = {}) {
  const wads = route()
  const images = extra.images ?? loose()
  const workers: InlineWorker[] = []
  const got = await loadMapScene(src, utf8(MAP), {
    signal: extra.signal ?? new AbortController().signal,
    baseUrl: BASE,
    textures: { fetchImpl: images.fetchImpl, decode: images.decode },
    createWorker: () => {
      const worker = new InlineWorker(wads.fetchImpl)
      workers.push(worker)
      return worker
    },
  })
  return { got, wads, images, workers }
}

const textureNamed = (got: Awaited<ReturnType<typeof load>>['got'], name: string) => got.scene.textures.find((t) => t.name === name)!
const imageOf = (got: Awaited<ReturnType<typeof load>>['got'], name: string) => got.images.get(textureNamed(got, name).source ?? '')

afterEach(() => void vi.useRealTimers())

describe('a map with WADs, through the worker', () => {
  it('takes WAD textures first, then loose images for the rest, then the checker', async () => {
    const { got, images, wads, workers } = await load()
    expect(wads.asked.every((a) => a.url.startsWith('http://127.0.0.1:3000/files/'))).toBe(true)
    const floor = imageOf(got, 'floor') as PixelImage
    expect(isPixelImage(floor)).toBe(true)
    expect([floor.width, floor.height, ...floor.pixels.subarray(0, 4)]).toEqual([32, 16, ...madeUpRgb(200), 255])
    expect(imageOf(got, 'FLOOR'), 'the other spelling').toBe(floor)
    expect(isPixelImage(imageOf(got, 'both')!)).toBe(true)
    expect(isPixelImage(imageOf(got, 'loose')!)).toBe(false)
    // Only what no WAD gave is asked for as a loose image.
    expect(images.asked).toEqual(['/files/2/raw'])
    expect(imageOf(got, 'gone')).toBeUndefined()
    expect(got.scene.missingTextures).toEqual(['gone'])
    // The sky is never drawn with a picture, so it is not read.
    expect(imageOf(got, 'sky1')).toBeUndefined()
    expect(got.origins.get(textureNamed(got, 'floor').source!)).toBe('one.wad')
    expect(got.origins.has('loose')).toBe(false)
    expect(workers).toHaveLength(1)
    expect(workers[0]!.terminated).toBe(1)
    expect(workers[0]!.received.map((m) => ('kind' in m ? m.kind : 'map'))).toEqual(['map', 'build'])
  })

  it('divides texture coordinates by the sizes of the WAD textures', async () => {
    const { got } = await load()
    const batch = got.scene.batches.find((b) => got.scene.textures[b.texture]!.name === 'floor')!
    const us = [...got.scene.indices.subarray(batch.indexStart, batch.indexStart + batch.indexCount)].map((v) => got.scene.uvs[v * 2]!)
    // A 64 unit face over a 32 pixel wide texture spans two of it.
    expect(Math.max(...us) - Math.min(...us)).toBeCloseTo(2, 4)
  })

  it('moves the pixels out of the worker and does not copy them', async () => {
    const { workers } = await load()
    expect(workers[0]!.replies[0]).toHaveProperty('wadTextures')
    // floor, {bars and both: moved, so nothing is left on the worker's side.
    expect(workers[0]!.left).toEqual([0, 0, 0])
  })

  it('gives loose images what the WAD textures leave of the one decoded budget', async () => {
    expect(TEXTURE_LOAD_LIMITS.totalBytes).toBe(QUAKE_LIMITS.textureDecodedBytes)
    const images = loose({ '/files/2/raw': [4096, 1024], '/files/3/raw': [4096, 1024] })
    const sixteen = Array.from({ length: 17 }, (_, i) => ({ name: `l${i}`, url: '/files/2/raw' }))
    const wadsUse = 32 * 16 * 4 + 2 * 16 * 16 * 4
    const spied: number[] = []
    const { got } = await load(source({ textures: sixteen }), { images })
    for (const image of got.images.values()) if (!isPixelImage(image)) spied.push(image.width * image.height * 4)
    const total = spied.reduce((sum, n) => sum + n, 0) + wadsUse
    // Sixteen of 16 MiB would fill the budget exactly; the WAD textures leave room for fifteen.
    expect(spied).toHaveLength(15)
    expect(total).toBeLessThanOrEqual(QUAKE_LIMITS.textureDecodedBytes)
  })

  it('previews the map when its WAD is broken, with the loose images', async () => {
    const { got } = await load(source({ wads: [{ name: 'bad.wad', url: '/files/404/raw' }] }))
    expect(got.scene.counts.brushesDrawn).toBe(8)
    expect(got.wad!.wads.map((w) => w.state)).toEqual(['failed'])
    expect(isPixelImage(imageOf(got, 'loose')!)).toBe(false)
  })

  it('uses one step and no WAD reading for a map without WADs', async () => {
    const { got, wads, workers } = await load(source({ wads: [] }))
    expect(got.wad).toBeNull()
    expect(wads.asked).toEqual([])
    expect(workers[0]!.received).toHaveLength(1)
  })

  it('reports a broken map as before', async () => {
    const worker = new InlineWorker(route().fetchImpl)
    await expect(
      runQuakeWorker(
        { bytes: utf8('{\n"classname" "SECRET"\n{\n( 0 0 0 ) ( SECRET\n'), textureSizes: [], deadlineMs: 1e9, wads: { wads: [{ name: 'a.wad', url: at(1) }] } },
        { signal: new AbortController().signal, create: () => worker, onWadTextures: async () => [] },
      ),
    ).rejects.toMatchObject({ name: 'EngineParseError' })
    expect(worker.terminated).toBe(1)
  })
})

describe('letting go', () => {
  it('closes every picture and ends the worker when the preview closes while loose images load', async () => {
    const abort = new AbortController()
    const images = loose()
    const decode = images.decode
    images.decode = async (blob) => {
      const image = await decode(blob)
      abort.abort()
      return image
    }
    const close = vi.spyOn(PixelImage.prototype, 'close')
    const workers: InlineWorker[] = []
    await expect(
      loadMapScene(source(), utf8(MAP), {
        signal: abort.signal,
        baseUrl: BASE,
        textures: { fetchImpl: images.fetchImpl, decode: images.decode },
        createWorker: () => (workers.push(new InlineWorker(route().fetchImpl)), workers[0]!),
      }),
    ).rejects.toThrow()
    expect(workers[0]!.terminated).toBe(1)
    expect(images.made.length).toBeGreaterThan(0)
    for (const image of images.made) expect(image.closed).toBeGreaterThan(0)
    expect(close).toHaveBeenCalled()
    close.mockRestore()
  })

  it('closes the pictures when the worker fails after they were made', async () => {
    const images = loose()
    const inner = new InlineWorker(route().fetchImpl)
    const post = inner.postMessage.bind(inner)
    inner.postMessage = (message, transfer) => {
      if ('kind' in message && message.kind === 'build') queueMicrotask(() => inner.onerror?.({} as ErrorEvent))
      else post(message, transfer)
    }
    await expect(loadMapScene(source(), utf8(MAP), { signal: new AbortController().signal, baseUrl: BASE, textures: { fetchImpl: images.fetchImpl, decode: images.decode }, createWorker: () => inner })).rejects.toThrow()
    for (const image of images.made) expect(image.closed).toBe(1)
  })

  it('closes loose images that arrive after the worker has died', async () => {
    const images = loose()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const decode = images.decode
    images.decode = async (blob) => (await gate, decode(blob))
    const worker = new InlineWorker(route().fetchImpl)
    const loading = loadMapScene(source(), utf8(MAP), { signal: new AbortController().signal, baseUrl: BASE, textures: { fetchImpl: images.fetchImpl, decode: images.decode }, createWorker: () => worker })
    await vi.waitFor(() => expect(images.asked.length).toBeGreaterThan(0))
    worker.onerror!({} as ErrorEvent)
    await expect(loading).rejects.toThrow()
    release()
    await vi.waitFor(() => {
      expect(images.made.length).toBeGreaterThan(0)
      for (const image of images.made) expect(image.closed).toBeGreaterThan(0)
    })
  })

  it('empties a pixel picture that is closed', () => {
    const image = new PixelImage(2, 1, new Uint8ClampedArray(8))
    image.close()
    expect(image.pixels).toHaveLength(0)
  })
})

describe('the watchdog over two steps', () => {
  class Silent implements WorkerLike {
    onmessage: WorkerLike['onmessage'] = null
    onerror: WorkerLike['onerror'] = null
    onmessageerror: WorkerLike['onmessageerror'] = null
    terminated = 0
    sent: QuakeWorkerMessage[] = []
    postMessage(message: QuakeWorkerMessage) {
      this.sent.push(message)
    }
    terminate() {
      this.terminated++
    }
  }
  const empty: MapWadTextures = { textures: [], wads: [], palette: 'not-needed', decodedBytes: 0, overBudget: [] }
  const request = () => ({ bytes: utf8('x'), textureSizes: [], deadlineMs: 1, wads: { wads: [{ name: 'a.wad', url: at(1) }] } })

  it('stands still while the page loads loose images, and watches the second step afresh', async () => {
    vi.useFakeTimers()
    const worker = new Silent()
    let give!: () => void
    const promise = runQuakeWorker(request(), { signal: new AbortController().signal, create: () => worker, onWadTextures: () => new Promise((r) => (give = () => r([]))) })
    const failed = expect(promise).rejects.toMatchObject({ name: 'QuakeWatchdogError' })
    vi.advanceTimersByTime(QUAKE_WORKER_WATCHDOG_MS - 1)
    worker.onmessage!({ data: { ok: true, wadTextures: empty } } as MessageEvent<QuakeWorkerReply>)
    await vi.advanceTimersByTimeAsync(QUAKE_WORKER_WATCHDOG_MS * 3)
    expect(worker.terminated).toBe(0)
    give()
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.sent).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(QUAKE_WORKER_WATCHDOG_MS)
    await failed
    expect(worker.terminated).toBe(1)
  })

  it('is well above the time the worker gives itself for WADs', () => {
    expect(WAD_READ_LIMITS.totalMs).toBeLessThanOrEqual(QUAKE_WORKER_WATCHDOG_MS / 2)
  })

  it('reads a sheet through the same worker, and ends it', async () => {
    const worker = new InlineWorker(route().fetchImpl)
    const sheet = await runWadSheetWorker({ kind: 'sheet', wad: { name: 'one.wad', url: at(1) }, paletteUrl: at(9) }, { signal: new AbortController().signal, create: () => worker })
    expect(sheet.entries.map((e) => e.name)).toEqual(['floor', '{bars', 'both', 'sky1', 'unused'])
    expect(worker.terminated).toBe(1)
  })

  it('ends the sheet worker when the preview closes', async () => {
    const worker = new Silent()
    const abort = new AbortController()
    const promise = runWadSheetWorker({ kind: 'sheet', wad: { name: 'a.wad', url: at(1) } }, { signal: abort.signal, create: () => worker })
    abort.abort()
    await expect(promise).rejects.toThrow()
    expect(worker.terminated).toBe(1)
  })
})

describe('a map that FuncGodot builds: the preview shows what Godot will show', () => {
  // 'both' is in the WAD and in the folder the map's FuncGodot settings name; 'FLOOR' is in the WAD and
  // beside the map in a plain textures/ folder.
  const built = () =>
    source({
      textures: [
        { name: 'loose', url: '/files/2/raw' },
        { name: 'both', url: '/files/3/raw', configured: true },
        { name: 'FLOOR', url: '/files/4/raw' },
      ],
    })

  it('draws the configured folder’s image over a WAD texture of the same name, and the WAD for the rest', async () => {
    const { got, images } = await load(built())
    expect(isPixelImage(imageOf(got, 'both')!), 'the folder wins').toBe(false)
    expect(images.asked).toContain('/files/3/raw')
    expect(got.origins.has('both')).toBe(false)
    expect(got.wad!.textures.flatMap((t) => t.names)).not.toContain('both')
    // A name the configured folder does not have still comes from the WAD, ahead of a plain loose image.
    for (const name of ['floor', 'FLOOR', '{bars']) expect(isPixelImage(imageOf(got, name)!), name).toBe(true)
    expect(images.asked).not.toContain('/files/4/raw')
  })

  it('does not call the texture missing from the WADs when the folder gives it', async () => {
    const { got } = await load(built())
    expect(got.scene.missingTextures).not.toContain('both')
  })
})

describe('WAD textures in the three.js level', () => {
  it('uploads their pixels as they are: straight alpha, unflipped, with mipmaps', async () => {
    const { got } = await load()
    const level = buildLevel(got.scene, got.images)
    const mapOf = (name: string) => level.materials[got.scene.batches.findIndex((b) => got.scene.textures[b.texture]!.name === name)]!.map as THREE.DataTexture
    const bars = mapOf('{bars')
    expect(bars.isDataTexture).toBe(true)
    expect(bars).toMatchObject({ flipY: false, premultiplyAlpha: false, generateMipmaps: true, colorSpace: THREE.SRGBColorSpace, format: THREE.RGBAFormat, type: THREE.UnsignedByteType })
    expect(bars.magFilter).toBe(THREE.NearestFilter)
    const data = bars.image.data as Uint8Array
    expect(data.buffer, 'the same memory').toBe((imageOf(got, '{bars') as PixelImage).pixels.buffer)
    // A see-through texel keeps the bled colour and no alpha.
    expect([...data.subarray(4, 8)]).toEqual([...madeUpRgb(40), 0])
    // Two spellings of one texture are one picture, and must be one upload: each upload costs the
    // graphics card the whole picture again, and the decoded budget counted it once.
    expect(mapOf('FLOOR')).toBe(mapOf('floor'))
    const gone: unknown[] = []
    for (const t of [bars, mapOf('floor')]) t.addEventListener('dispose', () => gone.push(t))
    level.dispose()
    expect(gone).toHaveLength(2)
  })
})

describe('the sheets', () => {
  it('says which WAD a texture of the map came from, and nothing for a loose one', async () => {
    const { got } = await load()
    const list = sheetTextures(got.scene, got.images, got.origins)
    expect(list.find((t) => t.name === 'floor')).toMatchObject({ state: 'picture', from: 'one.wad', size: { width: 32, height: 16 } })
    expect(list.find((t) => t.name === 'loose')).toMatchObject({ state: 'picture', from: null })
    expect(list.find((t) => t.name === 'gone')).toMatchObject({ state: 'failed', from: null })
  })

  it('lists a WAD by name, keeping a slot with the reason for what has no picture', () => {
    const pixels = { width: 8, height: 8, rgba: new Uint8ClampedArray(256), cutout: false, colours: 'palette' as const }
    const entry = (name: string, more: Partial<WadSheet['entries'][number]> = {}) => ({ name, width: 8, height: 8, duplicate: false, pixels, problem: null, ...more })
    const sheet: WadSheet = {
      flavour: 'WAD2',
      state: 'read',
      omitted: 0,
      otherLumps: 0,
      palette: 'used',
      decodedBytes: 0,
      entries: [entry('t10'), entry('t2'), entry('t2', { duplicate: true }), entry('big', { pixels: null, problem: 'over-budget' }), entry('bad', { pixels: null, problem: 'bad', width: null, height: null }), entry('later', { pixels: null, problem: 'not-read' }), entry('a\u0007b')],
    }
    const { list, images } = wadSheetTextures(sheet)
    expect(list.map((t) => t.name)).toEqual(['a b', 'bad', 'big', 'later', 't2', 't2', 't10'])
    expect(list.map((t) => t.state)).toEqual(['picture', 'failed', 'failed', 'failed', 'picture', 'picture', 'picture'])
    expect(list.every((t) => t.faces === null)).toBe(true)
    expect(list.find((t) => t.name === 'big')!.note).toContain('memory limit')
    expect(list.find((t) => t.name === 'bad')!.note).toContain('could not be decoded')
    expect(list.find((t) => t.name === 'later')!.note).toContain('Not read')
    expect(list.filter((t) => t.name === 't2').map((t) => t.note?.includes('more than once') ?? false)).toEqual([false, true])
    expect(images.size).toBe(4)
    expect(new Set(list.map((t) => t.index)).size).toBe(list.length)
  })

  it('shrinks a picture to its tile without blending', () => {
    const rgba = Uint8ClampedArray.from([1, 1, 1, 255, 2, 2, 2, 0, 3, 3, 3, 255, 4, 4, 4, 255])
    expect([...shrinkRgba(rgba, 2, 2, 1, 1)]).toEqual([1, 1, 1, 255])
    expect([...shrinkRgba(rgba, 2, 2, 4, 2).subarray(0, 16)]).toEqual([1, 1, 1, 255, 1, 1, 1, 255, 2, 2, 2, 0, 2, 2, 2, 0])
    expect(shrinkRgba(new Uint8ClampedArray(0), 2, 2, 4, 4)).toHaveLength(64)
  })
})

describe('what is said about the WADs', () => {
  const outcome = (name: string, state: WadOutcome['state'], more: Partial<WadOutcome> = {}): WadOutcome => ({ name, state, duplicates: 0, duplicateNames: [], unusable: 0, ...more })
  const report = (wads: WadOutcome[], from: number[] = [], more: Partial<MapWadTextures> = {}): MapWadTextures => ({
    textures: from.map((wad) => ({ wad, names: ['x'], width: 1, height: 1, rgba: new Uint8ClampedArray(4), cutout: false, colours: 'palette' })),
    wads,
    palette: 'used',
    decodedBytes: 0,
    overBudget: [],
    ...more,
  })
  const text = (src: MapSource, r: MapWadTextures | null) => mapWadNotes(src, r).map((n) => n.text).join('\n')

  it('says nothing for a map without WADs, or with all of them read', () => {
    expect(mapWadNotes(source({ wads: [] }), null)).toEqual([])
    expect(mapWadNotes(source(), report([outcome('one.wad', 'read')], [0]))).toEqual([])
  })

  it('names the WADs that are missing and those not searched', () => {
    const said = text(source({ wads: [], missingWads: ['gone.wad', 'x.wad'], unsearchedWads: ['y.pk3'], wadSearchStopped: true }), null)
    expect(said).toContain('WAD files not found: gone.wad, x.wad.')
    expect(said).toContain('Not searched for, as it is not a .wad file name: y.pk3.')
    expect(said).toContain('stopped early')
    expect(said).not.toContain('not shown yet')
  })

  it.each([
    ['failed', 'could not be read'],
    ['changed', 'changed while it was read'],
    ['limit', 'a limit'],
    ['time', 'took too long'],
  ] as const)('says that a WAD was %s', (state, words) => {
    const said = text(source(), report([outcome('one.wad', state)]))
    expect(said).toContain('one.wad')
    expect(said).toContain(words)
    expect(said).not.toContain('compiler')
  })

  it('warns when a texture comes from a WAD after one that was not searched', () => {
    const two = source({
      wads: [
        { name: 'one.wad', url: '/files/1/raw' },
        { name: 'two.wad', url: '/files/2/raw' },
      ],
    })
    expect(text(two, report([outcome('one.wad', 'failed'), outcome('two.wad', 'read')], [1]))).toContain('may not be the one a compiler would take')
    expect(text(two, report([outcome('one.wad', 'read'), outcome('two.wad', 'failed')], [0]))).not.toContain('compiler')
    expect(text(source({ wads: [{ name: 'one.wad', url: '/files/1/raw', afterUnsearched: true }] }), report([outcome('one.wad', 'read')], [0]))).toContain('compiler')
  })

  it('says why a name was not searched for when it is not a .wad file name', () => {
    const said = text(source({ wads: [], unsearchedWads: ['far.wad', 'base', 'y.pk3'], wadSearchStopped: true }), null)
    expect(said).toContain('Not searched for: far.wad.')
    expect(said).toContain('Not searched for, as they are not .wad file names: base, y.pk3.')
  })

  it('says to rescan when a WAD of the map could not be read', () => {
    expect(text(source(), report([outcome('one.wad', 'failed')]))).toContain('one.wad could not be read, so none of its textures is shown. Rescan the folder, then reload.')
  })

  it('speaks of one duplicate and of several, and says when the list of names is cut', () => {
    expect(text(source(), report([outcome('one.wad', 'read', { duplicates: 1, duplicateNames: ['Wall'] })], [0]))).toContain('one.wad holds 1 texture whose name it already has, ignoring case (Wall);')
    const many = Array.from({ length: 20 }, (_, i) => 'n' + i)
    expect(text(source(), report([outcome('one.wad', 'read', { duplicates: 25, duplicateNames: many })], [0]))).toContain('n19, and 5 more);')
  })

  it('flags duplicate names, textures that could not be decoded and the memory limit', () => {
    const said = text(source(), report([outcome('one.wad', 'read', { duplicates: 2, duplicateNames: ['Wall', 'WALL'], unusable: 3 })], [0], { overBudget: ['a', 'b'] }))
    expect(said).toContain('one.wad holds 2 textures whose names it already has')
    expect(said).toContain('Wall, WALL')
    expect(said).toContain('3 textures in one.wad could not be decoded')
    expect(said).toContain('2 WAD textures did not fit the memory limit')
  })

  // ------------------------------------------------ the palette's own states (UX design, section 4)

  type Said = NonNullable<Parameters<typeof paletteBanner>[4]>
  const project = { id: 12, name: 'Dun\u0007geon' }
  const P = 'Dun geon'
  const CHOOSE = '/settings?palette=12#h-quake-palette'
  const choose = (words: string) => ({ text: words, href: CHOOSE })
  const SOURCES = { text: 'Set its project on the Sources page', href: '/sources' }
  const PAK = 'The game’s palette.lmp is usually packed inside id1/pak0.pak.'
  const place = (folder: string) =>
    `the file in the ${folder} folder or a gfx folder in it, or up to 4 folders above in the same folder source, and reload this page once GameGrid has indexed it (if it does not appear, use Rescan on the Sources page). Palettes under a folder named addons are not found automatically.`
  const NONE_SOME = 'No palette found, so some colours are placeholders.'
  const NONE_ALL = 'No palette found, so colours are placeholders.'
  const AUTO_BAD = 'The palette file found automatically could not be used, so colours are placeholders.'
  const STOPPED = ' The search for a palette stopped early, so reloading may find one.'
  const WRONG = ' A palette.lmp was found, but it is not 768 bytes.'
  const NOBODY = ' This folder belongs to no project, so no chosen palette applies. '
  const unusable = (reason: 'changed' | 'unknown' = 'changed') => ({ paletteChoice: { state: 'unusable', reason } as const })
  const used = { paletteChoice: { state: 'used', relPath: 'art/mi\u0007ne.lmp', sourceName: 'Pa\u0007ints' } as const }
  const said = (use: Parameters<typeof paletteBanner>[0], where: 'map' | 'WAD', placeholders: boolean, from: Said, stopped = false) => paletteBanner(use, stopped, where, placeholders, from)

  it('shows no palette state when no outside palette is needed, and none that would be false without placeholders', () => {
    for (const from of [{ paletteProject: project }, { paletteProject: project, ...used }, { paletteProject: project, ...unusable() }, {}]) {
      expect(said('not-needed', 'map', false, from)).toBeNull()
      // A WAD3 lump can be a placeholder never; whatever is, it is not for want of a palette.
      expect(said('not-needed', 'map', true, from)).toBeNull()
      expect(said('none', 'map', false, from), 'nothing was drawn in placeholder colours').toBeNull()
      expect(said('unusable', 'WAD', false, from)).toBeNull()
    }
    expect(said('used', 'WAD', false, { paletteProject: project }), 'found automatically: nothing to say').toBeNull()
  })

  it('a: none chosen and none found: how to get one, with a link that names the project', () => {
    for (const [where, folder, lead] of [['map', 'map’s', NONE_SOME], ['WAD', 'WAD’s', NONE_ALL]] as const) {
      expect(said('none', where, true, { paletteProject: project })).toEqual({
        kind: 'box',
        parts: [`${lead} ${PAK} `, choose(`Choose a palette for ${P}`), ` (that page explains how to get one), or put ${place(folder)}`],
      })
    }
    expect(messageText(said('none', 'WAD', true, { paletteProject: project }, true)!)).toContain(NONE_ALL + STOPPED + ' ' + PAK)
  })

  it('a and a2 where the project could not be told: nothing about a project, and no choose link', () => {
    expect(said('none', 'map', true, {}, true)).toEqual({ kind: 'box', parts: [`${NONE_SOME}${STOPPED} ${PAK} Put ${place('map’s')}`] })
    expect(said('unusable', 'WAD', true, {})).toEqual({ kind: 'box', parts: [`${AUTO_BAD} Rescan its folder, then reload this page.`] })
  })

  it('a2: the one found automatically could not be used', () => {
    expect(said('unusable', 'WAD', true, { paletteProject: project }, true)).toEqual({
      kind: 'box',
      parts: [`${AUTO_BAD} Rescan its folder, then reload this page. `, choose(`Choose a palette for ${P}`)],
    })
  })

  it('b: a palette.lmp of another size is added after the first sentence of a, with no path', () => {
    const from = { paletteProject: project, paletteWrongSize: { relPath: 'q/gfx/palette.lmp', size: 1024 } }
    const text = messageText(said('none', 'map', true, from, true)!)
    expect(text.startsWith(NONE_SOME + WRONG + STOPPED + ' ' + PAK)).toBe(true)
    expect(text).not.toContain('q/gfx')
    expect(messageText(said('unusable', 'map', true, from)!)).not.toContain('not 768 bytes')
  })

  it('c: a folder of no project gets no choose link, only the way to give it one', () => {
    expect(said('none', 'map', true, { paletteProject: null }, true)).toEqual({ kind: 'box', parts: [`${NONE_SOME}${STOPPED} ${PAK} Put ${place('map’s')}${NOBODY}`, SOURCES] })
    expect(said('unusable', 'WAD', true, { paletteProject: null })).toEqual({ kind: 'box', parts: [`${AUTO_BAD} ${PAK} Put ${place('WAD’s')}${NOBODY}`, SOURCES] })
  })

  it('d: an unusable choice with the automatic palette in use, said although nothing is a placeholder', () => {
    expect(said('used', 'map', false, { paletteProject: project, ...unusable() })).toEqual({
      kind: 'box',
      parts: [`The palette chosen for ${P} cannot be used, so the one found automatically is used. `, choose(`Choose ${P}’s palette again`)],
    })
    // A check that did not finish does not say that the palette cannot be used, and does not ask for a
    // new choice: the same one may well check fine, and could then not be saved again.
    expect(said('used', 'map', false, { paletteProject: project, ...unusable('unknown') })).toEqual({
      kind: 'box',
      parts: [`The palette chosen for ${P} could not be checked, so the one found automatically is used. Reload this page to try again. `, choose(`Check ${P}’s palette setting`)],
    })
  })

  it('e: an unusable choice and nothing automatic, with the search-stopped sentence', () => {
    expect(said('none', 'map', true, { paletteProject: project, ...unusable() }, true)).toEqual({
      kind: 'box',
      parts: [`The palette chosen for ${P} cannot be used and no other was found, so some colours are placeholders.${STOPPED} `, choose(`Choose ${P}’s palette again`)],
    })
    expect(said('none', 'WAD', true, { paletteProject: project, ...unusable('unknown') }, true)).toEqual({
      kind: 'box',
      parts: [`The palette chosen for ${P} could not be checked and no other was found, so colours are placeholders.${STOPPED} Reload this page to try again. `, choose(`Check ${P}’s palette setting`)],
    })
    expect(said('unusable', 'WAD', true, { paletteProject: project, ...unusable() })).toEqual({
      kind: 'box',
      parts: [`The palette chosen for ${P} cannot be used. ${AUTO_BAD} Rescan its folder, then reload this page. `, choose(`Choose a palette for ${P}`)],
    })
  })

  it('f: the chosen palette could not be read in the browser, and no other was tried', () => {
    expect(said('unusable', 'map', true, { paletteProject: project, ...used })).toEqual({
      kind: 'box',
      parts: [
        `The palette chosen for ${P} could not be read, so some colours are placeholders. No other palette was tried. Reload this page. If it still fails, rescan the palette’s folder or `,
        choose(`choose another palette for ${P}`),
        '.',
      ],
    })
  })

  it('h: a chosen palette that works is a quiet line that names it, relative to its folder source', () => {
    for (const placeholders of [false, true]) {
      expect(said('used', 'map', placeholders, { paletteProject: project, ...used })).toEqual({
        kind: 'line',
        parts: [`Colours for Quake (WAD2) textures use the palette chosen for ${P}: art/mi ne.lmp (Pa ints). `, choose(`Change ${P}’s palette`)],
      })
    }
  })

  it('puts only digits into the settings address', () => {
    for (const id of ['12&x=1', '../sources', 'javascript:alert(1)', '', -1, 1.5, '1'.repeat(40)]) {
      for (const [use, from] of [['none', {}], ['unusable', {}], ['used', used], ['unusable', used], ['none', unusable()], ['used', unusable()]] as const) {
        const message = said(use, 'map', true, { paletteProject: { id, name: 'x' }, ...from })!
        expect(message.parts.filter((part) => typeof part !== 'string'), `${String(id)} ${use}`).toEqual([])
        expect(messageText(message)).not.toContain('that page')
        expect(messageText(message)).not.toMatch(/ or \.$/)
      }
    }
    expect(said('none', 'map', true, { paletteProject: { id: '7', name: 'x' } })!.parts[1]).toMatchObject({ href: '/settings?palette=7#h-quake-palette' })
  })

  it('keeps no note of its own about the chosen palette: the banner says it', () => {
    const from = source({ paletteProject: { id: 1, name: 'p' }, paletteChoice: { state: 'unusable', reason: 'missing' } })
    expect(mapWadNotes(from, report([outcome('one.wad', 'read')], [0]))).toEqual([])
  })

  it('says what a WAD sheet leaves out', () => {
    const sheet: WadSheet = { flavour: 'WAD2', state: 'limit', entries: [], omitted: 12, otherLumps: 3, palette: 'used', decodedBytes: 0 }
    const said = wadSheetNotes(sheet).map((n) => n.text).join('\n')
    expect(said).toContain('a limit')
    expect(said).toContain('12 more textures are not listed')
    expect(said).toContain('3 other lumps (not a texture, or compressed) are not shown.')
    expect(wadSheetNotes({ ...sheet, otherLumps: 1 }).map((n) => n.text).join('\n')).toContain('1 other lump (not a texture, or compressed) is not shown.')
  })

  it.each([
    ['failed', 'could not be read', 'Rescan the folder, then reload.'],
    ['changed', 'changed while it was read', 'Rescan the folder, then reload.'],
    ['limit', 'a limit on reading', 'Reload the page to try again.'],
    ['time', 'took too long', 'Reload the page to try again.'],
  ] as const)('says that none is shown, and what to do, when a WAD that was %s never opened', (state, why, next) => {
    const said = wadSheetNotes({ flavour: null, state, entries: [], omitted: 0, otherLumps: 0, palette: 'not-needed', decodedBytes: 0 }).map((n) => n.text).join('\n')
    expect(said).toContain(why)
    expect(said).toContain('none of its textures is shown. ' + next)
    expect(said).not.toContain('some of its textures')
  })

  it('counts the tiles that have no picture', () => {
    const entry = (problem: 'bad' | 'over-budget') => ({ name: 'x', width: null, height: null, duplicate: false, pixels: null, problem })
    const said = (problems: ('bad' | 'over-budget')[]) =>
      wadSheetNotes({ flavour: 'WAD2', state: 'read', entries: problems.map(entry), omitted: 0, otherLumps: 0, palette: 'used', decodedBytes: 0 }).map((n) => n.text).join('\n')
    expect(said(['bad'])).toBe('1 texture could not be decoded.')
    expect(said(['bad', 'bad', 'over-budget', 'over-budget'])).toBe('2 textures could not be decoded.\n2 textures did not fit the memory limit for textures.')
    expect(said(['over-budget'])).toBe('1 texture did not fit the memory limit for textures.')
  })
})
