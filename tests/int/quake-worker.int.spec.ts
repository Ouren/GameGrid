/**
 * The Quake geometry worker (docs/engines/quake.md §6, threads): the real bundle gives the same result
 * as the in-thread run, and fake worker scripts drive the limits: time limit with one retry, the
 * terminal tooComplex result, out of memory, a broken worker folder, cancel and the wait for the one
 * worker.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { quakeMapAnalyzer } from '@/analysis/quakeMap'
import type { AnalysisDeps, FileDoc } from '@/analysis/types'
import { closeWorkers, offloadFbxScan, offloadQuakeMap, QUAKE_DEADLINE_MS, QUAKE_WORKER_HEAP_MB, QUAKE_WORKER_TIMEOUT_MS } from '@/jobs/offload'
import { WorkerPool } from '@/jobs/workerPool'

import { boxBrush, mapText, simpleMap, trenchBroomMap, utf8, worldspawn } from '../helpers/fixturesQuake'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
const settled = <T>(p: Promise<T>, ms = 15_000): Promise<{ ok: T } | { error: string; message: string } | 'never settled'> =>
  Promise.race([
    p.then(
      (ok) => ({ ok }),
      (e: unknown) => ({ error: e instanceof Error ? e.name : 'unknown', message: e instanceof Error ? e.message : String(e) }),
    ),
    tick(ms).then(() => 'never settled' as const),
  ])

const previous = process.env.GG_WORKER_DIR
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-quake-worker-'))
afterEach(async () => {
  await closeWorkers()
  if (previous === undefined) delete process.env.GG_WORKER_DIR
  else process.env.GG_WORKER_DIR = previous
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

/** A folder holding a fake quakeMap worker script. `log` gets one line per task it receives. */
function fakeWorker(name: string, onMessage: string) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  const log = path.join(dir, 'tasks.log')
  fs.writeFileSync(log, '')
  fs.writeFileSync(
    path.join(dir, 'quakeMap.worker.cjs'),
    `const fs = require('node:fs')
const { parentPort } = require('node:worker_threads')
const log = ${JSON.stringify(log)}
parentPort.on('message', (m) => {
  fs.appendFileSync(log, m.payload.bytes.byteLength + ':' + m.payload.bytes[0] + '\\n')
  const seen = fs.readFileSync(log, 'utf8').trim().split('\\n').length
  const answer = (metadata) => parentPort.postMessage({ id: m.id, ok: true, result: { tags: ['quake'], metadata } })
  ${onMessage}
})
`,
  )
  return { dir, tasks: () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) }
}

const use = (dir: string) => (process.env.GG_WORKER_DIR = dir)
const map = () => utf8(simpleMap())

describe('limits', () => {
  it('keeps the order: the cooperative deadline well before the hard kill', () => {
    expect(QUAKE_DEADLINE_MS).toBeGreaterThanOrEqual(30_000)
    expect(QUAKE_WORKER_TIMEOUT_MS).toBeGreaterThan(QUAKE_DEADLINE_MS)
    expect(QUAKE_WORKER_HEAP_MB).toBeGreaterThanOrEqual(512)
    expect(QUAKE_WORKER_HEAP_MB).toBeLessThanOrEqual(2048)
  })
})

