/**
 * What a profile is used by, for the delete confirmation: Task Tracking's profileUsage (tasks, notes, reviews,
 * publishes, task events) plus what only the profile itself holds (its saved views) and its GitHub matches in the
 * project connections. Server only; counted from the data.
 */
import type { Payload } from 'payload'

import { IN_USE } from '@/profiles'
import { profileUsage } from '@/profiles/remove'
import { parsePrefs } from '@/prefs/schema'

import type { ProfileFacts } from './profileView'

export async function profileFacts(payload: Payload, id: number): Promise<ProfileFacts | null> {
  const found = await payload.find({ collection: 'profiles', where: { and: [{ id: { equals: id } }, IN_USE] }, limit: 1, depth: 0 })
  const profile = found.docs[0]
  if (!profile) return null
  const usage = await profileUsage(payload, id)
  const views = parsePrefs(profile.preferences).fileBrowser.savedViews
  const connections = await payload.find({ collection: 'task-connections', limit: 0, pagination: false, depth: 0, select: { loginMap: true } })
  let matches = 0
  for (const c of connections.docs) {
    const map = Array.isArray(c.loginMap) ? (c.loginMap as { profile?: unknown }[]) : []
    matches += map.filter((e) => Number(e?.profile) === id).length
  }
  return { ...usage, savedViews: Array.isArray(views) ? views.length : 0, matches }
}
