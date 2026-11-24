/**
 * Runtime jobs (contract step 7 §1): one indexer per folder source, analysis after each scan,
 * and live updates when sources change. The app calls startRuntime only when GG_AUTOSTART=1
 * (Electron sets it; tests don't). Nothing here may crash the server: every failure is caught,
 * logged by name only (no paths, no OS text), and shown as a source state.
 */
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook, Payload } from 'payload'

import { analyzePending, defaultAnalyzers } from '../analysis'
import { createIndexer } from '../indexer'
import { toStorageSource } from '../model/folderSources'
import { createCacheStore, localAdapter } from '../storage'
import { resetSharedFileAccess, sharedFileAccess } from './shared'
import { getRuntime, setRuntime } from './state'
import type { Runtime, SourceEntry } from './state'

export { getRuntimeStatus } from './state'
export type { RuntimeStatus, SourceState, SourceStatus } from './state'

const log = (what: string, e: unknown) => console.error(`[runtime] ${what}:`, e instanceof Error ? e.name : 'unknown error')

async function stopSource(rt: Runtime, id: string): Promise<void> {
  const entry = rt.entries.get(id)
  rt.entries.delete(id)
  await entry?.stop().catch((e) => log('stopping a source', e))
}

/** Starts (or restarts) the indexer for one folder-sources doc. Returns once it is launched, not once it has scanned. */
async function startSource(rt: Runtime, doc: { id: string | number }): Promise<void> {
  const id = String(doc.id)
  await stopSource(rt, id)
  let stopped = false
  const entry: SourceEntry = { status: { id, state: 'starting', pendingAnalysis: 0 }, stop: async () => void (stopped = true) }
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
  entry.stop = async () => {
    stopped = true
    await indexer.stop()
  }

  let analyzing = false
  let again = false
  const analyze = async () => {
    if (!rt.analysis || stopped) return
    if (analyzing) {
      again = true
      return
    }
    analyzing = true
    try {
      do {
        again = false
        const { totalDocs } = await rt.payload.count({
          collection: 'files',
          where: { and: [{ sourceId: { equals: id } }, { status: { equals: 'present' } }, { class: { not_equals: 'code' } }] },
        })
        status.pendingAnalysis = totalDocs
        await analyzePending(rt.analysis, { sourceId: id })
      } while (again && !stopped)
    } catch (e) {
      log('analysis', e)
    } finally {
      status.pendingAnalysis = 0
      analyzing = false
    }
  }

  indexer.on('reconciled', (report) => {
    if (stopped) return
    status.lastReconcile = report
    if (status.state !== 'offline') status.state = 'watching'
    void analyze()
  })
  indexer.on('rootLost', () => {
    if (!stopped) status.state = 'offline'
  })
  indexer.on('rootRestored', () => {
    if (!stopped) status.state = 'starting' // becomes 'watching' after the next scan
  })

  // Not awaited: a slow first scan must not hold up server start-up.
  indexer.start().catch((e) => {
    if (stopped) return
    status.state = 'error'
    log('starting a source', e)
  })
}

/** Starts one indexer per folder source. Safe to call more than once. */
export async function startRuntime(payload: Payload): Promise<void> {
  if (getRuntime()) return
  const rt: Runtime = { payload, entries: new Map() }
  setRuntime(rt) // set first so a second call during start-up is a no-op
  try {
    try {
      rt.analysis = { payload, access: sharedFileAccess(payload), cache: createCacheStore(), analyzers: defaultAnalyzers }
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
  if (rt) await Promise.all([...rt.entries.keys()].map((id) => stopSource(rt, id)))
  await resetSharedFileAccess()
}

/** Attach to the folder-sources collection. They act on the running runtime and do nothing when there is none. */
export const folderSourceHooks: { afterChange: CollectionAfterChangeHook; afterDelete: CollectionAfterDeleteHook } = {
  afterChange: async ({ doc }) => {
    const rt = getRuntime()
    if (rt) {
      try {
        await resetSharedFileAccess() // paths may have changed: remount on next use
        await startSource(rt, doc)
      } catch (e) {
        log('applying a folder source change', e)
      }
    }
    return doc
  },
  afterDelete: async ({ doc }) => {
    const rt = getRuntime()
    if (rt) {
      try {
        await stopSource(rt, String(doc.id))
        await resetSharedFileAccess()
      } catch (e) {
        log('removing a folder source', e)
      }
    }
    return doc
  },
}
