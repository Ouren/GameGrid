/**
 * The page and worker halves of the .map viewer that need no browser: the capped fetch, the texture
 * loader's limits, the worker's watchdog, and the three.js objects the viewer builds and rewrites.
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchCapped } from '@/components/preview/quake/fetchCapped'
import { loadTextures, TEXTURE_LOAD_LIMITS, type DecodedImage } from '@/components/preview/quake/loadTextures'
import { QUAKE_WORKER_DEADLINE_MS, QUAKE_WORKER_WATCHDOG_MS, runQuakeWorker, type QuakeWorkerReply, type WorkerLike } from '@/components/preview/quake/runQuakeWorker'
import { applyCeiling, applyView, buildLevel, framing, keyedPosition, startsCut } from '@/components/preview/quake/level'
import { answer } from '@/components/preview/quake/quakeViewer.worker'
import { sniffMap } from '@/engine/quake/sniff'
import { buildViewerScene, defaultView } from '@/engine/quake/viewerScene'

import { boxBrush, entity, mapText, tbLayer, utf8, worldspawn } from '../helpers/fixturesQuake'
import { BROKEN_TEXT, PILLAR_LAYER, roomMap } from '../helpers/fixturesQuakeRoom'

const png = (width: number, height: number): Uint8Array => {
  const out = new Uint8Array(33)
  out.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  new DataView(out.buffer).setUint32(16, width)
  new DataView(out.buffer).setUint32(20, height)
  return out
}

const serve = (files: Record<string, Uint8Array>, headers: Record<string, string> = {}) =>
  (async (url: string | URL | Request) => {
    const body = files[String(url)]
    return body ? new Response(body.slice(), { headers }) : new Response('no', { status: 404 })
  }) as typeof fetch

/** A response of `chunks` pieces of 1,000 bytes, and whether it was cancelled. */
function endless(chunks: number) {
  const seen = { pulled: 0, cancelled: false }
  const fetchImpl = (async () =>
    new Response(
      new ReadableStream({
        pull(c) {
          if (seen.pulled++ >= chunks) return c.close()
          c.enqueue(new Uint8Array(1000))
        },
        cancel() {
          seen.cancelled = true
        },
      }),
    )) as typeof fetch
  return { seen, fetchImpl }
}

describe('fetchCapped', () => {
  const signal = new AbortController().signal

  it('returns the bytes in their own buffer', async () => {
    const got = await fetchCapped('/a', 100, signal, serve({ '/a': utf8('hello') }))
    expect(new TextDecoder().decode(got)).toBe('hello')
    expect(got.buffer.byteLength).toBe(5)
  })

  it('refuses a failed response, and a declared length over the cap', async () => {
    await expect(fetchCapped('/none', 100, signal, serve({}))).rejects.toThrow()
    await expect(fetchCapped('/a', 4, signal, serve({ '/a': utf8('hello') }, { 'content-length': '5' }))).rejects.toThrow(/too large/)
  })

  it('stops reading as soon as the body passes the cap, whatever the headers say', async () => {
    const { seen, fetchImpl } = endless(10_000)
    await expect(fetchCapped('/a', 2500, signal, fetchImpl)).rejects.toThrow(/too large/)
    expect(seen.cancelled).toBe(true)
    expect(seen.pulled).toBeLessThan(10)
  })
})

