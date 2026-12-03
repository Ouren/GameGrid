/**
 * Runtime jobs (contract step 7 §1): one indexer per folder source, analysis after each scan,
 * and live updates when sources change. The app calls startRuntime only when GG_AUTOSTART=1
 * (Electron sets it; tests don't). Nothing here may crash the server: every failure is caught,
 * logged by name only (no paths, no OS text), and shown as a source state.
 */
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook, Payload } from 'payload'

import { defaultAnalyzers } from '../analysis'
import { scheduleProjectMove } from '../audits/projectMove'
import { runAfterScan } from '../audits/run'
import type { Analyzer } from '../analysis/types'
import { debugLog } from './logs'
import { syncSourceDoc } from '../git'
import { createIndexer } from '../indexer'
import { linkExports } from '../indexer/exportLinks'
import { announceNaming, namingPass } from '../naming/pass'
import { createArrivedResolver, createRelinkScheduler, needsFullRelink } from './relink'
import { getJobQueue } from '../jobs'
import { enqueueAnalysisPending, enqueueRetire } from '../jobs/analysis'
import { isCodeFile } from '../lib/codeFiles'
import { invalidateAnalyses, noteInvalidation, SUPERSEDED } from '../analysis/runner'
import type { JobHandle } from '../jobs'
import { toStorageSource } from '../model/folderSources'
import { writesSettled } from '../lib/singleWriter'
import { createCacheStore, localAdapter } from '../storage'
import { publishRuntimeEvent } from './events'
import type { RuntimeEventName } from './events'
import { resetSharedFileAccess, sharedFileAccess } from './shared'
import { getRuntime, setRuntime } from './state'
import type { Runtime, SourceEntry } from './state'

export { getRuntimeStatus, rescanSource } from './state'
export type { RuntimeStatus, SourcePhase, SourceState, SourceStatus } from './state'
export { publishRuntimeEvent, runtimeSubscriberCount, subscribeRuntimeEvents } from './events'
export type { RuntimeEvent, RuntimeEventName } from './events'

/** More changes than this in one scan are announced as one summary event; the client refetches. */
export const MAX_PER_FILE_EVENTS = 200

/** One count for all sources, so that a restarted source never repeats a number its earlier run used. */
let revisions = 0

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

