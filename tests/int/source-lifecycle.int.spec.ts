/**
 * The per-source lifecycle (src/runtime/sourceLifecycle.ts), without Payload, a disk or a watcher.
 * The indexer is a scripted emitter, the step functions are fakes that record into one ordered log,
 * and the job queue is a real JobQueue (so key merging, lane limits and cancelling are the real ones).
 * One test per race that has hurt before; each fails if the guarded line is taken out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SUPERSEDED } from '@/analysis/runner'
import type { IndexerChange, IndexerEvents, ReconcileReport } from '@/indexer'
import { JobQueue } from '@/jobs'
import type { JobHandle } from '@/jobs'
import { enqueueAnalysisPending, enqueueRetire } from '@/jobs/analysis'
import type { RuntimeEvent } from '@/runtime/events'
import { createSourceLifecycle } from '@/runtime/sourceLifecycle'
import type { LifecyclePorts } from '@/runtime/sourceLifecycle'
import type { SourceStatus } from '@/runtime/state'

// ---- harness ----

const nextTick = () => new Promise<void>((r) => setImmediate(r))
const settle = async (n = 15) => {
  for (let i = 0; i < n; i++) await nextTick()
}
async function waitFor(pred: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (pred()) return
    await nextTick()
  }
  throw new Error(`timed out waiting for ${what}`)
}

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}

const rec = (o: Partial<ReconcileReport> = {}): ReconcileReport => ({ added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0, guarded: false, durationMs: 0, ...o })
const ch = (type: IndexerChange['type'], fileId: string | number, relPath: string, fromPath?: string): IndexerChange => ({ type, fileId, relPath, ...(fromPath ? { fromPath } : {}) })
const relinkReport = (relinked = 0) => ({ checked: 0, relinked, stillMissing: 0, truncated: false }) as never

const makeStatus = (id: string): SourceStatus => ({ id, state: 'starting', revision: 0, pendingAnalysis: 0, phase: 'idle', filesSeen: 0, filesTotal: null, analysisDone: 0, analysisTotal: 0, git: { repo: false } })

function scriptedIndexer(calls?: string[]) {
  const listeners = new Map<string, Set<(p: never) => void>>()
  return {
    on<E extends keyof IndexerEvents>(event: E, cb: (payload: IndexerEvents[E]) => void) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(cb as (p: never) => void)
      return () => void set.delete(cb as (p: never) => void)
    },
    start: vi.fn(async (): Promise<void> => {}),
    stop: vi.fn(async (): Promise<void> => void calls?.push('indexer.stop')),
    emit<E extends keyof IndexerEvents>(event: E, payload: IndexerEvents[E]) {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(payload as never)
    },
  }
}
type Scripted = ReturnType<typeof scriptedIndexer>

/** A real queue that records what was enqueued. */
function spyQueue() {
  const queue = new JobQueue()
  const enqueued: { kind: string; key: string }[] = []
  const orig = queue.enqueue.bind(queue)
  queue.enqueue = ((kind: never, opts: { key?: string }, fn: never) => {
    enqueued.push({ kind, key: String(opts.key) })
    return (orig as (...a: unknown[]) => unknown)(kind, opts, fn)
  }) as typeof queue.enqueue
  const keys = (prefix = '') => enqueued.filter((e) => e.key.startsWith(prefix)).map((e) => e.key)
  return { queue, enqueued, keys }
}

/** A job handle the test settles by hand. */
function pendingHandle(key: string) {
  const d = deferred<unknown>()
  const cancel = vi.fn()
  return { handle: { key, id: key, promise: d.promise, cancel } as unknown as JobHandle<never>, resolve: d.resolve, reject: d.reject, cancel }
}

const fakePorts = (calls: string[]) => ({
  enqueueAnalysisPending: vi.fn(async (_d: unknown, o: { ids?: unknown[] }) => {
    calls.push(o.ids ? `pending:ids=${o.ids.join(',')}` : 'pending:full')
    return [] as never[]
  }),
  enqueueRetire: vi.fn((_d: unknown, id: string | number) => {
    calls.push(`retire:${id}`)
    return pendingHandle(`retire:${id}`).handle
  }),
  invalidateAnalyses: vi.fn(async (_d: unknown, o: { analyzer: string }) => void calls.push(`invalidate:${o.analyzer}`)),
  noteInvalidation: vi.fn((id: string, folders: string[]) => void calls.push(`note:${id}:${folders.join(',')}`)),
  linkExports: vi.fn(async (_p: unknown, id: string, _o?: unknown) => {
    calls.push(`linkExports:${id}`)
    return { updated: 0 }
  }),
  relinkUnresolved: vi.fn(async (_p: unknown, o: { sourceId: string }) => {
    calls.push(`relink:${o.sourceId}`)
    return relinkReport(0)
  }),
  resolveWaitingOn: vi.fn(async (_p: unknown, o: { fileIds: string[] }) => {
    calls.push(`resolveWaiting:${o.fileIds.join(',')}`)
    return { checked: 0, relinked: 0 }
  }),
  namingPass: vi.fn(async (_p: unknown, id: string, _o?: unknown) => {
    calls.push(`naming:${id}`)
    return { schemaHash: 'h' }
  }),
  announceNaming: vi.fn(),
  syncSourceDoc: vi.fn(async () => []),
  runAfterScan: vi.fn(async () => undefined),
})