describe('loadTextures', () => {
  const signal = new AbortController().signal
  const closed: string[] = []
  let decodes = 0
  const decoder =
    (override?: { width: number; height: number }) =>
    async (blob: Blob): Promise<DecodedImage> => {
      decodes++
      const bytes = new DataView(await blob.arrayBuffer())
      const width = override?.width ?? bytes.getUint32(16)
      const height = override?.height ?? bytes.getUint32(20)
      return { width, height, close: () => void closed.push(`${width}x${height}`) }
    }
  const list = (...names: string[]) => names.map((name) => ({ name, url: `/${name}` }))
  const run = (files: Record<string, Uint8Array>, options: Partial<Parameters<typeof loadTextures>[1]> = {}) =>
    loadTextures(list(...Object.keys(files).map((k) => k.slice(1))), { signal, fetchImpl: serve(files), decode: decoder(), ...options })
  afterEach(() => {
    closed.length = 0
    decodes = 0
  })

  it('decodes what is within the caps, and gives the pixel sizes', async () => {
    const got = await run({ '/a': png(16, 32), '/b': png(4096, 1024) })
    expect([...got].map(([name, t]) => [name, t.width, t.height]).sort()).toEqual([['a', 16, 32], ['b', 4096, 1024]])
  })

  it('never decodes a picture that is too long, too big, of unknown format, or over the file cap', async () => {
    const big = new Uint8Array(TEXTURE_LOAD_LIMITS.fileBytes + 1)
    big.set(png(8, 8))
    const got = await run({ '/long': png(4097, 1), '/pixels': png(4096, 1025), '/bomb': png(60_000, 60_000), '/gif': utf8('GIF89a......................'), '/file': big })
    expect(got.size).toBe(0)
    expect(decodes).toBe(0)
  })

  it('stops decoding at the decoded total', async () => {
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/t${i}`, png(100, 100)]))
    const got = await run(files, { totalBytes: 100 * 100 * 4 * 3 })
    expect(got.size).toBe(3)
    expect(decodes).toBe(3)
    expect(TEXTURE_LOAD_LIMITS.totalBytes).toBe(256 * 1024 * 1024)
  })

  it('drops a picture that decodes to another size than its header says, but allows a turned one', async () => {
    expect((await run({ '/a': png(8, 16) }, { decode: decoder({ width: 500, height: 500 }) })).size).toBe(0)
    expect(closed).toEqual(['500x500'])
    const turned = await run({ '/a': png(8, 16) }, { decode: decoder({ width: 16, height: 8 }) })
    expect(turned.get('a')).toMatchObject({ width: 16, height: 8 })
  })

  it('leaves out a texture that fails to load or decode, and keeps the rest', async () => {
    const got = await loadTextures(list('a', 'gone', 'broken'), {
      signal,
      fetchImpl: serve({ '/a': png(8, 8), '/broken': png(8, 9) }),
      decode: async (blob) => {
        const image = await decoder()(blob)
        if (image.height === 9) throw new Error('bad data')
        return image
      },
    })
    expect([...got.keys()]).toEqual(['a'])
  })

  it('runs no more than the set number at once', async () => {
    let now = 0
    let most = 0
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`/t${i}`, png(4, 4)]))
    const base = serve(files)
    const slow = (async (url: string) => {
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 2))
      now--
      return base(url)
    }) as typeof fetch
    expect((await run(files, { fetchImpl: slow })).size).toBe(30)
    expect(most).toBe(TEXTURE_LOAD_LIMITS.concurrency)
  })

  it('closes every picture and rejects when it is aborted', async () => {
    const abort = new AbortController()
    let done = 0
    await expect(
      run(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/t${i}`, png(4, 4)])), {
        signal: abort.signal,
        decode: async (blob) => {
          const image = await decoder()(blob)
          if (++done === 5) abort.abort()
          return image
        },
      }),
    ).rejects.toThrow()
    expect(closed).toHaveLength(decodes)
    expect(decodes).toBeLessThan(20)
  })

  it('gives up on a fetch that never answers, after the time for all textures', async () => {
    const hanging = ((_: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch
    expect((await run({ '/a': png(4, 4) }, { fetchImpl: hanging, allMs: 30 })).size).toBe(0)
  })
})