/** Starts (or restarts) the indexer for one folder-sources doc. Returns once it is launched, not once it has scanned. */
async function startSource(rt: Runtime, doc: { id: string | number }): Promise<void> {
  const id = String(doc.id)
  await stopSource(rt, id)
  let stopped = false
  const entry: SourceEntry = { status: { id, state: 'starting', revision: 0, pendingAnalysis: 0, phase: 'idle', filesSeen: 0, filesTotal: null, analysisDone: 0, analysisTotal: 0, git: { repo: false } }, stop: async () => void (stopped = true) }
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
  const linkAbort = new AbortController()
  // Files that appeared, came back or moved since the last link step: references may now resolve to them.
  const arrived = new Set<string>()
  let relinkDue = true // the first scan always looks; later ones only when something changed
  let invalidation: Promise<void> = Promise.resolve()
  let linking: Promise<void> | null = null
  let linkAgain = false
  entry.stop = async () => {
    stopped = true
    linkAbort.abort()
    for (const h of outstanding) h.cancel()
    await indexer.stop()
    await linking
    await naming
  }

  const publishStatus = () =>
    publishRuntimeEvent({
      name: 'sourceStatus',
      data: { sourceId: id, state: status.state, phase: status.phase, pendingAnalysis: status.pendingAnalysis },
    })

  const outstanding = new Set<JobHandle<unknown>>()
  let analyzing = false
  let again = false
  // A pass over the whole source costs a job per file, so it runs only when something may need it:
  // on the first scan, after the root returns, and after a scan that found new content or names.
  // Otherwise only what failed is tried again.
  let fullPassDue = true
  const failedAnalyses = new Set<string>()
  const analyze = async () => {
    const deps = rt.analysis
    if (!deps || stopped) return
    await invalidation // a moved project file makes what was built from its folder stale first
    if (analyzing) {
      again = true
      return
    }
    analyzing = true
    try {
      do {
        again = false
        await invalidation // a rerun because a result was superseded must see the marking, too
        const ids = fullPassDue ? undefined : [...failedAnalyses]
        if (ids?.length === 0) break
        fullPassDue = false
        failedAnalyses.clear()
        // The job queue decides when each file runs (visible items first, CPU limits, pauses).
        const handles = await enqueueAnalysisPending(deps, { sourceId: id, ids })
        if (stopped) {
          for (const h of handles) h.cancel()
          break
        }
        status.phase = 'analyzing'
        status.analysisDone = 0
        status.analysisTotal = handles.length
        status.pendingAnalysis = handles.length
        publishStatus()
        await Promise.allSettled(
          handles.map((h) => {
            outstanding.add(h)
            const finished = () => {
              outstanding.delete(h)
              status.analysisDone++
              status.pendingAnalysis = Math.max(0, handles.length - status.analysisDone)
            }
            return h.promise.then(
              (report) => {
                finished()
                const { ran, failed, removed } = (report ?? {}) as { ran?: string[]; failed?: { error?: string }[]; removed?: string[] }
                if (failed?.length) failedAnalyses.add(h.key)
                // A result dropped because the file or its project changed meanwhile: run again right after this pass.
                if (failed?.some((f) => f.error === SUPERSEDED)) again = true
                // A removal changes what an open page shows as much as a new result does.
                if (ran?.length || removed?.length) publishRuntimeEvent({ name: 'analysisDone', data: { sourceId: id, fileId: /^\d+$/.test(h.key) ? Number(h.key) : h.key } })
              },
              () => {
                finished() // a failed or cancelled analysis is not fatal here
                failedAnalyses.add(h.key)
              },
            )
          }),
        )
      } while (again && !stopped)
    } catch (e) {
      fullPassDue = true // which files were reached is unknown
      log('analysis', e)
    } finally {
      status.pendingAnalysis = 0
      analyzing = false
      if (!stopped) {
        status.phase = 'idle'
        publishStatus()
      }
    }
  }

  /** Git scan at the lowest priority, in its own lane so it never delays analysis. */
  const syncGit = () => {
    if (stopped) return
    const handle = getJobQueue().enqueue('git-poll', { key: `git:${id}`, priority: 2 }, async () => {
      if (stopped) return
      const results = await syncSourceDoc(rt.payload, doc as Parameters<typeof syncSourceDoc>[1])
      status.git = {
        repo: results.length > 0,
        lastScanAt: new Date().toISOString(),
        ...(results.some((r) => r.error)
          ? { error: 'a repository could not be read' }
          : results.some((r) => r.timedOut)
            ? { error: 'a repository history was only partly read (time limit)' }
            : {}),
      }
      if (!stopped) publishStatus() // the repository list on /sources reloads
    })
    outstanding.add(handle)
    handle.promise.then(
      () => outstanding.delete(handle),
      () => outstanding.delete(handle),
    )
  }

  const scheduleRelink = createRelinkScheduler({
    payload: rt.payload,
    sourceId: id,
    isStopped: () => stopped,
    onRelinked: (count) => publishRuntimeEvent({ name: 'fileChanged', data: { sourceId: id, overflow: true, count } }),
    log,
    outstanding,
    // A full pass covers the files that had arrived when that pass started (not those of a rerun queued
    // behind it), unless it ran out of budget or failed: then the targeted pass takes them.
    onStart: () => [...arrived],
    onDone: (r, started) => {
      if (!r.truncated) for (const a of started as string[]) arrived.delete(a)
      else scheduleArrived()
    },
    onFailed: () => scheduleArrived(),
  })
  const scheduleArrived = createArrivedResolver({
    payload: rt.payload,
    sourceId: id,
    arrived,
    isStopped: () => stopped,
    onRelinked: (count) => publishRuntimeEvent({ name: 'fileChanged', data: { sourceId: id, overflow: true, count } }),
    log,
    outstanding,
  })

  /** Export-to-authoring links, after each scan. One run at a time; a scan during it asks for another. */
  const link = () => {
    if (stopped) return
    if (linking) {
      linkAgain = true
      return
    }
    linking = (async () => {
      try {
        do {
          linkAgain = false
          const { updated } = await linkExports(rt.payload, id, { signal: linkAbort.signal })
          // Open file pages and the stale filter refetch.
          if (updated && !stopped) publishRuntimeEvent({ name: 'fileChanged', data: { sourceId: id, overflow: true, count: updated } })
          if (stopped) break
          if (relinkDue) {
            // The full pass looks at what the arrived files could resolve, too: no separate pass for them.
            relinkDue = false
            scheduleRelink()
          } else {
            // What may now resolve to the files that arrived: targeted, in the background, not a pass over every row.
            scheduleArrived()
          }
        } while (linkAgain && !stopped)
      } catch (e) {
        if (!stopped) log('linking exports', e)
      } finally {
        linking = null
      }
    })()
  }

  /**
   * The naming check, after each scan: the files that changed, or all of them when the schema did
   * (a change to .gamegrid/naming.json is itself a changed file, so it is noticed here). One run
   * at a time.
   */
  const changedFiles = new Set<string | number>()
  let namingHash: string | undefined
  let naming: Promise<void> | null = null
  let namingAgain = false
  // Each run has its own job key: one already running must not swallow the next.
  let namingRuns = 0
  const checkNaming = () => {
    if (stopped) return
    if (naming) {
      namingAgain = true
      return
    }
    naming = (async () => {
      try {
        do {
          namingAgain = false
          const fileIds = [...changedFiles]
          changedFiles.clear()
          // A background job: it waits while the user is busy, and stopping the source cancels it.
          const job = getJobQueue().enqueue('audit', { key: `naming:${id}:scan:${++namingRuns}`, priority: 2 }, ({ signal }) =>
            namingPass(rt.payload, id, { signal, ...(namingHash ? { fileIds, ifSchemaHash: namingHash } : {}) }),
          )
          outstanding.add(job)
          const report = await job.promise.finally(() => outstanding.delete(job))
          namingHash = report.schemaHash
          if (!stopped) announceNaming(id, report)
        } while (namingAgain && !stopped)
      } catch (e) {
        namingHash = undefined // look at everything next time
        if (!stopped) log('checking names', e)
      } finally {
        naming = null
      }
    })()
  }

  indexer.on('progress', (p) => {
    if (stopped) return
    const first = status.phase !== 'scanning'
    status.phase = 'scanning'
    status.filesSeen = p.filesSeen
    status.filesTotal = p.filesTotal
    if (first) publishStatus()
  })
  indexer.on('changes', ({ changes }) => {
    if (stopped) return
    for (const c of changes) {
      changedFiles.add(c.fileId)
      if (c.type !== 'removed' && c.type !== 'changed') arrived.add(String(c.fileId))
    }
    // A file that is gone, or now has a code name, is not a source of references or keys any more: the analysis
    // pass only walks present non-code files, so this is the one place that retires what it wrote.
    if (rt.analysis) {
      for (const c of changes) {
        if (c.type !== 'removed' && !(c.type === 'moved' && isCodeFile(c.relPath))) continue
        const job = enqueueRetire(rt.analysis, c.fileId, { priority: 2 })
        outstanding.add(job)
        void job.promise.catch(() => undefined).finally(() => outstanding.delete(job))
      }
    }
    // A project file that appeared, went, or moved changes the paths its scenes' references are built from.
    if (rt.analysis && changes.some((c) => c.type !== 'changed' && [c.relPath, c.fromPath].some((q) => q !== undefined && isProjectFile(q)))) {
      const deps = rt.analysis
      fullPassDue = true // now, so that the scan's end starts the pass; analyze() first waits for the marking
      // Only what is built from these project folders (where a project file was, and where it is now).
      const folders = [...new Set(changes.flatMap((c) => [c.relPath, c.fromPath]).filter((q): q is string => q !== undefined && isProjectFile(q)).map(folderOf))]
      noteInvalidation(id, folders) // at once: a job already running must not store what it read before this
      invalidation = invalidation
        .then(async () => {
          for (const [analyzer, exts] of PROJECT_SCOPED) await invalidateAnalyses(deps, { sourceId: id, analyzer, exts, folders })
        })
        .catch((e) => {
          fullPassDue = true
          log('marking analyses out of date', e)
        })
    }
    const kind: Record<string, RuntimeEventName> = { added: 'fileAdded', restored: 'fileChanged', changed: 'fileChanged', removed: 'fileRemoved', moved: 'fileMoved' }
    if (changes.length > MAX_PER_FILE_EVENTS) {
      // A big scan: one summary per kind instead of thousands of events. The client refetches.
      const counts: Record<string, number> = {}
      for (const c of changes) counts[kind[c.type]] = (counts[kind[c.type]] ?? 0) + 1
      for (const [name, count] of Object.entries(counts)) {
        publishRuntimeEvent({ name: name as RuntimeEventName, data: { sourceId: id, overflow: true, count } })
      }
      return
    }
    for (const c of changes) {
      publishRuntimeEvent({
        name: kind[c.type],
        data: { sourceId: id, fileId: c.fileId, relPath: c.relPath, ...(c.fromPath ? { fromPath: c.fromPath } : {}) },
      })
    }
  })
  indexer.on('reconciled', (report) => {
    if (stopped) return
    if (report.added + report.changed + report.removed + report.moved + report.restored > 0) {
      status.revision = ++revisions
      runAfterScan(rt.payload, id).catch((e) => log('starting the after-scan audits', e))
    }
    status.lastReconcile = report
    if (status.state !== 'offline') status.state = 'watching'
    status.phase = 'idle'
    publishStatus()
    // Moved counts: a new name can make a different analyzer accept the file.
    if (report.added + report.changed + report.moved + report.restored > 0) fullPassDue = true
    if (needsFullRelink(report)) relinkDue = true // an edit alone is covered by the targeted pass
    if (fullPassDue || failedAnalyses.size) void analyze()
    link()
    checkNaming()
    syncGit()
  })
  indexer.on('rootLost', () => {
    if (!stopped) {
      status.state = 'offline'
      status.phase = 'idle'
      publishStatus()
    }
  })
  indexer.on('rootRestored', () => {
    if (stopped) return
    fullPassDue = true
    status.state = 'starting' // becomes 'watching' after the next scan
  })

  // Not awaited: a slow first scan must not hold up server start-up.
  indexer.start().catch((e) => {
    if (stopped) return
    status.state = 'error'
    log('starting a source', e)
  })
}

/** What a Godot project file's place changes: the analyzers that scope uids and `res://` paths to its folder. */
const PROJECT_SCOPED: readonly (readonly [string, readonly string[]])[] = [
  ['godot', ['tscn', 'tres']],
  ['godot-sidecar', ['uid', 'import']],
]

/** A Godot project file: a move of it changes the paths that scenes below it refer to. */
/** The folder of a path, without a trailing slash; '' for the source's root. */
const folderOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf('/')))

const isProjectFile = (relPath: string): boolean => relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase() === 'project.godot'

/** Starts one indexer per folder source. Safe to call more than once. */
export async function startRuntime(payload: Payload): Promise<void> {
  if (getRuntime()) return
  const rt: Runtime = { payload, entries: new Map() }
  setRuntime(rt) // set first so a second call during start-up is a no-op
  // Counts only: how busy the background queue is (never file names or paths).
  rt.stopQueueFeed = getJobQueue().subscribe((q) =>
    publishRuntimeEvent({ name: 'queueStatus', data: { sourceId: '*', queued: q.queued, running: q.running, paused: q.paused } }),
  )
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
