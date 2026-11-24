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
}

export interface Analyzer {
  /** 'image', 'gltf'. Also the analyzer name used for derived tag assignments. */
  id: string
  /** Bump to force re-analysis of every file. */
  version: number
  accepts(file: FileDoc): boolean
  analyze(ctx: { file: FileDoc; access: FileAccess; signal?: AbortSignal }): Promise<AnalysisResult>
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
}
