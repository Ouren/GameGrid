import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runAnalysis } from '@/analysis/runner'
import type { AnalysisDeps, Analyzer, FileDoc } from '@/analysis/types'
import { VIDEO_HEAD_BYTES, videoAnalyzer } from '@/analysis/video'
import { enqueueAnalysis } from '@/jobs/analysis'
import { closeWorkers, offloadFbxScan } from '@/jobs/offload'
import { JobCancelledError, JobQueue } from '@/jobs/queue'
import { WorkerPool, WorkerTimeoutError } from '@/jobs/workerPool'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** `spin` busy-waits, `die` exits the worker, anything else answers at once with `tag`. */
const script = `
  const { parentPort } = require('node:worker_threads');
  parentPort.on('message', (m) => {
    if (m.payload.die) process.exit(1);
    if (m.payload.spin) { const t = Date.now(); while (Date.now() - t < m.payload.spin); }
    parentPort.postMessage({ id: m.id, ok: true, result: m.payload.tag ?? null });
  });`

/** A promise that never settles must fail the test with a clear word, not hang it. */
const settled = <T>(p: Promise<T>, ms = 4000): Promise<{ ok: T } | { error: string } | 'never settled'> =>
  Promise.race([
    p.then(
      (ok) => ({ ok }),
      (e: unknown) => ({ error: e instanceof Error ? e.name : String(e) }),
    ),
    tick(ms).then(() => 'never settled' as const),
  ])

const pools: WorkerPool[] = []
const newPool = (size = 1) => {
  const p = new WorkerPool({ script, eval: true, size })
  pools.push(p)
  return p
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.close()))
})

describe('WorkerPool: one task per worker', () => {
  it('tasks started together on a pool of one all settle, each with its own result', async () => {
    const pool = newPool()
    const runs = ['a', 'b', 'c'].map((tag) => settled(pool.run<string>({ tag })))
    expect(await Promise.all(runs)).toEqual([{ ok: 'a' }, { ok: 'b' }, { ok: 'c' }])
  }, 20_000)

  it('the same with a pool of two and five tasks', async () => {
    const pool = newPool(2)
    const tags = ['a', 'b', 'c', 'd', 'e']
    const runs = tags.map((tag) => settled(pool.run<string>({ tag, spin: 20 })))
    expect(await Promise.all(runs)).toEqual(tags.map((ok) => ({ ok })))
  }, 20_000)

  it('a worker that exits fails only its own task; queued tasks run on a new one', async () => {
    const pool = newPool()
    const a = settled(pool.run({ die: true }))
    const b = settled(pool.run<string>({ tag: 'b' }))
    expect(await a).toMatchObject({ error: expect.any(String) })
    expect(await b).toEqual({ ok: 'b' })
  }, 20_000)
})

