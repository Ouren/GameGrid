/**
 * Web Worker that parses and decodes a GameMaker GMRoom .yy off the main thread, transferring
 * decoded tile Uint32Array buffers back to the page without copying.
 */
import { decodeRoomForRender } from '@/engine/gamemaker/roomDecode'
import { isWorkerScope } from '@/engine/workerScope'

import type { GmRoomWorkerReply, GmRoomWorkerRequest } from './runGmRoomWorker'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GmRoomWorkerRequest>) => void) | null
  postMessage(message: GmRoomWorkerReply, transfer?: Transferable[]): void
}

if (isWorkerScope()) {
  scope.onmessage = ({ data }) => {
    try {
      const text = new TextDecoder('utf-8').decode(data.bytes)
      const room = decodeRoomForRender(text)
      const transfer: Transferable[] = []
      for (const layer of room.layers) {
        if (layer.kind === 'Tile' && layer.data.byteLength > 0) {
          transfer.push(layer.data.buffer as ArrayBuffer)
        }
      }
      scope.postMessage({ ok: true, room }, transfer)
    } catch (e) {
      const err = e instanceof Error ? e : new Error('room could not be decoded')
      scope.postMessage({ ok: false, name: err.name || 'Error', message: err.message || 'room could not be decoded' })
    }
  }
}
