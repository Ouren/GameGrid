/**
 * Local-folder storage adapter. Inside src/storage, and only here, code may touch node:fs
 * (scripts/check-fs-boundary.mjs enforces this). Read-only: it has no write methods.
 *
 * Safety rules (folder contents are untrusted):
 * - Every RelPath is validated, and every read resolves the real path and refuses anything that
 *   lands outside the root, e.g. through a symlink or junction inside it.
 * - Links are reported by list() but never followed, and reading a link itself is refused.
 * - Code files (src/lib/codeFiles.ts) can be listed, stat'ed and hashed, never opened for reading.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import chokidar from 'chokidar'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { isCodeFile } from '../lib/codeFiles'
import { APP_DATA_MESSAGE, ownedMatcher, resolveAppOwned, rootHoldsAppData } from './appData'
import { assertRelPath, currentOs, OutsideRootError, rootFor, toAbs, toRel } from './paths'
import type {
  FileStat, FolderSource, ListOptions, MountedRoot, RelPath, StorageAdapter, WatchEvent, WatchHandle, WatchOptions,
} from './types'

export const DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024

export class RootUnavailableError extends Error {
  readonly code = 'ROOT_UNAVAILABLE' as const
  constructor(sourceId: string, why: string) {
    super(`Folder source "${sourceId}" is not available: ${why}`)
    this.name = 'RootUnavailableError'
  }
}
export class CodeFileRefusedError extends Error {
  readonly code = 'CODE_FILE_REFUSED' as const
  constructor(rel: string) {
    super(`Refusing to read a code file (GameGrid never parses code): ${rel}`)
    this.name = 'CodeFileRefusedError'
  }
}
export class NotAFileError extends Error {
  readonly code = 'NOT_A_FILE' as const
  constructor(rel: string, kind: string) {
    super(`Not a regular file (${kind}): ${rel}`)
    this.name = 'NotAFileError'
  }
}
export class FileTooLargeError extends Error {
  readonly code = 'FILE_TOO_LARGE' as const
  constructor(rel: string, size: number, max: number) {
    super(`File is ${size} bytes, over the ${max}-byte read limit: ${rel}`)
    this.name = 'FileTooLargeError'
  }
}

const kindOf = (s: fs.BigIntStats): FileStat['kind'] => (s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : 'file')

/** The same number a non-bigint stat gives as `mtimeMs`, to the last bit: the index stores it. */
const mtimeMsOf = (ns: bigint) => Number(ns / 1_000_000_000n) * 1e3 + Number(ns % 1_000_000_000n) / 1e6

/**
 * Takes a bigint stat: NTFS file ids pass 2^53, and as numbers two different files can get the
 * same one.
 */
function toFileStat(rel: RelPath, s: fs.BigIntStats): FileStat {
  return {
    rel,
    kind: kindOf(s),
    size: s.isFile() ? Number(s.size) : 0,
    mtimeMs: mtimeMsOf(s.mtimeNs),
    ...(s.ino ? { fileId: `${s.dev}:${s.ino}` } : {}),
  }
}

const isNotFound = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/** Case sensitivity of the root's filesystem, found by stat'ing the root under a case-flipped name. No writes. */
async function probeCaseSensitive(root: string): Promise<boolean> {
  const name = path.basename(root)
  const flipped = [...name].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
  const platformDefault = process.platform === 'linux'
  if (!name || flipped === name) return platformDefault
  try {
    const [a, b] = await Promise.all([fs.promises.stat(/* turbopackIgnore: true */ root), fs.promises.stat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ root), flipped))])
    return !(a.dev === b.dev && a.ino === b.ino)
  } catch (e) {
    return isNotFound(e) ? true : platformDefault
  }
}

class LocalRoot implements MountedRoot {
  constructor(
    readonly source: FolderSource,
    readonly caseSensitive: boolean,
    private readonly root: string,
    private readonly realRoot: string,
    /** GameGrid's own folders and database inside this root: never listed, never watched. */
    private readonly isAppOwned: (rel: string) => boolean = () => false,
  ) {}

  private abs(rel: RelPath): string {
    return toAbs(this.source, assertRelPath(rel))
  }

  /** Resolves links and refuses anything whose real location is outside the root. */
  private async contained(rel: RelPath): Promise<string> {
    const real = await fs.promises.realpath(/* turbopackIgnore: true */ this.abs(rel))
    const r = path.relative(/* turbopackIgnore: true */ this.realRoot, real)
    if (r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) throw new OutsideRootError(rel)
    return real
  }