describe('WorkerPool: cancel', () => {
  it('a cancel that arrives right after run() is called is not lost, and the worker is free again', async () => {
    const pool = newPool()
    await pool.run({})
    const ctrl = new AbortController()
    const p = settled(pool.run({ tag: 'x' }, { signal: ctrl.signal }))
    ctrl.abort()
    expect(await p).toEqual({ error: 'JobCancelledError' })
    expect(await settled(pool.run<string>({ tag: 'next' }))).toEqual({ ok: 'next' })
  }, 20_000)

  it('cancelling a waiting task leaves the others in line', async () => {
    const pool = newPool()
    const first = settled(pool.run<string>({ tag: 'first', spin: 150 }))
    const ctrl = new AbortController()
    const second = settled(pool.run({ tag: 'second' }, { signal: ctrl.signal }))
    const third = settled(pool.run<string>({ tag: 'third' }))
    await tick(30)
    ctrl.abort()
    expect(await Promise.all([first, second, third])).toEqual([{ ok: 'first' }, { error: 'JobCancelledError' }, { ok: 'third' }])
  }, 20_000)

  it('a waiter that is woken and cancelled before it starts hands the turn on', async () => {
    const pool = newPool()
    await pool.run({})
    const ctrl = new AbortController()
    const first = pool.run({ tag: 'first', spin: 50 })
    const second = settled(pool.run({ tag: 'second' }, { signal: ctrl.signal }))
    const third = settled(pool.run<string>({ tag: 'third' }))
    // Runs when the first result is delivered, in the same turn that wakes the second task.
    await first
    ctrl.abort()
    expect(await second).toHaveProperty('error', 'JobCancelledError')
    expect(await third).toEqual({ ok: 'third' })
  }, 20_000)

  type Internals = { slots: { worker: { once(event: 'message', f: () => void): void } }[]; opts: { script: string; eval?: boolean } }

  it('a cancel in the same turn as the wake-up still hands the turn on', async () => {
    const pool = newPool()
    await pool.run({})
    const ctrl = new AbortController()
    const first = pool.run({ tag: 'first', spin: 100 })
    const second = settled(pool.run({ tag: 'second' }, { signal: ctrl.signal }))
    const third = settled(pool.run<string>({ tag: 'third' }))
    await tick(10)
    // Added after the pool's own listener: it runs right after the wake-up, before the second task resumes.
    ;(pool as unknown as Internals).slots[0].worker.once('message', () => ctrl.abort())
    await first
    expect(await second).toEqual({ error: 'JobCancelledError' })
    expect(await third).toEqual({ ok: 'third' })
  }, 20_000)

  it('when a new worker cannot be started, every waiting task fails instead of hanging', async () => {
    const options = { script, eval: true, size: 1 }
    const pool = new WorkerPool(options)
    pools.push(pool)
    await pool.run({})
    const ctrl = new AbortController()
    const first = settled(pool.run({ spin: 3000 }, { signal: ctrl.signal }))
    const waiting = [1, 2, 3].map(() => settled(pool.run({})))
    await tick(30)
    // From here a new worker throws as it is built: a relative path is not allowed.
    options.eval = false
    options.script = 'no-such-worker.cjs'
    ctrl.abort()
    expect(await first).toEqual({ error: 'JobCancelledError' })
    for (const r of await Promise.all(waiting)) expect(r).toHaveProperty('error')
  }, 20_000)

  it('stopping a worker does not move the next task in line to the back', async () => {
    const pool = newPool()
    await pool.run({})
    const done: string[] = []
    const hung = settled(pool.run({ spin: 3000 }, { timeoutMs: 150 }))
    const waiting = ['w1', 'w2', 'w3', 'w4'].map((tag) => pool.run<string>({ tag, spin: 150 }).then((r) => void done.push(r)))
    await Promise.all([hung, ...waiting])
    expect(done).toEqual(['w1', 'w2', 'w3', 'w4'])
  }, 20_000)

  it('close() settles every task, the waiting ones too', async () => {
    const pool = newPool()
    const runs = [1, 2, 3, 4].map(() => settled(pool.run({ spin: 2000 })))
    await tick(100)
    await pool.close()
    for (const r of await Promise.all(runs)) expect(r).toHaveProperty('error')
  }, 20_000)
})

describe('WorkerPool: time limit', () => {
  it('kills a task that runs past timeoutMs, with its own error name, and recovers', async () => {
    const pool = newPool()
    await pool.run({})
    const started = Date.now()
    const e = await pool.run({ spin: 3000 }, { timeoutMs: 250 }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(WorkerTimeoutError)
    expect((e as Error).name).toBe('WorkerTimeoutError')
    expect(Date.now() - started).toBeLessThan(2000)
    expect(await settled(pool.run<string>({ tag: 'after' }))).toEqual({ ok: 'after' })
  }, 20_000)

  it('the clock starts at dispatch: time spent waiting for a worker does not count', async () => {
    const pool = newPool()
    await pool.run({})
    const slow = settled(pool.run<string>({ tag: 'slow', spin: 600 }))
    const queued = [1, 2].map((n) => settled(pool.run<string>({ tag: `q${n}`, spin: 20 }, { timeoutMs: 400 })))
    expect(await Promise.all([slow, ...queued])).toEqual([{ ok: 'slow' }, { ok: 'q1' }, { ok: 'q2' }])
  }, 20_000)

  it('a task queued behind one that is killed still runs', async () => {
    const pool = newPool()
    await pool.run({})
    const hung = settled(pool.run({ spin: 3000 }, { timeoutMs: 200 }))
    const next = settled(pool.run<string>({ tag: 'next' }, { timeoutMs: 3000 }))
    expect(await hung).toEqual({ error: 'WorkerTimeoutError' })
    expect(await next).toEqual({ ok: 'next' })
  }, 20_000)

  it('the timer of a finished task never touches the next one', async () => {
    const pool = newPool()
    await pool.run({})
    await pool.run({ tag: 'quick' }, { timeoutMs: 150 })
    expect(await settled(pool.run<string>({ tag: 'long', spin: 400 }))).toEqual({ ok: 'long' })
  }, 20_000)

  it('an answer that arrived while the main thread was busy is not reported as a timeout', async () => {
    const pool = newPool()
    await pool.run({})
    const p = settled(pool.run<string>({ tag: 'done', spin: 20 }, { timeoutMs: 100 }))
    await tick(5) // let the task be posted
    // Stall from the check phase: the loop's next stop is timers, so the due limit runs before the
    // waiting answer is read. (A stall inside a timer callback would read the answer first.)
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        const t = Date.now()
        while (Date.now() - t < 400);
        resolve()
      }),
    )
    expect(await p).toEqual({ ok: 'done' })
  }, 20_000)

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])('refuses the unusable limit %s', async (timeoutMs) => {
    const pool = newPool()
    expect(await settled(pool.run({}, { timeoutMs }))).toEqual({ error: 'RangeError' })
    expect(await settled(pool.run<string>({ tag: 'still fine' }))).toEqual({ ok: 'still fine' })
  }, 20_000)
})

