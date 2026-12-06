import type { FileAccess } from '@/storage/fileAccess'

import type { FileDoc } from './types'

/**
 * Reads up to `length` bytes starting at `start` (`[start, start + length)`) through FileAccess.
 * Returns an empty Uint8Array when `length <= 0`. The stream is drained to its natural end (the
 * range already limits it) and is never cancelled: cancelling a file stream mid-read crashed Node
 * on Windows (see gamemaker.ts / unreal.ts).
 */
export async function readRange(access: FileAccess, id: FileDoc['id'] | string, start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  if (!Number.isFinite(length) || length <= 0) return new Uint8Array(0)
  const clamped = Math.floor(length)
  if (clamped <= 0) return new Uint8Array(0)
  const reader = (await access.openRead(id, { start, end: start + clamped - 1 })).getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (total < clamped) {
        const take = Math.min(value.byteLength, clamped - total)
        chunks.push(take === value.byteLength ? value : value.subarray(0, take))
        total += take
      }
    }
  } finally {
    reader.releaseLock()
  }
  signal?.throwIfAborted()
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

export type ReadRange = (start: number, length: number) => Promise<Uint8Array>
