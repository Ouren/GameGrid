/**
 * What the packaged-app specs expect of the viewer fixture, worked out here with the viewer's own
 * code, where a mistake can be seen without the app: where a click on the overview lands, and that
 * the tiny Godot project links its map and its scene both ways.
 */
import path from 'path'
import fs from 'fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { analyzePending, defaultAnalyzers } from '@/analysis'
import { defaultFloorStep, floorCut } from '@/components/preview/quake/overviewModel'
import { HIGHLIGHT_COLOUR } from '@/components/preview/quake/level'
import { createOverviewDrawing, landingPoint, overviewFrame } from '@/engine/quake/overview'
import { pickFilter } from '@/engine/quake/pick'
import { buildViewerScene, defaultView, VIEWER_UNIT } from '@/engine/quake/viewerScene'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { getFilePageWithLinks } from '@/preview/filePage'
import { getFilePageQuakeLinks } from '@/preview/quakeLinks'
import { createCacheStore, createFileAccess, localAdapter } from '@/storage'

import { utf8 } from '../helpers/fixturesQuake'
import { GODOT_MAP, GODOT_PLAIN_SCENE, GODOT_SCENE, HIGHLIGHT_RGB, OVERVIEW_CLICK, roomMap, writeQuakeRoom } from '../helpers/fixturesQuakeRoom'
import { bootPayload, makeEnv, type Env } from '../helpers/indexMatchesDisk'

describe('the room, as the overview shows it', () => {
  const room = buildViewerScene(utf8(roomMap()), [])
  const frame = overviewFrame(room.framingBounds!)!
  const cut = floorCut(room, defaultFloorStep(room))
  const filter = pickFilter(room, { ...defaultView(room), showMarkers: true })
  const drawing = createOverviewDrawing(room, frame, { hidden: filter.hidden, showTools: false, cut })
  while (!drawing.step(1e6));
  const landing = ([fx, fy]: readonly number[]) => {
    const [x, y, z] = landingPoint(room, frame, drawing.picture, fx! * frame.size, fy! * frame.size, cut)
    return [x * VIEWER_UNIT + room.origin[0], room.origin[1] - z * VIEWER_UNIT, y * VIEWER_UNIT + room.origin[2]]
  }

  it('lands where the fixture says, within what one pixel of a click can move it', () => {
    const [x, y, z] = landing(OVERVIEW_CLICK.at)
    expect(Math.abs(x! - OVERVIEW_CLICK.position[0])).toBeLessThan(0.5)
    expect(Math.abs(y! - OVERVIEW_CLICK.position[1])).toBeLessThan(0.5)
    expect(z).toBeCloseTo(OVERVIEW_CLICK.position[2], 3)
  })

  it('has the highlight colour that the pixel checks look for', () => {
    expect(HIGHLIGHT_COLOUR).toBe(`#${HIGHLIGHT_RGB.map((v) => v.toString(16).padStart(2, '0')).join('')}`)
  })
})

describe('the tiny Godot project', () => {
  let payload: Payload
  let close: () => Promise<void>
  let env: Env
  const previousDir = process.env.GG_WORKER_DIR

  beforeAll(async () => {
    delete process.env.GG_WORKER_DIR
    const booted = await bootPayload()
    payload = booted.payload
    close = booted.close
    env = makeEnv('quake-room-fixture')
    await writeQuakeRoom(env.root)
    const source = await payload.create({ collection: 'folder-sources', data: { name: env.sourceId, mappings: { [process.platform]: env.root }, caseSensitive: 'auto' } })
    const indexer = createIndexer({ payload, adapter: localAdapter, source: toStorageSource(source), watchMode: 'off' })
    await indexer.reconcile()
    await indexer.stop()
    const access = createFileAccess({ payload, adapter: localAdapter })
    await analyzePending({ payload, access, cache: createCacheStore({ dir: path.join(env.base, 'cache') }), analyzers: defaultAnalyzers }, { sourceId: String(source.id) })
    await access.close()
  }, 180_000)

  afterAll(async () => {
    await close?.()
    env?.cleanup()
    if (previousDir !== undefined) process.env.GG_WORKER_DIR = previousDir
  })

  const record = async (relPath: string) => (await payload.find({ collection: 'files', where: { relPath: { equals: relPath } }, limit: 1, depth: 0 })).docs[0]!
  const links = async (relPath: string) => getFilePageQuakeLinks(payload, await record(relPath))

  it('is on disk, with no game file in it', () => {
    expect(fs.existsSync(path.join(env.root, ...GODOT_MAP.split('/')))).toBe(true)
  })

  it('links the map to its scene and the scene to its map', async () => {
    expect(await links(GODOT_MAP)).toMatchObject({ heading: 'Built into scene', links: [{ relPath: GODOT_SCENE }], notes: [] })
    expect(await links(GODOT_SCENE)).toMatchObject({ heading: 'Built from map', links: [{ relPath: GODOT_MAP }], notes: [] })
  })

  // What the app spec stands on: the scene's links are fetched by the browser, the map's are on the page.
  it('has the map page carry its links, and leaves the scene page to fetch them', async () => {
    const page = async (rel: string) => (await getFilePageWithLinks(payload, (await record(rel)) as never)).links
    expect(await page(GODOT_MAP)).toMatchObject({ view: { links: [{ relPath: GODOT_SCENE }] } })
    expect(await page(GODOT_SCENE)).toEqual({ finding: 'maps' })
    expect(await page(GODOT_PLAIN_SCENE)).toBeNull()
    expect(await page('maps/room.map')).toBeNull()
  })

  it('shows nothing for the scene with no map node, and for a map outside Godot', async () => {
    expect(await links(GODOT_PLAIN_SCENE)).toBeNull()
    expect(await links('maps/room.map')).toBeNull()
  })
})
