import type { CollectionBeforeValidateHook } from 'payload'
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

/**
 * A new folder source belongs to the project the request names (the app sends the current one).
 * Without one, it joins the only project there is. With none, or with several, it stays unassigned:
 * naming and audits leave unassigned folders out, because guessing would mix schemas.
 */
export const defaultSourceProject: CollectionBeforeValidateHook = async ({ data, operation, req }) => {
  if (operation !== 'create' || !data || (data.project !== undefined && data.project !== null && data.project !== '')) return data
  const projects = await req.payload.find({ collection: 'projects', limit: 2, depth: 0, req })
  if (projects.docs.length === 1) data.project = projects.docs[0].id
  return data
}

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
