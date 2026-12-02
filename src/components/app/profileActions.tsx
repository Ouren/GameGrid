'use server'

/** Server actions for Settings > Local Profiles. */
import { getPayload } from 'payload'

import config from '@/payload.config'

import { profileFacts } from './profileFacts'
import type { ProfileFacts } from './profileView'

/** What deleting this profile would affect, counted from the data; null when it is not a profile in use. */
export async function profileFactsFor(id: number): Promise<ProfileFacts | null> {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null
  try {
    return await profileFacts(await getPayload({ config: await config }), id)
  } catch {
    return null
  }
}
