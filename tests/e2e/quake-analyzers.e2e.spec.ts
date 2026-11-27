/**
 * Quake analyzers in the PACKAGED app (docs/engines/quake.md §5): a folder of files we write is added
 * through the /sources form. The map must have been read by the bundled worker thread
 * (ranIn 'worker') and have a thumbnail, the WAD gets its row, and web source maps get neither a row
 * nor an error.
 * Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { sampleWad, simpleMap } from '../helpers/fixturesQuake'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'default' })

const SOURCE_MAP = JSON.stringify({ version: 3, sources: ['app.src'], sourcesContent: ['x'], mappings: 'AAAA' })

const FIXTURE: Record<string, Uint8Array | string> = {
  'maps/level.map': simpleMap('valve'),
  'wads/base.wad': sampleWad('WAD2'),
  // One named like the map of a script (never opened), one told apart by its content.
  'web/app.js.map': SOURCE_MAP,
  'web/bundle.map': SOURCE_MAP,
}

interface Row {
  analyzer: string
  data?: Record<string, unknown> | null
  error?: string | null
}

let tmp: string
let app: ElectronApplication
let page: Page
let base: string

async function rowsOf(relPath: string): Promise<Row[]> {
  const file = await fileByPath(page, base, relPath)
  const res = await page.request.get(`${base}/api/file-metadata?where[fileRecordId][equals]=${file.id}&limit=20&depth=0`)
  expect(res.ok(), `file-metadata of ${relPath}`).toBe(true)
  const docs = ((await res.json()) as { docs: Row[] }).docs
  // Naming and export links keep rows of their own for any file.
  return docs.filter((d) => d.analyzer !== 'naming' && d.analyzer !== 'export-links')
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-quake-'))
  const project = path.join(tmp, 'project')
  for (const [rel, bytes] of Object.entries(FIXTURE)) {
    const abs = path.join(project, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
  }
  const launched = await launchApp(path.join(tmp, 'userData'))
  app = launched.app
  page = launched.page
  base = launched.base
  await ensureProfile(page, base, 'Tester')
  await addFolder(page, base, 'e2e-quake-fixture', project)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('a map is read in the worker thread and stored with its counts and bounds', async () => {
  await expect.poll(async () => (await rowsOf('maps/level.map')).length, { timeout: 120_000, message: 'the quake-map row' }).toBe(1)
  const [row] = await rowsOf('maps/level.map')
  expect(row!.analyzer).toBe('quake-map')
  expect(row!.error ?? null).toBeNull()
  expect(row!.data).toMatchObject({
    kind: 'quake-map',
    ranIn: 'worker',
    format: 'valve220',
    entities: 3,
    pointEntities: 1,
    brushEntities: 1,
    brushes: 2,
    faces: 12,
    invalidBrushes: 0,
    playerStarts: 1,
    wads: ['one.wad', 'two.wad'],
    bounds: { min: [0, 0, 0], max: [116, 64, 96] },
    boundsPartial: false,
  })
})

test('the map has a WebP thumbnail on the thumbnail route', async () => {
  await expect.poll(async () => (await rowsOf('maps/level.map')).length, { timeout: 120_000, message: 'the quake-map row' }).toBe(1)
  const [row] = await rowsOf('maps/level.map')
  // Drawn in the bundled worker, encoded by the packaged server.
  expect(row!.data).toMatchObject({ ranIn: 'worker', thumbnail: 'drawn' })
  const file = await fileByPath(page, base, 'maps/level.map')
  const res = await page.request.get(`${base}/files/${file.id}/thumbnail`)
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toBe('image/webp')
  const body = await res.body()
  expect(body.subarray(8, 12).toString('latin1')).toBe('WEBP')
  // A blank 256 px WebP is only some tens of bytes.
  expect(body.length).toBeGreaterThan(500)
})

test('a WAD gets its row', async () => {
  await expect.poll(async () => (await rowsOf('wads/base.wad')).length, { timeout: 120_000, message: 'the quake-wad row' }).toBe(1)
  const [row] = await rowsOf('wads/base.wad')
  expect(row!.analyzer).toBe('quake-wad')
  expect(row!.error ?? null).toBeNull()
  expect(row!.data).toMatchObject({ kind: 'quake-wad', flavour: 'WAD2', entries: 4 })
})

for (const rel of ['web/app.js.map', 'web/bundle.map']) {
  test(`${rel}, a web source map, gets no row and no error`, async () => {
    // The map and WAD rows above show that analysis has run.
    await expect.poll(async () => (await rowsOf('maps/level.map')).length, { timeout: 120_000 }).toBe(1)
    await waitSettled(page, base)
    expect(await rowsOf(rel)).toEqual([])
  })
}

test('the map file page shows the stored analysis', async () => {
  const file = await fileByPath(page, base, 'maps/level.map')
  await page.goto(`${base}/files/${file.id}`)
  await expect(page.getByTestId('metadata-block').filter({ hasText: 'quake-map' })).toContainText('"ranIn": "worker"')
  await expect(page.getByRole('table', { name: 'Quake map facts' })).toContainText('Brushes')
})
