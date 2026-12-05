/**
 * Runtime jobs (contract step 7 §1): one indexer per folder source, analysis after each scan,
 * and live updates when sources change. The app calls startRuntime only when GG_AUTOSTART=1
 * (Electron sets it; tests don't). Nothing here may crash the server: every failure is caught,
 * logged by name only (no paths, no OS text), and shown as a source state.
 */
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook, Payload } from 'payload'

import { defaultAnalyzers } from '../analysis'
import { scheduleProjectMove } from '../audits/projectMove'
import type { Analyzer } from '../analysis/types'
import { debugLog } from './logs'
import { syncSourceDoc } from '../git'
import { createIndexer } from '../indexer'
import { createSourceLifecycle } from './sourceLifecycle'
import { getJobQueue } from '../jobs'
import { toStorageSource } from '../model/folderSources'
import { writesSettled } from '../lib/singleWriter'
import { createCacheStore, localAdapter } from '../storage'
import { publishRuntimeEvent, runtimeSubscriberCount } from './events'
import { resetSharedFileAccess, sharedFileAccess } from './shared'
import { getRuntime, setRuntime } from './state'
import type { Runtime, SourceEntry } from './state'

export { getRuntimeStatus, rescanSource } from './state'
export type { RuntimeStatus, SourcePhase, SourceState, SourceStatus } from './state'
export { publishRuntimeEvent, runtimeSubscriberCount, subscribeRuntimeEvents } from './events'
export type { RuntimeEvent, RuntimeEventName } from './events'

export { MAX_PER_FILE_EVENTS } from './sourceLifecycle'

/** One count for all sources on globalThis so Next.js route/server bundle splits never repeat a revision. */
const G = globalThis as unknown as { __ggRevisions?: number }
const bumpRevision = (): number => {
  G.__ggRevisions = (G.__ggRevisions ?? 0) + 1
  return G.__ggRevisions
}

const log = (what: string, e: unknown) => console.error(`[runtime] ${what}:`, e instanceof Error ? e.name : 'unknown error')

/**
 * One debug line per analysis of one file: analyzer, time and outcome. A failure is named by error
 * name and code only: messages can hold absolute paths or pieces of the file.
 */
export function withDebugTiming(analyzer: Analyzer): Analyzer {
  return {
    ...analyzer,
    accepts: (file) => analyzer.accepts(file),
    analyze: async (input) => {
      const startedAt = Date.now()
      const line = (outcome: string) =>
        debugLog('analysis', () => `${analyzer.id} file ${input.file.id} ${JSON.stringify(input.file.relPath)}: ${outcome} after ${Date.now() - startedAt} ms`)
      try {
        const result = await analyzer.analyze(input)
        line('ok')
        return result
      } catch (e) {
        const code = (e as NodeJS.ErrnoException | undefined)?.code
        line(`error ${e instanceof Error ? e.name : 'unknown'}${typeof code === 'string' ? ` ${code}` : ''}`)
        throw e
      }
    },
  }
}

async function stopSource(rt: Runtime, id: string): Promise<void> {
  const entry = rt.entries.get(id)
  rt.entries.delete(id)
  await entry?.stop().catch((e) => log('stopping a source', e))
}

/** Stops one folder source's watcher and active scan (waiting for shutdown) and drops cached mounts. */
export async function stopFolderSource(id: string | number): Promise<void> {
  const rt = getRuntime()
  if (rt) {
    await rt.sourceChanges
    if (getRuntime() === rt) await stopSource(rt, String(id))
  }
  await resetSharedFileAccess()
}

/** Starts (or restarts) the indexer for one folder-sources doc. Returns once it is launched, not once it has scanned. */
async function startSource(rt: Runtime, doc: { id: string | number }): Promise<void> {
  const id = String(doc.id)
  await stopSource(rt, id)
  const entry: SourceEntry = { status: { id, state: 'starting', revision: 0, pendingAnalysis: 0, phase: 'idle', filesSeen: 0, filesTotal: null, analysisDone: 0, analysisTotal: 0, git: { repo: false } }, stop: async () => {} }
  rt.entries.set(id, entry)
  const status = entry.status

  let source
  try {
    source = toStorageSource(doc as Parameters<typeof toStorageSource>[0])
  } catch (e) {
    status.state = 'error'
    log('a folder source has invalid settings', e)
    return
  }

  const indexer = createIndexer({ payload: rt.payload, adapter: localAdapter, source, watchMode: 'native' })
  entry.indexer = indexer
  const lifecycle = createSourceLifecycle({
    sourceId: id,
    payload: rt.payload,
    doc: doc as Parameters<typeof syncSourceDoc>[1],
    indexer,
    status,
    publish: publishRuntimeEvent,
    log,
    nextRevision: bumpRevision,
    analysis: () => rt.analysis,
  })
  entry.stop = () => lifecycle.stop()
  lifecycle.start()
}

