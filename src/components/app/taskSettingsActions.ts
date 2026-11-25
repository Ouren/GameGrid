'use server'

import { getPayload } from 'payload'

import config from '@/payload.config'
import { setTaskSettings } from '@/tasks/actions'

/** The project's review-to-task default. Task Tracking's helper reads, merges and writes. */
export async function setReviewToTask(projectId: number, on: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!Number.isInteger(projectId) || projectId < 1 || typeof on !== 'boolean') return { ok: false, error: 'Could not save the setting.' }
  try {
    await setTaskSettings(await getPayload({ config: await config }), projectId, { reviewToTask: on })
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not save the setting.' }
  }
}
