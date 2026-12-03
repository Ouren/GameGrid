/**
 * Puts the analysis runner (src/analysis/runner.ts, owned by 2D Files) behind the job queue.
 * Same work, same results; the queue decides when each file runs. Files over BIG_FILE_BYTES share
 * the one-at-a-time slot ('analysis-big'), the runner's existing rule.
 */
import type { Where } from 'payload'

import { BIG_FILE_BYTES, runAnalysis } from '../analysis/runner'
import type { AnalysisDeps, RunReport } from '../analysis/types'
import { getJobQueue } from './index'
import type { JobHandle, JobKind, JobPriority, JobQueue } from './queue'

/** Files up to this size run in the wider 'analysis-small' lane (thumbnails, small meshes). */
export const SMALL_FILE_BYTES = 8 * 1024 * 1024

export function analysisKindFor(size: number | null | undefined): JobKind {
  const n = size ?? 0
  if (n > BIG_FILE_BYTES) return 'analysis-big'
  return n <= SMALL_FILE_BYTES ? 'analysis-small' : 'analysis'
}

export interface EnqueueAnalysisOptions {
  /** The record's size in bytes; picks the lane. */
  size?: number | null
  priority?: JobPriority
  queue?: JobQueue
}

/** Queues analysis of one file record. The key is the record id, so queueing twice is harmless. */
export function enqueueAnalysis(deps: AnalysisDeps, fileRecordId: string | number, opts: EnqueueAnalysisOptions = {}): JobHandle<RunReport> {
  const queue = opts.queue ?? getJobQueue()
  return queue.enqueue(analysisKindFor(opts.size), { key: String(fileRecordId), priority: opts.priority ?? 2 }, async ({ signal }) => {
    const report = await runAnalysis(deps, fileRecordId, { signal })
    if (signal.aborted) throw new Error('analysis cancelled')
    return report
  })
}

/**
 * Queues the retirement of a file that is gone (or now has a code name): its references and keys go. Its own
 * key, not the analysis key: queueing by the record id would be merged into an analysis of the same file that
 * is running, and never run. runAnalysis does the work for such a file and writes nothing else.
 */
export function enqueueRetire(deps: AnalysisDeps, fileRecordId: string | number, opts: { priority?: JobPriority; queue?: JobQueue } = {}): JobHandle<RunReport> {
  const queue = opts.queue ?? getJobQueue()
  return queue.enqueue(analysisKindFor(null), { key: `retire:${fileRecordId}`, priority: opts.priority ?? 2 }, async ({ signal }) => {
    const report = await runAnalysis(deps, fileRecordId, { signal })
    if (signal.aborted) throw new Error('retire cancelled')
    return report
  })
}

/**
 * Queues every present, non-code file (like analyzePending, but nothing runs here). Resolves with
 * the handles once all are queued; `await Promise.allSettled(handles.map(h => h.promise))` to wait.
 */
export async function enqueueAnalysisPending(
  deps: AnalysisDeps,
  opts: { sourceId?: string; queue?: JobQueue; priority?: JobPriority; ids?: (string | number)[] } = {},
): Promise<JobHandle<RunReport>[]> {
  const where: Where = {
    and: [
      { status: { equals: 'present' } },
      { class: { not_equals: 'code' } },
      ...(opts.sourceId ? [{ sourceId: { equals: opts.sourceId } }] : []),
      ...(opts.ids ? [{ id: { in: opts.ids } }] : []),
    ],
  }
  const handles: JobHandle<RunReport>[] = []
  for (let page = 1; ; page++) {
    const r = await deps.payload.find({ collection: 'files', where, limit: 500, page, depth: 0, pagination: true })
    for (const d of r.docs) handles.push(enqueueAnalysis(deps, d.id, { size: d.size, priority: opts.priority, queue: opts.queue }))
    if (!r.hasNextPage) break
  }
  return handles
}
