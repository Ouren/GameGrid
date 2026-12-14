'use server'

import { revalidatePath } from 'next/cache'

import { getAppPayload } from '@/lib/getAppPayload'
import { setTagOverride } from '@/model'

async function run(fileId: number, tag: string, action: 'add' | 'remove' | null) {
  if (!Number.isInteger(fileId) || fileId < 1) return
  const name = tag.trim()
  if (!name) return
  const payload = await getAppPayload()
  await setTagOverride(payload, { relationTo: 'files', value: fileId }, name, action)
  revalidatePath(`/files/${fileId}`)
  revalidatePath('/files')
}

/** Add a tag the user wants on this file. */
export async function addTag(fileId: number, tag: string): Promise<void> {
  await run(fileId, tag, 'add')
}

/** Hide a tag (derived or added) on this file. Re-analysis keeps it hidden. */
export async function hideTag(fileId: number, tag: string): Promise<void> {
  await run(fileId, tag, 'remove')
}

/** Delete the user's override: an added tag goes away, a hidden tag comes back. */
export async function resetTag(fileId: number, tag: string): Promise<void> {
  await run(fileId, tag, null)
}

const MAX_BULK_TAG_FILES = 500

export type BulkTagResult =
  | { ok: true; count: number; tag: string; action: 'add' | 'remove' }
  | { ok: false; error: string }

/** Add or hide one tag across up to 500 selected files in one request. */
export async function bulkTagFiles(fileIds: number[], tag: string, action: 'add' | 'remove'): Promise<BulkTagResult> {
  const uniqueIds = [...new Set(fileIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (uniqueIds.length === 0) return { ok: false, error: 'Select at least one file.' }
  if (uniqueIds.length > MAX_BULK_TAG_FILES) {
    return { ok: false, error: `Select at most ${MAX_BULK_TAG_FILES} files at once.` }
  }
  const name = tag.trim()
  if (!name) return { ok: false, error: 'Enter a tag name.' }
  const payload = await getAppPayload()
  for (const fileId of uniqueIds) {
    await setTagOverride(payload, { relationTo: 'files', value: fileId }, name, action)
    revalidatePath(`/files/${fileId}`)
  }
  revalidatePath('/files')
  return { ok: true, count: uniqueIds.length, tag: name, action }
}
