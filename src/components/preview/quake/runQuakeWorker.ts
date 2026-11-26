/**
 * The page side of the map viewer's worker (docs/engines/quake.md §2.1). One worker per preview: it
 * gets the map bytes, answers once and is terminated. A watchdog ends one that does not answer, and
 * so does the abort signal (the viewer goes away or gets another source).
 */
import type { ViewerScene, ViewerTextureSize } from '@/engine/quake/viewerScene'

/** After this the page terminates the worker, whatever it is doing. */
export const QUAKE_WORKER_WATCHDOG_MS = 90_000
/**
 * The deadline inside the worker: geometry stops here with a partial result. Well below the watchdog,
 * so that the result still has time to be made ready and sent.
 */
export const QUAKE_WORKER_DEADLINE_MS = 60_000

export interface QuakeWorkerRequest {
  bytes: Uint8Array
  textureSizes: ViewerTextureSize[]
  deadlineMs: number
}

export type QuakeWorkerReply = { ok: true; scene: ViewerScene } | { ok: false; name: string; message: string }

export interface WorkerLike {
  onmessage: ((event: MessageEvent<QuakeWorkerReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  postMessage(message: QuakeWorkerRequest, transfer: Transferable[]): void
  terminate(): void
}

/** Written as one expression: the bundler looks for exactly this to build the worker. */
const createQuakeWorker = (): WorkerLike => new Worker(new URL('./quakeViewer.worker.ts', import.meta.url)) as WorkerLike

const failure = (name: string, message: string): Error => Object.assign(new Error(message), { name })

export interface RunQuakeWorkerOptions {
  signal: AbortSignal
  watchdogMs?: number
  /** Replaced in tests. */
  create?: () => WorkerLike
}

/** `request.bytes` is moved into the worker: the caller's array is empty afterwards. */
export function runQuakeWorker(request: QuakeWorkerRequest, options: RunQuakeWorkerOptions): Promise<ViewerScene> {
  const { signal, watchdogMs = QUAKE_WORKER_WATCHDOG_MS, create = createQuakeWorker } = options
  return new Promise<ViewerScene>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = create()
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      worker.terminate()
    }
    const fail = (error: Error) => {
      end()
      reject(error)
    }
    const timer = setTimeout(() => fail(failure('QuakeWatchdogError', 'the map took too long to read')), watchdogMs)
    const aborted = () => fail(failure('AbortError', 'the preview was closed'))
    worker.onmessage = ({ data }) => {
      if (!data.ok) return fail(failure(data.name, data.message))
      end()
      resolve(data.scene)
    }
    worker.onerror = () => fail(failure('QuakeWorkerError', 'the map worker failed'))
    worker.onmessageerror = () => fail(failure('QuakeWorkerError', 'the map worker sent an unreadable answer'))
    signal.addEventListener('abort', aborted, { once: true })
    try {
      worker.postMessage(request, [request.bytes.buffer as ArrayBuffer])
    } catch (e) {
      fail(e instanceof Error ? e : failure('QuakeWorkerError', 'the map could not be sent to the worker'))
    }
  })
}
