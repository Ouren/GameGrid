/**
 * The indexer: keeps the `files` collection in step with one folder source.
 * Watcher events are only hints. They are debounced, then a full reconcile runs, so correctness
 * never depends on the watcher (docs/areas/file-io.md §4).
 * While started, a follow-up (settle) scan comes a little later:
 *  - each time the watcher becomes ready (at startup, and when a lost root returns): a file that
 *    appeared after the last listing but before then never gets an event;
 *  - after every scan the watcher caused, even one that found nothing: files can land behind its
 *    listing and their events be dropped;
 *  - after any scan that changed the index, until one finds nothing new: that also covers files
 *    deleted before the watcher ever reported them.
 * A follow-up that finds nothing asks for no other, so the scans stop. There is no periodic
 * rescan: after that, a change with no event waits for the next event or an on-demand scan.
 */
import type { Payload } from 'payload'

import { debugLog } from '../runtime/logs'
import { loadIgnoreMatcher } from '../storage'
import type { FolderSource, IgnoreMatcher, MountedRoot, StorageAdapter, WatchHandle } from '../storage'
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

/** Added to the write-finish and debounce times before a settle scan, so the watcher is done first. */
const SETTLE_MARGIN_MS = 500

export function createIndexer(opts: IndexerOptions): Indexer {
  const { payload, adapter, source } = opts
  const debounceMs = opts.debounceMs ?? 300
  const healthIntervalMs = opts.healthIntervalMs ?? 5000
  const writeFinishMs = opts.writeFinishMs ?? 2000
  const watchMode = opts.watchMode ?? 'native'
  const overflowThreshold = opts.overflowThreshold ?? 5000
  // The watcher holds a new file's 'add' for writeFinishMs, and says NOTHING if the file is gone
  // before then. A scan can index such a file, so the settle scan must come after that window.
  const settleMs = writeFinishMs + debounceMs + SETTLE_MARGIN_MS

  let root: MountedRoot | null = null
  let baseline: string | null = null
  let watcher: WatchHandle | null = null
  let watchIgnore: IgnoreMatcher | null = null
  let lost = false
  let hadUnreadable = false
  let started = false
  let abort = new AbortController()
  let queue: Promise<unknown> = Promise.resolve()
  let debounce: NodeJS.Timeout | null = null
  let health: NodeJS.Timeout | null = null
  let followUp: NodeJS.Timeout | null = null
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
    // Not the reason: it can hold an absolute path.
    debugLog('indexer', `source ${source.id}: root lost; marking its files offline`)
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
      debugLog('indexer', `source ${source.id}: root restored`)
      emit('rootRestored', {})
    }
    return true
  }

  async function refreshWatchIgnore(r: MountedRoot) {
    try {
      watchIgnore = await loadIgnoreMatcher(r, source)
    } catch {
      // Keep the previous matcher if rules cannot be read right now.
    }
  }

  async function startWatcher() {
    if (!root || watchMode === 'off' || watcher || !started) return
    const r = root
    await refreshWatchIgnore(r)
    try {
      watcher = await r.watch(
        () => {
          queued++
          if (queued > overflowThreshold) {
            debugLog('indexer', `source ${source.id}: watcher overflow (${queued} events queued); scanning now`)
            emit('overflow', { queued })
            queued = 0
            void run(true)
          } else {
            schedule()
          }
        },
        {
          mode: watchMode,
          pollIntervalMs: opts.pollIntervalMs,
          writeFinishMs,
          exclude: (rel, kind) => watchIgnore?.(rel, kind) ?? false,
          onError: () => schedule(), // a watcher error is just another reason to look at the disk
        },
      )
      armFollowUp() // whatever appeared before the watcher was ready has no event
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
      void run(true)
    }, debounceMs)
    debounce.unref?.()
  }

  async function run(fromWatcher = false): Promise<ReconcileReport> {
    try {
      return await reconcile(false, fromWatcher)
    } catch {
      return emptyReport(1)
    }
  }

  /** (Re)starts the settle timer, so the settle scan comes settleMs after the LAST reason for one. */
  function armFollowUp() {
    if (!started) return
    if (followUp) clearTimeout(followUp)
    debugLog('indexer', `source ${source.id}: follow-up scan in ${settleMs} ms`)
    followUp = setTimeout(() => {
      followUp = null
      reconcile(true).catch(() => undefined) // stopped mid-scan; a lost root is retried by the health check
    }, settleMs)
    followUp.unref?.()
  }

  /**
   * A scan the watcher caused is always followed up; any other only when it found something. A
   * settle scan does not count files it could not read: they are hashed again (and counted as
   * changed) on every scan, and must not loop for ever.
   */
  function scheduleFollowUp(report: ReconcileReport, wasFollowUp: boolean, fromWatcher: boolean) {
    const changed = wasFollowUp ? Math.max(0, report.changed - report.errors) : report.changed
    if (fromWatcher || report.added + report.removed + report.moved + report.restored + changed > 0) armFollowUp()
  }

  /**
   * A follow-up is silent unless it finds something: no progress, and no 'reconciled' for nothing.
   * It can be the scan that does the real work (after a big copy), so progress starts as soon as it
   * sees more files than the index knows; once it has, it always ends with 'reconciled'.
   */
  function reconcile(isFollowUp = false, fromWatcher = false): Promise<ReconcileReport> {
    return serial(async () => {
      if (isFollowUp && (!started || lost)) return emptyReport()
      const wasLost = lost
      if (!(await ensureMounted())) return emptyReport(1)
      let report: ReconcileReport
      let announced = !isFollowUp
      const kind = isFollowUp ? 'follow-up scan' : 'scan'
      debugLog('indexer', `source ${source.id}: ${kind} started`)
      try {
        report = await reconcileRoot({
          payload,
          root: root!,
          signal: abort.signal,
          onProgress: (p) => {
            announced ||= p.filesSeen > (p.filesTotal ?? 0)
            if (announced) emit('progress', p)
          },
          onChanges: (changes) => emit('changes', { changes }),
        })
      } catch (e) {
        debugLog('indexer', `source ${source.id}: ${kind} ${abort.signal.aborted ? 'stopped' : `failed (${(e as Error).name})`}`)
        if (abort.signal.aborted) throw e
        // The root vanished mid-scan (or cannot be read): treat it as lost, not as an empty folder.
        await goLost((e as Error).message)
        return emptyReport(1)
      }
      debugLog(
        'indexer',
        `source ${source.id}: ${kind} ended in ${report.durationMs} ms: ${report.added} added, ${report.changed} changed, ${report.removed} removed, ${report.moved} moved, ${report.restored} restored, ${report.errors} errors${report.guarded ? ', refused by the mass-delete guard' : ''}`,
      )
      const hasUnreadable = (report.unreadableTotal ?? 0) > 0
      const quiet = !announced && report.added + report.changed + report.removed + report.moved + report.restored === 0 && !hasUnreadable && !hadUnreadable
      hadUnreadable = hasUnreadable
      if (!quiet) emit('reconciled', report)
      scheduleFollowUp(report, isFollowUp, fromWatcher)
      if (wasLost) await startWatcher()
      else if (watcher && root) await refreshWatchIgnore(root)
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
    reconcile: () => reconcile(),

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
      if (followUp) clearTimeout(followUp)
      debounce = health = followUp = null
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
      watchIgnore = null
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
