/** The asset page's Tasks panel: the asset's own tasks and those of its versions, as "linked asset" does. */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkAsset, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-ui-task-panel-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('loadTaskData for an asset', () => {
  it('lists direct and version-only tasks once each, and no other asset\'s', async () => {
    const { loadTaskData } = await import('@/components/app/serverHelpers')
    const [mine, other] = [await mkAsset(payload, 'PanelHero'), await mkAsset(payload, 'PanelOther')]
    const files = await mkFiles(payload, 2)
    const version = await mkVersion(payload, mine.id, [files[0]!.id])
    const otherVersion = await mkVersion(payload, other.id, [files[1]!.id])
    const project = Number((await payload.findByID({ collection: 'assets', id: Number(mine.id), depth: 0 })).project)
    const task = async (title: string, links: { asset?: number; version?: number }) => {
      await payload.create({ collection: 'tasks', data: { project, title, status: 'todo', ...links } as never, depth: 0 })
    }
    await task('direct', { asset: Number(mine.id) })
    await task('version only', { version: Number(version.id) })
    await task('both', { asset: Number(mine.id), version: Number(version.id) })
    await task('other asset', { version: Number(otherVersion.id) })
    await task('loose', {})

    const panel = await loadTaskData(payload, { assetId: Number(mine.id) })
    expect(panel.tasks.map((t) => t.title).sort()).toEqual(['both', 'direct', 'version only'])
  })
})