describe('offloadFbxScan with a worker that never answers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-hung-worker-'))
  // A listener that does nothing keeps the worker alive and silent.
  fs.writeFileSync(path.join(dir, 'fbxScan.worker.cjs'), "require('node:worker_threads').parentPort.on('message', () => {})\n")
  const previous = process.env.GG_WORKER_DIR
  afterEach(async () => {
    await closeWorkers()
    if (previous === undefined) delete process.env.GG_WORKER_DIR
    else process.env.GG_WORKER_DIR = previous
  })

  it('is stopped by the time limit', async () => {
    process.env.GG_WORKER_DIR = dir
    expect(await settled(offloadFbxScan(new Uint8Array(32), undefined, 300))).toEqual({ error: 'WorkerTimeoutError' })
  }, 20_000)

  it('is stopped by a cancel', async () => {
    process.env.GG_WORKER_DIR = dir
    const ctrl = new AbortController()
    const p = settled(offloadFbxScan(new Uint8Array(32), ctrl.signal))
    await tick(200)
    ctrl.abort()
    expect(await p).toEqual({ error: 'JobCancelledError' })
  }, 20_000)
})

describe('JobQueue: queueing a key again while its cancelled job is still running', () => {
  it('runs the new request after the old one has stopped, instead of joining the cancelled one', async () => {
    const q = new JobQueue({ cpuLimit: 4 })
    const events: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const old = q.enqueue('analysis', { key: 'k' }, async () => {
      events.push('old start')
      await gate
      events.push('old end')
    })
    old.cancel()
    const fresh = q.enqueue('analysis', { key: 'k' }, async () => {
      events.push('new run')
      return 'new'
    })
    expect(fresh.id).not.toBe(old.id)
    await tick(30)
    expect(events).toEqual(['old start']) // never two jobs of one key at once
    release()
    expect(await settled(fresh.promise)).toEqual({ ok: 'new' })
    expect(events).toEqual(['old start', 'old end', 'new run'])
    await q.idle()
    q.dispose()
  })

  it('the old job finishing does not forget the new one: it is still shared and can be cancelled', async () => {
    const q = new JobQueue({ cpuLimit: 1 })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const old = q.enqueue('analysis', { key: 'k' }, () => gate)
    old.cancel()
    let ran = false
    const fresh = q.enqueue('analysis', { key: 'k' }, async () => void (ran = true))
    expect(fresh.id).not.toBe(old.id)
    expect(q.enqueue('analysis', { key: 'k' }, async () => undefined).id).toBe(fresh.id)
    q.pause('manual') // keep the new job queued while the old one ends
    release()
    await old.promise.catch(() => undefined)
    expect(q.enqueue('analysis', { key: 'k' }, async () => undefined).id).toBe(fresh.id)
    q.cancel('analysis', 'k')
    await expect(fresh.promise).rejects.toBeInstanceOf(JobCancelledError)
    expect(ran).toBe(false)
    await q.idle()
    q.dispose()
  })

  it('while it waits, the new request takes no place in the queue limits, and a cancel ends it at once', async () => {
    const q = new JobQueue({ cpuLimit: 2 })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const old = q.enqueue('analysis', { key: 'k' }, () => gate)
    old.cancel()
    const fresh = q.enqueue('analysis', { key: 'k', priority: 0 }, async () => 'new')
    const other = q.enqueue('git-poll', { key: 'other' }, async () => 'git-poll')
    expect(await settled(other.promise, 1000)).toEqual({ ok: 'git-poll' })
    expect(q.status().kinds.analysis).toEqual({ queued: 1, running: 1 })
    fresh.cancel()
    expect(await settled(fresh.promise, 1000)).toEqual({ error: 'JobCancelledError' })
    release()
    await q.idle()
    q.dispose()
  })

  it('a waiting request does not block the others of its kind behind it', async () => {
    const q = new JobQueue({ cpuLimit: 4 })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const old = q.enqueue('analysis', { key: 'k' }, () => gate)
    old.cancel()
    const fresh = q.enqueue('analysis', { key: 'k' }, async () => 'new')
    const later = q.enqueue('analysis', { key: 'z' }, async () => 'later')
    expect(await settled(later.promise, 1000)).toEqual({ ok: 'later' })
    release()
    expect(await settled(fresh.promise)).toEqual({ ok: 'new' })
    await q.idle()
    q.dispose()
  })

  it('cancelling the new request while it waits for the old one runs nothing', async () => {
    const q = new JobQueue({ cpuLimit: 4 })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const old = q.enqueue('analysis', { key: 'k' }, () => gate)
    old.cancel()
    let ran = false
    const fresh = q.enqueue('analysis', { key: 'k' }, async () => void (ran = true))
    fresh.cancel()
    release()
    await expect(fresh.promise).rejects.toBeInstanceOf(JobCancelledError)
    expect(ran).toBe(false)
    await q.idle()
    q.dispose()
  })
})

