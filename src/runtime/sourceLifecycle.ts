/**
 * The lifecycle of one folder source: what happens after each scan, in what order, and how it stops.
 * The step order is the behaviour (scan -> changes -> retire -> invalidate -> analyse -> link ->
 * relink/arrived -> naming -> git), and every recent race sat in it. It lives here, as one unit that
 * owns all of the source's mutable state, with its seams injected: the indexer, the job queue, the
 * step functions (ports), the event sink and the status object. Nothing here touches Payload,
 * storage or Electron itself; the ports do.
 *
 * Keep the declaration order of calls in the 'reconciled' handler: analyze() runs synchronously up
 * to its first await before link() starts. Handlers must stay synchronous (the indexer does not
 * await listeners).
 */
import type { Payload } from 'payload'

import { companionDependentAnalyzers, defaultAnalyzers, projectScopedAnalyzers } from '../analysis'
import type { AnalysisDeps } from '../analysis/types'
import { invalidateAnalyses, noteInvalidation, SUPERSEDED } from '../analysis/runner'
import { runAfterScan } from '../audits/run'
import { syncSourceDoc } from '../git'
import type { Indexer } from '../indexer'
import { linkExports } from '../indexer/exportLinks'
import { getJobQueue } from '../jobs'
import type { JobHandle, JobQueue } from '../jobs'
import { enqueueAnalysisPending, enqueueRetire } from '../jobs/analysis'
import { isCodeFile } from '../lib/codeFiles'
import { matchProjectRoot, type EngineName } from '../lib/engineFiles'
import { relinkUnresolved, resolveWaitingOn } from '../model/references'
import { announceNaming, namingPass } from '../naming/pass'
import { sourceStatusEventData, type RuntimeEvent, type RuntimeEventName } from './events'
import { enqueueGameMakerRoomThumbnails } from './gmThumbnail'
import { resetPosterSweep } from './posters'
import { createArrivedResolver, createRelinkScheduler, needsFullRelink } from './relink'
import type { SourceStatus } from './state'

/** More changes than this in one scan are announced as one summary event; the client refetches. */
export const MAX_PER_FILE_EVENTS = 200

/** The part of Indexer the lifecycle uses. createIndexer(...) satisfies it; tests pass a scripted emitter. */
export type LifecycleIndexer = Pick<Indexer, 'start' | 'stop' | 'on'>

/** The step functions of the lifecycle. Each defaults to the real one. */
export interface LifecyclePorts {
  enqueueAnalysisPending: typeof enqueueAnalysisPending
  enqueueRetire: typeof enqueueRetire
  invalidateAnalyses: typeof invalidateAnalyses
  noteInvalidation: typeof noteInvalidation
  linkExports: typeof linkExports
  relinkUnresolved: NonNullable<Parameters<typeof createRelinkScheduler>[0]['relink']>
  resolveWaitingOn: typeof resolveWaitingOn
  namingPass: typeof namingPass
  announceNaming: typeof announceNaming
  syncSourceDoc: typeof syncSourceDoc
  runAfterScan: typeof runAfterScan
}

const realPorts: LifecyclePorts = {
  enqueueAnalysisPending,
  enqueueRetire,
  invalidateAnalyses,
  noteInvalidation,
  linkExports,
  relinkUnresolved: (payload, opts) => relinkUnresolved(payload, opts),
  resolveWaitingOn,
  namingPass,
  announceNaming,
  syncSourceDoc,
  runAfterScan,
}

export interface SourceLifecycleOptions {
  /** The source id as a string. Every job key, event and port call uses it. */
  sourceId: string
  /** Passed through to ports only; the lifecycle never calls it itself. */
  payload: Payload
  /** The source doc, passed through to ports.syncSourceDoc unchanged. */
  doc: Parameters<typeof syncSourceDoc>[1]
  indexer: LifecycleIndexer
  /** Mutated in place: the caller keeps the same object (rescanSource and getRuntimeStatus read it). */
  status: SourceStatus
  /** Undefined: getJobQueue() is looked up at each use (a reset of the global queue must be followed). */
  queue?: JobQueue
  publish: (e: RuntimeEvent) => void
  log: (what: string, e: unknown) => void
  /** The one shared counter, so a restarted source never repeats a number. Called only for a scan that changed something. */
  nextRevision: () => number
  /** Read at each use: undefined means no analysis (the scan only). */
  analysis: () => AnalysisDeps | undefined
  ports?: Partial<LifecyclePorts>
  maxPerFileEvents?: number
}