describe('the real worker bundle', () => {
  const dir = path.join(root, 'real')
  beforeAll(async () => {
    // As scripts/prepare-standalone.mjs builds it.
    await build({
      entryPoints: [path.resolve('src/jobs/workers/quakeMap.worker.ts')],
      outfile: path.join(dir, 'quakeMap.worker.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'warning',
    })
  })

  const many = mapText([worldspawn(Array.from({ length: 300 }, (_, i) => boxBrush({ min: [i * 100, 0, 0], max: [i * 100 + 64, 64, 64], texture: `t${i % 7}` })))])

  it.each<[string, string, number | undefined]>([
    ['a Valve 220 map', simpleMap('valve'), undefined],
    ['a Standard map', simpleMap('standard'), undefined],
    ['TrenchBroom layers and groups', trenchBroomMap(), undefined],
    ['a partial result', many, 5000],
  ])('gives the same result as in-thread for %s, apart from ranIn', async (_what, text, workBudget) => {
    delete process.env.GG_WORKER_DIR
    const inline = await offloadQuakeMap(utf8(text), undefined, { workBudget })
    use(dir)
    const worker = await offloadQuakeMap(utf8(text), undefined, { workBudget })
    expect(inline.metadata).toMatchObject({ ranIn: 'inline' })
    expect(worker.metadata).toMatchObject({ ranIn: 'worker' })
    expect({ ...worker, metadata: { ...worker.metadata, ranIn: 'inline' } }).toStrictEqual(inline)
    if (workBudget !== undefined) expect(worker.metadata).toMatchObject({ boundsPartial: true })
  }, 30_000)

  it('leaves the caller bytes usable, also for a view into a larger buffer', async () => {
    use(dir)
    const text = map()
    const larger = new Uint8Array(text.length + 20)
    larger.set(text, 10)
    const view = larger.subarray(10, 10 + text.length)
    const result = await offloadQuakeMap(view)
    expect(result.metadata).toMatchObject({ brushes: 2, ranIn: 'worker' })
    expect(view).toEqual(text)
  }, 30_000)

  it('passes a parse error through with the same name and message', async () => {
    const broken = () => utf8('{\n"classname" "worldspawn"\n{\n( 1 2')
    delete process.env.GG_WORKER_DIR
    const inline = await settled(offloadQuakeMap(broken()))
    use(dir)
    const worker = await settled(offloadQuakeMap(broken()))
    expect(inline).toMatchObject({ error: 'EngineParseError' })
    expect(worker).toEqual(inline)
  }, 30_000)

  it('a clock cut inside the worker is a retryable error, the same as in-thread', async () => {
    delete process.env.GG_WORKER_DIR
    const inline = await settled(offloadQuakeMap(utf8(many), undefined, { deadlineMs: 0 }))
    use(dir)
    const worker = await settled(offloadQuakeMap(utf8(many), undefined, { deadlineMs: 0 }))
    expect(inline).toMatchObject({ error: 'QuakeTimeLimitError' })
    expect(worker).toEqual(inline)
  }, 30_000)

  it('runs through the analyzer and says it ran in the worker', async () => {
    use(dir)
    const bytes = map()
    const access = {
      openRead: async (_id: unknown, range: { start: number; end: number }) => new Blob([bytes.slice(range.start, range.end + 1) as BlobPart]).stream(),
      readBytes: async () => bytes.slice(),
    } as unknown as AnalysisDeps['access']
    const result = await quakeMapAnalyzer.analyze({ file: { id: 1, name: 'a.map', ext: 'map', size: bytes.length } as unknown as FileDoc, access })
    expect(result.metadata).toMatchObject({ ranIn: 'worker', brushes: 2 })
  }, 30_000)
})

describe('hostile names in the real bundle', () => {
  it('20,000 long classnames of control characters fit a 256 MiB worker', async () => {
    const dir = path.join(root, 'real-small-heap')
    await build({
      entryPoints: [path.join(process.cwd(), 'src/jobs/workers/quakeMap.worker.ts')],
      outfile: path.join(dir, 'quakeMap.worker.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    })
    use(dir)
    const filler = String.fromCharCode(1).repeat(990)
    const entities = Array.from({ length: 20_000 }, (_, i) => `{
"classname" "${filler}${i}"
}
`).join('')
    const result = await settled(offloadQuakeMap(utf8(mapText([worldspawn([])]) + entities), undefined, { heapMb: 256 }), 60_000)
    expect(result).toHaveProperty('ok.metadata.classnamesTruncated', true)
  }, 90_000)
})

describe('hard kill', () => {
  it('one hard kill is a retryable error after exactly one try, never tooComplex', async () => {
    const fake = fakeWorker('hung', '')
    use(fake.dir)
    const bytes = map()
    expect(await settled(offloadQuakeMap(bytes, undefined, { timeoutMs: 800 }))).toMatchObject({ error: 'WorkerTimeoutError' })
    expect(fake.tasks()).toEqual([`${bytes.length}:${bytes[0]}`])
  }, 30_000)

  it('a hard kill after an earlier run of the same file also timed out gives tooComplex', async () => {
    const fake = fakeWorker('hung-again', '')
    use(fake.dir)
    expect(await settled(offloadQuakeMap(map(), undefined, { timeoutMs: 800, stoppedBefore: 'time' }))).toEqual({
      ok: { tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooComplex: true } },
    })
    expect(fake.tasks()).toHaveLength(1)
  }, 30_000)

  it('an earlier timeout does not matter when this run answers', async () => {
    const fake = fakeWorker('fine-now', `answer({ kind: 'quake-map', seen })`)
    use(fake.dir)
    expect(await settled(offloadQuakeMap(map(), undefined, { stoppedBefore: 'time' }))).toHaveProperty('ok.metadata.seen', 1)
  }, 30_000)

  it('waiting for the one worker does not count: two maps behind a slow one both finish', async () => {
    const fake = fakeWorker('queue', `const until = Date.now() + (seen === 1 ? 1500 : 20); while (Date.now() < until); answer({ kind: 'quake-map', seen })`)
    use(fake.dir)
    const runs = [1, 2, 3].map(() => settled(offloadQuakeMap(map(), undefined, { timeoutMs: 2500 })))
    const results = await Promise.all(runs)
    // The first used most of its own limit; the others waited longer than that in line.
    for (const r of results) expect(r).toHaveProperty('ok.metadata.kind', 'quake-map')
    expect(fake.tasks()).toHaveLength(3)
  }, 30_000)

  it('waiting does not count even when the wait is longer than the limit', async () => {
    const fake = fakeWorker('queue-long', `const until = Date.now() + 900; while (Date.now() < until); answer({ kind: 'quake-map', seen })`)
    use(fake.dir)
    const results = await Promise.all([1, 2, 3].map(() => settled(offloadQuakeMap(map(), undefined, { timeoutMs: 1800 }))))
    for (const r of results) expect(r).toHaveProperty('ok.metadata.kind', 'quake-map')
    expect(fake.tasks()).toHaveLength(3)
  }, 30_000)
})

describe('out of memory', () => {
  it('Node reports a worker over its heap cap with ERR_WORKER_OUT_OF_MEMORY', async () => {
    const pool = new WorkerPool({
      script: `require('node:worker_threads').parentPort.on('message', () => { const keep = []; for (;;) keep.push(new Array(100000).fill(keep.length + 0.5)) })`,
      eval: true,
      maxOldGenerationSizeMb: 32,
    })
    const error = await pool.run({}).catch((e: unknown) => e)
    await pool.close()
    expect((error as NodeJS.ErrnoException).code).toBe('ERR_WORKER_OUT_OF_MEMORY')
  }, 30_000)

  const hog = `const keep = []; for (;;) keep.push(new Array(100000).fill(keep.length + 0.5))`

  it.each([undefined, 'time' as const])('once (earlier stop: %s) is a retryable error, never tooComplex', async (stoppedBefore) => {
    const fake = fakeWorker(`oom-${stoppedBefore}`, hog)
    use(fake.dir)
    expect(await settled(offloadQuakeMap(map(), undefined, { heapMb: 32, stoppedBefore }), 25_000)).toMatchObject({ error: 'QuakeMemoryError' })
    expect(fake.tasks()).toHaveLength(1)
  }, 30_000)

  it('after an earlier run of the same file also ran out of memory gives tooComplex', async () => {
    const fake = fakeWorker('oom-again', hog)
    use(fake.dir)
    expect(await settled(offloadQuakeMap(map(), undefined, { heapMb: 32, stoppedBefore: 'memory' }), 25_000)).toEqual({
      ok: { tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooComplex: true } },
    })
    expect(fake.tasks()).toHaveLength(1)
  }, 30_000)

  it('the next map gets a new worker', async () => {
    const fake = fakeWorker('oom-then-fine', `if (seen === 1) { const keep = []; for (;;) keep.push(new Array(100000).fill(keep.length + 0.5)) } answer({ kind: 'quake-map', seen })`)
    use(fake.dir)
    const results = await Promise.all([1, 2].map(() => settled(offloadQuakeMap(map(), undefined, { heapMb: 32 }), 25_000)))
    expect(results[0]).toMatchObject({ error: 'QuakeMemoryError' })
    expect(results[1]).toHaveProperty('ok.metadata.seen', 2)
  }, 30_000)
})

describe('a worker folder that is set but broken', () => {
  const expectError = async () => {
    const result = await settled(offloadQuakeMap(map(), undefined, { timeoutMs: 5000 }))
    // No in-thread fallback, never tooComplex, and no folder path in the message.
    expect(result).toEqual({ error: 'Error', message: 'Quake worker failed' })
  }

  it('without the script', async () => {
    const dir = path.join(root, 'nothing-here')
    fs.mkdirSync(dir)
    use(dir)
    await expectError()
  }, 30_000)

  it('with a relative folder', async () => {
    use('not-an-absolute-folder')
    await expectError()
  }, 30_000)

  it('with a script that does not load', async () => {
    const dir = path.join(root, 'syntax')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'quakeMap.worker.cjs'), 'this is not javascript (')
    use(dir)
    await expectError()
  }, 30_000)

  it('with a script that exits', async () => {
    use(fakeWorker('exits', 'process.exit(3)').dir)
    await expectError()
  }, 30_000)

  it('a task error other than a parse or time error is replaced, so no path gets through', async () => {
    use(fakeWorker('throws', `parentPort.postMessage({ id: m.id, ok: false, error: { name: 'Error', message: 'ENOENT C:/Users/SecretPerson/x' } })`).dir)
    await expectError()
  }, 30_000)

  it('the analyzer passes the error on', async () => {
    const dir = path.join(root, 'nothing-here-2')
    fs.mkdirSync(dir)
    use(dir)
    const bytes = map()
    const access = {
      openRead: async (_id: unknown, range: { start: number; end: number }) => new Blob([bytes.slice(range.start, range.end + 1) as BlobPart]).stream(),
      readBytes: async () => bytes.slice(),
    } as unknown as AnalysisDeps['access']
    await expect(quakeMapAnalyzer.analyze({ file: { id: 1, name: 'a.map', ext: 'map', size: bytes.length } as unknown as FileDoc, access })).rejects.toThrow('Quake worker failed')
  }, 30_000)
})