describe('video analysis: a cancel never leaves a file stream half read', () => {
  it('drains the range it is reading, then throws AbortError and opens nothing more', async () => {
    const size = 64 * 1024 * 1024
    const chunk = 64 * 1024
    const ctrl = new AbortController()
    const ranges: number[] = []
    let delivered = 0
    let cancelledEarly = false
    const access = {
      async openRead(_id: unknown, range: { start: number; end: number }) {
        const length = range.end - range.start + 1
        ranges.push(length)
        let sent = 0
        return new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              const part = new Uint8Array(Math.min(chunk, length - sent))
              sent += part.length
              delivered += part.length
              if (sent === part.length) ctrl.abort() // cancelled while the first chunk is on its way
              controller.enqueue(part)
              if (sent >= length) controller.close()
            },
            cancel() {
              cancelledEarly = true // only called on a stream that has not ended
            },
          },
          { highWaterMark: 0 },
        )
      },
    }
    const run = videoAnalyzer.analyze({
      file: { id: 1, name: 'a.mp4', ext: 'mp4', size } as unknown as FileDoc,
      access: access as unknown as AnalysisDeps['access'],
      signal: ctrl.signal,
    })
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(ranges).toEqual([VIDEO_HEAD_BYTES]) // one capped range, not the whole file
    expect(delivered).toBe(VIDEO_HEAD_BYTES)
    expect(cancelledEarly).toBe(false)
  })
})

