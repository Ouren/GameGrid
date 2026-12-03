import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { JobQueue, type JobHandle } from '@/jobs'
import type { RelinkReport } from '@/model/references'
import { createArrivedResolver, createRelinkScheduler, needsFullRelink, resolveArrived } from '@/runtime/relink'

const report = (relinked = 0): RelinkReport => ({ checked: 0, relinked, stillMissing: 0, truncated: false })
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))
const payload = {} as Payload

function make(queue: JobQueue, sourceId: string, relink: (p: Payload, o: { signal: AbortSignal; sourceId: string }) => Promise<RelinkReport>) {
  const outstanding = new Set<JobHandle<unknown>>()
  const state = { stopped: false, relinked: 0, logged: 0 }
  const schedule = createRelinkScheduler({
    payload,
    sourceId,
    isStopped: () => state.stopped,
    onRelinked: (n) => (state.relinked += n),
    log: () => void state.logged++,
    outstanding,
    queue,
    relink,
  })
  return { schedule, outstanding, state }
}

describe('relink scheduler (runtime)', () => {
  it('keys the job by source: two sources both run, each for its own source id', async () => {
    const queue = new JobQueue()
    const seen: string[] = []
    const run = async (_p: Payload, o: { signal: AbortSignal; sourceId: string }) => (seen.push(o.sourceId), report(1))
    const a = make(queue, 'A', run)
    const b = make(queue, 'B', run)
    a.schedule()
    b.schedule()
    await tick(100)
    expect(seen.sort()).toEqual(['A', 'B'])
    expect(a.state.relinked).toBe(1)
    queue.dispose()
  })

  it('a request during a run queues exactly one more pass after it', async () => {
    const queue = new JobQueue()
    let runs = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const s = make(queue, 'A', async () => (++runs === 1 ? (await gate, report()) : report()))
    s.schedule()
    await tick()
    s.schedule()
    s.schedule()
    expect(runs).toBe(1)
    release()
    await tick(100)
    expect(runs).toBe(2)
    expect(s.outstanding.size).toBe(0)
    queue.dispose()
  })

  it('stopping one source cancels its relink and leaves another source running', async () => {
    const queue = new JobQueue()
    let releaseB!: () => void
    const gateB = new Promise<void>((r) => (releaseB = r))
    const aborted: Record<string, boolean> = {}
    const run = async (_p: Payload, o: { signal: AbortSignal; sourceId: string }) => {
      if (o.sourceId === 'B') await gateB
      else await new Promise<void>((r) => o.signal.addEventListener('abort', () => ((aborted.A = true), r())))
      return report(o.sourceId === 'B' ? 3 : 0)
    }
    const a = make(queue, 'A', run)
    const b = make(queue, 'B', run)
    a.schedule()
    b.schedule()
    await tick()
    a.state.stopped = true
    for (const h of a.outstanding) h.cancel()
    await tick()
    expect(aborted.A).toBe(true)
    expect(b.outstanding.size).toBe(1)
    releaseB()
    await tick(100)
    expect(b.state.relinked).toBe(3)
    queue.dispose()
  })

  it('a stopped source schedules nothing, and a failing relink is logged, not thrown', async () => {
    const queue = new JobQueue()
    const run = vi.fn(async () => report())
    const stopped = make(queue, 'A', run)
    stopped.state.stopped = true
    stopped.schedule()
    await tick()
    expect(run).not.toHaveBeenCalled()
    const failing = make(queue, 'B', async () => {
      throw new Error('db')
    })
    failing.schedule()
    await tick(100)
    expect(failing.state.logged).toBe(1)
    queue.dispose()
  })
})

