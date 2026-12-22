'use server'

import { invalidateBrowserCache } from '@/model/fileBrowser'
import { clearPosterPolicyCache } from '@/preview/posterPolicy'
import { setDebugLogging } from '@/runtime/logs'
import { clearPosterRuntimeState } from '@/runtime/posters'
import { reanalyzeAllSources } from '@/runtime/state'
import { cacheStats, databaseSizes, sweepCache } from '@/storage/cacheStore'

/** Tells the server's logger about the debug switch as soon as it is flipped, without waiting for a page render. */
export async function applyDebugLogging(on: boolean): Promise<void> {
  setDebugLogging(on === true)
}

export interface DiagnosticsDiskStats {
  /** Derived files (thumbnails, posters): null when no cache folder is configured. */
  cache: { bytes: number; files: number } | null
  /** The database and its write-ahead log: null when it is not a local file. */
  db: { dbBytes: number; walBytes: number; shmBytes: number } | null
}

/** Sizes shown in Settings > Diagnostics. Nothing here names a path: only counts and sizes leave the server. */
export async function getDiskStats(): Promise<DiagnosticsDiskStats> {
  const dir = process.env.GG_CACHE_DIR
  const [cache, db] = await Promise.all([
    dir ? cacheStats(dir).then((s) => ({ bytes: s.bytes, files: s.files })).catch(() => null) : Promise.resolve(null),
    databaseSizes().catch(() => null),
  ])
  return { cache, db }
}

/**
 * "Clear cache": removes derived files; they are made again when needed. Files written in the last minute and
 * anything that is a link stay. Returns what was removed, or null when there is no cache folder.
 */
export async function clearCache(): Promise<{ removedFiles: number; removedBytes: number } | null> {
  const dir = process.env.GG_CACHE_DIR
  if (!dir) return null
  const r = await sweepCache(dir, { mode: 'all' })
  if (r.removedFiles > 0) {
    clearPosterRuntimeState()
    clearPosterPolicyCache()
    invalidateBrowserCache()
    reanalyzeAllSources()
  }
  return { removedFiles: r.removedFiles, removedBytes: r.removedBytes }
}
