/**
 * What the profile delete confirmation counts, from the real database: tasks it is assigned to (Task Tracking's
 * profileUsage), the saved views kept in its own preferences, and its GitHub matches across the project connections.
 * A profile already deleted, or unknown, has no facts. Module under test: src/components/app/profileFacts.ts.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { profileFacts } from '@/components/app/profileFacts'
import { removeProfile } from '@/profiles/remove'

import { bootPayload } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

let n = 0
const view = (name: string) => ({ id: `v${++n}`, name, layout: 'list', sort: { key: 'name', dir: 'asc' }, filters: { mode: 'all', clauses: [] } })

describe('the facts a profile delete is confirmed with', () => {
  it('counts tasks, saved views and GitHub matches, and nothing for a fresh profile', async () => {
    const fresh = Number((await payload.create({ collection: 'profiles', data: { name: `fresh-${Date.now()}` } })).id)
    expect(await profileFacts(payload, fresh)).toMatchObject({ tasks: 0, savedViews: 0, matches: 0, notes: 0 })

    const sam = Number((await payload.create({ collection: 'profiles', data: { name: `sam-${Date.now()}`, preferences: { fileBrowser: { savedViews: [view('One'), view('Two')] } } as never } })).id)
    const project = Number((await payload.create({ collection: 'projects', data: { name: `facts-${Date.now()}` } })).id)
    await payload.create({ collection: 'tasks', data: { project, title: 'a', assignees: [sam] } as never, depth: 0 })
    await payload.create({ collection: 'tasks', data: { project, title: 'b', assignees: [sam, fresh] } as never, depth: 0 })
    await payload.create({
      collection: 'task-connections',
      data: { project, provider: 'github', accountId: 'github-app:default', repos: [{ fullName: 'o/r', repoId: 1 }], loginMap: [{ login: 'sam-gh', profile: sam }, { login: 'other', profile: fresh }] } as never,
      depth: 0,
    })
    expect(await profileFacts(payload, sam)).toMatchObject({ tasks: 2, savedViews: 2, matches: 1 })
    expect(await profileFacts(payload, fresh)).toMatchObject({ tasks: 1, savedViews: 0, matches: 1 })
  })

  it('has none for a profile that is gone or never was', async () => {
    const keep = Number((await payload.create({ collection: 'profiles', data: { name: `keep-${Date.now()}` } })).id)
    const gone = Number((await payload.create({ collection: 'profiles', data: { name: `gone-${Date.now()}` } })).id)
    expect(keep).not.toBe(gone)
    expect(await removeProfile(payload, gone, keep)).toEqual({ ok: true })
    expect(await profileFacts(payload, gone)).toBeNull()
    expect(await profileFacts(payload, 99999999)).toBeNull()
  })
})
