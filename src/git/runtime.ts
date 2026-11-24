/**
 * Glue for the runtime (src/runtime owns the indexer loop): call `syncSourceDoc` after each
 * indexer `reconciled` event. It never throws and logs by name only, like the rest of the runtime.
 * A repo whose refs haven't moved costs one refs read.
 */
import type { Payload } from 'payload'

import { toStorageSource } from '../model/folderSources'
import { gitHandle } from './handle'
import { syncSource } from './sync'
import type { SyncResult } from './sync'

type SourceDoc = Parameters<typeof toStorageSource>[0]

export async function syncSourceDoc(payload: Payload, doc: SourceDoc): Promise<SyncResult[]> {
  try {
    const source = toStorageSource(doc)
    return await syncSource(payload, gitHandle(source), source.id)
  } catch (e) {
    console.error('[git] sync failed:', e instanceof Error ? e.name : 'unknown error')
    return []
  }
}