describe('runQuakeWorker', () => {
  class FakeWorker implements WorkerLike {
    onmessage: WorkerLike['onmessage'] = null
    onerror: WorkerLike['onerror'] = null
    onmessageerror: WorkerLike['onmessageerror'] = null
    terminated = 0
    sent: { message: unknown; transfer: Transferable[] }[] = []
    postMessage(message: unknown, transfer: Transferable[]) {
      this.sent.push({ message, transfer })
    }
    terminate() {
      this.terminated++
    }
    reply(data: QuakeWorkerReply) {
      this.onmessage!({ data } as MessageEvent<QuakeWorkerReply>)
    }
  }
  const request = () => ({ bytes: utf8('x'), textureSizes: [], deadlineMs: 1 })
  const start = (signal = new AbortController().signal, watchdogMs = 10_000) => {
    const worker = new FakeWorker()
    const promise = runQuakeWorker(request(), { signal, watchdogMs, create: () => worker })
    return { worker, promise }
  }
  afterEach(() => void vi.useRealTimers())

  it('has a deadline inside the worker well below the watchdog of about 90 seconds', () => {
    expect(QUAKE_WORKER_WATCHDOG_MS).toBe(90_000)
    expect(QUAKE_WORKER_DEADLINE_MS).toBeLessThanOrEqual(QUAKE_WORKER_WATCHDOG_MS - 20_000)
  })

  it('moves the map bytes in, resolves with the scene and ends the worker', async () => {
    const { worker, promise } = start()
    const sent = worker.sent[0]!
    expect(sent.transfer).toEqual([(sent.message as { bytes: Uint8Array }).bytes.buffer])
    const scene = { indices: new Uint32Array(0) } as never
    worker.reply({ ok: true, scene })
    await expect(promise).resolves.toBe(scene)
    expect(worker.terminated).toBe(1)
  })

  it('rejects with the name and message the worker sends', async () => {
    const { worker, promise } = start()
    worker.reply({ ok: false, name: 'EngineParseError', message: 'quake: bad' })
    await expect(promise).rejects.toMatchObject({ name: 'EngineParseError', message: 'quake: bad' })
    expect(worker.terminated).toBe(1)
  })

  it.each(['onerror', 'onmessageerror'] as const)('ends the worker on %s', async (event) => {
    const { worker, promise } = start()
    worker[event]!({} as never)
    await expect(promise).rejects.toThrow()
    expect(worker.terminated).toBe(1)
  })

  it('terminates a silent worker at the watchdog time', async () => {
    vi.useFakeTimers()
    const { worker, promise } = start(undefined, QUAKE_WORKER_WATCHDOG_MS)
    const failed = expect(promise).rejects.toMatchObject({ name: 'QuakeWatchdogError' })
    vi.advanceTimersByTime(QUAKE_WORKER_WATCHDOG_MS - 1)
    expect(worker.terminated).toBe(0)
    vi.advanceTimersByTime(1)
    await failed
    expect(worker.terminated).toBe(1)
  })

  it('terminates on abort, and starts none when already aborted', async () => {
    const abort = new AbortController()
    const { worker, promise } = start(abort.signal)
    abort.abort()
    await expect(promise).rejects.toThrow()
    expect(worker.terminated).toBe(1)
    let made = 0
    await expect(runQuakeWorker(request(), { signal: abort.signal, create: () => (made++, new FakeWorker()) })).rejects.toThrow()
    expect(made).toBe(0)
  })

  it('rejects when a worker cannot be made', async () => {
    const create = () => {
      throw new Error('blocked')
    }
    await expect(runQuakeWorker(request(), { signal: new AbortController().signal, create })).rejects.toThrow('blocked')
  })
})

describe('the worker entry', () => {
  const clock = () => {
    let now = 0
    return () => (now += 1000)
  }

  it('answers with the scene and the buffers to move', () => {
    const { reply, transfer } = answer({ bytes: utf8(mapText([worldspawn([boxBrush()])])), textureSizes: [], deadlineMs: 1e9 }, clock())
    expect(reply).toMatchObject({ ok: true })
    expect(transfer.length).toBeGreaterThan(5)
  })

  it('stops at its own deadline with a partial scene', () => {
    const { reply } = answer({ bytes: utf8(mapText([worldspawn([boxBrush(), boxBrush(), boxBrush()])])), textureSizes: [], deadlineMs: 1500 }, clock())
    expect(reply.ok && reply.scene.notices.map((n) => n.kind)).toContain('partial-time')
  })

  it('reports a parse error by name with the parser message, which never quotes the file', () => {
    const { reply, transfer } = answer({ bytes: utf8('{\n"classname" "SECRET"\n{\n( 0 0 0 ) ( SECRET\n'), textureSizes: [], deadlineMs: 1e9 }, clock())
    expect(reply).toMatchObject({ ok: false, name: 'EngineParseError' })
    expect(!reply.ok && reply.message).not.toContain('SECRET')
    expect(transfer).toEqual([])
  })

  it('says nothing of any other error', () => {
    const { reply } = answer({ bytes: null as never, textureSizes: [], deadlineMs: 1 }, clock())
    expect(reply).toEqual({ ok: false, name: 'TypeError', message: 'the map could not be read' })
  })
})