/** The analysis steps of the ordered log (the link, naming and relink steps run beside them). */
const flow = (calls: string[]) => calls.filter((c) => /^(pending|note|invalidate|retire)/.test(c))

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

interface SetupOptions {
  id?: string
  spy?: ReturnType<typeof spyQueue>
  ports?: Record<string, unknown>
  /** The analysis deps handed to the lifecycle; null: no analysis (the scan only). */
  analysis?: unknown
  maxPerFileEvents?: number
  indexer?: Scripted
  calls?: string[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = ReturnType<typeof vi.fn<(...a: any[]) => any>>

function setup(o: SetupOptions = {}) {
  const id = o.id ?? 'A'
  const calls = o.calls ?? []
  const spy = o.spy ?? spyQueue()
  if (!o.spy) disposers.push(() => spy.queue.dispose())
  const indexer = o.indexer ?? scriptedIndexer(calls)
  const status = makeStatus(id)
  const events: RuntimeEvent[] = []
  const log = vi.fn()
  let revision = 0
  const nextRevision = vi.fn(() => ++revision)
  const ports = { ...fakePorts(calls), ...o.ports }
  const deps = o.analysis === null ? undefined : (o.analysis ?? {})
  const lc = createSourceLifecycle({
    sourceId: id,
    payload: {} as never,
    doc: {} as never,
    indexer,
    status,
    queue: spy.queue,
    publish: (e) => void events.push(e),
    log,
    nextRevision,
    analysis: () => deps as never,
    ports: ports as unknown as Partial<LifecyclePorts>,
    maxPerFileEvents: o.maxPerFileEvents,
  })
  lc.start()
  const named = (name: string) => events.filter((e) => e.name === name)
  return { id, lc, indexer, status, events, named, calls, log, nextRevision, ports: ports as unknown as Record<keyof ReturnType<typeof fakePorts>, AnyMock>, spy }
}

// ---- (a) relink keys shared between sources ----

describe('relink between sources', () => {
  it('each source has its own relink job; stopping A leaves B running; only a live source reports', async () => {
    const spy = spyQueue()
    disposers.push(() => spy.queue.dispose())
    const gate: Record<string, ReturnType<typeof deferred<never>>> = { A: deferred<never>(), B: deferred<never>() }
    const started: { id: string; signal: AbortSignal }[] = []
    const relinkUnresolved = vi.fn(async (_p: unknown, o: { signal: AbortSignal; sourceId: string }) => {
      started.push({ id: o.sourceId, signal: o.signal })
      return gate[o.sourceId].promise
    })
    const A = setup({ id: 'A', spy, ports: { relinkUnresolved } })
    const B = setup({ id: 'B', spy, ports: { relinkUnresolved } })
    A.indexer.emit('reconciled', rec({ added: 1 }))
    B.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => started.length === 1, "A's relink to start")
    await settle()
    expect(spy.keys('references:')).toEqual(['references:relink:A', 'references:relink:B']) // distinct, none shared
    expect(started.map((s) => s.id)).toEqual(['A']) // one audit lane: B waits for A

    await A.lc.stop()
    expect(started[0].signal.aborted).toBe(true)
    gate.A.resolve(relinkReport(5))
    await waitFor(() => started.length === 2, "B's relink to start")
    expect(started[1].id).toBe('B')
    expect(started[1].signal.aborted).toBe(false) // stopping A did not touch B
    gate.B.resolve(relinkReport(4))
    await waitFor(() => B.named('fileChanged').length === 1, "B's report")
    expect(B.named('fileChanged')[0]).toEqual({ name: 'fileChanged', data: { sourceId: 'B', overflow: true, count: 4 } })
    expect(A.named('fileChanged')).toEqual([]) // A is stopped: its result is dropped
    await B.lc.stop()
  })

  it('requests during a run queue exactly one more pass', async () => {
    const gates = [deferred<never>(), deferred<never>(), deferred<never>()]
    let n = 0
    const relinkUnresolved = vi.fn(async () => gates[n++].promise)
    const h = setup({ ports: { relinkUnresolved } })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => relinkUnresolved.mock.calls.length === 1, 'the first pass')
    h.indexer.emit('reconciled', rec({ added: 1 }))
    h.indexer.emit('reconciled', rec({ removed: 1 }))
    await settle()
    expect(relinkUnresolved).toHaveBeenCalledTimes(1)
    gates[0].resolve(relinkReport(0))
    await waitFor(() => relinkUnresolved.mock.calls.length === 2, 'the one more pass')
    gates[1].resolve(relinkReport(0))
    await settle()
    expect(relinkUnresolved).toHaveBeenCalledTimes(2) // two requests, one pass
    await h.lc.stop()
  })
})

