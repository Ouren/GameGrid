/**
 * Lightweight folder-sources Payload hooks kept separate from src/runtime/index.ts so importing
 * payload.config.ts never pulls analyzers, sharp, exifr, chokidar, or isomorphic-git into the boot path.
 */
import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import { getRuntime } from './state'

const projectOf = (v: unknown): string | null => {
  const id = v && typeof v === 'object' ? (v as { id?: string | number }).id : v
  return id === undefined || id === null || id === '' ? null : String(id)
}

/** Attach to the folder-sources collection. Acts on the running runtime and does nothing when there is none. */
export const folderSourceHooks: { afterChange: CollectionAfterChangeHook; afterDelete: CollectionAfterDeleteHook } = {
  afterChange: async ({ doc, previousDoc, operation, req }) => {
    if (operation === 'update') {
      const [before, after] = [projectOf(previousDoc?.project), projectOf(doc.project)]
      // Applies with or without a running runtime.
      if (before !== after) {
        const { scheduleProjectMove } = await import('../audits/projectMove')
        scheduleProjectMove(
          req.payload,
          doc.id,
          [before, after].filter((p): p is string => p !== null),
        )
      }
    }
    if (getRuntime()) {
      const { scheduleSourceChangeById } = await import('./index')
      scheduleSourceChangeById(doc.id)
    }
    return doc
  },
  afterDelete: async ({ doc }) => {
    if (getRuntime()) {
      const { scheduleSourceChangeById } = await import('./index')
      scheduleSourceChangeById(doc.id)
    }
    return doc
  },
}