describe('relink scheduler coverage', () => {
  it('covers what had arrived when a pass started, not what arrived for a queued rerun', async () => {
    const queue = new JobQueue()
    const arrived = new Set(['A'])
    let runs = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const outstanding = new Set<JobHandle<unknown>>()
    const resolved: string[][] = []
    const schedule = createRelinkScheduler({
      payload,
      sourceId: 'S',
      isStopped: () => false,
      onRelinked: () => {},
      log: () => {},
      outstanding,
      queue,
      relink: async () => (++runs === 1 ? (await gate, report()) : { ...report(), truncated: true }),
      onStart: () => [...arrived],
      onDone: (r, started) => {
        if (!r.truncated) for (const a of started as string[]) arrived.delete(a)
        else resolved.push([...arrived])
      },
    })
    schedule()
    await tick()
    arrived.add('X') // arrives during pass 1, which does not cover it
    schedule()
    release()
    await tick(150)
    expect(runs).toBe(2)
    expect(resolved).toEqual([['X']]) // pass 1 left X for the rerun; the truncated rerun hands it to the targeted pass
    queue.dispose()
  })
})

describe('resolveArrived', () => {
  it('keeps the ids when the lookup fails, and drops them once it worked', async () => {
    const arrived = new Set(['1', '2'])
    await expect(resolveArrived(payload, arrived, { resolve: async () => Promise.reject(new Error('transient')) })).rejects.toThrow('transient')
    expect([...arrived]).toEqual(['1', '2'])
    const resolve = vi.fn(async (_p: Payload, o: { fileIds?: readonly string[] }) => {
      arrived.add('3') // arrives while the lookup runs
      return { checked: o.fileIds!.length, relinked: 4 }
    })
    expect(await resolveArrived(payload, arrived, { resolve })).toBe(4)
    expect([...arrived]).toEqual(['3'])
    expect(resolve.mock.calls[0]![1].fileIds).toEqual(['1', '2'])
  })

  it('does nothing without arrivals, and passes every id however many (no silent drop)', async () => {
    const resolve = vi.fn(async () => ({ checked: 0, relinked: 0 }))
    expect(await resolveArrived(payload, new Set(), { resolve })).toBe(0)
    expect(resolve).not.toHaveBeenCalled()
    const many = new Set(Array.from({ length: 3000 }, (_, i) => String(i + 1)))
    await resolveArrived(payload, many, { resolve })
    expect((resolve.mock.calls[0] as unknown as [Payload, { fileIds: string[] }])[1].fileIds).toHaveLength(3000)
    expect(many.size).toBe(0)
  })
})

describe('relink gating', () => {
  const counts = { added: 0, changed: 0, removed: 0, moved: 0, restored: 0 }

  it('a plain content change does not need the full pass; an add, a move, a removal or a restore does', () => {
    expect(needsFullRelink(counts)).toBe(false)
    expect(needsFullRelink({ ...counts, changed: 40 })).toBe(false)
    for (const k of ['added', 'removed', 'moved', 'restored'] as const) expect(needsFullRelink({ ...counts, [k]: 1 })).toBe(true)
  })

  it('the arrived files are resolved by a queued job, not inline, and one request during a run queues one more', async () => {
    const queue = new JobQueue()
    const arrived = new Set(['1', '2'])
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const calls: string[][] = []
    const outstanding = new Set<JobHandle<unknown>>()
    let relinked = 0
    const schedule = createArrivedResolver({
      payload,
      sourceId: 'A',
      arrived,
      isStopped: () => false,
      onRelinked: (n) => (relinked += n),
      log: () => undefined,
      outstanding,
      queue,
      resolve: async (_p, o) => {
        calls.push([...(o.fileIds ?? [])])
        if (calls.length === 1) await gate
        return { checked: 0, relinked: 2 }
      },
    })
    schedule() // returns while the lookup is held at the gate
    await tick()
    expect(calls).toEqual([['1', '2']])
    arrived.add('3')
    schedule()
    schedule()
    release()
    await tick(100)
    expect(calls).toEqual([['1', '2'], ['3']])
    expect(relinked).toBe(4)
    expect(outstanding.size).toBe(0)
    schedule() // nothing left
    await tick()
    expect(calls).toHaveLength(2)
    queue.dispose()
  })
})
