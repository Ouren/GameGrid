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
}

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
    const job = (o.queue ?? getJobQueue()).enqueue('audit', { key: `references:relink:${o.sourceId}`, priority: 2 }, ({ signal }) => run(o.payload, { signal, sourceId: o.sourceId }))
    handle = job
    o.outstanding.add(job)
    void job.promise
      .then((report) => {
        const n = (report as RelinkReport).relinked
        if (n && !o.isStopped()) o.onRelinked(n)
      })
      .catch((e: unknown) => {
        if (!o.isStopped()) o.log('relinking references', e)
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
