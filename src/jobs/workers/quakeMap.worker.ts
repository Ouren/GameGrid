// Worker-thread entry: a sniffed .map to its stored result and the thumbnail's raw pixels (WorkerPool
// protocol). Pure CPU: no file access, no network, no image library: the caller encodes the picture.
// scripts/prepare-standalone.mjs bundles it to a single file.
import { isMainThread, parentPort } from 'node:worker_threads'

import { analyzeQuakeMap } from '../../engine/quake/analyze'

interface Task {
  id: number
  payload: { bytes: Uint8Array; workBudget?: number; pixelBudget?: number; deadlineMs: number }
}

parentPort?.on('message', (m: Task) => {
  try {
    const { bytes, workBudget, pixelBudget, deadlineMs } = m.payload
    // The clock starts here, when the task arrives, not while it waited for the worker.
    const { tags, metadata, image } = analyzeQuakeMap(bytes, { workBudget, pixelBudget, deadline: { now: () => performance.now(), limitMs: deadlineMs } })
    // Asked of this thread, so a run on the main thread cannot say 'worker'.
    const result = { tags, metadata: { ...metadata, ranIn: isMainThread ? 'inline' : 'worker' }, image }
    // The picture's buffer is its own, so it is moved, not copied.
    parentPort?.postMessage({ id: m.id, ok: true, result }, image ? [image.buffer as ArrayBuffer] : [])
  } catch (e) {
    const err = e as { name?: string; message?: string }
    parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'analysis failed').slice(0, 2000) } })
  }
})