/** Starts one indexer per folder source. Safe to call more than once. */
export async function startRuntime(payload: Payload): Promise<void> {
  if (getRuntime()) return
  const rt: Runtime = { payload, entries: new Map() }
  setRuntime(rt) // set first so a second call during start-up is a no-op
  // Counts only: how busy the background queue is (never file names or paths). Skip work when no client
  // is subscribed or nothing changed since the last broadcast.
  let lastQueueSig = ''
  rt.stopQueueFeed = getJobQueue().subscribe((q) => {
    if (runtimeSubscriberCount() === 0) return
    const sig = `${q.queued}|${q.running}|${q.paused ? 1 : 0}`
    if (sig === lastQueueSig) return
    lastQueueSig = sig
    publishRuntimeEvent({ name: 'queueStatus', data: { sourceId: '*', queued: q.queued, running: q.running, paused: q.paused } })
  })
  try {
    try {
      rt.analysis = { payload, access: sharedFileAccess(payload), cache: createCacheStore(), analyzers: defaultAnalyzers.map(withDebugTiming) }
    } catch (e) {
      log('no cache folder (set GG_CACHE_DIR); files are indexed but not analyzed', e)
    }
    const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0 })
    for (const doc of sources.docs) await startSource(rt, doc)
  } catch (e) {
    log('start-up', e)
  }
}

/** Stops every indexer and releases cached mounts. For shutdown and tests. */
export async function stopRuntime(): Promise<void> {
  const rt = getRuntime()
  setRuntime(undefined)
  rt?.stopQueueFeed?.()
  await rt?.sourceChanges // a change being applied may still be launching an indexer
  if (rt) await Promise.all([...rt.entries.keys()].map((id) => stopSource(rt, id)))
  await resetSharedFileAccess()
}

/**
 * Applies a saved or deleted folder source AFTER the transaction that changed it has finished.
 * A collection hook runs inside that transaction, and stopping an indexer waits for its scan, which
 * may itself be waiting to write: doing it inside the hook deadlocked. The stored row decides what
 * happens, so a save that was rolled back applies what is really there. Changes apply in order.
 */
function scheduleSourceChange(rt: Runtime, id: string | number): void {
  rt.sourceChanges = (rt.sourceChanges ?? Promise.resolve())
    .then(async () => {
      await writesSettled((rt.payload.db as unknown as { client?: unknown }).client)
      if (getRuntime() !== rt) return
      await resetSharedFileAccess() // paths may have changed: remount on next use
      const doc = await rt.payload.findByID({ collection: 'folder-sources', id, depth: 0, disableErrors: true })
      if (getRuntime() !== rt) return
      if (doc) await startSource(rt, doc)
      else await stopSource(rt, String(id))
    })
    .catch((e) => log('applying a folder source change', e))
}

/** Resolves once every folder-source change saved so far has been applied. For tests and shutdown. */
export async function sourceChangesSettled(): Promise<void> {
  await getRuntime()?.sourceChanges
}

/** Attach to the folder-sources collection. They act on the running runtime and do nothing when there is none. */
export const folderSourceHooks: { afterChange: CollectionAfterChangeHook; afterDelete: CollectionAfterDeleteHook } = {
  afterChange: async ({ doc, previousDoc, operation, req }) => {
    if (operation === 'update') {
      const projectOf = (v: unknown): string | null => {
        const id = v && typeof v === 'object' ? (v as { id?: string | number }).id : v
        return id === undefined || id === null || id === '' ? null : String(id)
      }
      const [before, after] = [projectOf(previousDoc?.project), projectOf(doc.project)]
      // Applies with or without a running runtime.
      if (before !== after) scheduleProjectMove(req.payload, doc.id, [before, after].filter((p) => p !== null))
    }
    const rt = getRuntime()
    if (rt) scheduleSourceChange(rt, doc.id)
    return doc
  },
  afterDelete: async ({ doc }) => {
    const rt = getRuntime()
    if (rt) scheduleSourceChange(rt, doc.id)
    return doc
  },
}
