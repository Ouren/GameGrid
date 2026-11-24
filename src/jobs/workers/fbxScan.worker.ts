// Worker-thread entry: runs our own FBX scanner on a transferred byte buffer (WorkerPool protocol).
// Pure CPU: no file access, no network. Bundle to a single file (see scripts/bench-jobs.mjs).
import { parentPort } from 'node:worker_threads'

import { scanFbx } from '../../engine/fbx/scan'

parentPort?.on('message', (m: { id: number; payload: { bytes: ArrayBuffer } }) => {
  try {
    const result = scanFbx(new Uint8Array(m.payload.bytes))
    parentPort?.postMessage({ id: m.id, ok: true, result })
  } catch (e) {
    const err = e as { name?: string; message?: string }
    parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'scan failed').slice(0, 2000) } })
  }
})
