/**
 * The 3D preview of a .map in the PACKAGED app (docs/engines/quake.md §2.8), on files we write: a
 * closed room whose floor picture has four differently coloured quarters. Checked: the bundled browser
 * worker really loads and is gone afterwards, the loose textures show the right way up and round,
 * the ceiling cut and the layer toggle change the picture, a broken map shows its message, and
 * Compare says maps are not there yet. Pixel checks use sharp with tolerances, never baselines.
 * Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { BROKEN_MAP, FLOOR_COLOURS, PILLAR_COLOUR, PILLAR_LAYER, ROOM_MAP, writeQuakeRoom } from '../helpers/fixturesQuakeRoom'
import { fileByPath } from '../helpers/reviewApi'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

test.describe.configure({ mode: 'serial' })

let tmp: string
let app: ElectronApplication
let page: Page
let base: string
const errors: string[] = []
/** Every worker the window has started, and whether each is still running. */
const workers: { url: string; closed: boolean }[] = []

const preview = () => page.getByTestId('preview')
const canvas = () => preview().locator('canvas').first()

type Rgb = [number, number, number]

interface Seen {
  count: number
  x: number
  y: number
}

/** The pixels of the canvas close to a colour: how many, and their middle. */
async function seen(colour: Rgb): Promise<Seen> {
  // The overlays have colours of their own: only the render is counted.
  const png = await canvas().screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let count = 0
  let x = 0
  let y = 0
  for (let i = 0; i < data.length; i += info.channels) {
    if (Math.abs(data[i]! - colour[0]) > 40 || Math.abs(data[i + 1]! - colour[1]) > 40 || Math.abs(data[i + 2]! - colour[2]) > 40) continue
    const at = i / info.channels
    count++
    x += at % info.width
    y += Math.floor(at / info.width)
  }
  return { count, x: count ? x / count : 0, y: count ? y / count : 0 }
}

const countOf = async (colour: Rgb) => (await seen(colour)).count
const poll = (read: () => Promise<number>, message: string) => expect.poll(read, { timeout: 20_000 * TIMEOUT_SCALE, message })

async function openRoom(): Promise<void> {
  await page.goto(`${base}/files/${(await fileByPath(page, base, ROOM_MAP)).id}`)
  await expect(preview()).toHaveAttribute('data-kind', 'quake-map')
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 * TIMEOUT_SCALE })
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-quake-viewer-'))
  const project = path.join(tmp, 'project')
  fs.mkdirSync(project)
  await writeQuakeRoom(project)
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Tester')
  await addFolder(page, base, 'e2e-quake-viewer-fixture', project)
  await waitSettled(page, base)
  // Listening before any map page is opened, so that no worker is missed.
  page.on('worker', (worker) => {
    const entry = { url: worker.url(), closed: false }
    workers.push(entry)
    worker.on('close', () => void (entry.closed = true))
  })
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('the map is drawn: the bundled worker loads, and the loose textures show', async () => {
  const before = workers.length
  await openRoom()
  // A script of the app's own bundle, or a blob the bundle made from one.
  expect(workers.slice(before).map((w) => w.url).join('\n'), 'the map worker was started from the app bundle').toMatch(/\/_next\/|^blob:http:\/\/127\.0\.0\.1/m)
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the floor picture').toBeGreaterThan(500)
  await poll(() => countOf(PILLAR_COLOUR), 'the pillar picture').toBeGreaterThan(200)
  await expect(page.getByTestId('quake-missing')).toContainText('1 texture not shown')
  await expect(page.getByTestId('quake-missing').locator('li')).toHaveText(['nothere'])
  await expect(page.getByTestId('quake-notices')).toContainText('unused.wad')
  await expect(page.getByTestId('quake-legend')).toContainText('Light')
})

