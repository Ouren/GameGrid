/**
 * The quake-map analyzer's thumbnail (docs/engines/quake.md §2.10, §5): the geometry run returns raw
 * pixels, in-thread or from the real worker bundle, and only the main side encodes them. A picture
 * that cannot be encoded costs the thumbnail, never the analysis.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createQuakeMapAnalyzer, quakeMapAnalyzer } from '@/analysis/quakeMap'
import type { AnalysisDeps, FileDoc } from '@/analysis/types'
import { analyzeQuakeMap, QUAKE_LIMITS } from '@/engine/quake'
import { closeWorkers, offloadQuakeMap } from '@/jobs/offload'

import { boxBrush, mapText, prismPoints, brushOf, simpleMap, trenchBroomMap, utf8, worldspawn } from '../helpers/fixturesQuake'

const previous = process.env.GG_WORKER_DIR
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-thumb-'))
const real = path.join(root, 'real')

beforeAll(async () => {
  // As scripts/prepare-standalone.mjs builds it.
  await build({
    entryPoints: [path.resolve('src/jobs/workers/quakeMap.worker.ts')],
    outfile: path.join(real, 'quakeMap.worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'warning',
  })
})
afterEach(async () => {
  await closeWorkers()
  delete process.env.GG_WORKER_DIR
})
afterAll(() => {
  if (previous !== undefined) process.env.GG_WORKER_DIR = previous
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fakeWorker(name: string, result: string): string {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'quakeMap.worker.cjs'),
    `const { parentPort } = require('node:worker_threads')
parentPort.on('message', (m) => parentPort.postMessage({ id: m.id, ok: true, result: ${result} }))
`,
  )
  return dir
}

function analyze(text: string, analyzer = quakeMapAnalyzer, previousError?: string, size?: number) {
  const bytes = utf8(text)
  const access = {
    openRead: async (_id: unknown, range: { start: number; end: number }) => {
      const part = new Uint8Array(range.end - range.start + 1).fill(32)
      part.set(bytes.subarray(range.start, range.end + 1))
      return new Blob([part as BlobPart]).stream()
    },
    readBytes: async () => bytes.slice(),
  } as unknown as AnalysisDeps['access']
  const file = { id: 1, name: 'a.map', ext: 'map', size: size ?? bytes.length, checksum: `sha256:${'a'.repeat(64)}` } as unknown as FileDoc
  return analyzer.analyze({ file, access, previousError })
}

const LEVEL = mapText([worldspawn([boxBrush(), brushOf(prismPoints(11, 90, 40, [200, 30, 5])), boxBrush({ min: [0, 100, 0], max: [300, 116, 200], texture: '*water' })])])

describe('raw pixels: in-thread and in the real worker bundle', () => {
  it.each<[string, string, number | undefined]>([
    ['a Valve 220 map', simpleMap(), undefined],
    ['a map with slopes', LEVEL, undefined],
    ['TrenchBroom layers', trenchBroomMap(), undefined],
    ['a spent pixel budget', LEVEL, 1000],
  ])('are byte-identical for %s', async (_what, text, pixelBudget) => {
    delete process.env.GG_WORKER_DIR
    const inline = await offloadQuakeMap(utf8(text), undefined, { pixelBudget })
    process.env.GG_WORKER_DIR = real
    const worker = await offloadQuakeMap(utf8(text), undefined, { pixelBudget })
    expect(worker.metadata).toMatchObject({ ranIn: 'worker', thumbnail: pixelBudget === undefined ? 'drawn' : 'budget' })
    expect(inline.metadata).toMatchObject({ ranIn: 'inline' })
    const pure = analyzeQuakeMap(utf8(text), { pixelBudget }).image
    if (pixelBudget !== undefined) {
      expect([inline.image, worker.image, pure]).toEqual([null, null, null])
      return
    }
    expect(inline.image).toHaveLength(512 * 512 * 4)
    expect(Buffer.from(worker.image!).equals(Buffer.from(inline.image!))).toBe(true)
    expect(Buffer.from(pure!).equals(Buffer.from(inline.image!))).toBe(true)
  }, 30_000)
})

describe('the analyzer result', () => {
  it('is version 3', () => {
    expect(quakeMapAnalyzer.version).toBe(3)
  })

  it.each(['inline', 'worker'])('has a 256 px WebP of the raw picture (%s)', async (ranIn) => {
    if (ranIn === 'worker') process.env.GG_WORKER_DIR = real
    const result = await analyze(LEVEL)
    expect(result.metadata).toMatchObject({ thumbnail: 'drawn', ranIn })
    expect(result.metadata).not.toHaveProperty('image')
    const info = await sharp(result.thumbnail!).metadata()
    expect(info).toMatchObject({ format: 'webp', width: 256, height: 256 })
    expect(result.thumbnail!.byteLength).toBeGreaterThan(300)
    // The corner is the plain dark background.
    const { data } = await sharp(result.thumbnail!).raw().toBuffer({ resolveWithObject: true })
    expect(data[0]! + data[1]! + data[2]!).toBeLessThan(150)
  }, 30_000)

  it('has no thumbnail when nothing can be drawn, and says why', async () => {
    const result = await analyze(mapText([worldspawn([boxBrush({ texture: 'clip' })])]))
    expect(result.metadata).toMatchObject({ thumbnail: 'nothing-to-draw', brushes: 1 })
    expect(result.thumbnail).toBeUndefined()
  })

  it('has no thumbnail when the pixel budget is spent', async () => {
    const result = await analyze(LEVEL, createQuakeMapAnalyzer({ pixelBudget: 100 }))
    expect(result.metadata).toMatchObject({ thumbnail: 'budget', brushes: 3 })
    expect(result.thumbnail).toBeUndefined()
    expect(result.tags).toContain('quake-map')
  })

  it.each([
    ['too few bytes', 'new Uint8Array(10)'],
    ['too many bytes', 'new Uint8Array(512 * 512 * 4 + 4)'],
    ['no bytes at all', 'null'],
    ['not bytes', "'picture'"],
  ])('a picture that cannot be encoded (%s) gives no thumbnail, not a failed analysis', async (what, image) => {
    process.env.GG_WORKER_DIR = fakeWorker(`encode-${what.replaceAll(' ', '-')}`, `{ tags: ['quake'], metadata: { kind: 'quake-map', brushes: 7, thumbnail: 'drawn' }, image: ${image} }`)
    const result = await analyze(simpleMap())
    expect(result).toEqual({ tags: ['quake'], metadata: { kind: 'quake-map', brushes: 7, thumbnail: 'error' }, thumbnailFailed: true })
  }, 30_000)

  it('a drawing error reported by the geometry run is marked as a failure too', async () => {
    process.env.GG_WORKER_DIR = fakeWorker('draw-error', `{ tags: ['quake'], metadata: { kind: 'quake-map', thumbnail: 'error' }, image: null }`)
    expect(await analyze(simpleMap())).toMatchObject({ metadata: { thumbnail: 'error' }, thumbnailFailed: true })
  }, 30_000)

  it('a tooLarge result has no thumbnail field and no thumbnail', async () => {
    const result = await analyze(simpleMap(), quakeMapAnalyzer, undefined, QUAKE_LIMITS.mapBytes + 1)
    expect(result.metadata).toEqual({ kind: 'quake-map', tooLarge: true })
    expect(result.thumbnail).toBeUndefined()
  })

  describe('two stops in two runs', () => {
    const note = (version: number) => `quake: the map worker was stopped at its time limit (sha256:${'a'.repeat(64)}, version ${version})`
    const hung = () => {
      const dir = path.join(root, 'hung')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'quakeMap.worker.cjs'), "require('node:worker_threads').parentPort.on('message', () => {})\n")
      process.env.GG_WORKER_DIR = dir
    }
    const short = createQuakeMapAnalyzer({ timeoutMs: 700 })

    it('the first stop notes version 3', async () => {
      hung()
      await expect(analyze(simpleMap(), short)).rejects.toThrow(note(3))
    }, 30_000)

    it('a second stop after that note is tooComplex, without a thumbnail', async () => {
      hung()
      const result = await analyze(simpleMap(), short, note(3))
      expect(result).toEqual({ tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooComplex: true } })
    }, 30_000)

    it('a note left by version 2 does not count', async () => {
      hung()
      await expect(analyze(simpleMap(), short, note(2))).rejects.toThrow(note(3))
    }, 30_000)
  })
})
