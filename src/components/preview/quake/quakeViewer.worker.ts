/**
 * The map viewer's browser worker. It only calls the pure builder in src/engine/quake and sends the
 * result back, moving its buffers. Do not test for a worker with `typeof window`: Next rewrites it.
 */
import { EngineParseError } from '@/engine/errors'
import { buildViewerScene, transferListOf } from '@/engine/quake/viewerScene'
import { isWorkerScope } from '@/engine/workerScope'

import type { QuakeWorkerReply, QuakeWorkerRequest } from './runQuakeWorker'

export function answer({ bytes, textureSizes, deadlineMs }: QuakeWorkerRequest, now: () => number): { reply: QuakeWorkerReply; transfer: ArrayBuffer[] } {
  try {
    const started = now()
    const scene = buildViewerScene(bytes, textureSizes, { stop: () => now() - started >= deadlineMs })
    return { reply: { ok: true, scene }, transfer: transferListOf(scene) }
  } catch (e) {
    // Only the parser's own messages are passed on: they never quote the file.
    const name = e instanceof Error ? e.name : 'Error'
    const message = e instanceof EngineParseError ? e.message : 'the map could not be read'
    return { reply: { ok: false, name, message }, transfer: [] }
  }
}

interface Scope {
  onmessage: ((event: MessageEvent<QuakeWorkerRequest>) => void) | null
  postMessage(reply: QuakeWorkerReply, transfer: Transferable[]): void
}

if (isWorkerScope()) {
  const scope = globalThis as unknown as Scope
  scope.onmessage = ({ data }) => {
    const { reply, transfer } = answer(data, () => performance.now())
    scope.postMessage(reply, transfer)
  }
}