describe('the three.js level', () => {
  const text = mapText([
    worldspawn([
      boxBrush({ texture: 'wall' }),
      boxBrush({ min: [128, 0, 0], max: [192, 64, 64], texture: 'gone' }),
      boxBrush({ min: [256, 0, 0], max: [320, 64, 64], texture: 'clip' }),
      boxBrush({ min: [384, 0, 0], max: [448, 64, 64], texture: '*water' }),
      boxBrush({ min: [512, 0, 0], max: [576, 64, 64], texture: '{bars' }),
    ]),
    tbLayer('1', 'Two', [], [boxBrush({ min: [640, 0, 0], max: [704, 64, 64], texture: 'wall' })]),
    entity([['classname', 'info_player_start'], ['origin', '32 32 96'], ['angle', '90']]),
    entity([['classname', 'light'], ['origin', '32 32 128'], ['_tb_layer', '1']]),
  ])
  const scene = buildViewerScene(utf8(text), [{ name: 'wall', width: 8, height: 8 }])
  const image = { width: 8, height: 8, close: () => {} }
  const make = () => buildLevel(scene, new Map([['wall', image]]))
  const materialFor = (level: ReturnType<typeof make>, name: string) => level.materials[scene.batches.findIndex((b) => scene.textures[b.texture]!.name === name)]!
  const view = () => ({ ...defaultView(scene), highlight: false, showMarkers: true, ceiling: null })

  it('uses unlit materials, and pictures uploaded unflipped, repeating, nearest up close, with mipmaps', () => {
    const level = make()
    for (const material of level.materials) expect(material).toBeInstanceOf(THREE.MeshBasicMaterial)
    const map = materialFor(level, 'wall').map!
    expect(map.image).toBe(image)
    // Row 0 of the picture is v = 0, which is what the UVs assume. (An ImageBitmap ignores flipY: it must stay false.)
    expect(map.flipY).toBe(false)
    expect(map).toMatchObject({ wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.NearestFilter, colorSpace: THREE.SRGBColorSpace, generateMipmaps: true })
    expect(map.minFilter).toBe(THREE.NearestMipmapLinearFilter)
    level.dispose()
  })

  it('draws a magenta and grey 64 x 64 checker for a missing texture', () => {
    const level = make()
    const map = materialFor(level, 'gone').map as THREE.DataTexture
    expect(map.image).toMatchObject({ width: 64, height: 64 })
    const colours = new Set<string>()
    const data = map.image.data as Uint8Array
    for (let i = 0; i < data.length; i += 4) colours.add(data.subarray(i, i + 3).join())
    expect(colours.size).toBe(2)
    expect(colours).toContain('255,0,255')
    level.dispose()
  })

  it('draws each surface its own way', () => {
    const level = make()
    expect(materialFor(level, '*water')).toMatchObject({ transparent: true, depthWrite: false })
    expect(materialFor(level, '*water').opacity).toBeLessThan(1)
    expect(materialFor(level, '{bars').alphaTest).toBeGreaterThan(0)
    expect(materialFor(level, 'clip')).toMatchObject({ transparent: true, map: null })
    const tool = materialFor(level, 'clip').color
    expect(tool.r).toBeGreaterThan(tool.g)
    expect(tool.g).toBeGreaterThan(tool.b)
    level.dispose()
  })

  it('redraws toggles by rewriting the same buffers', () => {
    const level = make()
    const { index, color } = level
    const arrays = [index.array, color.array]
    const total = () => level.geometry.groups.reduce((n, g) => n + g.count, 0)
    applyView(level, scene, view())
    const all = total()
    const hidden = view()
    hidden.hidden[1] = 1
    applyView(level, scene, hidden)
    expect(total()).toBe(all - 36)
    applyView(level, scene, { ...view(), showTools: true, highlight: true })
    expect(total()).toBe(all + 36)
    expect(level.geometry.index).toBe(index)
    expect(level.geometry.getAttribute('color')).toBe(color)
    expect([index.array, color.array]).toEqual(arrays)
    expect(index.array).toBe(arrays[0])
    level.dispose()
  })

  it('shows markers for visible layers, none when switched off, with an arrow for each player start', () => {
    const level = make()
    applyView(level, scene, view())
    expect([level.markers!.count, level.arrows!.count]).toEqual([2, 1])
    const hidden = view()
    hidden.hidden[1] = 1
    applyView(level, scene, hidden)
    expect([level.markers!.count, level.arrows!.count]).toEqual([1, 1])
    applyView(level, scene, { ...view(), showMarkers: false })
    expect([level.markers!.count, level.arrows!.count]).toEqual([0, 0])
    level.dispose()
  })

  it('points an arrow where the player start looks: angle 90 is north, which is -z', () => {
    const level = make()
    applyView(level, scene, view())
    const matrix = new THREE.Matrix4()
    level.arrows!.getMatrixAt(0, matrix)
    const forward = new THREE.Vector3(1, 0, 0).transformDirection(matrix)
    expect(forward.x).toBeCloseTo(0)
    expect(forward.z).toBeCloseTo(-1)
    level.dispose()
  })

  it('moves the ceiling without rewriting or uploading any buffer', () => {
    const level = make()
    applyView(level, scene, view())
    const versions = () => [level.index.version, level.color.version, level.markers!.instanceMatrix.version]
    const before = versions()
    applyCeiling(level, 1.5)
    expect(level.plane.constant).toBe(1.5)
    expect(versions()).toEqual(before)
    // A view without a ceiling leaves the plane where it is.
    const { ceiling: _ceiling, ...toggles } = view()
    applyView(level, scene, toggles)
    expect(level.plane.constant).toBe(1.5)
    level.dispose()
  })

  it('starts uncut when there is no geometry, so that no marker is hidden or halved', () => {
    expect(startsCut(scene)).toBe(true)
    expect(startsCut({ ...scene, indices: new Uint32Array(0) })).toBe(false)
  })

  it('cuts the level and the markers at the ceiling height, and not at all when off', () => {
    const level = make()
    const planes = [...level.materials, level.markers!.material as THREE.Material, level.arrows!.material as THREE.Material].map((m) => m.clippingPlanes)
    for (const list of planes) expect(list).toEqual([level.plane])
    applyView(level, scene, { ...view(), ceiling: 1.5 })
    expect(level.plane.distanceToPoint(new THREE.Vector3(0, 1.4, 0))).toBeGreaterThan(0)
    expect(level.plane.distanceToPoint(new THREE.Vector3(0, 1.6, 0))).toBeLessThan(0)
    applyView(level, scene, view())
    expect(level.plane.distanceToPoint(new THREE.Vector3(0, 100_000, 0))).toBeGreaterThan(0)
    level.dispose()
  })

  it('disposes every geometry, material and texture', () => {
    const level = make()
    const owned = [level.geometry, ...level.materials, ...level.materials.flatMap((m) => (m.map ? [m.map] : [])), level.markers!.geometry, level.arrows!.geometry, level.markers!.material as THREE.Material, level.arrows!.material as THREE.Material]
    const gone = new Set<unknown>()
    for (const item of owned) (item as THREE.Material).addEventListener('dispose', () => gone.add(item))
    level.dispose()
    expect(owned.filter((item) => !gone.has(item))).toEqual([])
  })

  it('frames from above and from the south, north up, on the framing box', () => {
    const box = { min: [-4, 0, -4] as [number, number, number], max: [4, 2, 4] as [number, number, number] }
    const view = framing(box, box, 45, 1.6)
    expect(view.target).toEqual([0, 1, 0])
    expect(view.position[0]).toBeCloseTo(0)
    expect(view.position[1]).toBeGreaterThan(view.position[2] - view.target[2])
    expect(view.position[2]).toBeGreaterThan(4)
    expect(view.near).toBeGreaterThan(0)
    const distance = Math.hypot(view.position[0], view.position[1] - 1, view.position[2])
    expect(view.far).toBeGreaterThan(distance + 6)
    expect(view.far / view.near).toBeLessThanOrEqual(100_000)
    // A point at the box's centre: no numbers that are not finite or zero.
    const flat = framing({ min: [1, 1, 1], max: [1, 1, 1] }, null, 45, 1)
    expect(flat.position.every(Number.isFinite)).toBe(true)
    expect(flat.far).toBeGreaterThan(flat.near)
  })
})