// ---- (b) a retire merged into a running analysis ----

describe('retire', () => {
  it('a retire for a file whose analysis is running is its own job', async () => {
    const gate = deferred()
    const seen: string[] = []
    const payload = {
      find: vi.fn(async () => ({ docs: [{ id: 7, size: 1 }], hasNextPage: false })),
      findByID: vi.fn(async () => {
        seen.push('find')
        await gate.promise
        throw new Error('no such record') // runAnalysis returns without writing
      }),
    }
    const deps = { payload, access: {}, cache: {}, analyzers: [] }
    const h = setup({ analysis: deps, ports: { enqueueAnalysisPending, enqueueRetire } })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => seen.length === 1, 'the analysis to run')
    h.indexer.emit('changes', { changes: [ch('removed', 7, 'a.png')] })
    await waitFor(() => h.spy.keys('retire:').length === 1, 'the retire to be queued')
    expect(h.spy.enqueued).toEqual(expect.arrayContaining([{ kind: 'analysis-small', key: '7' }, { kind: 'analysis-small', key: 'retire:7' }]))
    gate.resolve()
    await waitFor(() => seen.length === 2, 'the retire to run')
    await h.lc.stop()
    expect(seen).toEqual(['find', 'find']) // both ran
  })

  const codeName = 'x' + '.cs'
  it.each([
    ['a removed file', ch('removed', 1, 'a.png'), true, true],
    ['a file moved to a code name', ch('moved', 2, codeName, 'a.png'), true, true],
    ['a file moved to another plain name', ch('moved', 3, 'b.png', 'a.png'), true, false],
    ['a changed file', ch('changed', 4, 'a.png'), true, false],
    ['an added file', ch('added', 5, 'a.png'), true, false],
    ['a removed file without analysis', ch('removed', 6, 'a.png'), false, false],
  ])('%s: retire queued = %s', async (_name, change, withAnalysis, retired) => {
    const h = setup({ analysis: withAnalysis ? {} : null })
    h.indexer.emit('changes', { changes: [change] })
    expect(h.ports.enqueueRetire).toHaveBeenCalledTimes(retired ? 1 : 0)
    if (retired) expect(h.ports.enqueueRetire.mock.calls[0][1]).toBe(change.fileId)
    await h.lc.stop()
  })
})

// ---- (c) an invalidation racing a running pass ----

