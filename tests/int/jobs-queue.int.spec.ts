import { describe, expect, it, vi } from 'vitest'

import { JobCancelledError, JobQueue, type JobContext, type JobKind } from '@/jobs/queue'
import { WorkerPool } from '@/jobs/workerPool'

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A job that stays running until released; lets a test hold slots. */
function gate() {
  let release!: () => void
  const p = new Promise<void>((r) => (release = r))
  return { p, release }
}

describe('JobQueue priorities', () => {
  it('runs focused, then visible, then the rest; FIFO inside a priority', async () => {
    const q = new JobQueue({ cpuLimit: 1, kinds: { analysis: { limit: 1 } } })
    const order: string[] = []
    const g = gate()
    q.enqueue('analysis', { key: 'hold' }, async () => void (await g.p)) // occupies the only slot
    const job = (k: string) => q.enqueue('analysis', { key: k }, async () => void order.push(k))
    job('a')
    job('b')
    job('c')
    job('d')
    q.setVisible(['c', 'd'])
    q.focus('d')
    g.release()
    await q.idle()
    expect(order).toEqual(['d', 'c', 'a', 'b'])
  })

  it('unfocus puts a job back where it was', async () => {
    const q = new JobQueue({ cpuLimit: 1, kinds: { analysis: { limit: 1 } } })
    const order: string[] = []
    const g = gate()
    q.enqueue('analysis', { key: 'hold' }, async () => void (await g.p))
    for (const k of ['a', 'b', 'c']) q.enqueue('analysis', { key: k }, async () => void order.push(k))
    q.focus('c')
    q.focus(undefined)
    g.release()
    await q.idle()
    expect(order).toEqual(['a', 'b', 'c'])
  })

  it('merges the same kind and key while pending, keeping the more urgent priority', async () => {
    const q = new JobQueue({ cpuLimit: 1, kinds: { analysis: { limit: 1 } } })
    const g = gate()
    q.enqueue('analysis', { key: 'hold' }, async () => void (await g.p))
    let runs = 0
    const first = q.enqueue('analysis', { key: 'x', priority: 2 }, async () => ++runs)
    const second = q.enqueue('analysis', { key: 'x', priority: 0 }, async () => ++runs)
    expect(second.id).toBe(first.id)
    expect(q.status().kinds.analysis.queued).toBe(1)
    g.release()
    expect(await second.promise).toBe(1)
    expect(runs).toBe(1)
  })
})

describe('JobQueue concurrency', () => {
  it('respects the per-kind limit and the shared cpu limit, and keeps git polling separate', async () => {
    const q = new JobQueue({
      cpuLimit: 3,
      kinds: { analysis: { limit: 2 }, 'analysis-big': { limit: 1 }, audit: { limit: 1 }, 'git-poll': { limit: 1 } },
    })
    const gates = Array.from({ length: 9 }, gate)
    let n = 0
    const start = (kind: JobKind) => {
      const my = gates[n]!
      return q.enqueue(kind, { key: `k${n++}` }, async () => void (await my.p))
    }
    for (let i = 0; i < 3; i++) start('analysis')
    for (let i = 0; i < 2; i++) start('analysis-big')
    for (let i = 0; i < 2; i++) start('audit')
    for (let i = 0; i < 2; i++) start('git-poll')
    const s = q.status()
    expect(s.kinds.analysis.running).toBeLessThanOrEqual(2)
    expect(s.kinds['analysis-big'].running).toBeLessThanOrEqual(1)
    expect(s.kinds.audit.running).toBeLessThanOrEqual(1)
    expect(s.kinds['git-poll'].running).toBe(1) // not held back by the cpu limit
    expect(s.kinds.analysis.running + s.kinds['analysis-big'].running + s.kinds.audit.running).toBe(3)
    gates.forEach((g) => g.release())
    await q.idle()
    expect(q.status().completed).toBe(9)
  })
})

