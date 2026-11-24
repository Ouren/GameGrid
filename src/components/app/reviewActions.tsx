'use server'

/**
 * Server actions for review status and publishing (contract §1, §4). They only call File IO's model
 * (`setReviewStatus`, `publishFile`), which owns the rules, the transactions and the history.
 * Next.js checks the request origin for server actions, which is the same-origin guard.
 */
import { revalidatePath } from 'next/cache'
import { cookies } from 'next/headers'
import { getPayload } from 'payload'

import { PublishError, ReviewError, isReviewStatus, publishFile, setReviewStatus } from '@/model'
import config from '@/payload.config'
import { PROFILE_COOKIE, getCurrentProfile } from '@/profiles'

export type ActionResult = { ok: true; changed: boolean } | { ok: false; error: string }

async function currentProfileId(payload: Awaited<ReturnType<typeof getPayload>>): Promise<number | string | null> {
  try {
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    return profile.id
  } catch {
    return null
  }
}

const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

export async function changeReview(versionId: number, status: string, note: string): Promise<ActionResult> {
  const id = asId(versionId)
  if (id === null) return { ok: false, error: 'That version does not exist.' }
  if (!isReviewStatus(status)) return { ok: false, error: 'Choose pending, needs changes or approved.' }
  try {
    const payload = await getPayload({ config: await config })
    const r = await setReviewStatus(payload, id, status, { note: String(note ?? ''), profileId: await currentProfileId(payload) })
    revalidatePath(`/versions/${id}`)
    revalidatePath('/versions')
    revalidatePath('/files')
    return { ok: true, changed: r.changed }
  } catch (e) {
    return { ok: false, error: e instanceof ReviewError ? e.message : 'Could not save the review.' }
  }
}

export async function markPublished(versionId: number, fileId: number, note: string): Promise<ActionResult> {
  const v = asId(versionId)
  const f = asId(fileId)
  if (v === null || f === null) return { ok: false, error: 'Pick a file from this version.' }
  try {
    const payload = await getPayload({ config: await config })
    await publishFile(payload, { versionId: v, fileId: f, note: String(note ?? ''), profileId: await currentProfileId(payload) })
    revalidatePath(`/versions/${v}`)
    revalidatePath('/files')
    return { ok: true, changed: true }
  } catch (e) {
    return { ok: false, error: e instanceof PublishError ? e.message : 'Could not publish the file.' }
  }
}