describe('invalidation', () => {
  it('a project file that moves mid-pass is noted at once, limited to its folders, and the rerun waits for the marking', async () => {
    const calls: string[] = []
    const first = pendingHandle('1')
    const gates = [deferred(), deferred(), deferred()]
    let g = 0
    let passes = 0
    const h = setup({
      calls,
      ports: {
        enqueueAnalysisPending: vi.fn(async (_d: unknown, o: { ids?: unknown[] }) => {
          calls.push(o.ids ? `pending:ids=${o.ids.join(',')}` : 'pending:full')
          return passes++ === 0 ? [first.handle] : []
        }),
        invalidateAnalyses: vi.fn(async (_d: unknown, o: { analyzer: string }) => {
          await gates[g++].promise
          calls.push(`invalidate:${o.analyzer}`)
        }),
      },
    })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => calls.includes('pending:full'), 'pass 1')
    h.indexer.emit('changes', { changes: [ch('added', 9, 'proj/project.godot')] })
    expect(flow(calls)).toEqual(['pending:full', 'note:A:proj']) // noted before anything is invalidated
    await waitFor(() => g === 1, 'the first invalidation to start')
    expect(h.ports.invalidateAnalyses).toHaveBeenCalledTimes(1) // in order, one at a time

    first.resolve({ failed: [{ error: SUPERSEDED }] }) // the result was dropped: run again
    await settle()
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(1) // the rerun waits for the marking
    gates[0].resolve()
    await waitFor(() => g === 2, 'the second invalidation to start')
    await settle()
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(1)
    gates[1].resolve()
    await waitFor(() => g === 3, 'the third invalidation to start')
    await settle()
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(1)
    gates[2].resolve()
    await waitFor(() => passes === 2, 'the rerun')
    await settle()
    expect(flow(calls)).toEqual(['pending:full', 'note:A:proj', 'invalidate:godot', 'invalidate:godot-shader', 'invalidate:godot-sidecar', 'pending:full'])
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(2) // exactly one rerun, and a full one
    expect(h.ports.invalidateAnalyses.mock.calls.map((c) => c[1])).toEqual([
      { sourceId: 'A', analyzer: 'godot', exts: ['tscn', 'escn', 'tres', 'material'], folders: ['proj'] },
      { sourceId: 'A', analyzer: 'godot-shader', exts: ['gdshader', 'gdshaderinc'], folders: ['proj'] },
      { sourceId: 'A', analyzer: 'godot-sidecar', exts: ['uid', 'import'], folders: ['proj'] },
    ])
    await h.lc.stop()
  })

  it('both folders of a moved project file are marked, and a plain edit of one marks nothing', async () => {
    const h = setup()
    h.indexer.emit('changes', { changes: [ch('changed', 1, 'p/project.godot')] })
    await settle()
    expect(h.ports.noteInvalidation).not.toHaveBeenCalled()
    h.indexer.emit('changes', { changes: [ch('moved', 2, 'new/project.godot', 'old/project.godot')] })
    expect(h.ports.noteInvalidation).toHaveBeenCalledWith('A', ['new', 'old'])
    await h.lc.stop()
  })

  it('a failed marking is logged and the next pass is a full one', async () => {
    const calls: string[] = []
    const h = setup({ calls, ports: { invalidateAnalyses: vi.fn(async () => Promise.reject(new Error('disk'))) } })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => calls.includes('pending:full'))
    await settle()
    h.indexer.emit('changes', { changes: [ch('removed', 3, 'p/project.godot')] })
    await waitFor(() => h.log.mock.calls.some((c) => c[0] === 'marking analyses out of date'))
    h.indexer.emit('reconciled', rec())
    await waitFor(() => calls.filter((c) => c === 'pending:full').length === 2)
    expect(calls.filter((c) => c.startsWith('pending:ids'))).toEqual([])
    await h.lc.stop()
  })

  it('editing a companion (.mtl) invalidates dependent analyzers and triggers a full pass; editing live-resolved (.gdshaderinc, .tres) does not', async () => {
    const calls: string[] = []
    const h = setup({ calls })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => calls.includes('pending:full'))
    await settle()

    // Live-resolved Godot files: editing them only queues incremental analysis for those files.
    h.indexer.emit('changes', { changes: [ch('changed', 10, 'shaders/common.gdshaderinc'), ch('changed', 11, 'mats/wood.tres')] })
    h.indexer.emit('reconciled', rec({ changed: 2 }))
    await waitFor(() => calls.includes('pending:ids=10,11'))
    await settle()
    expect(h.ports.noteInvalidation).not.toHaveBeenCalled()
    expect(h.ports.invalidateAnalyses).not.toHaveBeenCalled()

    // Companion .mtl edit: invalidates obj and forces a full pass.
    h.indexer.emit('changes', { changes: [ch('changed', 12, 'models/hero.mtl')] })
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await waitFor(() => calls.filter((c) => c === 'pending:full').length === 2)
    await settle()
    expect(h.ports.noteInvalidation).toHaveBeenCalledWith('A', [''])
    expect(h.ports.invalidateAnalyses).toHaveBeenCalledWith(expect.anything(), { sourceId: 'A', analyzer: 'obj', exts: ['obj'], folders: [''] })
    await h.lc.stop()
  })

  it('marker-move invalidation derives roots via matchProjectRoot for nested Unity, .uproject and .uplugin markers', async () => {
    const customAnalyzers = [
      { id: 'unity-test', version: 1, exts: ['asset'], projectScoped: 'unity' as const, accepts: () => false, analyze: async () => ({ tags: [], metadata: {} }) },
      { id: 'ue-test', version: 1, exts: ['uasset'], projectScoped: 'unreal' as const, accepts: () => false, analyze: async () => ({ tags: [], metadata: {} }) },
    ]
    const h = setup({ analysis: { analyzers: customAnalyzers } })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 1)
    await settle()

    // Nested Unity ProjectSettings/ProjectVersion.txt resolves two levels up ('nested/unity'), not 'nested/unity/ProjectSettings'.
    h.indexer.emit('changes', { changes: [ch('added', 20, 'nested/unity/ProjectSettings/ProjectVersion.txt')] })
    await settle()
    expect(h.ports.noteInvalidation).toHaveBeenCalledWith('A', ['nested/unity'])
    expect(h.ports.invalidateAnalyses).toHaveBeenCalledWith(expect.anything(), { sourceId: 'A', analyzer: 'unity-test', exts: ['asset'], folders: ['nested/unity'] })

    h.ports.noteInvalidation.mockClear()
    h.ports.invalidateAnalyses.mockClear()
    // Moving a .uplugin or .uproject marks both roots.
    h.indexer.emit('changes', { changes: [ch('moved', 21, 'ue/Plugins/NewPlug/Plug.uplugin', 'ue/Plugins/OldPlug/Plug.uplugin')] })
    await settle()
    expect(h.ports.noteInvalidation).toHaveBeenCalledWith('A', ['ue/Plugins/NewPlug', 'ue/Plugins/OldPlug'])
    expect(h.ports.invalidateAnalyses).toHaveBeenCalledWith(expect.anything(), { sourceId: 'A', analyzer: 'ue-test', exts: ['uasset'], folders: ['ue/Plugins/NewPlug', 'ue/Plugins/OldPlug'] })
    await h.lc.stop()
  })
})

