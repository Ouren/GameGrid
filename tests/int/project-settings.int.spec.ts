/**
 * `projects.settings` is one JSON column that several features share, one key each. Two saves at
 * once must both survive.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { handlePutSchema } from '@/naming/http'
import { updateProjectSetting } from '@/storage'
import { setTaskSettings } from '@/tasks/actions'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-settings-')
let payload: Payload
// Imports the Payload config itself, so it is loaded only once the temp database is set.
let actions: typeof import('@/components/app/auditActions')
const setAfterScan = (...a: Parameters<typeof actions.setAfterScan>) => actions.setAfterScan(...a)
const setLargeFileLimits = (...a: Parameters<typeof actions.setLargeFileLimits>) => actions.setLargeFileLimits(...a)
let counter = 0

const BASE = 'http://127.0.0.1:3000'
const schema = { schema: 1, rules: [{ id: 'textures', scope: { folders: ['Art/**'], extensions: ['png'] }, pattern: 'T_{asset:pascal}.{ext:png}', severity: 'error' }] }

async function newProject(settings?: Record<string, unknown>): Promise<number> {
  return Number((await payload.create({ collection: 'projects', data: { name: `settings ${++counter}`, settings } })).id)
}
const settingsOf = async (id: number) => (await payload.findByID({ collection: 'projects', id, depth: 0 })).settings as Record<string, unknown>

const saveNaming = async (id: number) => {
  const res = await handlePutSchema(payload, new Request(`${BASE}/x?project=${id}`, { method: 'PUT', body: JSON.stringify(schema), headers: { host: '127.0.0.1:3000', origin: BASE } }))
  expect(res.status).toBe(200)
}
const ok = async (work: Promise<{ ok: boolean; error?: string }>) => expect(await work).toEqual({ ok: true })

beforeAll(async () => {
  payload = await boot()
  actions = await import('@/components/app/auditActions')
})
afterAll(async () => {
  await payload?.destroy?.()
})

// Without the single writer, transactions that overlap are refused as busy instead of queued.
describe.skipIf(process.env.GG_SINGLE_WRITER === 'off')('saving project settings at the same time', () => {
  it('every feature that saves keeps what the others saved', async () => {
    const id = await newProject({ other: 1 })
    await Promise.all([saveNaming(id), ok(setAfterScan(id, 'naming', true)), ok(setLargeFileLimits(id, { texture: 7 })), setTaskSettings(payload, id, { reviewToTask: false })])
    expect(await settingsOf(id)).toMatchObject({
      other: 1,
      naming: { rules: [{ id: 'textures' }] },
      audits: { afterScan: ['naming'], largeFiles: { texture: 7 } },
      tasks: { reviewToTask: false },
    })
  }, 60_000)

  it('two audits switched on at once are both on', async () => {
    const id = await newProject()
    await Promise.all([ok(setAfterScan(id, 'naming', true)), ok(setAfterScan(id, 'large-files', true))])
    expect(((await settingsOf(id)).audits as { afterScan: string[] }).afterScan.sort()).toEqual(['large-files', 'naming'])
  }, 60_000)
})

describe('removing a setting', () => {
  it.each(['a value', 'an updater'])('undefined, given as %s, removes the key and keeps the others', async (how) => {
    const id = await newProject({ other: 1, quakePalette: { fileRecordId: 5 } })
    await updateProjectSetting(payload, id, 'quakePalette', how === 'a value' ? undefined : () => undefined)
    // Exactly: no key left behind, not even one holding null.
    expect(await settingsOf(id)).toStrictEqual({ other: 1 })
  })
})
