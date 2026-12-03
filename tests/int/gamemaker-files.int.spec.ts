/**
 * GameMaker in the Files list and Recent changes (indexed folder): a sprite's images are folded into the sprite
 * but a change to one still shows in Recent changes; leftovers are hidden; resources are listed in the IDE's own
 * folders with all their files, or on disk when that tree is off.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import type { Indexer } from '@/indexer'
import { handleRecentHistory } from '@/runtime/history'
import type { RecentPage } from '@/runtime/history'
import { localAdapter } from '@/storage'

import { bootPayload, bytes, findRec, makeEnv, write } from '../helpers/indexMatchesDisk'

describe('GameMaker in the app (indexed folder)', () => {
  let payload: Payload
  let close: () => Promise<void>
  let env: ReturnType<typeof makeEnv>
  let indexer: Indexer
  let sourceId: string
  let browser: typeof import('@/components/app/browserActions')
  const g1 = '80d217b7-1e72-4635-9a5a-79596bb5ab02'
  const g2 = 'bce47aa3-479a-48f0-9b6b-a39201e58e8d'
  const FILES = [
    'gm/Game.yyp',
    'gm/Game.resource_order',
    'gm/sprites/s_a/s_a.yy',
    `gm/sprites/s_a/${g1}.png`,
    `gm/sprites/s_a/layers/${g1}/${g2}.png`,
    'gm/sounds/snd/snd.yy',
    'gm/sounds/snd/snd',
    'gm/rooms/r/r.yy',
    'gm/datafiles/readme.txt',
  ]
  // The stored `folder` of each resource: '' is the IDE root.
  const FOLDERS: Record<string, string> = { 'gm/sprites/s_a/s_a.yy': 'Sprites/chars', 'gm/sounds/snd/snd.yy': 'Sounds', 'gm/rooms/r/r.yy': '' }

  beforeAll(async () => {
    ;({ payload, close } = await bootPayload())
    browser = await import('@/components/app/browserActions')
    env = makeEnv('gmfiles')
    sourceId = env.sourceId
    for (const rel of FILES) write(env.root, rel, rel.endsWith('.yyp') || rel.endsWith('.yy') || rel.endsWith('.txt') ? 'x\n' : bytes(7, 20))
    indexer = createIndexer({ payload, adapter: localAdapter, source: env.source, watchMode: 'off' })
    await indexer.reconcile()
    for (const [rel, folder] of Object.entries(FOLDERS)) {
      const rec = (await findRec(payload, sourceId, rel))!
      await payload.create({ collection: 'file-metadata', data: { fileRecordId: String(rec.id), analyzer: 'gamemaker', analyzerVersion: 4, checksum: 'x', data: { resourceType: 'other', folder }, analyzedAt: new Date().toISOString() } as never })
    }
    await browser.browserInvalidate()
  }, 120_000)

  afterAll(async () => {
    await indexer?.stop()
    env?.cleanup()
    await close?.()
  })

  const names = async (q: Parameters<typeof browser.browserQuery>[0]) => (await browser.browserQuery({ sourceId, limit: 200, ...q } as never)).rows.map((r) => r.relPath).sort()
  const dirs = async (opts: Parameters<typeof browser.browserTree>[0]) => (await browser.browserTree(opts)).dirs.filter((d) => d.sourceId === sourceId).map((d) => d.path).sort()

  it('keeps a change to a sprite image in Recent changes, but hides leftovers', async () => {
    const res = await handleRecentHistory(payload, new Request(`http://127.0.0.1/x?source=${sourceId}&limit=200&engine=hide`))
    const paths = ((await res.json()) as RecentPage).events.map((e) => e.file?.relPath ?? '')
    expect(paths).toContain(`gm/sprites/s_a/${g1}.png`)
    expect(paths).toContain(`gm/sprites/s_a/layers/${g1}/${g2}.png`)
    expect(paths).not.toContain('gm/Game.resource_order')
  })

  it('folds sprite images and hides leftovers in the Files list, and shows them with engine files', async () => {
    const hidden = await names({})
    expect(hidden).not.toContain(`gm/sprites/s_a/${g1}.png`)
    expect(hidden).not.toContain('gm/Game.resource_order')
    expect(hidden).toContain('gm/sprites/s_a/s_a.yy')
    expect(await names({ showEngine: true })).toEqual(expect.arrayContaining([`gm/sprites/s_a/${g1}.png`, 'gm/Game.resource_order']))
  })

  it('puts a resource and all its files in its IDE folder, and a root resource at the project root', async () => {
    const ide = await dirs({ showEngine: true, gmIde: true })
    expect(ide).toEqual(expect.arrayContaining(['gm', 'gm/Sprites', 'gm/Sprites/chars', 'gm/Sprites/chars/s_a', 'gm/Sprites/chars/s_a/layers', 'gm/Sounds', 'gm/Sounds/snd']))
    // Nothing of a resource stays at its disk path: no "sounds" or "sprites" folder beside the IDE ones.
    expect(ide.filter((d) => /^gm\/(sounds|sprites|rooms)(\/|$)/.test(d))).toEqual([])
    // Selecting the IDE folder shows the resource's .yy and its audio file together.
    expect(await names({ folder: `${sourceId}:gm/Sounds` })).toEqual(['gm/sounds/snd/snd', 'gm/sounds/snd/snd.yy'])
    expect(await names({ folder: `${sourceId}:gm/Sprites/chars`, showEngine: true })).toEqual(expect.arrayContaining(['gm/sprites/s_a/s_a.yy', `gm/sprites/s_a/${g1}.png`]))
    // The room is at the IDE root: in the project folder itself, found by the project folder.
    expect(await names({ folder: `${sourceId}:gm` })).toContain('gm/rooms/r/r.yy')
    expect(ide).not.toContain('gm/r')
  })

  it('shows the folders on disk when the IDE tree is off', async () => {
    const disk = await dirs({ showEngine: true, gmIde: false })
    expect(disk).toEqual(expect.arrayContaining(['gm/sounds', 'gm/sounds/snd', 'gm/sprites/s_a']))
    expect(disk.some((d) => d.startsWith('gm/Sprites') || d.startsWith('gm/Sounds'))).toBe(false)
    expect(await names({ folder: `${sourceId}:gm/sounds`, gmIde: false })).toEqual(['gm/sounds/snd/snd', 'gm/sounds/snd/snd.yy'])
  })
})
