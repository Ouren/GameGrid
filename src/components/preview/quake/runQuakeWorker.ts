/**
 * The page side of the Quake viewers' worker (docs/engines/quake.md §2.1). One worker per preview.
 * For a map without WADs it gets the map bytes, answers once and is terminated. With WADs there are
 * two steps: it first answers with the WAD textures, the page loads loose images for the rest and
 * sends every texture's size, and then it answers with the scene. A .wad's sheet is one answer. A
 * watchdog ends a worker that does not answer, and so does the abort signal (the viewer goes away or
 * gets another source), which also ends the worker's fetches.
 */
import type { ViewerScene, ViewerTextureSize } from '@/engine/quake/viewerScene'
import type { MapWadTextures, WadRef, WadRequest, WadSheet } from '@/engine/quake/wadTextures'

/** After this the page terminates the worker, whatever it is doing. Each of its steps gets this long. */
export const QUAKE_WORKER_WATCHDOG_MS = 90_000
/**
 * The deadline inside the worker: geometry stops here with a partial result. Well below the watchdog,
 * so that the result still has time to be made ready and sent. Time spent reading WADs does not count.
 */
export const QUAKE_WORKER_DEADLINE_MS = 60_000

export interface QuakeWorkerRequest {
  bytes: Uint8Array
  textureSizes: ViewerTextureSize[]
  deadlineMs: number
  /** The map's WADs, as absolute URLs: the worker has no address of the page to resolve them with. */
  wads?: WadRequest
}

export type QuakeWorkerMessage =
  | QuakeWorkerRequest
  /** The second step of a map with WADs. */
  | { kind: 'build'; textureSizes: ViewerTextureSize[] }
  | { kind: 'sheet'; wad: WadRef; paletteUrl?: string }

export type QuakeWorkerReply =
  | { ok: true; scene: ViewerScene }
  | { ok: true; wadTextures: MapWadTextures }
  | { ok: true; sheet: WadSheet }
  | { ok: false; name: string; message: string }

export interface WorkerLike {
  onmessage: ((event: MessageEvent<QuakeWorkerReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  postMessage(message: QuakeWorkerMessage, transfer: Transferable[]): void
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

export interface RunMapWorkerOptions extends RunQuakeWorkerOptions {
  /**
   * Needed with `request.wads`: gets the WAD textures and answers with the size of every texture
   * that has a picture. The watchdog stands still meanwhile; the caller bounds its own time.
   */
  onWadTextures?: (textures: MapWadTextures) => Promise<ViewerTextureSize[]>
}

interface Conversation<T> {
  post(message: QuakeWorkerMessage, transfer: Transferable[]): void
  /** Stops and starts the watchdog. */
  rest(): void
  watch(): void
  done(value: T): void
  fail(error: Error): void
  /** False once the worker has been ended. */
  open(): boolean
}

type Answer = Extract<QuakeWorkerReply, { ok: true }>

function converse<T>(first: QuakeWorkerMessage, transfer: Transferable[], options: RunQuakeWorkerOptions, onAnswer: (answer: Answer, talk: Conversation<T>) => void): Promise<T> {
  const { signal, watchdogMs = QUAKE_WORKER_WATCHDOG_MS, create = createQuakeWorker } = options
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = create()
    let ended = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const end = () => {
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      worker.terminate()
    }
    const talk: Conversation<T> = {
      post(message, moved) {
        try {
          worker.postMessage(message, moved)
        } catch (e) {
          talk.fail(e instanceof Error ? e : failure('QuakeWorkerError', 'the map could not be sent to the worker'))
        }
      },
      rest: () => clearTimeout(timer),
      watch() {
        clearTimeout(timer)
        timer = setTimeout(() => talk.fail(failure('QuakeWatchdogError', 'the map took too long to read')), watchdogMs)
      },
      done(value) {
        if (ended) return
        end()
        resolve(value)
      },
      fail(error) {
        if (ended) return
        end()
        reject(error)
      },
      open: () => !ended,
    }
    const aborted = () => talk.fail(failure('AbortError', 'the preview was closed'))
    worker.onmessage = ({ data }) => {
      if (ended) return
      if (!data.ok) return talk.fail(failure(data.name, data.message))
      onAnswer(data, talk)
    }
    worker.onerror = () => talk.fail(failure('QuakeWorkerError', 'the map worker failed'))
    worker.onmessageerror = () => talk.fail(failure('QuakeWorkerError', 'the map worker sent an unreadable answer'))
    signal.addEventListener('abort', aborted, { once: true })
    talk.watch()
    talk.post(first, transfer)
  })
}

const unexpected = () => failure('QuakeWorkerError', 'the map worker sent an unexpected answer')

/** `request.bytes` is moved into the worker: the caller's array is empty afterwards. */
export function runQuakeWorker(request: QuakeWorkerRequest, options: RunMapWorkerOptions): Promise<ViewerScene> {
  return converse<ViewerScene>(request, [request.bytes.buffer as ArrayBuffer], options, (answer, talk) => {
    if ('scene' in answer) return talk.done(answer.scene)
    const { onWadTextures } = options
    if (!('wadTextures' in answer) || !onWadTextures) return talk.fail(unexpected())
    talk.rest()
    onWadTextures(answer.wadTextures).then(
      (textureSizes) => {
        if (!talk.open()) return
        talk.watch()
        talk.post({ kind: 'build', textureSizes }, [])
      },
      (e: unknown) => talk.fail(e instanceof Error ? e : failure('QuakeWorkerError', 'the textures could not be loaded')),
    )
  })
}

/** The textures of one .wad. */
export function runWadSheetWorker(request: Extract<QuakeWorkerMessage, { kind: 'sheet' }>, options: RunQuakeWorkerOptions): Promise<WadSheet> {
  return converse<WadSheet>(request, [], options, (answer, talk) => ('sheet' in answer ? talk.done(answer.sheet) : talk.fail(unexpected())))
}
