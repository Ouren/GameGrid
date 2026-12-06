/**
 * Pre-warms the single-writer SQLite worker thread during server boot so thread creation and
 * libsql opening run in parallel with Payload initialization rather than blocking inside onInit.
 * Only pre-warms when the database file already exists on disk (fresh DBs must first be
 * initialized with WAL mode by sqliteAdapter.connect()).
 */
import { fileURLToPath } from 'node:url'

import { firstExisting } from '../storage/appFiles'
import { SQLITE_BUSY_TIMEOUT_MS } from './sqliteConstants'
import { threadBackend, type WriterBackend } from './writerThreadBackend'
import { singleWriterEnabled } from './writerMode'

interface PrewarmedEntry {
  url: string
  busyTimeoutMs: number
  backend: WriterBackend
}

const G = globalThis as unknown as { __ggPrewarmedWriter?: PrewarmedEntry }

function dbFilePath(url: string): string | null {
  if (!url || url.includes(':memory:')) return null
  if (url.startsWith('file:///')) {
    try {
      return fileURLToPath(url.split('?')[0])
    } catch {
      return null
    }
  }
  if (url.startsWith('file:')) return url.slice('file:'.length).split('?')[0] || null
  return null
}

/** Spawns the writer thread early if the DB file already exists and threading is active. */
export function prewarmWriter(url: string, busyTimeoutMs: number): boolean {
  const file = dbFilePath(url)
  if (!file || !firstExisting([file])) return false
  if (process.env.GG_WRITER_THREAD === 'off') return false
  try {
    if (!singleWriterEnabled(process.env)) return false
  } catch {
    // Let startWriter() report the refused GG_SINGLE_WRITER=off configuration cleanly.
    return false
  }
  const existing = G.__ggPrewarmedWriter
  if (existing && existing.url === url && existing.busyTimeoutMs === busyTimeoutMs && !existing.backend.dead()) {
    return false
  }
  const backend = threadBackend(url, busyTimeoutMs)
  backend.ready.catch(() => undefined) // reported when consumed by singleWriter/writerReady
  G.__ggPrewarmedWriter = { url, busyTimeoutMs, backend }
  return true
}

/** Pre-warms the writer thread using env defaults at standalone server bootstrap. */
export function prewarmFromEnv(): boolean {
  return prewarmWriter(process.env.DATABASE_URL || 'file:./gamegrid.db', SQLITE_BUSY_TIMEOUT_MS)
}

/** Returns and clears a matching prewarmed writer backend, closing any stale mismatched one. */
export function consumePrewarmedWriter(url: string, busyTimeoutMs: number): WriterBackend | undefined {
  const existing = G.__ggPrewarmedWriter
  if (!existing) return undefined
  G.__ggPrewarmedWriter = undefined
  if (existing.url === url && existing.busyTimeoutMs === busyTimeoutMs && !existing.backend.dead()) {
    return existing.backend
  }
  void existing.backend.close().catch(() => undefined)
  return undefined
}
