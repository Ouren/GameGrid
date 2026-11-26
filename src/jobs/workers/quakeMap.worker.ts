// Worker-thread entry: a sniffed .map to its stored result (WorkerPool protocol). Pure CPU: no file
// access, no network. scripts/prepare-standalone.mjs bundles it to a single file.
import { isMainThread, parentPort } from 'node:worker_threads'

import { analyzeQuakeMap } from '../../engine/quake/analyze'

interface Task {
  id: number
  payload: { bytes: Uint8Array; workBudget?: number; deadlineMs: number }
}

parentPort?.on('message', (m: Task) => {
  try {
    const { bytes, workBudget, deadlineMs } = m.payload
    // The clock starts here, when the task arrives, not while it waited for the worker.
    const { tags, metadata } = analyzeQuakeMap(bytes, { workBudget, deadline: { now: () => performance.now(), limitMs: deadlineMs } })
    // Asked of this thread, so a run on the main thread cannot say 'worker'.
    parentPort?.postMessage({ id: m.id, ok: true, result: { tags, metadata: { ...metadata, ranIn: isMainThread ? 'inline' : 'worker' } } })
  } catch (e) {
    const err = e as { name?: string; message?: string }
    parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'analysis failed').slice(0, 2000) } })
  }
})
