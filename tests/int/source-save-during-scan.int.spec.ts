/**
 * Regression: saving or deleting a folder source while its scan was writing deadlocked for 30 s.
 * The collection hook ran inside the save's transaction and waited for the indexer to stop, while
 * the indexer waited for that same transaction to finish.
 */
import fs from 'fs'
import path from 'path'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { currentOs } from '@/storage'

import { boot, tempDb } from '../helpers/reviewFixtures'

const tmp = tempDb('gg-savescan-')
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART
const FILES = 1600 // several write batches of 500

let payload: Payload
let rt: typeof import('@/runtime')

beforeAll(async () => {
  payload = await boot()
  rt = await import('@/runtime')
  await rt.startRuntime(payload)
})
afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

const count = async (sourceId: string | number) => (await payload.count({ collection: 'files', where: { sourceId: { equals: String(sourceId) } } })).totalDocs

async function sourceMidScan(name: string) {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir)
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(dir, `f${i}.dat`), `${name} ${i}`)
  const doc = await payload.create({ collection: 'folder-sources', data: { name, mappings: { [currentOs()]: dir }, caseSensitive: 'auto' } })
  const until = Date.now() + 60_000
  // The first batch has landed and the rest are still to come.
  while ((await count(doc.id)) === 0) {
    if (Date.now() > until) throw new Error('the scan never started writing')
    await new Promise((r) => setTimeout(r, 5))
  }
  expect(await count(doc.id), 'the scan must still be running for this test to mean anything').toBeLessThan(FILES)
  return doc
}

async function quickly(what: () => Promise<unknown>) {
  const errors = vi.spyOn(console, 'error')
  const t = Date.now()
  await what()
  const saved = Date.now() - t
  await rt.sourceChangesSettled()
  const applied = Date.now() - t
  // The deadlock took 30 s. A save waits for one batch at most.
  expect(saved).toBeLessThan(15_000)
  expect(applied).toBeLessThan(25_000)
  expect(errors.mock.calls.filter((c) => String(c[0]).startsWith('[runtime]'))).toEqual([])
  errors.mockRestore()
}

describe('changing a folder source while it is being scanned', () => {
  it('saving it returns quickly and the restarted scan finishes', async () => {
    const doc = await sourceMidScan('edit')
    await quickly(() => payload.update({ collection: 'folder-sources', id: doc.id, data: { name: 'edited' } }))
    const until = Date.now() + 60_000
    while ((await count(doc.id)) < FILES && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
    expect(await count(doc.id)).toBe(FILES)
  }, 120_000)

  it('deleting it returns quickly and stops the scan', async () => {
    const doc = await sourceMidScan('delete')
    await quickly(() => payload.delete({ collection: 'folder-sources', id: doc.id }))
    expect(rt.getRuntimeStatus().sources.map((s) => s.id)).not.toContain(String(doc.id))
  }, 120_000)
})
