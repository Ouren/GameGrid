/**
 * The link step's follow-ups for one folder source: looking again at references that may now resolve.
 * Split from startSource so that its rules can be tested without a running indexer.
 */
import type { Payload } from 'payload'

import { getJobQueue, type JobHandle, type JobQueue } from '../jobs'
import { relinkUnresolved, resolveWaitingOn, type RelinkReport } from '../model/references'

export interface RelinkSchedulerOptions {
  payload: Payload
  sourceId: string
  isStopped: () => boolean
  /** Called with the number of rows that now resolve differently. */
  onRelinked: (count: number) => void
  log: (what: string, e: unknown) => void
  /** The source's jobs: cancelled with it, and with it only. */
  outstanding: Set<JobHandle<unknown>>
  queue?: JobQueue
  relink?: (payload: Payload, opts: { signal: AbortSignal; sourceId: string }) => Promise<RelinkReport>
  /** Called when a pass starts; what it returns is handed back to onDone/onFailed (what that pass covers). */
  onStart?: () => unknown
  /** Called after a pass that finished, with its report and what onStart returned. */
  onDone?: (report: RelinkReport, started: unknown) => void
  /** Called after a pass that threw (not when it was stopped), with what onStart returned. */
  onFailed?: (started: unknown) => void
}

/** What a scan report counts. */
export interface ReconcileCounts {
  added: number
  changed: number
  removed: number
  moved: number
  restored: number
}

/**
 * Whether a scan needs the full relink pass (up to 20000 rows). Files that appear, come back, move or go
 * change what rows can resolve to; a plain content edit does not (the runner's targeted pass covers keys
 * that an edited file declares), so a watcher save must not start a pass over everything.
 */
export const needsFullRelink = (r: ReconcileCounts): boolean => r.added + r.removed + r.moved + r.restored > 0

/**
 * References left unresolved, or whose target went away, are looked at again: a background job at the
 * lowest priority (it waits while the app is busy), keyed by source so that two sources neither share a
 * queue slot nor cancel each other. A request during a run queues one more pass after it. The returned
 * function does not wait, so a long relink never holds back the next export pass.
 */
export function createRelinkScheduler(o: RelinkSchedulerOptions): () => void {
  let handle: JobHandle<unknown> | null = null
  let again = false
  const schedule = (): void => {
    if (o.isStopped()) return
    if (handle) {
      again = true
      return
    }
    const run = o.relink ?? ((p, opts) => relinkUnresolved(p, opts))
    let started: unknown
    const job = (o.queue ?? getJobQueue()).enqueue('audit', { key: `references:relink:${o.sourceId}`, priority: 2 }, ({ signal }) => {
      started = o.onStart?.()
      return run(o.payload, { signal, sourceId: o.sourceId })
    })
    handle = job
    o.outstanding.add(job)
    void job.promise
      .then((report) => {
        const n = (report as RelinkReport).relinked
        o.onDone?.(report as RelinkReport, started)
        if (n && !o.isStopped()) o.onRelinked(n)
      })
      .catch((e: unknown) => {
        if (!o.isStopped()) {
          o.log('relinking references', e)
          o.onFailed?.(started)
        }
      })
      .finally(() => {
        o.outstanding.delete(job)
        handle = null
        if (again && !o.isStopped()) {
          again = false
          schedule()
        }
      })
  }
  return schedule
}

/**
 * Re-resolves what waits on the files that arrived (appeared, came back or moved). The ids leave the set
 * only once the lookup has worked: after a failure they stay for the next link step.
 */
export async function resolveArrived(
  payload: Payload,
  arrived: Set<string>,
  opts: { signal?: AbortSignal; resolve?: typeof resolveWaitingOn } = {},
): Promise<number> {
  const ids = [...arrived]
  if (!ids.length) return 0
  const r = await (opts.resolve ?? resolveWaitingOn)(payload, { fileIds: ids, signal: opts.signal })
  for (const id of ids) arrived.delete(id) // ids that arrived meanwhile stay
  return r.relinked
}

export interface ArrivedResolverOptions {
  payload: Payload
  sourceId: string
  arrived: Set<string>
  isStopped: () => boolean
  onRelinked: (count: number) => void
  log: (what: string, e: unknown) => void
  outstanding: Set<JobHandle<unknown>>
  queue?: JobQueue
  resolve?: typeof resolveWaitingOn
}

/**
 * resolveArrived as a background job at the lowest priority, keyed by source, instead of inline in the
 * link step: on the first scan every file has arrived, and that work must not hold up the next export pass
 * or the app. A request during a run queues one more after it. The returned function does not wait.
 */
export function createArrivedResolver(o: ArrivedResolverOptions): () => void {
  let handle: JobHandle<unknown> | null = null
  let again = false
  const schedule = (): void => {
    if (o.isStopped() || o.arrived.size === 0) return
    if (handle) {
      again = true
      return
    }
    const job = (o.queue ?? getJobQueue()).enqueue('audit', { key: `references:arrived:${o.sourceId}`, priority: 2 }, ({ signal }) => resolveArrived(o.payload, o.arrived, { signal, resolve: o.resolve }))
    handle = job
    o.outstanding.add(job)
    void job.promise
      .then((n) => {
        if ((n as number) && !o.isStopped()) o.onRelinked(n as number)
      })
      .catch((e: unknown) => {
        if (!o.isStopped()) o.log('resolving arrived files', e)
      })
      .finally(() => {
        o.outstanding.delete(job)
        handle = null
        if (again && !o.isStopped()) {
          again = false
          schedule()
        }
      })
  }
  return schedule
}
