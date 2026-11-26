/**
 * The preview source for the file page, with file access of its own.
 *
 * The page must not create or use the process-wide FileAccess (src/runtime/shared.ts). In the built
 * app, pages and download routes can hold different copies of the storage error classes, and the
 * routes tell a refusal from a failure with `instanceof`: a shared instance created by a page made a
 * refused code file answer 500 instead of 403. Mounting a folder is cheap, and a mount that lives for
 * one request also never outlives a change of the folder's path.
 */
import type { Payload } from 'payload'

import { createFileAccess, localAdapter } from '@/storage'

import { getPreviewSource } from './index'
import type { PreviewSource } from './types'

export async function getFilePagePreview(payload: Payload, fileRecordId: string | number): Promise<PreviewSource> {
  const access = createFileAccess({ payload, adapter: localAdapter })
  try {
    return await getPreviewSource(payload, fileRecordId, { access })
  } finally {
    // Not awaited: closing waits for every folder still being opened, and one on a dead share never is.
    void access.close().catch(() => undefined)
  }
}
