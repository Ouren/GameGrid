import type { Payload } from 'payload'

import type { EngineName } from '@/lib/engineFiles'
import type { File as FileDoc } from '@/payload-types'
import type { CacheStore } from '@/storage/cacheStore'
import type { FileAccess } from '@/storage/fileAccess'

export type { FileDoc }

/**
 * One file referring to another, as an analyzer states it. Strings only, no engine type: `kind` is a short
 * lowercase name (/^[a-z][a-z0-9-]{0,31}$/); `targetPath` is relative to the folder source's root (forward
 * slashes, no leading slash, no ".."); `targetKey` is a stable id such as an engine uid. At least one of the
 * two. Invalid entries are dropped, never repaired (src/model/references.ts).
 */
export interface ReferenceOut {
  kind: string
  targetPath?: string
  targetKey?: string
  /**
   * Optional: the folder (relative to the source's root, same rules as `targetPath`) inside which `targetKey`
   * is unique, such as an engine project folder. A key resolves only to an owner declared with the same scope.
   * Absent: the whole source.
   */
  scope?: string
}

/** A key a file declares. `ownerPath`: the file the key identifies when that is not this one (a sidecar naming its source). */
export interface KeyOut {
  key: string
  ownerPath?: string
  /** Like `ReferenceOut.scope`: the folder this key is unique in. */
  scope?: string
}

export interface AnalysisResult {
  tags: string[]
  metadata: Record<string, unknown>
  /**
   * undefined: this analyzer does not emit references, its rows are left alone. An array, even an empty
   * one, replaces every reference row of this file and analyzer. A failed run keeps the old rows.
   */
  references?: ReferenceOut[]
  /** Like `references`, for the keys this file declares. */
  keys?: KeyOut[]
  /** WebP bytes, fit inside 256x256. */
  thumbnail?: Uint8Array
  /** Making the thumbnail failed: that is an error, so the row keeps the thumbnail it had. */
  thumbnailFailed?: boolean
  /**
   * The extension matched but the file is something else. Nothing is stored: any earlier row of this
   * analyzer and its derived tags for the file are removed, and the run is reported as skipped. The
   * other fields are ignored.
   */
  notApplicable?: boolean
}

/**
 * The file could not be read far enough to tell whether it is this analyzer's kind at all. The run
 * reports a failure, so it is tried again, and stores nothing: the extension may belong to another
 * format. The message is fixed text: file system errors hold paths.
 */
export class UnjudgedFileError extends Error {
  constructor() {
    super('the file could not be read')
    this.name = 'UnjudgedFileError'
  }
}

export interface Analyzer {
  /** 'image', 'gltf'. Also the analyzer name used for derived tag assignments. */
  id: string
  /** Bump to force re-analysis of every file. */
  version: number
  /** Lower-case extensions (no dot) this analyzer accepts, used for declarative invalidation. */
  exts?: readonly string[]
  /**
   * Engine whose project root marker (`matchProjectRoot`) scopes this analyzer's resolved paths or keys.
   * Marker add/move/remove invalidates stored rows for `exts` in the affected folder(s); editing a marker does not.
   */
  projectScoped?: EngineName
  /**
   * Companion file extensions (lower-case, no dot) whose contents this analyzer reads during analysis
   * (e.g. `'mtl'` for `obj`). Companion `changed`/add/move/remove events invalidate stored rows for `exts`.
   * Live-resolved references (`.gdshaderinc`, `.tres`) must NOT be listed here.
   */
  companionExts?: readonly string[]
  accepts(file: FileDoc): boolean
  /** `previousError`: what this analyzer's stored row for the file says went wrong, if it does. */
  analyze(ctx: { file: FileDoc; access: FileAccess; signal?: AbortSignal; previousError?: string }): Promise<AnalysisResult>
}

export interface AnalysisDeps {
  payload: Payload
  access: FileAccess
  cache: CacheStore
  analyzers: Analyzer[]
}

export interface RunReport {
  fileRecordId: string | number
  ran: string[]
  skipped: string[]
  failed: { analyzer: string; error: string }[]
  /** Analyzers (also in `skipped`) whose earlier result and tags this run removed. */
  removed?: string[]
}
