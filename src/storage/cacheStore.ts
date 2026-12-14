/**
 * CacheStore: derived bytes (thumbnails and the like) in the app-data cache folder, never in a
 * user root. Keys are relative POSIX paths such as `thumbnails/<sha256hex>-256.webp`; a key can
 * never address anything outside the cache folder. Inside src/storage, so it may use node:fs.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface CacheStore {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  has(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}

export class InvalidCacheKeyError extends Error {
  readonly code = 'INVALID_CACHE_KEY' as const
  constructor(key: string, why: string) {
    super(`Invalid cache key ${JSON.stringify(key)}: ${why}`)
    this.name = 'InvalidCacheKeyError'
  }
}

const MAX_KEY_LENGTH = 240
const BAD_CHARS = /[\u0000-\u001f<>:"|?*\\]/
const DRIVE = /^[a-zA-Z]:/

/** Splits and validates a key. Backslashes, ":" (drive letters, NTFS streams), "." and ".." segments are all refused. */
function segmentsOf(key: string): string[] {
  if (typeof key !== 'string' || key === '') throw new InvalidCacheKeyError(String(key), 'must be a non-empty string')
  if (key.length > MAX_KEY_LENGTH) throw new InvalidCacheKeyError(key.slice(0, 40) + '...', 'too long')
  if (key.startsWith('/') || DRIVE.test(key)) throw new InvalidCacheKeyError(key, 'must be relative')
  if (BAD_CHARS.test(key)) throw new InvalidCacheKeyError(key, 'contains a forbidden character')
  const segs = key.split('/')
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') throw new InvalidCacheKeyError(key, `has a "${s}" segment`)
    if (/[. ]$/.test(s)) throw new InvalidCacheKeyError(key, 'a segment ends with a dot or space')
  }
  return segs
}

const isNotFound = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')

export function createCacheStore(opts: { dir?: string } = {}): CacheStore {
  const dir = opts.dir ?? process.env.GG_CACHE_DIR
  if (!dir) throw new Error('CacheStore needs a folder: pass { dir } or set GG_CACHE_DIR')
  const base = path.resolve(/* turbopackIgnore: true */ dir)

  const abs = (key: string): string => {
    const p = path.resolve(/* turbopackIgnore: true */ base, ...segmentsOf(key))
    const r = path.relative(/* turbopackIgnore: true */ base, p)
    if (r === '' || r.startsWith('..') || path.isAbsolute(r)) throw new InvalidCacheKeyError(key, 'leaves the cache folder')
    return p
  }

  return {
    async put(key, bytes) {
      const p = abs(key)
      await fs.promises.mkdir(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ p), { recursive: true })
      // Write beside the target, then rename: readers never see a half-written file.
      const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      try {
        await fs.promises.writeFile(/* turbopackIgnore: true */ tmp, bytes)
        await fs.promises.rename(/* turbopackIgnore: true */ tmp, p)
      } catch (e) {
        await fs.promises.rm(/* turbopackIgnore: true */ tmp, { force: true }).catch(() => undefined)
        throw e
      }
    },
    async get(key) {
      const p = abs(key)
      try {
        const buf = await fs.promises.readFile(/* turbopackIgnore: true */ p)
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.length)
      } catch (e) {
        if (isNotFound(e) || (e as NodeJS.ErrnoException).code === 'EISDIR') return null
        throw e
      }
    },
    async has(key) {
      try {
        return (await fs.promises.stat(/* turbopackIgnore: true */ abs(key))).isFile()
      } catch (e) {
        if (isNotFound(e)) return false
        throw e
      }
    },
    async delete(key) {
      await fs.promises.rm(/* turbopackIgnore: true */ abs(key), { force: true })
    },
  }
}

/** What a cache folder holds. `skipped` counts entries that were not followed or measured (links, odd files). */
export interface CacheStats {
  bytes: number
  files: number
  skipped: number
}

export interface SweepOptions {
  /** "orphans": only leftover temp files of interrupted writes. "all": every regular file (Clear cache). */
  mode: 'orphans' | 'all'
  /** Files modified more recently than this are in use and are kept. Default: 1 h for orphans, 60 s for all. */
  minAgeMs?: number
  /** For tests. */
  now?: number
}

export interface SweepResult {
  removedFiles: number
  removedBytes: number
  /** Entries left alone: links, junctions, files too new, anything that could not be removed. */
  skipped: number
}

const MAX_DEPTH = 16
const ORPHAN_TMP = /\.\d+\.[a-z0-9]+\.tmp$/
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000
const CLEAR_MIN_AGE_MS = 60 * 1000

/** Is `child` strictly inside `root`? Both absolute. */
function strictlyInside(root: string, child: string): boolean {
  const r = path.relative(/* turbopackIgnore: true */ root, child)
  return r !== '' && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)
}

/**
 * Walks a cache folder without ever following a link. Every entry is looked at with lstat: symbolic links and
 * Windows junctions (which lstat reports as links) are neither entered, counted nor removed. A folder is only
 * entered when its real path is still strictly inside the cache folder's real path.
 */
