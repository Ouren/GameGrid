/**
 * The indexer: keeps the `files` collection in step with one folder source.
 * Watcher events are only hints. They are debounced, then a full reconcile runs, so correctness
 * never depends on the watcher (docs/areas/file-io.md §4).
 */
import type { Payload } from 'payload'

import type { FolderSource, MountedRoot, StorageAdapter, WatchHandle } from '../storage'
import { markOffline, reconcileRoot } from './reconcile'
import type { IndexerChange, ReconcileReport, ScanProgress } from './reconcile'

export type { IndexerChange, ReconcileReport, ScanProgress } from './reconcile'

export interface IndexerOptions {
  payload: Payload
  adapter: StorageAdapter
  source: FolderSource
  /** Quiet time after the last watcher event before reconciling. Default 300. */
  debounceMs?: number
  /** How often the root is checked (and retried while lost). Default 5000. */
  healthIntervalMs?: number
  /** Hold add/change events until the file size is stable this long. Default 2000; 0 turns it off. */
  writeFinishMs?: number
  /** 'off' = no watcher (scan on demand only). Default 'native'. */
  watchMode?: 'native' | 'poll' | 'off'
  pollIntervalMs?: number
  /** Queued watcher events beyond this count emit 'overflow' and reconcile at once. Default 5000. */
  overflowThreshold?: number
}

export interface IndexerEvents {
  reconciled: ReconcileReport
  rootLost: { reason: string }
  rootRestored: Record<string, never>
  overflow: { queued: number }
  /** While a scan runs: how far it is. */
  progress: ScanProgress
  /** After a scan that changed the index: what changed, per file. */
  changes: { changes: IndexerChange[] }
}
export type IndexerEventName = keyof IndexerEvents

export interface Indexer {
  reconcile(): Promise<ReconcileReport>
  start(): Promise<void>
  stop(): Promise<void>
  /** Returns a function that removes the listener. */
  on<E extends IndexerEventName>(event: E, cb: (payload: IndexerEvents[E]) => void): () => void
}

const emptyReport = (errors = 0): ReconcileReport => ({
  added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors, guarded: false, durationMs: 0,
})

export function createIndexer(opts: IndexerOptions): Indexer {
  const { payload, adapter, source } = opts
  const debounceMs = opts.debounceMs ?? 300
  const healthIntervalMs = opts.healthIntervalMs ?? 5000
  const writeFinishMs = opts.writeFinishMs ?? 2000
  const watchMode = opts.watchMode ?? 'native'
  const overflowThreshold = opts.overflowThreshold ?? 5000

  let root: MountedRoot | null = null
  let baseline: string | null = null
  let watcher: WatchHandle | null = null
  let lost = false
  let started = false
  let abort = new AbortController()
  let queue: Promise<unknown> = Promise.resolve()
  let debounce: NodeJS.Timeout | null = null
  let health: NodeJS.Timeout | null = null
  let queued = 0

  const listeners = new Map<IndexerEventName, Set<(p: never) => void>>()
  const emit = <E extends IndexerEventName>(e: E, p: IndexerEvents[E]) => {
    for (const cb of listeners.get(e) ?? []) {
      try {
        ;(cb as (p: IndexerEvents[E]) => void)(p)
      } catch {
        // a listener that throws must not break the indexer
      }
    }
  }

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => undefined)
    return run
  }

  async function closeWatcher() {
    const w = watcher
    watcher = null
    try {
      await w?.close()
    } catch {
      // closing a watcher on a vanished root can fail; nothing to do
    }
  }

  async function goLost(reason: string) {
    if (lost) return
    lost = true
    await closeWatcher()
    try {
      await root?.unmount()
    } catch {
      // ignore
    }
    root = null
    baseline = null
    try {
      await markOffline(payload, source.id)
    } catch {
      // the index stays as it was; the next reconcile corrects it
    }
    emit('rootLost', { reason })
  }

  /** Tries to mount. Returns true when the root is usable (and, after a loss, announces the return). */
  async function ensureMounted(): Promise<boolean> {
    if (root) return true
    try {
      root = await adapter.mount(source)
    } catch (e) {
      await goLost((e as Error).message)
      return false
    }
    baseline = await root.rootIdentity()
    if (lost) {
      lost = false
      emit('rootRestored', {})
    }
    return true
  }

  async function startWatcher() {
    if (!root || watchMode === 'off' || watcher || !started) return
    const r = root
    try {
      watcher = await r.watch(
        () => {
          queued++
          if (queued > overflowThreshold) {
            emit('overflow', { queued })
            queued = 0
            void run()
          } else {
            schedule()
          }
        },
        {
          mode: watchMode,
          pollIntervalMs: opts.pollIntervalMs,
          writeFinishMs,
          onError: () => schedule(), // a watcher error is just another reason to look at the disk
        },
      )
    } catch {
      watcher = null // reconcile on demand still works
    }
  }

  function schedule() {
    if (!started) return
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      queued = 0
      void run()
    }, debounceMs)
    debounce.unref?.()
  }

  async function run(): Promise<ReconcileReport> {
    try {
      return await reconcile()
    } catch {
      return emptyReport(1)
    }
  }

  function reconcile(): Promise<ReconcileReport> {
    return serial(async () => {
      const wasLost = lost
      if (!(await ensureMounted())) return emptyReport(1)
      let report: ReconcileReport
      try {
        report = await reconcileRoot({
          payload,
          root: root!,
          signal: abort.signal,
          onProgress: (p) => emit('progress', p),
          onChanges: (changes) => emit('changes', { changes }),
        })
      } catch (e) {
        if (abort.signal.aborted) throw e
        // The root vanished mid-scan (or cannot be read): treat it as lost, not as an empty folder.
        await goLost((e as Error).message)
        return emptyReport(1)
      }
      emit('reconciled', report)
      if (wasLost) await startWatcher()
      return report
    })
  }

  async function healthTick() {
    if (!started) return
    try {
      if (lost || !root) {
        await run()
        return
      }
      const id = await root.rootIdentity()
      if (id === null) await serial(() => goLost('the root folder is gone'))
      else if (baseline && id !== baseline) {
        await serial(() => goLost('the root folder was replaced'))
        await run()
      }
    } catch {
      // keep ticking
    }
  }

  return {
    reconcile,

    async start() {
      if (started) return
      started = true
      abort = new AbortController()
      await run() // mounts, scans, and (if the root is lost) enters the retry loop below
      if (root && !lost) await serial(startWatcher)
      health = setInterval(() => void healthTick(), healthIntervalMs)
      health.unref?.()
    },

    async stop() {
      started = false
      if (debounce) clearTimeout(debounce)
      if (health) clearInterval(health)
      debounce = health = null
      abort.abort()
      await queue.catch(() => undefined)
      await closeWatcher()
      try {
        await root?.unmount()
      } catch {
        // ignore
      }
      root = null
      baseline = null
      queued = 0
      abort = new AbortController() // a later on-demand reconcile() must not start aborted
    },

    on(event, cb) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(cb as (p: never) => void)
      return () => void set.delete(cb as (p: never) => void)
    },
  }
}
