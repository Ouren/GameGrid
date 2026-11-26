/**
 * Runs the FBX scan in a worker thread so a 400 MiB file cannot freeze the server (measured: the
 * same scan on the server thread stalls every request for about a second; see scripts/bench-jobs.mjs).
 *
 * The worker script is a separate bundle (src/jobs/workers/fbxScan.worker.ts built to a .cjs file).
 * Its location comes from GG_WORKER_DIR. When that is not set, or the worker cannot start, the scan
 * runs in-thread exactly as before, so nothing breaks in dev or tests.
 */
import path from 'node:path'

import { scanFbx } from '../engine/fbx/scan'
import type { FbxScan } from '../engine/fbx/scan'
import { JobCancelledError } from './queue'
import { WorkerPool } from './workerPool'

const G = globalThis as unknown as { __ggFbxPool?: WorkerPool }

function pool(): WorkerPool | undefined {
  const dir = process.env.GG_WORKER_DIR
  if (!dir) return undefined
  return (G.__ggFbxPool ??= new WorkerPool({
    script: path.join(dir, 'fbxScan.worker.cjs'),
    size: 1,
    maxOldGenerationSizeMb: 2048,
  }))
}

/** A stuck scan must not hold the only FBX worker for good. Far above what a file at the cap needs. */
export const FBX_SCAN_TIMEOUT_MS = 120_000

/**
 * Scans FBX bytes off the request path. The buffer's memory is transferred to the worker when it
 * covers the whole ArrayBuffer (the caller must not use `bytes` afterwards); otherwise it is copied.
 * Parse errors keep their name and message; a cancelled scan rejects with JobCancelledError, and one
 * past `timeoutMs` with WorkerTimeoutError. The in-thread path has neither limit.
 */
export async function offloadFbxScan(bytes: Uint8Array, signal?: AbortSignal, timeoutMs = FBX_SCAN_TIMEOUT_MS): Promise<FbxScan> {
  const p = pool()
  if (!p) return scanFbx(bytes)
  const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
  const ab = whole ? (bytes.buffer as ArrayBuffer) : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
  try {
    return await p.run<FbxScan>({ bytes: ab }, { transfer: [ab], signal, timeoutMs })
  } catch (e) {
    if (e instanceof JobCancelledError) throw e
    if (e instanceof Error && /worker (exited|stopped)|ERR_WORKER|Cannot find module/i.test(e.message + e.name)) {
      throw new Error('FBX worker failed') // a crashed worker is a failed job; the pool starts a new one next time
    }
    throw e
  }
}

export async function closeWorkers(): Promise<void> {
  const p = G.__ggFbxPool
  G.__ggFbxPool = undefined
  await p?.close()
}