export interface SourceLifecycle {
  readonly status: SourceStatus
  /** Registers the indexer listeners and starts it without awaiting the first scan. Call once. */
  start(): void
  /** Marks a full analysis pass due and starts it if the source is running. */
  reanalyze(): void
  /** Cancels what is outstanding and waits for the indexer, the running link step and the naming run. Idempotent. */
  stop(): Promise<void>
}

/** Above this many changed files in one scan, a paginated full pass is cheaper than an explicit id list. */
const MAX_INCREMENTAL_ANALYSIS = 500
const extOfPath = (relPath: string): string => {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export function createSourceLifecycle(options: SourceLifecycleOptions): SourceLifecycle {
  const { sourceId: id, payload, doc, indexer, status, publish, log, nextRevision, analysis } = options
  const ports: LifecyclePorts = { ...realPorts, ...options.ports }
  const maxPerFileEvents = options.maxPerFileEvents ?? MAX_PER_FILE_EVENTS
  /** Resolved at each use, never stored: resetJobQueue() swaps the global queue. */
  const queue = (): JobQueue => options.queue ?? getJobQueue()
  /** Handed to ports and schedulers only when injected; they fall back to the global queue themselves. */
  const injected = options.queue ? { queue: options.queue } : {}

  let stopped = false
  const linkAbort = new AbortController()
  // Files that appeared, came back or moved since the last link step: references may now resolve to them.
  const arrived = new Set<string>()
  let relinkDue = true // the first scan always looks; later ones only when something changed
  let invalidation: Promise<void> = Promise.resolve()
  let linking: Promise<void> | null = null
  let linkAgain = false
  const outstanding = new Set<JobHandle<unknown>>()
  let analyzing = false
  let again = false
  // A pass over the whole source costs a job per file, so it runs only when needed: on the first
  // scan, after the root returns, when a project/companion file moves, or on huge scans. Normal
  // incremental edits only queue the files that changed (plus any that failed earlier).
  let fullPassDue = true
  let sawChanges = false
  const pendingAnalysis = new Set<string>()
  const failedAnalyses = new Set<string>()
  const changedFiles = new Set<string | number>()
  let namingHash: string | undefined
  let naming: Promise<void> | null = null
  let namingAgain = false
  // Each run has its own job key: one already running must not swallow the next.
  let namingRuns = 0

  const publishStatus = () =>
    publish({
      name: 'sourceStatus',
      data: sourceStatusEventData(id, status),
    })

  const analyze = async () => {
    const deps = analysis()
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
        const ids = fullPassDue ? undefined : [...new Set([...pendingAnalysis, ...failedAnalyses])]
        if (ids?.length === 0) break
        const wasFullPass = fullPassDue
        fullPassDue = false
        pendingAnalysis.clear()
        failedAnalyses.clear()
        let hadChanges = false
        let gmRan = false
        // The job queue decides when each file runs (visible items first, CPU limits, pauses).
        const handles = await ports.enqueueAnalysisPending(deps, { sourceId: id, ids, ...injected })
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
                if (ran?.length || removed?.length) {
                  hadChanges = true
                  if (ran?.includes('gamemaker')) gmRan = true
                  publish({ name: 'analysisDone', data: { sourceId: id, fileId: /^\d+$/.test(h.key) ? Number(h.key) : h.key } })
                }
              },
              () => {
                finished() // a failed or cancelled analysis is not fatal here
                failedAnalyses.add(h.key)
              },
            )
          }),
        )
        if (!stopped && hadChanges) resetPosterSweep()
        if (!stopped && (wasFullPass || gmRan)) {
          void enqueueGameMakerRoomThumbnails(deps, { sourceId: id, ...injected, publish })
            .then((roomHandles) => {
              if (stopped) {
                for (const h of roomHandles) h.cancel()
                return
              }
              for (const h of roomHandles) {
                outstanding.add(h)
                void h.promise.catch(() => undefined).finally(() => outstanding.delete(h))
              }
            })
            .catch((e) => log('gamemaker room thumbnails', e))
        }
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
    const handle = queue().enqueue('git-poll', { key: `git:${id}`, priority: 2 }, async () => {
      if (stopped) return
      const results = await ports.syncSourceDoc(payload, doc)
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

  const onRelinked = (count: number) => publish({ name: 'fileChanged', data: { sourceId: id, overflow: true, count } })
  const scheduleRelink = createRelinkScheduler({
    payload,
    sourceId: id,
    isStopped: () => stopped,
    onRelinked,
    log,
    outstanding,
    relink: ports.relinkUnresolved,
    ...injected,
  })
  const scheduleArrived = createArrivedResolver({
    payload,
    sourceId: id,
    arrived,
    isStopped: () => stopped,
    onRelinked,
    log,
    outstanding,
    resolve: ports.resolveWaitingOn,
    ...injected,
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
          const { updated } = await ports.linkExports(payload, id, { signal: linkAbort.signal })
          // Open file pages and the stale filter refetch.
          if (updated && !stopped) publish({ name: 'fileChanged', data: { sourceId: id, overflow: true, count: updated } })
          if (stopped) break
          // The full pass only visits rows with no target or a gone one (and resumes from saved cursors); the
          // arrived files can also change rows that already point at a present file (a reference resolved by
          // case moves to the exact file). So the targeted pass always runs for the arrived ids, pass or not.
          if (relinkDue) {
            relinkDue = false
            scheduleRelink()
          }
          scheduleArrived()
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
          const job = queue().enqueue('audit', { key: `naming:${id}:scan:${++namingRuns}`, priority: 2 }, ({ signal }) =>
            ports.namingPass(payload, id, { signal, ...(namingHash ? { fileIds, ifSchemaHash: namingHash } : {}) }),
          )
          outstanding.add(job)
          const report = await job.promise.finally(() => outstanding.delete(job))
          namingHash = report.schemaHash
          if (!stopped) ports.announceNaming(id, report)
        } while (namingAgain && !stopped)
      } catch (e) {
        namingHash = undefined // look at everything next time
        if (!stopped) log('checking names', e)
      } finally {
        naming = null
      }
    })()
  }

  return {
    status,
    start() {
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
        sawChanges = true
        for (const c of changes) {
          changedFiles.add(c.fileId)
          if (c.type !== 'removed' && c.type !== 'changed') arrived.add(String(c.fileId))
          if (c.type !== 'removed' && !isCodeFile(c.relPath)) pendingAnalysis.add(String(c.fileId))
        }
        if (pendingAnalysis.size > MAX_INCREMENTAL_ANALYSIS) {
          fullPassDue = true
          pendingAnalysis.clear()
        }
        const deps = analysis()
        // A file that is gone, or now has a code name, is not a source of references or keys any more: the analysis
        // pass only walks present non-code files, so this is the one place that retires what it wrote.
        if (deps) {
          for (const c of changes) {
            if (c.type !== 'removed' && !(c.type === 'moved' && isCodeFile(c.relPath))) continue
            const job = ports.enqueueRetire(deps, c.fileId, { priority: 2, ...injected })
            outstanding.add(job)
            void job.promise.catch(() => undefined).finally(() => outstanding.delete(job))
          }
          const analyzers = deps.analyzers ?? defaultAnalyzers
          // Separated triggers:
          // 1) Marker-move: a project root marker appeared, went, or moved (editing its contents does not move roots).
          const markerRoots = new Map<EngineName, Set<string>>()
          // 2) Companion-changed: a companion file (e.g. .mtl) was edited, added, moved, or removed.
          const companionTargets = new Map<string, { analyzer: string; exts: readonly string[] }>()
          for (const c of changes) {
            if (c.type !== 'changed') {
              for (const p of [c.relPath, c.fromPath]) {
                if (p === undefined) continue
                const m = matchProjectRoot(p)
                if (!m) continue
                let roots = markerRoots.get(m.engine)
                if (!roots) markerRoots.set(m.engine, (roots = new Set()))
                roots.add(m.root)
              }
            }
            for (const p of [c.relPath, c.fromPath]) {
              if (p === undefined) continue
              for (const dep of companionDependentAnalyzers(extOfPath(p), analyzers)) {
                companionTargets.set(dep.analyzer, dep)
              }
            }
          }
          const tasks: { analyzer: string; exts: readonly string[]; folders: string[] }[] = []
          const noteFolders: string[] = []
          for (const [engine, rootSet] of markerRoots) {
            const scoped = projectScopedAnalyzers(engine, analyzers)
            if (!scoped.length) continue
            const folders = [...rootSet]
            noteFolders.push(...folders)
            for (const t of scoped) tasks.push({ analyzer: t.analyzer, exts: t.exts, folders })
          }
          for (const t of companionTargets.values()) {
            noteFolders.push('')
            tasks.push({ analyzer: t.analyzer, exts: t.exts, folders: [''] })
          }
          if (tasks.length > 0) {
            fullPassDue = true // now, so that the scan's end starts the pass; analyze() first waits for the marking
            const foldersToNote = noteFolders.includes('') ? [''] : [...new Set(noteFolders)]
            ports.noteInvalidation(id, foldersToNote) // at once: a job already running must not store what it read before this
            invalidation = invalidation
              .then(async () => {
                for (const task of tasks) await ports.invalidateAnalyses(deps, { sourceId: id, ...task })
              })
              .catch((e) => {
                fullPassDue = true
                log('marking analyses out of date', e)
              })
          }
        }
        const kind: Record<string, RuntimeEventName> = { added: 'fileAdded', restored: 'fileChanged', changed: 'fileChanged', removed: 'fileRemoved', moved: 'fileMoved' }
        if (changes.length > maxPerFileEvents) {
          // A big scan: one summary per kind instead of thousands of events. The client refetches.
          const counts: Record<string, number> = {}
          for (const c of changes) counts[kind[c.type]] = (counts[kind[c.type]] ?? 0) + 1
          for (const [name, count] of Object.entries(counts)) {
            publish({ name: name as RuntimeEventName, data: { sourceId: id, overflow: true, count } })
          }
          return
        }
        for (const c of changes) {
          publish({
            name: kind[c.type],
            data: { sourceId: id, fileId: c.fileId, relPath: c.relPath, ...(c.fromPath ? { fromPath: c.fromPath } : {}) },
          })
        }
      })
      indexer.on('reconciled', (report) => {
        if (stopped) return
        if (report.added + report.changed + report.removed + report.moved + report.restored > 0) {
          status.revision = nextRevision()
          ports.runAfterScan(payload, id).catch((e) => log('starting the after-scan audits', e))
        }
        status.lastReconcile = report
        if (status.state !== 'offline') status.state = 'watching'
        status.phase = 'idle'
        publishStatus()
        // Moved counts: a new name can make a different analyzer accept the file. When the scan
        // reported per-file changes, queue only those non-code ids; otherwise fall back to a full pass.
        const hadChangesEvent = sawChanges
        sawChanges = false
        if (report.added + report.changed + report.moved + report.restored > 0 && !hadChangesEvent) fullPassDue = true
        if (needsFullRelink(report)) relinkDue = true // an edit alone is covered by the targeted pass
        if (fullPassDue || pendingAnalysis.size || failedAnalyses.size) void analyze()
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
    },
    reanalyze() {
      if (stopped) return
      fullPassDue = true
      void analyze()
    },
    async stop() {
      stopped = true
      linkAbort.abort()
      for (const h of outstanding) h.cancel()
      await indexer.stop()
      await linking
      await naming
    },
  }
}
