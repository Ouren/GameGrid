/** Shared by the Quake analyzers: exact ranged reads through FileAccess. */
import type { FileAccess } from '@/storage/fileAccess'

import { UnjudgedFileError, type AnalysisResult, type FileDoc } from './types'

export const notApplicable = (): AnalysisResult => ({ notApplicable: true, tags: [], metadata: {} })

export const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/**
 * Bytes `start .. start + length - 1`; fewer only when the file is now shorter. `length` must be at
 * least 1 and must not reach past the file's recorded size. The stream is read to its end (the range
 * limits it) and never cancelled: cancelling a file stream mid-read crashed Node on Windows.
 */
export async function readRange(access: FileAccess, id: string | number, start: number, length: number): Promise<Uint8Array> {
  const reader = (await access.openRead(id, { start, end: start + length - 1 })).getReader()
  const out = new Uint8Array(length)
  let filled = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const take = Math.min(value.length, length - filled)
    if (take > 0) out.set(value.subarray(0, take), filled)
    filled += take
  }
  return out.subarray(0, filled)
}

/** The read that tells what the file is: if it fails, nothing is stored about the file. */
export async function readHeadToJudge(access: FileAccess, id: string | number, length: number): Promise<Uint8Array> {
  try {
    return await readRange(access, id, 0, length)
  } catch {
    throw new UnjudgedFileError()
  }
}

/** A later read. File system messages hold absolute paths, so the row gets our own words. */
export async function withoutPaths<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch {
    throw new Error('the file could not be read')
  }
}
