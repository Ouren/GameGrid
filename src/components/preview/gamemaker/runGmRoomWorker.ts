/**
 * Page side of the GameMaker Room decoder worker. Enforces an abort signal and watchdog timeout.
 */
import type { DecodedGmRoom } from '@/engine/gamemaker/roomDecode'

export const GM_ROOM_WORKER_WATCHDOG_MS = 30_000

export interface GmRoomWorkerRequest {
  bytes: Uint8Array
}

export type GmRoomWorkerReply =
  | { ok: true; room: DecodedGmRoom }
  | { ok: false; name: string; message: string }

export interface GmRoomWorkerLike {
  onmessage: ((event: MessageEvent<GmRoomWorkerReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  postMessage(message: GmRoomWorkerRequest, transfer: Transferable[]): void
  terminate(): void
}

/** Written as one expression so Next/Webpack bundles the worker chunk cleanly. */
const createWorker = (): GmRoomWorkerLike => new Worker(new URL('./gmRoomViewer.worker.ts', import.meta.url)) as GmRoomWorkerLike

export function runGmRoomWorker(
  bytes: Uint8Array,
  opts: { signal: AbortSignal; watchdogMs?: number; create?: () => GmRoomWorkerLike },
): Promise<DecodedGmRoom> {
  const { signal, watchdogMs = GM_ROOM_WORKER_WATCHDOG_MS, create = createWorker } = opts
  return new Promise<DecodedGmRoom>((resolve, reject) => {
    if (signal.aborted) return reject(Object.assign(new Error('the preview was closed'), { name: 'AbortError' }))
    const worker = create()
    let ended = false
    const timer = setTimeout(() => fail(Object.assign(new Error('room took too long to decode'), { name: 'GmRoomWatchdogError' })), watchdogMs)
    const finish = () => {
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    const fail = (err: Error) => {
      if (ended) return
      finish()
      reject(err)
    }
    const onAbort = () => fail(Object.assign(new Error('the preview was closed'), { name: 'AbortError' }))
    worker.onmessage = ({ data }) => {
      if (ended) return
      if (!data.ok) return fail(Object.assign(new Error(data.message), { name: data.name }))
      finish()
      resolve(data.room)
    }
    worker.onerror = () => fail(Object.assign(new Error('room decoder worker failed'), { name: 'GmRoomWorkerError' }))
    worker.onmessageerror = () => fail(Object.assign(new Error('room decoder sent an unreadable reply'), { name: 'GmRoomWorkerError' }))
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      worker.postMessage({ bytes }, [bytes.buffer as ArrayBuffer])
    } catch (e) {
      fail(e instanceof Error ? e : new Error('could not send room to worker'))
    }
  })
}