  /** Opens a regular file inside the root with post-open fd identity verification to defeat symlink swaps. */
  private async openReadable(rel: RelPath, allowCode: boolean): Promise<{ fh: fs.promises.FileHandle; real: string; size: number }> {
    if (!allowCode && isCodeFile(rel)) throw new CodeFileRefusedError(rel)
    const own = await fs.promises.lstat(/* turbopackIgnore: true */ this.abs(rel), { bigint: true })
    if (own.isSymbolicLink()) throw new NotAFileError(rel, 'link; links are not followed')
    const real = await this.contained(rel)
    const noFollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0
    let fh: fs.promises.FileHandle
    try {
      fh = await fs.promises.open(/* turbopackIgnore: true */ real, fs.constants.O_RDONLY | noFollow)
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ELOOP') throw new NotAFileError(rel, 'link; links are not followed')
      throw e
    }
    try {
      const fdStat = await fh.stat({ bigint: true })
      if (!fdStat.isFile()) throw new NotAFileError(rel, fdStat.isDirectory() ? 'folder' : 'special file')
      if (own.ino && fdStat.ino && (fdStat.dev !== own.dev || fdStat.ino !== own.ino)) {
        throw new OutsideRootError(rel)
      }
      return { fh, real, size: Number(fdStat.size) }
    } catch (e) {
      await fh.close().catch(() => undefined)
      throw e
    }
  }

  async *list(opts: ListOptions = {}): AsyncIterable<FileStat> {
    const { signal, onError, exclude } = opts
    const STAT_BATCH = 24
    const walk = async function* (this: LocalRoot, dirRel: string): AsyncGenerator<FileStat> {
      let dir: fs.Dir
      try {
        dir = await fs.promises.opendir(/* turbopackIgnore: true */ dirRel ? this.abs(dirRel as RelPath) : this.root)
      } catch (e) {
        onError?.(dirRel as RelPath, e as Error)
        return
      }
      const pending: RelPath[] = []
      const flush = async (): Promise<(FileStat | null)[]> => {
        const batch = pending.splice(0, pending.length)
        return Promise.all(
          batch.map(async (rel) => {
            try {
              const s = await fs.promises.lstat(/* turbopackIgnore: true */ this.abs(rel), { bigint: true })
              return toFileStat(rel, s)
            } catch (e) {
              if (!isNotFound(e)) onError?.(rel, e as Error) // vanished mid-scan: just skip it
              return null
            }
          }),
        )
      }
      try {
        for await (const entry of dir) {
          signal?.throwIfAborted()
          pending.push(assertRelPath((dirRel ? `${dirRel}/` : '') + entry.name))
          if (pending.length < STAT_BATCH) continue
          for (const st of await flush()) {
            signal?.throwIfAborted()
            if (!st || this.isAppOwned(st.rel) || exclude?.(st.rel, st.kind)) continue
            yield st
            if (st.kind === 'dir') yield* walk.call(this, st.rel)
          }
        }
      } catch (e) {
        // Ensure any still-open handle is closed when aborted mid-walk.
        await dir.close().catch(() => undefined)
        throw e
      }
      if (pending.length) {
        for (const st of await flush()) {
          signal?.throwIfAborted()
          if (!st || this.isAppOwned(st.rel) || exclude?.(st.rel, st.kind)) continue
          yield st
          if (st.kind === 'dir') yield* walk.call(this, st.rel)
        }
      }
    }
    signal?.throwIfAborted()
    yield* walk.call(this, '')
  }

  async stat(rel: RelPath): Promise<FileStat | null> {
    try {
      return toFileStat(assertRelPath(rel), await fs.promises.lstat(/* turbopackIgnore: true */ this.abs(rel), { bigint: true }))
    } catch (e) {
      if (isNotFound(e)) return null
      throw e
    }
  }

  async openRead(rel: RelPath, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>> {
    const { fh } = await this.openReadable(rel, false)
    const stream = fh.createReadStream(range ? { start: range.start, end: range.end, autoClose: true } : { autoClose: true })
    return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
  }

  async readBytes(rel: RelPath, maxBytes = DEFAULT_MAX_READ_BYTES): Promise<Uint8Array> {
    const { fh, size } = await this.openReadable(rel, false)
    try {
      if (size > maxBytes) throw new FileTooLargeError(rel, size, maxBytes)
      const buf = await fh.readFile()
      if (buf.length > maxBytes) throw new FileTooLargeError(rel, buf.length, maxBytes) // grew since stat
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.length)
    } finally {
      await fh.close().catch(() => undefined)
    }
  }