describe('cancel', () => {
  it('a running task rejects with JobCancelledError and is not retried', async () => {
    const fake = fakeWorker('cancel', '')
    use(fake.dir)
    const ctrl = new AbortController()
    const p = settled(offloadQuakeMap(map(), ctrl.signal, { timeoutMs: 10_000 }))
    for (let i = 0; i < 200 && fake.tasks().length === 0; i++) await tick(25)
    ctrl.abort()
    expect(await p).toMatchObject({ error: 'JobCancelledError' })
    await tick(100)
    expect(fake.tasks()).toHaveLength(1)
  }, 30_000)

  it('a waiting task is cancelled without reaching the worker', async () => {
    const fake = fakeWorker('cancel-waiting', `setTimeout(() => answer({ kind: 'quake-map', seen }), 400)`)
    use(fake.dir)
    const ctrl = new AbortController()
    const first = settled(offloadQuakeMap(map()))
    const second = settled(offloadQuakeMap(map(), ctrl.signal))
    await tick(100)
    ctrl.abort()
    expect(await second).toMatchObject({ error: 'JobCancelledError' })
    expect(await first).toHaveProperty('ok')
    expect(fake.tasks()).toHaveLength(1)
  }, 30_000)

  it('an already cancelled call runs nothing, with or without a worker', async () => {
    delete process.env.GG_WORKER_DIR
    expect(await settled(offloadQuakeMap(map(), AbortSignal.abort()))).toMatchObject({ error: 'JobCancelledError' })
    const fake = fakeWorker('cancel-before', '')
    use(fake.dir)
    expect(await settled(offloadQuakeMap(map(), AbortSignal.abort()))).toMatchObject({ error: 'JobCancelledError' })
    expect(fake.tasks()).toEqual([])
  }, 30_000)
})

describe('closeWorkers', () => {
  it('closes both pools: a waiting Quake task and a running FBX task end', async () => {
    const dir = fakeWorker('both', '').dir
    fs.writeFileSync(path.join(dir, 'fbxScan.worker.cjs'), "require('node:worker_threads').parentPort.on('message', () => {})\n")
    use(dir)
    const quake = settled(offloadQuakeMap(map()))
    const fbx = settled(offloadFbxScan(new Uint8Array(32)))
    await tick(300)
    await closeWorkers()
    expect(await quake).toHaveProperty('error')
    expect(await fbx).toHaveProperty('error')
  }, 30_000)
})