test('nothing is mirrored and no texture is upside down', async () => {
  await openRoom()
  await page.getByTestId('quake-display').locator('summary').click()
  await page.getByTestId('quake-show-markers').uncheck()
  await poll(() => countOf(FLOOR_COLOURS.bottomRight), 'the floor picture').toBeGreaterThan(200)
  const topLeft = await seen(FLOOR_COLOURS.topLeft)
  const topRight = await seen(FLOOR_COLOURS.topRight)
  const bottomLeft = await seen(FLOOR_COLOURS.bottomLeft)
  const bottomRight = await seen(FLOOR_COLOURS.bottomRight)
  for (const [name, quarter] of Object.entries({ topLeft, topRight, bottomLeft, bottomRight })) expect(quarter.count, name).toBeGreaterThan(200)
  expect(topLeft.x).toBeLessThan(topRight.x)
  expect(bottomLeft.x).toBeLessThan(bottomRight.x)
  expect(topLeft.y).toBeLessThan(bottomLeft.y)
  expect(topRight.y).toBeLessThan(bottomRight.y)
})

test('the ceiling cut and its slider change what is seen', async () => {
  await openRoom()
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'cut open at first').toBeGreaterThan(500)
  const open = await countOf(FLOOR_COLOURS.topLeft)
  await expect(page.getByTestId('quake-ceiling-on')).toBeChecked()

  await page.getByTestId('quake-ceiling-on').uncheck()
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the roof hides the floor').toBeLessThan(open / 20)
  await page.getByTestId('quake-ceiling-on').check()
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'cut open again').toBeGreaterThan(open / 2)

  // All the way down, the floor itself is cut away. By keyboard.
  await page.getByTestId('quake-ceiling-height').focus()
  await page.keyboard.press('Home')
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the floor is cut away').toBeLessThan(open / 20)
})

test('switching a layer off removes its brushes', async () => {
  await openRoom()
  const layer = page.getByTestId('quake-layers').getByLabel(`Layer: ${PILLAR_LAYER}`)
  await expect(layer).toBeChecked()
  await poll(() => countOf(PILLAR_COLOUR), 'the pillar').toBeGreaterThan(200)
  await layer.uncheck()
  await poll(() => countOf(PILLAR_COLOUR), 'no pillar').toBeLessThan(20)
  await layer.check()
  await poll(() => countOf(PILLAR_COLOUR), 'the pillar again').toBeGreaterThan(200)
})

test('the view turns by keyboard, and Reset view brings it back', async () => {
  await openRoom()
  const camera = () => canvas().getAttribute('data-camera')
  const first = await camera()
  await page.getByRole('group', { name: /3D view of the map/ }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(camera).not.toBe(first)
  await page.getByTestId('quake-reset-view').click()
  await expect.poll(camera).toBe(first)
})

test('the worker is ended once it has answered, while the map page stays open', async () => {
  const before = workers.length
  await openRoom()
  // Still on the page: leaving it would end every worker whatever the viewer did.
  await expect.poll(() => workers.slice(before).filter((w) => !w.closed).length, { timeout: 15_000 * TIMEOUT_SCALE, message: 'the worker was terminated' }).toBe(0)
  expect(workers.length).toBeGreaterThan(before)
  await expect(preview().locator('canvas')).toHaveCount(1)
})

test('a map that could not be analyzed shows why, and starts no viewer', async () => {
  const before = workers.length
  await page.goto(`${base}/files/${(await fileByPath(page, base, BROKEN_MAP)).id}`)
  await expect(preview()).toContainText('No preview: could not analyse this file: quake:')
  await expect(preview().locator('canvas')).toHaveCount(0)
  expect(workers.length).toBe(before)
})

test('Compare says maps are not available there yet', async () => {
  const a = (await fileByPath(page, base, ROOM_MAP)).id
  const b = (await fileByPath(page, base, BROKEN_MAP)).id
  await page.goto(`${base}/compare?a=${a}&b=${b}`)
  await expect(page.getByTestId('compare-pane').getByRole('status')).toHaveText(['No preview: maps are not available in Compare yet', 'No preview: maps are not available in Compare yet'])
})

test('no console or page errors', () => {
  expect(errors).toEqual([])
})