// ---- (d) arrived ids ----

describe('arrived files', () => {
  const arrivals = [ch('added', 1, 'a'), ch('moved', 2, 'b', 'bb'), ch('restored', 3, 'c'), ch('changed', 4, 'd'), ch('removed', 5, 'e')]

  it('only files that appeared, came back or moved are resolved, once; the targeted pass also runs next to the full one', async () => {
    const h = setup({ analysis: null })
    h.indexer.emit('changes', { changes: arrivals })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => h.ports.resolveWaitingOn.mock.calls.length === 1, 'the arrived job')
    await settle()
    expect(h.ports.resolveWaitingOn.mock.calls.map((c) => c[1].fileIds)).toEqual([['1', '2', '3']])
    expect(h.spy.keys('references:')).toEqual(['references:relink:A', 'references:arrived:A']) // the full pass does not replace it
    await h.lc.stop()
  })

  it('ids stay after a failed lookup and go after a working one; ids that arrive meanwhile stay', async () => {
    const second = deferred<{ checked: number; relinked: number }>()
    const resolveWaitingOn = vi
      .fn()
      .mockRejectedValueOnce(new Error('db'))
      .mockImplementationOnce(() => second.promise)
      .mockResolvedValue({ checked: 0, relinked: 0 })
    const h = setup({ analysis: null, ports: { resolveWaitingOn } })
    h.indexer.emit('changes', { changes: arrivals.slice(0, 3) })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => h.log.mock.calls.some((c) => c[0] === 'resolving arrived files'), 'the failure to be logged')

    // A plain edit does not need the full relink, but the arrived ids are still tried.
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await waitFor(() => resolveWaitingOn.mock.calls.length === 2, 'the second try')
    expect(resolveWaitingOn.mock.calls[1][1].fileIds).toEqual(['1', '2', '3'])
    expect(h.spy.keys('references:relink:')).toEqual(['references:relink:A']) // no second full pass
    h.indexer.emit('changes', { changes: [ch('added', 9, 'z')] }) // while the lookup is in flight
    second.resolve({ checked: 0, relinked: 0 })
    await settle()

    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await waitFor(() => resolveWaitingOn.mock.calls.length === 3, 'the third try')
    expect(resolveWaitingOn.mock.calls[2][1].fileIds).toEqual(['9']) // the others are done
    await settle()
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await settle()
    expect(h.spy.keys('references:arrived:')).toHaveLength(3) // nothing left: no job
    await h.lc.stop()
  })
})

// ---- (e) changes then reconciled during a running pass ----

describe('a scan during a running pass', () => {
  it('the incremental pass that the scan asked for is not lost: exactly one rerun, only for the changed file', async () => {
    const calls: string[] = []
    const gate = deferred<never[]>()
    let n = 0
    const h = setup({
      calls,
      ports: {
        enqueueAnalysisPending: vi.fn(async (_d: unknown, o: { ids?: unknown[] }) => {
          calls.push(o.ids ? `pending:ids=${o.ids.join(',')}` : 'pending:full')
          return n++ === 0 ? gate.promise : []
        }),
      },
    })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => n === 1, 'pass 1')
    h.indexer.emit('changes', { changes: [ch('added', 5, 'new.png')] })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await settle()
    expect(n).toBe(1) // nothing runs beside the running pass
    gate.resolve([])
    await waitFor(() => n === 2, 'the rerun')
    await settle()
    expect(flow(calls)).toEqual(['pending:full', 'pending:ids=5']) // incremental, not a full 50k scan; and no third
    expect(h.status.phase).toBe('idle')
    expect(h.status.pendingAnalysis).toBe(0)
    await h.lc.stop()
  })

  it('editing a single non-code file after startup queues only that file id, and editing a code file queues nothing', async () => {
    const calls: string[] = []
    const h = setup({ calls })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => calls.includes('pending:full'), 'first full pass')
    await settle()

    // Editing one image queues only that id.
    h.indexer.emit('changes', { changes: [ch('changed', 42, 'hero.png')] })
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await waitFor(() => calls.includes('pending:ids=42'), 'incremental analysis pass')
    await settle()

    // Editing a code file queues no analysis pass at all.
    const countBefore = h.ports.enqueueAnalysisPending.mock.calls.length
    h.indexer.emit('changes', { changes: [ch('changed', 99, 'scripts/player.gd')] })
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await settle()
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(countBefore)
    expect(flow(calls)).toEqual(['pending:full', 'pending:ids=42'])
    await h.lc.stop()
  })

  it.each([
    ['only removals', rec({ removed: 1 })],
    ['nothing at all', rec()],
  ])('%s do not rerun a pass', async (_n, report) => {
    const gate = deferred<never[]>()
    let n = 0
    const h = setup({ ports: { enqueueAnalysisPending: vi.fn(async () => (n++ === 0 ? gate.promise : [])) } })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => n === 1)
    h.indexer.emit('reconciled', report)
    await settle()
    gate.resolve([])
    await settle()
    expect(n).toBe(1)
    expect(h.status.phase).toBe('idle')
    await h.lc.stop()
  })
})