describe('analysis cancel reaches the analyzer and stores nothing', () => {
  type Row = Record<string, unknown> & { id: number }

  /** Only what runAnalysis touches before it stores a result. */
  function fakeDeps(analyzers: Analyzer[], existing?: Row) {
    const writes: string[] = []
    const payload = {
      findByID: async () => ({ id: 1, name: 'a.bin', ext: 'bin', class: 'other', status: 'present', checksum: 'xxh3:abc', size: 1 }),
      find: async () => ({ docs: existing ? [existing] : [] }),
      create: async () => void writes.push('create'),
      update: async () => void writes.push('update'),
      delete: async () => void writes.push('delete'),
    }
    const cache = { put: async () => void writes.push('thumbnail') }
    return { writes, deps: { payload, cache, access: {}, analyzers } as unknown as AnalysisDeps }
  }

  const waiting = (id: string, how: 'throws' | 'returns', seen: (AbortSignal | undefined)[]): Analyzer => ({
    id,
    version: 1,
    accepts: () => true,
    async analyze({ signal }) {
      seen.push(signal)
      await new Promise<void>((resolve) => {
        if (!signal) return resolve()
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      if (how === 'throws') throw new JobCancelledError()
      return { metadata: {}, tags: [], thumbnail: new Uint8Array([1]) }
    },
  })

  it.each(['throws', 'returns'] as const)('an analyzer that %s after the cancel leaves no row, thumbnail or error', async (how) => {
    for (const existing of [undefined, { id: 7, analyzer: 'one', checksum: 'old', analyzerVersion: 1 } as Row]) {
      const seen: (AbortSignal | undefined)[] = []
      const second: (AbortSignal | undefined)[] = []
      const { writes, deps } = fakeDeps([waiting('one', how, seen), waiting('two', how, second)], existing)
      const ctrl = new AbortController()
      const run = runAnalysis(deps, 1, { signal: ctrl.signal })
      await tick(20)
      expect(seen[0]).toBe(ctrl.signal)
      ctrl.abort()
      const report = await run
      expect(writes).toEqual([])
      expect(report.ran).toEqual([])
      expect(report.failed).toEqual([])
      expect(second).toEqual([]) // no further analyzer starts
    }
  })

  it('an already cancelled run starts no analyzer', async () => {
    const seen: (AbortSignal | undefined)[] = []
    const { writes, deps } = fakeDeps([waiting('one', 'returns', seen)])
    await runAnalysis(deps, 1, { signal: AbortSignal.abort() })
    expect(seen).toEqual([])
    expect(writes).toEqual([])
  })

  it.each([
    ['thumbnail write', 'cache'],
    ['tag write', 'tags'],
  ])('a %s that fails while a cancel arrives is still recorded, so the file is done again', async (_name, step) => {
    const ctrl = new AbortController()
    const analyzer: Analyzer = { id: 'a', version: 2, accepts: () => true, analyze: async () => ({ metadata: {}, tags: [], thumbnail: new Uint8Array([1]) }) }
    const { deps } = fakeDeps([analyzer], { id: 7, analyzer: 'a', checksum: 'old', analyzerVersion: 1 })
    const updates: Record<string, unknown>[] = []
    const fake = deps as unknown as { cache: { put: () => Promise<void> }; payload: { update: (a: { data: Record<string, unknown> }) => Promise<void> } }
    if (step === 'cache') {
      fake.cache.put = async () => {
        ctrl.abort()
        throw new Error('disk full')
      }
    }
    // The fake has no tag collections, so applying tags fails by itself once the row is written.
    fake.payload.update = async ({ data }) => {
      updates.push(data)
      ctrl.abort()
    }
    const report = await runAnalysis(deps, 1, { signal: ctrl.signal })
    expect(report.failed).toHaveLength(1)
    expect(updates.at(-1)).toEqual({ error: expect.any(String) })
  })

  it('without a cancel, a failure is still recorded as before', async () => {
    const boom: Analyzer = { id: 'boom', version: 1, accepts: () => true, analyze: async () => Promise.reject(new Error('bad file')) }
    const { writes, deps } = fakeDeps([boom])
    const report = await runAnalysis(deps, 1, { signal: new AbortController().signal })
    expect(report.failed).toEqual([{ analyzer: 'boom', error: 'bad file' }])
    expect(writes).toEqual(['create'])
  })

  it('cancelling the queued job aborts the signal the analyzer holds', async () => {
    const seen: (AbortSignal | undefined)[] = []
    const { writes, deps } = fakeDeps([waiting('one', 'returns', seen)])
    const queue = new JobQueue({ cpuLimit: 1 })
    const handle = enqueueAnalysis(deps, 1, { queue, size: 1 })
    await tick(20)
    expect(seen[0]?.aborted).toBe(false)
    handle.cancel()
    await expect(handle.promise).rejects.toThrow(/cancel/)
    expect(seen[0]?.aborted).toBe(true)
    expect(writes).toEqual([])
    queue.dispose()
  })
})
