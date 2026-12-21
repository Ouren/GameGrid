/**
 * Storage adapter contract (docs/areas/file-io.md §2). Everything above src/storage sees only
 * these types: root-relative paths, async and streamed, with no OS paths, file descriptors or
 * Node fs.Stats, so a cloud backend can implement the same interface later.
 *
 * v1 is read-only: GameGrid tracks files, it never writes, renames or deletes inside user roots.
 */

/** Root-relative path: POSIX separators, the real on-disk spelling (not normalized), no leading "/", no "." or ".." segments. "" is the root. */
export type RelPath = string & { readonly __brand: 'RelPath' }

export type OsKey = 'win32' | 'darwin' | 'linux'

export interface FolderSource {
  /** Stable id, stored on every file record. */
  id: string
  name: string
  /** Where this root lives on each OS, e.g. { win32: 'D:\\Art', darwin: '/Volumes/Art' }. */
  mappings: Partial<Record<OsKey, string>>
  /** 'auto' probes the filesystem when the root is mounted. */
  caseSensitive: 'auto' | boolean
  /** Extra gitignore-style patterns for this root, applied after the built-in defaults and .gamegridignore. */
  ignore?: string[]
  /** Also honour the root's .gitignore. Off by default: art repos often ignore exports worth tracking. */
  useGitignore?: boolean
}

export interface FileStat {
  rel: RelPath
  /** Links (symlinks, junctions) are reported but never followed in v1. */
  kind: 'file' | 'dir' | 'link'
  size: number
  mtimeMs: number
  /** Platform file identity when available (dev:ino), for rename detection. */
  fileId?: string
}

export interface ListOptions {
  signal?: AbortSignal
  /** Called for folders that can't be read (permissions, vanished mid-scan); listing goes on. */
  onError?: (rel: RelPath, error: Error) => void
  /** Return true to skip an entry. Excluded folders are pruned: the walker never descends into them. */
  exclude?: (rel: RelPath, kind: FileStat['kind']) => boolean
}

export type WatchEventType = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'

/** A hint that something under the root changed. Watch events are never trusted as the truth: reconcile. */
export interface WatchEvent {
  type: WatchEventType
  rel: RelPath
}

export interface WatchOptions {
  /** 'native' uses OS events; 'poll' forces stat polling (network shares, containers). */
  mode: 'native' | 'poll'
  pollIntervalMs?: number
  /** Hold add/change until the file size is stable for this long. 0 turns it off. Default 2000. */
  writeFinishMs?: number
  exclude?: ListOptions['exclude']
  onError?: (error: Error) => void
}

export interface WatchHandle {
  readonly mode: 'native' | 'poll'
  close(): Promise<void>
}

export interface MountedRoot {
  readonly source: FolderSource
  /** Resolved from source.caseSensitive at mount time. */
  readonly caseSensitive: boolean
  /** Depth-first, streamed, so huge trees never sit in memory. Does not descend into links. */
  list(opts?: ListOptions): AsyncIterable<FileStat>
  stat(rel: RelPath): Promise<FileStat | null>
  /** Streams a file for parsers. Refuses code files and anything resolving outside the root. */
  openRead(rel: RelPath, range?: { start: number; end?: number }): Promise<ReadableStream<Uint8Array>>
  /** Whole small file, with a hard cap. Same refusals as openRead. */
  readBytes(rel: RelPath, maxBytes?: number): Promise<Uint8Array>
  /** Bounded leading slice for the read-only text viewer (may read scripts with full containment checks). */
  readTextPreviewSlice?(rel: RelPath, maxBytes: number): Promise<{ bytes: Uint8Array; totalBytes: number }>
  /** Content hash as "sha256:<hex>". Allowed for code files: bytes are hashed, never parsed. */
  hash(rel: RelPath, signal?: AbortSignal): Promise<string>
  /**
   * The real OS path of a regular file inside the root, for handing to the operating system (open it,
   * show it in its folder). Refuses links and anything that resolves outside the root. Never store,
   * log or send this to a page. Optional: backends without local paths (cloud) do not offer it.
   */
  osPath?(rel: RelPath): Promise<string>
  /** Starts watching the root. Resolves once the watcher is ready. Events are hints; see WatchEvent. */
  watch(onEvent: (e: WatchEvent) => void, opts: WatchOptions): Promise<WatchHandle>
  /** Identity of the root folder itself (dev:ino), or null if it is gone. For the root health check. */
  rootIdentity(): Promise<string | null>
  unmount(): Promise<void>
}

export interface StorageAdapter {
  readonly kind: 'local'
  readonly capabilities: { watch: boolean; fileIds: boolean; rangeReads: boolean }
  mount(source: FolderSource): Promise<MountedRoot>
}

/** Why a linked worktree's pointer was not followed (gitFs.linkWorktree). */
export type WorktreeRefusal = 'not-local' | 'missing' | 'shape' | 'back-pointer' | 'commondir'

export type WorktreeLink = { ok: true; gitdir: string; commondir: string; repoKey: string } | { ok: false; refused: WorktreeRefusal }