describe('turning the view with the keyboard', () => {
  const target = [1, 2, 3] as const
  const from = [1, 12, 13] as const
  const away = (p: readonly number[]) => Math.hypot(...p.map((v, i) => v - target[i]!))

  it('turns around the target with the arrows, keeping the distance', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      const next = keyedPosition(from, target, key)!
      expect(away(next), key).toBeCloseTo(away(from))
      expect(next).not.toEqual([...from])
    }
    expect(keyedPosition(from, target, 'ArrowUp')![1]).toBeGreaterThan(from[1])
  })

  it('moves nearer and farther with plus and minus, and leaves other keys alone', () => {
    expect(away(keyedPosition(from, target, '+')!)).toBeLessThan(away(from))
    expect(away(keyedPosition(from, target, '-')!)).toBeGreaterThan(away(from))
    expect(keyedPosition(from, target, 'Tab')).toBeNull()
    expect(keyedPosition(from, target, 'a')).toBeNull()
  })
})

describe('the room of the packaged-app spec', () => {
  const scene = buildViewerScene(utf8(roomMap()), [
    { name: 'floor', width: 64, height: 64 },
    { name: 'pillar', width: 64, height: 64 },
  ])

  it('has a broken map that is taken for a map and then refused', () => {
    expect(sniffMap(utf8(BROKEN_TEXT))).toBe('quake-map')
    expect(() => buildViewerScene(utf8(BROKEN_TEXT), [])).toThrow(/^quake: /)
  })

  it('builds whole, with one missing texture, two markers and one layer', () => {
    expect(scene.notices).toEqual([])
    expect(scene.counts).toMatchObject({ brushes: 8, brushesDrawn: 8 })
    expect(scene.missingTextures).toEqual(['nothere'])
    expect(scene.markers.entity).toHaveLength(2)
    expect(scene.items.map((i) => i.name)).toEqual([PILLAR_LAYER])
  })

  // Without a GPU: where each corner of the floor lands in the first view, and which part of the
  // picture its UV takes. The packaged spec checks the same on real pixels.
  it('shows the floor picture the right way up and the right way round in the first view', () => {
    const view = framing(scene.framingBounds!, scene.bounds, 45, 1.5)
    const camera = new THREE.PerspectiveCamera(45, 1.5, view.near, view.far)
    camera.position.fromArray(view.position)
    camera.lookAt(...view.target)
    camera.updateMatrixWorld()
    const batch = scene.batches.find((b) => scene.textures[b.texture]!.name === 'floor')!
    const corners = [...new Set(scene.indices.subarray(batch.indexStart, batch.indexStart + batch.indexCount))].map((v) => {
      const screen = new THREE.Vector3().fromArray(scene.positions, v * 3).project(camera)
      return { x: screen.x, y: screen.y, u: scene.uvs[v * 2]!, v: scene.uvs[v * 2 + 1]! }
    })
    expect(corners).toHaveLength(4)
    const by = (key: 'x' | 'y') => [...corners].sort((a, b) => a[key] - b[key])
    const left = by('x').slice(0, 2)
    const right = by('x').slice(2)
    const bottom = by('y').slice(0, 2)
    const top = by('y').slice(2)
    const mean = (list: typeof corners, key: 'u' | 'v') => (list[0]![key] + list[1]![key]) / 2
    // u grows to the right, and v (row 0 of the picture first) grows down the screen.
    expect(mean(right, 'u')).toBeCloseTo(mean(left, 'u') + 1, 4)
    expect(mean(bottom, 'v')).toBeCloseTo(mean(top, 'v') + 1, 4)
    // The whole picture once: the corners sit on whole numbers.
    for (const c of corners) for (const value of [c.u, c.v]) expect(Math.abs(value - Math.round(value))).toBeLessThan(1e-4)
  })

  it('cuts below the roof where the viewer starts the cut', () => {
    const { min, max } = scene.framingBounds!
    const start = min[1] + (max[1] - min[1]) * 0.75
    const unit = (max[1] - min[1]) / 112
    // The roof starts 96 units up and the pillar ends 64 units up.
    expect(start).toBeLessThan(min[1] + 96 * unit)
    expect(start).toBeGreaterThan(min[1] + 64 * unit)
  })
})
