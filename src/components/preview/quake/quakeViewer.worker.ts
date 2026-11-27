/**
 * The Quake viewers' browser worker. It only calls the pure code in src/engine/quake and sends the
 * result back, moving its buffers: map geometry, and the textures of WAD files, which it fetches by
 * ranges and decodes here, off the page's thread. Do not test for a worker with `typeof window`:
 * Next rewrites it.
 */
import { EngineParseError } from '@/engine/errors'
import { parseMap } from '@/engine/quake/map'
import type { QuakeMap } from '@/engine/quake/types'
import { buildViewerScene, transferListOf, type ViewerTextureSize } from '@/engine/quake/viewerScene'
import { pixelBuffers, readMapWadTextures, readWadSheet, wadWantedNames } from '@/engine/quake/wadTextures'
import { isWorkerScope } from '@/engine/workerScope'

import type { QuakeWorkerMessage, QuakeWorkerReply, QuakeWorkerRequest } from './runQuakeWorker'

/** What a step that makes geometry answers. */
interface Sent {
  reply: Extract<QuakeWorkerReply, { scene: unknown } | { ok: false }>
  transfer: ArrayBuffer[]
}

function refusal(e: unknown): Sent {
  // Only the parser's own messages are passed on: they never quote the file.
  const name = e instanceof Error ? e.name : 'Error'
  const message = e instanceof EngineParseError ? e.message : 'the map could not be read'
  return { reply: { ok: false, name, message }, transfer: [] }
}

/** `budgetMs` is what is left of the geometry's time. */
function build(map: Uint8Array | QuakeMap, textureSizes: readonly ViewerTextureSize[], budgetMs: number, now: () => number): Sent {
  try {
    const started = now()
    const scene = buildViewerScene(map, textureSizes, { stop: () => now() - started >= budgetMs })
    return { reply: { ok: true, scene }, transfer: transferListOf(scene) }
  } catch (e) {
    return refusal(e)
  }
}

/** A map without WADs, in one step. */
export function answer({ bytes, textureSizes, deadlineMs }: QuakeWorkerRequest, now: () => number): Sent {
  return build(bytes, textureSizes, deadlineMs, now)
}

/** One worker's side of a preview: takes the page's messages in turn. */
export function createWorkerSession(post: (reply: QuakeWorkerReply, transfer: Transferable[]) => void, deps: { now?: () => number; fetchImpl?: typeof fetch } = {}) {
  const now = deps.now ?? (() => performance.now())
  const send = ({ reply, transfer }: Sent) => post(reply, transfer)
  /** The parsed map, while the page loads what the WADs did not give. */
  let waiting: { map: QuakeMap; budgetMs: number } | null = null

  return async (message: QuakeWorkerMessage): Promise<void> => {
    try {
      if ('kind' in message && message.kind === 'sheet') {
        const sheet = await readWadSheet({ wad: message.wad, paletteUrl: message.paletteUrl }, { fetchImpl: deps.fetchImpl })
        post({ ok: true, sheet }, pixelBuffers(sheet.entries.flatMap((e) => (e.pixels ? [e.pixels] : []))))
        return
      }
      if ('kind' in message) {
        if (!waiting) throw new Error('nothing to build')
        const { map, budgetMs } = waiting
        waiting = null
        send(build(map, message.textureSizes, budgetMs, now))
        return
      }
      if (!message.wads?.wads.length) {
        send(answer(message, now))
        return
      }
      const started = now()
      const map = parseMap(message.bytes)
      waiting = { map, budgetMs: message.deadlineMs - (now() - started) }
      // It does not reject: a WAD that cannot be used costs its textures only.
      const wadTextures = await readMapWadTextures(message.wads, wadWantedNames(map.textureNames), { fetchImpl: deps.fetchImpl })
      post({ ok: true, wadTextures }, pixelBuffers(wadTextures.textures))
    } catch (e) {
      send(refusal(e))
    }
  }
}

interface Scope {
  onmessage: ((event: MessageEvent<QuakeWorkerMessage>) => void) | null
  postMessage(reply: QuakeWorkerReply, transfer: Transferable[]): void
}

if (isWorkerScope()) {
  const scope = globalThis as unknown as Scope
  const handle = createWorkerSession((reply, transfer) => scope.postMessage(reply, transfer))
  scope.onmessage = ({ data }) => void handle(data)
}