// ---- (f) stop during link ----

describe('stop', () => {
  it('during the link step: the signal is aborted, nothing more is queued, and stop() waits for the step', async () => {
    const calls: string[] = []
    const gate = deferred<{ updated: number }>()
    let linkSignal: AbortSignal | undefined
    let namingSignal: AbortSignal | undefined
    const h = setup({
      calls,
      ports: {
        linkExports: vi.fn(async (_p: unknown, _id: string, o: { signal: AbortSignal }) => {
          linkSignal = o.signal
          return gate.promise
        }),
        namingPass: vi.fn(async (_p: unknown, _id: string, o: { signal: AbortSignal }) => {
          namingSignal = o.signal
          await new Promise<void>((r) => o.signal.addEventListener('abort', () => r()))
          return { schemaHash: 'h' }
        }),
      },
    })
    h.indexer.emit('changes', { changes: [ch('added', 1, 'a.png')] })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => linkSignal !== undefined && namingSignal !== undefined, 'link and naming to run')
    const before = h.spy.enqueued.length
    let done = false
    const stopping = h.lc.stop().then(() => void (done = true))
    expect(linkSignal!.aborted).toBe(true)
    await waitFor(() => namingSignal!.aborted, 'the running naming job to be cancelled')
    await settle()
    expect(done).toBe(false) // it waits for the running link step
    expect(calls).toContain('indexer.stop')
    gate.resolve({ updated: 3 })
    await stopping
    expect(done).toBe(true)
    expect(h.named('fileChanged')).toEqual([])
    expect(h.spy.keys('references:')).toEqual([]) // no relink, no arrived job
    expect(h.spy.enqueued.length).toBe(before)
    // And it stays stopped.
    const eventsBefore = h.events.length
    const linked = h.ports.linkExports.mock.calls.length
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await settle()
    expect(h.ports.linkExports.mock.calls.length).toBe(linked)
    expect(h.spy.enqueued.length).toBe(before)
    expect(h.events.length).toBe(eventsBefore)
  }, 5000)

  it('a link step that fails after stop is not logged', async () => {
    const gate = deferred<{ updated: number }>()
    const h = setup({ ports: { linkExports: vi.fn(() => gate.promise) } })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => h.ports.linkExports.mock.calls.length === 1)
    const stopping = h.lc.stop()
    gate.reject(new Error('aborted'))
    await stopping
    expect(h.log).not.toHaveBeenCalled()
  })

  it('waits for a naming run that is slow to end after it is cancelled', async () => {
    const gate = deferred<{ schemaHash: string }>()
    let started = false
    const h = setup({
      ports: {
        namingPass: vi.fn(async () => {
          started = true
          return gate.promise // ignores the abort signal
        }),
      },
    })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => started, 'naming to start')
    let done = false
    const stopping = h.lc.stop().then(() => void (done = true))
    await settle()
    expect(done).toBe(false)
    gate.resolve({ schemaHash: 'h' })
    await stopping
    expect(done).toBe(true)
    expect(h.ports.announceNaming).not.toHaveBeenCalled()
  })

  it('stopped while the analysis jobs are being queued: they are cancelled and the phase never becomes analyzing', async () => {
    const queued = deferred<unknown[]>()
    const a = pendingHandle('1')
    const b = pendingHandle('2')
    const h = setup({ ports: { enqueueAnalysisPending: vi.fn(() => queued.promise) } })
    h.indexer.emit('changes', { changes: [ch('added', 1, 'a.png')] })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 1)
    await h.lc.stop()
    queued.resolve([a.handle, b.handle])
    await settle()
    expect(a.cancel).toHaveBeenCalled()
    expect(b.cancel).toHaveBeenCalled()
    expect(h.status.phase).toBe('idle')
    expect(h.status.analysisTotal).toBe(0)
  })

  it('is idempotent and drops the result of a relink it cancelled', async () => {
    const gate = deferred<never>()
    const h = setup({ ports: { relinkUnresolved: vi.fn(() => gate.promise) } })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => h.ports.relinkUnresolved.mock.calls.length === 1)
    await h.lc.stop()
    await h.lc.stop()
    gate.resolve(relinkReport(2))
    await settle()
    expect(h.named('fileChanged')).toEqual([])
  })
})

