/**
 * Background jobs (backlog B9). One shared queue per server process, kept on globalThis so every
 * Next.js bundle sees the same one (same reason as src/runtime/state.ts).
 *
 * Hooks for other areas:
 *   - File IO / runtime:  enqueueAnalysis, enqueueAnalysisPending (analysis.ts), getJobQueue().focus(id)
 *     when the user opens a file, getJobQueue().setVisible(ids) for the on-screen list,
 *     getJobQueue().subscribe(...) for a status feed, pause('modal') / noteUserActivity().
 *   - Rendering:          getJobQueue().enqueue('poster', { key, priority }, ({ signal }) => render(...)).
 *   - Connections:        getJobQueue().enqueue('git-poll', { key }, ...).
 *   - 2D Files:           in the FBX analyzer, `await offloadFbxScan(bytes, signal)` instead of scanFbx(bytes).
 */
import { JobQueue } from './queue'

export * from './queue'
export { WorkerPool, WorkerTimeoutError } from './workerPool'
export type { WorkerPoolOptions, RunOptions } from './workerPool'
export { offloadFbxScan, offloadQuakeMap, closeWorkers } from './offload'
export type { QuakeMapOutcome } from './offload'

const G = globalThis as unknown as { __ggJobQueue?: JobQueue }

export const getJobQueue = (): JobQueue => (G.__ggJobQueue ??= new JobQueue())

/** For shutdown and tests: cancels everything and forgets the queue. */
export function resetJobQueue(): void {
  G.__ggJobQueue?.dispose()
  G.__ggJobQueue = undefined
}
