import { z } from 'zod'

import type { FolderSource as FolderSourceDoc } from '../payload-types'
import type { FolderSource } from '../storage'

/** Per-OS root paths. At least one is required; unknown OS keys are rejected. */
export const mappingsSchema = z
  .strictObject({
    win32: z.string().trim().min(1).optional(),
    darwin: z.string().trim().min(1).optional(),
    linux: z.string().trim().min(1).optional(),
  })
  .refine((m) => Object.values(m).some(Boolean), 'at least one OS mapping is required')

export const ignoreSchema = z.array(z.string())

/** A stored folder-source document as the storage layer's FolderSource. The indexer's sourceId is the doc id as a string. */
export function toStorageSource(doc: Pick<FolderSourceDoc, 'id' | 'name' | 'mappings' | 'caseSensitive' | 'ignore' | 'gitignore'>): FolderSource {
  const mappings = mappingsSchema.parse(doc.mappings)
  const ignore = doc.ignore == null ? [] : ignoreSchema.parse(doc.ignore)
  return {
    id: String(doc.id),
    name: doc.name,
    mappings,
    caseSensitive: doc.caseSensitive === 'true' ? true : doc.caseSensitive === 'false' ? false : 'auto',
    ignore,
    useGitignore: Boolean(doc.gitignore),
  }
}
