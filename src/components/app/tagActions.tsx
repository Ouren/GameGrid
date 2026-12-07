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