async function walkCache(
  dir: string,
  onFile: (abs: string, size: number, mtimeMs: number) => Promise<void>,
  onSkip: () => void,
): Promise<void> {
  const root = path.resolve(/* turbopackIgnore: true */ dir)
  let rootStat: fs.Stats
  try {
    rootStat = await fs.promises.lstat(/* turbopackIgnore: true */ root)
  } catch (e) {
    if (isNotFound(e)) return
    throw e
  }
  // A cache folder that is itself a link is not walked: it could point anywhere.
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return onSkip()
  const realRoot = await fs.promises.realpath(/* turbopackIgnore: true */ root)

  const visit = async (current: string, depth: number): Promise<void> => {
    let names: string[]
    try {
      names = await fs.promises.readdir(/* turbopackIgnore: true */ current)
    } catch (e) {
      if (isNotFound(e)) return
      return onSkip()
    }
    for (const name of names) {
      const abs = path.join(/* turbopackIgnore: true */ current, name)
      let st: fs.Stats
      try {
        st = await fs.promises.lstat(/* turbopackIgnore: true */ abs)
      } catch {
        onSkip()
        continue
      }
      if (st.isSymbolicLink()) {
        onSkip()
      } else if (st.isDirectory()) {
        if (depth >= MAX_DEPTH) {
          onSkip()
          continue
        }
        let real: string
        try {
          real = await fs.promises.realpath(/* turbopackIgnore: true */ abs)
        } catch {
          onSkip()
          continue
        }
        if (!strictlyInside(realRoot, real)) onSkip()
        else await visit(abs, depth + 1)
      } else if (st.isFile()) {
        await onFile(abs, st.size, st.mtimeMs)
      } else {
        onSkip()
      }
    }
  }
  await visit(root, 0)
}

/** Bytes and file count of a cache folder. A missing folder is empty. */
export async function cacheStats(dir: string): Promise<CacheStats> {
  const out: CacheStats = { bytes: 0, files: 0, skipped: 0 }
  await walkCache(
    dir,
    async (_abs, size) => {
      out.bytes += size
      out.files += 1
    },
    () => void out.skipped++,
  )
  return out
}

/**
 * Removes derived files from a cache folder: leftover temp files of interrupted writes ("orphans"), or every
 * file ("all"). Files changed within the minimum age may be in use and stay. Only regular files are removed (never
 * a link, never anything outside the folder), and a file that was replaced by a link since it was looked at is kept.
 * Folders stay: a concurrent put() may be about to write into one.
 */
export async function sweepCache(dir: string, opts: SweepOptions): Promise<SweepResult> {
  const now = opts.now ?? Date.now()
  const minAge = opts.minAgeMs ?? (opts.mode === 'orphans' ? ORPHAN_MIN_AGE_MS : CLEAR_MIN_AGE_MS)
  const out: SweepResult = { removedFiles: 0, removedBytes: 0, skipped: 0 }
  await walkCache(
    dir,
    async (abs, size, mtimeMs) => {
      if (opts.mode === 'orphans' && !ORPHAN_TMP.test(abs)) return
      if (minAge > 0 && now - mtimeMs < minAge) {
        out.skipped++
        return
      }
      try {
        // Look again just before removing: a link put in its place must not be followed.
        const again = await fs.promises.lstat(/* turbopackIgnore: true */ abs)
        if (!again.isFile() || again.isSymbolicLink()) {
          out.skipped++
          return
        }
        await fs.promises.unlink(/* turbopackIgnore: true */ abs)
        out.removedFiles++
        out.removedBytes += size
      } catch (e) {
        if (!isNotFound(e)) out.skipped++
      }
    },
    () => void out.skipped++,
  )
  return out
}

export interface DatabaseSizes {
  dbBytes: number
  walBytes: number
  shmBytes: number
}

/** The file a "file:" DATABASE_URL points at, or null (remote or in-memory). */
function databasePath(url: string | undefined): string | null {
  if (!url || !url.startsWith('file:')) return null
  let p = url.slice(5).split('?')[0]
  p = p.replace(/^\/\/(?=\/|[A-Za-z]:)/, '')
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
  if (!p || p === ':memory:') return null
  try {
    return path.resolve(/* turbopackIgnore: true */ decodeURIComponent(p))
  } catch {
    return null
  }
}

/** Sizes of the database file and its -wal and -shm files, looked at with lstat. Null when there is no file database. */
export async function databaseSizes(url: string | undefined = process.env.DATABASE_URL): Promise<DatabaseSizes | null> {
  const file = databasePath(url)
  if (!file) return null
  const size = async (p: string): Promise<number> => {
    try {
      const st = await fs.promises.lstat(/* turbopackIgnore: true */ p)
      return st.isFile() ? st.size : 0
    } catch {
      return 0
    }
  }
  const [dbBytes, walBytes, shmBytes] = await Promise.all([size(file), size(`${file}-wal`), size(`${file}-shm`)])
  return { dbBytes, walBytes, shmBytes }
}
