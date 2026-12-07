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