  async readTextPreviewSlice(rel: RelPath, maxBytes: number): Promise<{ bytes: Uint8Array; totalBytes: number }> {
    const { fh, size } = await this.openReadable(rel, true)
    try {
      const target = Math.max(0, Math.min(size, Math.floor(maxBytes)))
      if (target === 0) return { bytes: new Uint8Array(0), totalBytes: size }
      const buf = Buffer.allocUnsafe(target)
      let offset = 0
      while (offset < target) {
        const { bytesRead } = await fh.read(buf, offset, target - offset, offset)
        if (bytesRead <= 0) break
        offset += bytesRead
      }
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, offset), totalBytes: size }
    } finally {
      await fh.close().catch(() => undefined)
    }
  }

  async hash(rel: RelPath, signal?: AbortSignal): Promise<string> {
    const { fh } = await this.openReadable(rel, true)
    const h = createHash('sha256')
    try {
      await pipeline(fh.createReadStream({ autoClose: true }), h, { signal })
      return `sha256:${h.digest('hex')}`
    } finally {
      await fh.close().catch(() => undefined)
    }
  }

  async osPath(rel: RelPath): Promise<string> {
    // Same containment checks as every read; code files are allowed here (revealing one is harmless).
    const { fh, real } = await this.openReadable(rel, true)
    await fh.close().catch(() => undefined)
    return real
  }

  private readonly watchers = new Set<WatchHandle>()

  async rootIdentity(): Promise<string | null> {
    try {
      const s = await fs.promises.stat(/* turbopackIgnore: true */ this.root, { bigint: true })
      return s.isDirectory() ? `${s.dev}:${s.ino}` : null
    } catch {
      return null
    }
  }

  async watch(onEvent: (e: WatchEvent) => void, opts: WatchOptions): Promise<WatchHandle> {
    const toRelOrNull = (abs: string): RelPath | null => {
      try {
        return toRel(this.source, abs)
      } catch {
        return null
      }
    }
    const writeFinishMs = opts.writeFinishMs ?? 2000
    const watcher = chokidar.watch(this.root, {
      persistent: true,
      ignoreInitial: true,
      followSymlinks: false,
      backend: opts.mode === 'poll' ? 'polling' : 'auto',
      ...(opts.mode === 'poll' ? { pollingInterval: opts.pollIntervalMs ?? 5000, pollingBinaryInterval: opts.pollIntervalMs ?? 5000 } : {}),
      awaitWriteFinish: writeFinishMs > 0 ? { stabilityThreshold: writeFinishMs, pollInterval: Math.max(10, Math.min(100, writeFinishMs / 2)) } : false,
      ignored: (p: string, stats?: fs.Stats) => {
        const rel = toRelOrNull(p)
        if (rel === null || rel === '') return false
        if (this.isAppOwned(rel)) return true
        if (!opts.exclude) return false
        // Without stats, assume a file; a folder pattern still matches through its parent path.
        return opts.exclude(rel, stats?.isDirectory() ? 'dir' : 'file')
      },
    })
    watcher.on('all', (type: string, p: string) => {
      if (!['add', 'change', 'unlink', 'addDir', 'unlinkDir'].includes(type)) return
      const rel = toRelOrNull(p)
      if (rel !== null && rel !== '') onEvent({ type: type as WatchEvent['type'], rel })
    })
    watcher.on('error', (e: unknown) => opts.onError?.(e instanceof Error ? e : new Error(String(e))))
    await new Promise<void>((resolve) => watcher.once('ready', () => resolve()))
    const handle: WatchHandle = {
      mode: opts.mode,
      close: async () => {
        this.watchers.delete(handle)
        await watcher.close()
      },
    }
    this.watchers.add(handle)
    return handle
  }

  async unmount(): Promise<void> {
    await Promise.all([...this.watchers].map((w) => w.close()))
  }
}

export const localAdapter: StorageAdapter = {
  kind: 'local',
  capabilities: { watch: true, fileIds: true, rangeReads: true },
  async mount(source: FolderSource): Promise<MountedRoot> {
    const root = rootFor(source, currentOs())
    let s: fs.Stats
    try {
      s = await fs.promises.stat(/* turbopackIgnore: true */ root)
    } catch (e) {
      throw new RootUnavailableError(source.id, `${root} cannot be opened (${(e as NodeJS.ErrnoException).code ?? e})`)
    }
    if (!s.isDirectory()) throw new RootUnavailableError(source.id, `${root} is not a folder`)
    const caseSensitive = source.caseSensitive === 'auto' ? await probeCaseSensitive(root) : source.caseSensitive
    const realRoot = await fs.promises.realpath(/* turbopackIgnore: true */ root)
    // The app's own data folders can never be a source, or be inside one.
    if (await rootHoldsAppData(realRoot)) throw new RootUnavailableError(source.id, APP_DATA_MESSAGE)
    const isAppOwned = ownedMatcher(await resolveAppOwned(), realRoot, caseSensitive)
    return new LocalRoot(source, caseSensitive, root, realRoot, isAppOwned)
  },
}
