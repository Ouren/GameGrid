import type { FileAccess } from '@/storage/fileAccess'

import type { FileDoc } from './types'

/**
 * Reads [start, start+length) through FileAccess and never keeps more than `length` bytes. Every
 * caller's length is capped, so a cancel waits for the range: cancelling a file stream mid-read
 * crashed Node on Windows (see gamemaker.ts). Shared by the video and audio analyzers.
 */
export async function readRange(access: FileAccess, id: FileDoc['id'], start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const reader = (await access.openRead(id, { start, end: start + length - 1 })).getReader()
  const out = new Uint8Array(length)
  let got = 0
  try {
    while (got < length) {
      const { done, value } = await reader.read()
      if (done) break
      const part = value.subarray(0, length - got)
      out.set(part, got)
      got += part.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  signal?.throwIfAborted()
  return out.subarray(0, got)
}

export type ReadRange = (start: number, length: number) => Promise<Uint8Array>