describe('JobQueue cancel and pause', () => {
  it('cancels a queued job (rejects, never runs) and aborts a running one', async () => {
    const q = new JobQueue({ cpuLimit: 1, kinds: { analysis: { limit: 1 } } })
    let ran = false
    let sawAbort = false
    const running = q.enqueue('analysis', { key: 'r' }, async ({ signal }: JobContext) => {
      await new Promise<void>((res) =>
        signal.addEventListener('abort', () => {
          sawAbort = true
          res()
        }),
      )
    })
    const queued = q.enqueue('analysis', { key: 'q' }, async () => void (ran = true))
    queued.cancel()
    await expect(queued.promise).rejects.toBeInstanceOf(JobCancelledError)
    running.cancel()
    await running.promise
    expect(sawAbort).toBe(true)
    expect(ran).toBe(false)
    await q.idle()
    expect(q.status().cancelled).toBe(2)
  })

  it('a modal stops all starts; busy lets only the focused item through; resume continues', async () => {
    const q = new JobQueue({ cpuLimit: 2 })
    const done: string[] = []
    q.pause('modal')
    q.enqueue('analysis', { key: 'a' }, async () => void done.push('a'))
    await tick(20)
    expect(done).toEqual([])
    q.resume('modal')
    await q.idle()
    expect(done).toEqual(['a'])

    q.pause('busy')
    q.enqueue('analysis', { key: 'b' }, async () => void done.push('b'))
    q.enqueue('analysis', { key: 'c', priority: 0 }, async () => void done.push('c'))
    await tick(20)
    expect(done).toEqual(['a', 'c'])
    q.resume('busy')
    await q.idle()
    expect(done).toEqual(['a', 'c', 'b'])
  })

  it('noteUserActivity pauses until input has been quiet, then resumes by itself', async () => {
    // Fake timers: the quiet period is about timer order, not about how fast the machine is.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const q = new JobQueue({ busyQuietMs: 80 })
      q.noteUserActivity()
      expect(q.status().paused).toEqual(['busy'])
      let ran = false
      q.enqueue('analysis', { key: 'a' }, async () => void (ran = true))
      await vi.advanceTimersByTimeAsync(40)
      q.noteUserActivity() // more input: the quiet period restarts
      await vi.advanceTimersByTimeAsync(79) // 119 ms after the first input, 79 after the second
      expect(ran).toBe(false)
      expect(q.status().paused).toContain('busy')
      await vi.advanceTimersByTimeAsync(1)
      await q.idle()
      expect(ran).toBe(true)
      expect(q.status().paused).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failing job is reported and does not stop the queue', async () => {
    const q = new JobQueue({ cpuLimit: 1, kinds: { analysis: { limit: 1 } } })
    const bad = q.enqueue('analysis', { key: 'bad' }, async () => {
      throw new Error('boom')
    })
    const good = q.enqueue('analysis', { key: 'good' }, async () => 7)
    await expect(bad.promise).rejects.toThrow('boom')
    expect(await good.promise).toBe(7)
    expect(q.status()).toMatchObject({ failed: 1, completed: 1 })
  })
})

describe('JobQueue status feed', () => {
  it('is throttled, carries only counts, and stops after unsubscribe', async () => {
    const q = new JobQueue({ feedIntervalMs: 50, cpuLimit: 4 })
    const seen: unknown[] = []
    const off = q.subscribe((s) => seen.push(s))
    expect(seen).toHaveLength(1) // immediate snapshot
    for (let i = 0; i < 200; i++) q.enqueue('analysis-small', { key: `/secret/path/${i}` }, async () => i)
    await q.idle()
    await tick(120)
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.length).toBeLessThan(10) // 200 jobs did not make 200 messages
    const last = q.status()
    expect(JSON.stringify(last)).not.toContain('secret')
    expect(last).toMatchObject({ queued: 0, running: 0, completed: 200 })
    off()
    const n = seen.length
    q.enqueue('analysis', { key: 'z' }, async () => 1)
    await q.idle()
    await tick(100)
    expect(seen.length).toBe(n)
  })
})

describe('WorkerPool', () => {
  const echo = `
    const { parentPort } = require('node:worker_threads');
    parentPort.on('message', (m) => {
      if (m.payload.fail) return parentPort.postMessage({ id: m.id, ok: false, error: { name: 'EngineParseError', message: 'bad file' } });
      if (m.payload.spin) { const t = Date.now(); while (Date.now() - t < m.payload.spin); }
      parentPort.postMessage({ id: m.id, ok: true, result: { len: m.payload.bytes ? m.payload.bytes.byteLength : 0 } });
    });`

  it('runs a task, transfers the buffer, and keeps error names', async () => {
    const pool = new WorkerPool({ script: echo, eval: true })
    try {
      const ab = new ArrayBuffer(1024)
      expect(await pool.run<{ len: number }>({ bytes: ab }, { transfer: [ab] })).toEqual({ len: 1024 })
      expect(ab.byteLength).toBe(0) // moved, not copied
      await expect(pool.run({ fail: true })).rejects.toMatchObject({ name: 'EngineParseError', message: 'bad file' })
      expect(await pool.run<{ len: number }>({})).toEqual({ len: 0 }) // still usable after an error
    } finally {
      await pool.close()
    }
  })

  it('aborting a running task terminates its worker and the pool recovers', async () => {
    const pool = new WorkerPool({ script: echo, eval: true })
    try {
      const ctrl = new AbortController()
      const t = pool.run({ spin: 5000 }, { signal: ctrl.signal })
      await tick(150)
      const t0 = Date.now()
      ctrl.abort()
      await expect(t).rejects.toBeInstanceOf(JobCancelledError)
      expect(Date.now() - t0).toBeLessThan(2000)
      expect(await pool.run<{ len: number }>({})).toEqual({ len: 0 })
    } finally {
      await pool.close()
    }
  })

  it('keeps the event loop free while a worker spins', async () => {
    const pool = new WorkerPool({ script: echo, eval: true })
    try {
      await pool.run({}) // start the worker first so start-up cost is not measured
      const work = pool.run({ spin: 500 })
      let worst = 0
      let last = Date.now()
      const timer = setInterval(() => {
        const now = Date.now()
        worst = Math.max(worst, now - last)
        last = now
      }, 10)
      await work
      clearInterval(timer)
      expect(worst).toBeLessThan(250) // the point: not ~500
    } finally {
      await pool.close()
    }
  })
})
