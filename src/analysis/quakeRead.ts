/** Shared by the Quake analyzers: exact ranged reads through FileAccess. */
import type { FileAccess } from '@/storage/fileAccess'

import { readRange as sharedReadRange } from './readRange'
import { UnjudgedFileError, type AnalysisResult, type FileDoc } from './types'

export const notApplicable = (): AnalysisResult => ({ notApplicable: true, tags: [], metadata: {} })

export const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/**
 * Bytes `start .. start + length - 1`; fewer only when the file is now shorter. Returns an empty
 * Uint8Array when `length <= 0`. Delegates to the shared Windows-safe draining `readRange`.
 */
export async function readRange(access: FileAccess, id: string | number, start: number, length: number): Promise<Uint8Array> {
  return sharedReadRange(access, id, start, length)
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
