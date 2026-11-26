/**
 * Runs the FBX scan in a worker thread so a 400 MiB file cannot freeze the server (measured: the
 * same scan on the server thread stalls every request for about a second; see scripts/bench-jobs.mjs).
 *
 * The worker script is a separate bundle (src/jobs/workers/fbxScan.worker.ts built to a .cjs file).
 * Its location comes from GG_WORKER_DIR. When that is not set (dev, tests), the scan runs in-thread.
 * When it is set and the worker cannot start, the scan fails; there is no in-thread fallback.
 */
import path from 'node:path'

import { scanFbx } from '../engine/fbx/scan'
import type { FbxScan } from '../engine/fbx/scan'
import { analyzeQuakeMap, type QuakeMapAnalysis, type QuakeMapMetadata } from '../engine/quake/analyze'
import { JobCancelledError } from './queue'
import { WorkerPool, WorkerTimeoutError } from './workerPool'

const G = globalThis as unknown as { __ggFbxPool?: WorkerPool; __ggQuakePool?: WorkerPool }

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

// ------------------------------------------------------------------ Quake map geometry
// Its own bundle (quakeMap.worker.ts) and its own pool of one. Unlike the FBX scan, the in-thread run
// is used only when GG_WORKER_DIR is unset.

/**
 * The limits, in the order they act (docs/engines/quake.md §6): the geometry work budget (a flagged
 * partial result, the same on every machine), then a clock read inside the run (an error, tried again
 * later), then the pool stopping the worker. The budget normally takes seconds at most.
 */
export const QUAKE_DEADLINE_MS = 45_000
export const QUAKE_WORKER_TIMEOUT_MS = 90_000
/** V8 old-space cap of the one Quake worker. Typed arrays and the file bytes live outside it. */
export const QUAKE_WORKER_HEAP_MB = 1024

export interface QuakeMapOutcome {
  tags: string[]
  metadata: (QuakeMapMetadata & { ranIn: 'worker' | 'inline' }) | { kind: 'quake-map'; tooComplex: true }
  /** The thumbnail's raw RGBA, or null without one. A tooComplex outcome has no such field. */
  image?: Uint8Array | null
}

export interface QuakeOffloadOptions {
  /** These are for tests: the defaults are the limits above. */
  timeoutMs?: number
  deadlineMs?: number
  workBudget?: number
  pixelBudget?: number
  /** Used when the pool is created, so it takes effect after closeWorkers(). */
  heapMb?: number
  /** How an earlier run on these same bytes was stopped. Only a second stop of that kind is final. */
  stoppedBefore?: 'time' | 'memory'
}

/** The worker ran out of memory. Once, that says as much about the computer as about the file. */
export class QuakeMemoryError extends Error {
  constructor() {
    super('quake: the map worker ran out of memory')
    this.name = 'QuakeMemoryError'
  }
}

const tooComplex = (): QuakeMapOutcome => ({ tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooComplex: true } })

/** Errors that say something about the file or the run, and carry only our own words. */
const PASSED_ON = new Set(['EngineParseError', 'QuakeTimeLimitError'])

function quakePool(dir: string, heapMb: number): WorkerPool {
  return (G.__ggQuakePool ??= new WorkerPool({
    script: path.join(dir, 'quakeMap.worker.cjs'),
    size: 1,
    maxOldGenerationSizeMb: heapMb,
  }))
}

/**
 * Turns a sniffed `.map` into the stored result. With GG_WORKER_DIR set it runs in the Quake worker;
 * unset, the same function runs in-thread with the same limits except the hard kill. A folder that is
 * set but broken is an error, with no fallback.
 *
 * One stop proves nothing about the file: a computer that slept also runs timers out, and one short
 * of memory can end a run that is normally fine. A first stop rejects (WorkerTimeoutError or
 * QuakeMemoryError), to be tried again later; the result is the final `tooComplex` only when
 * `stoppedBefore` names the same kind. A cancel rejects with JobCancelledError. Time spent waiting
 * for the worker does not count against any limit.
 */
export async function offloadQuakeMap(bytes: Uint8Array, signal?: AbortSignal, options: QuakeOffloadOptions = {}): Promise<QuakeMapOutcome> {
  if (signal?.aborted) throw new JobCancelledError()
  const { workBudget, pixelBudget, deadlineMs = QUAKE_DEADLINE_MS, timeoutMs = QUAKE_WORKER_TIMEOUT_MS, heapMb = QUAKE_WORKER_HEAP_MB } = options
  const dir = process.env.GG_WORKER_DIR
  if (!dir) {
    const result: QuakeMapAnalysis = analyzeQuakeMap(bytes, { workBudget, pixelBudget, deadline: { now: () => performance.now(), limitMs: deadlineMs } })
    return { tags: result.tags, metadata: { ...result.metadata, ranIn: 'inline' }, image: result.image }
  }
  // A message copies the whole buffer behind a view, so a view into a larger one gets its own first.
  const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes)
  try {
    return await quakePool(dir, heapMb).run<QuakeMapOutcome>({ bytes: own, workBudget, pixelBudget, deadlineMs }, { signal, timeoutMs })
  } catch (e) {
    if (e instanceof JobCancelledError || signal?.aborted) throw new JobCancelledError()
    if (e instanceof WorkerTimeoutError) {
      if (options.stoppedBefore === 'time') return tooComplex()
      throw e
    }
    if ((e as NodeJS.ErrnoException | undefined)?.code === 'ERR_WORKER_OUT_OF_MEMORY') {
      if (options.stoppedBefore === 'memory') return tooComplex()
      throw new QuakeMemoryError()
    }
    if (e instanceof Error && PASSED_ON.has(e.name)) throw e
    // Anything else (a missing or broken script, a crash) may name the worker folder.
    throw new Error('Quake worker failed')
  }
}

/** Closes both pools. */
export async function closeWorkers(): Promise<void> {
  const pools = [G.__ggFbxPool, G.__ggQuakePool]
  G.__ggFbxPool = undefined
  G.__ggQuakePool = undefined
  await Promise.all(pools.map((p) => p?.close()))
}