// ---- (g) a scan that changes nothing ----

describe('a scan that changes nothing', () => {
  it('queues no analysis and no full relink, but still links, checks names and polls git', async () => {
    const h = setup()
    h.indexer.emit('reconciled', rec())
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 1, 'the first full pass')
    expect(h.ports.enqueueAnalysisPending.mock.calls[0][1].ids).toBeUndefined()
    await settle()
    expect(h.status.phase).toBe('idle')
    const statusEvents = h.named('sourceStatus').length
    const second = rec({ durationMs: 5 })
    h.indexer.emit('reconciled', second)
    await settle()
    expect(h.ports.enqueueAnalysisPending).toHaveBeenCalledTimes(1)
    expect(h.spy.keys('references:relink:')).toHaveLength(1) // the first scan only
    expect(h.nextRevision).not.toHaveBeenCalled()
    expect(h.ports.runAfterScan).not.toHaveBeenCalled()
    expect(h.status.revision).toBe(0)
    expect(h.status.lastReconcile).toBe(second)
    expect(h.status.state).toBe('watching')
    expect(h.status.phase).toBe('idle')
    expect(h.named('sourceStatus').length).toBeGreaterThan(statusEvents)
    expect(h.ports.linkExports).toHaveBeenCalledTimes(2)
    expect(h.spy.keys('naming:')).toEqual(['naming:A:scan:1', 'naming:A:scan:2'])
    expect(h.spy.keys('git:')).toEqual(['git:A', 'git:A'])
    await h.lc.stop()
  })

  it('after a failed analysis the next scan tries only that file, once', async () => {
    const calls: string[] = []
    let n = 0
    const failing = pendingHandle('5')
    const h = setup({
      calls,
      ports: {
        enqueueAnalysisPending: vi.fn(async (_d: unknown, o: { ids?: unknown[] }) => {
          calls.push(o.ids ? `pending:ids=${o.ids.join(',')}` : 'pending:full')
          return n++ === 0 ? [failing.handle] : []
        }),
      },
    })
    h.indexer.emit('reconciled', rec())
    await waitFor(() => n === 1)
    failing.reject(new Error('boom'))
    await settle()
    h.indexer.emit('reconciled', rec())
    await waitFor(() => n === 2)
    await settle()
    h.indexer.emit('reconciled', rec())
    await settle()
    expect(flow(calls)).toEqual(['pending:full', 'pending:ids=5']) // not a full pass, and not a third
    await h.lc.stop()
  })
})

// ---- status, events and the rest ----

