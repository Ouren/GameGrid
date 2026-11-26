import type { Payload } from 'payload'

import type { File as FileDoc } from '@/payload-types'
import type { CacheStore } from '@/storage/cacheStore'
import type { FileAccess } from '@/storage/fileAccess'

export type { FileDoc }

export interface AnalysisResult {
  tags: string[]
  metadata: Record<string, unknown>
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