describe('status and events', () => {
  it('a scan: progress, then the report, with one event per step change', async () => {
    const h = setup()
    h.indexer.emit('progress', { filesSeen: 3, filesTotal: null })
    expect(h.status).toMatchObject({ phase: 'scanning', filesSeen: 3, filesTotal: null })
    h.indexer.emit('progress', { filesSeen: 8, filesTotal: 20 })
    expect(h.status).toMatchObject({ phase: 'scanning', filesSeen: 8, filesTotal: 20 })
    expect(h.named('sourceStatus')).toHaveLength(1) // only the first progress is announced
    const report = rec({ added: 2 })
    h.indexer.emit('reconciled', report)
    expect(h.status).toMatchObject({ state: 'watching', phase: 'idle', revision: 1, lastReconcile: report })
    expect(h.ports.runAfterScan).toHaveBeenCalledWith(expect.anything(), 'A')
    expect(h.named('sourceStatus')).toHaveLength(2)
    expect(h.named('sourceStatus')[1].data).toEqual({ sourceId: 'A', state: 'watching', phase: 'idle', pendingAnalysis: 0, filesSeen: 8, filesTotal: 20, analysisDone: 0, analysisTotal: 0, revision: 1 })
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 1)
    await h.lc.stop()
  })

  it('a failed after-scan start is logged, not thrown', async () => {
    const h = setup({ ports: { runAfterScan: vi.fn(async () => Promise.reject(new Error('x'))) } })
    h.indexer.emit('reconciled', rec({ changed: 1 }))
    await settle()
    expect(h.log).toHaveBeenCalledWith('starting the after-scan audits', expect.any(Error))
    await h.lc.stop()
  })

  it('rootLost goes offline and idle; rootRestored starts over and the next scan is a full pass', async () => {
    const h = setup()
    h.indexer.emit('reconciled', rec())
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 1)
    await settle()
    const events = h.named('sourceStatus').length
    h.indexer.emit('rootLost', { reason: 'gone' })
    expect(h.status).toMatchObject({ state: 'offline', phase: 'idle' })
    expect(h.named('sourceStatus')).toHaveLength(events + 1)
    h.indexer.emit('reconciled', rec())
    expect(h.status.state).toBe('offline') // a scan does not bring it back by itself
    h.indexer.emit('rootRestored', {})
    expect(h.status.state).toBe('starting')
    h.indexer.emit('reconciled', rec())
    expect(h.status.state).toBe('watching')
    await waitFor(() => h.ports.enqueueAnalysisPending.mock.calls.length === 2)
    expect(h.ports.enqueueAnalysisPending.mock.calls[1][1].ids).toBeUndefined()
    await h.lc.stop()
  })

  it('a big scan is announced as one summary per kind, a small one per file', async () => {
    const big = setup({ id: 'big', maxPerFileEvents: 3 })
    big.indexer.emit('changes', { changes: [ch('added', 1, 'a'), ch('added', 2, 'b'), ch('added', 3, 'c'), ch('changed', 4, 'd'), ch('restored', 5, 'e')] })
    expect(big.events).toEqual([
      { name: 'fileAdded', data: { sourceId: 'big', overflow: true, count: 3 } },
      { name: 'fileChanged', data: { sourceId: 'big', overflow: true, count: 2 } },
    ])
    await big.lc.stop()
    const small = setup({ id: 'small', maxPerFileEvents: 3 })
    small.indexer.emit('changes', { changes: [ch('moved', 1, 'new', 'old'), ch('removed', 2, 'gone')] })
    expect(small.events).toEqual([
      { name: 'fileMoved', data: { sourceId: 'small', fileId: 1, relPath: 'new', fromPath: 'old' } },
      { name: 'fileRemoved', data: { sourceId: 'small', fileId: 2, relPath: 'gone' } },
    ])
    await small.lc.stop()
  })

  it('a start failure sets the error state, and is silent after stop', async () => {
    const failing = scriptedIndexer()
    failing.start.mockRejectedValueOnce(new Error('no root'))
    const a = setup({ indexer: failing })
    await settle()
    expect(a.status.state).toBe('error')
    expect(a.log).toHaveBeenCalledWith('starting a source', expect.any(Error))
    await a.lc.stop()

    const late = scriptedIndexer()
    const gate = deferred()
    late.start.mockReturnValueOnce(gate.promise)
    const b = setup({ indexer: late })
    await b.lc.stop()
    gate.reject(new Error('late'))
    await settle()
    expect(b.status.state).toBe('starting')
    expect(b.log).not.toHaveBeenCalled()
  })
})

describe('naming', () => {
  it('runs one at a time; scans during a run ask for exactly one more, over the changed files', async () => {
    const gate = deferred<{ schemaHash: string }>()
    let n = 0
    const namingPass = vi.fn(async (_p: unknown, _id: string, _o: unknown) => (n++ === 0 ? gate.promise : { schemaHash: 'h' }))
    const h = setup({ ports: { namingPass } })
    h.indexer.emit('changes', { changes: [ch('added', 10, 'a')] })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await waitFor(() => namingPass.mock.calls.length === 1, 'the first run')
    h.indexer.emit('changes', { changes: [ch('added', 11, 'b')] })
    h.indexer.emit('reconciled', rec({ added: 1 }))
    h.indexer.emit('reconciled', rec({ added: 1 }))
    await settle()
    expect(namingPass).toHaveBeenCalledTimes(1)
    gate.resolve({ schemaHash: 'h' })
    await waitFor(() => namingPass.mock.calls.length === 2, 'the rerun')
    await settle()
    expect(namingPass).toHaveBeenCalledTimes(2) // two scans, one rerun
    expect(namingPass.mock.calls[0][2]).not.toHaveProperty('ifSchemaHash') // the first run looks at everything
    expect(namingPass.mock.calls[1][2]).toMatchObject({ fileIds: [11], ifSchemaHash: 'h' })
    expect(h.spy.keys('naming:')).toEqual(['naming:A:scan:1', 'naming:A:scan:2']) // each run has its own key
    expect(h.ports.announceNaming).toHaveBeenCalledTimes(2)
    await h.lc.stop()
  })

  it('a failed run is logged and the next one looks at everything', async () => {
    const namingPass = vi.fn().mockResolvedValueOnce({ schemaHash: 'h' }).mockRejectedValueOnce(new Error('x')).mockResolvedValue({ schemaHash: 'h' })
    const h = setup({ ports: { namingPass } })
    for (let i = 0; i < 3; i++) {
      h.indexer.emit('reconciled', rec())
      await waitFor(() => namingPass.mock.calls.length === i + 1)
      await settle()
    }
    expect(h.log).toHaveBeenCalledWith('checking names', expect.any(Error))
    expect(namingPass.mock.calls[1][2]).toHaveProperty('ifSchemaHash')
    expect(namingPass.mock.calls[2][2]).not.toHaveProperty('ifSchemaHash')
    await h.lc.stop()
  })
})
