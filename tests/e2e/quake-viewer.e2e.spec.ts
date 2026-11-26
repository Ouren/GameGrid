/**
 * The 3D preview of a .map in the PACKAGED app (docs/engines/quake.md §2.8), on files we write: a
 * closed room whose floor picture has four differently coloured quarters. Checked: the bundled browser
 * worker really loads and is gone afterwards, the loose textures show the right way up and round,
 * the ceiling cut and the layer toggle change the picture, a broken map shows its message, and
 * Compare says maps are not there yet. Pixel checks use sharp with tolerances, never baselines.
 * The fly camera (§4): where the preview opens, keys only with the viewport focused, Esc to orbit, the
 * History tab. No test takes a real pointer lock on purpose, and none stands for a real keyboard's
 * Esc: those are checked by hand (docs/engines/quake.md §4).
 * Every wait is a wait-for-condition; a fixed pause only comes before checking that nothing happened.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { BROKEN_MAP, FLOOR_COLOURS, OPEN_MAP, PILLAR_COLOUR, PILLAR_LAYER, ROOM_EYE, ROOM_MAP, writeQuakeRoom } from '../helpers/fixturesQuakeRoom'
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

async function openMap(rel: string): Promise<void> {
  await page.goto(`${base}/files/${(await fileByPath(page, base, rel)).id}`)
  await expect(preview()).toHaveAttribute('data-kind', 'quake-map')
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 * TIMEOUT_SCALE })
}

/** The room has a player start, so it opens in fly mode there. */
const openRoom = () => openMap(ROOM_MAP)

const viewer = () => page.getByTestId('quake-viewer')
const viewport = () => page.getByRole('group', { name: /3D view of the map/ })
const hook = async (name: 'position' | 'yaw') => (await viewer().getAttribute(`data-camera-${name}`)) ?? ''
const at = async () => (await hook('position')).split(',').map(Number) as [number, number, number]
const spawnText = ROOM_EYE.map((n) => n.toFixed(2)).join(',')
const frames = async () => Number((await canvas().getAttribute('data-frames')) ?? 0)
const mode = (value: string | RegExp) => expect(viewer()).toHaveAttribute('data-camera-mode', value)

/** For a check that nothing happens: there is no condition to wait for. */
const pause = () => page.waitForTimeout(500)

async function expectAtSpawn(): Promise<void> {
  await expect(viewer()).toHaveAttribute('data-camera-position', spawnText)
  await expect(viewer()).toHaveAttribute('data-camera-yaw', '90.00')
}

/** The room in orbit mode with the whole level framed, as the pictures below need it. */
async function openOrbitRoom(): Promise<void> {
  await openRoom()
  await page.getByTestId('quake-orbit').click()
  await mode('orbit')
  const resumed = await canvas().getAttribute('data-camera')
  await page.getByTestId('quake-reset-view').click()
  await expect.poll(() => canvas().getAttribute('data-camera'), { message: 'the level is framed' }).not.toBe(resumed)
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
  await openOrbitRoom()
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
  await openOrbitRoom()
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
  await openOrbitRoom()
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
  await openOrbitRoom()
  const layer = page.getByTestId('quake-layers').getByLabel(`Layer: ${PILLAR_LAYER}`)
  await expect(layer).toBeChecked()
  await poll(() => countOf(PILLAR_COLOUR), 'the pillar').toBeGreaterThan(200)
  await layer.uncheck()
  await poll(() => countOf(PILLAR_COLOUR), 'no pillar').toBeLessThan(20)
  await layer.check()
  await poll(() => countOf(PILLAR_COLOUR), 'the pillar again').toBeGreaterThan(200)
})

test('the view turns by keyboard, and Reset view brings it back', async () => {
  await openOrbitRoom()
  const camera = () => canvas().getAttribute('data-camera')
  const first = await camera()
  await page.getByRole('group', { name: /3D view of the map/ }).focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(camera).not.toBe(first)
  await page.getByTestId('quake-reset-view').click()
  await expect.poll(camera).toBe(first)
})

test('a map with a player start opens in paused fly at the spawn, without taking focus or the pointer', async () => {
  await openRoom()
  await mode('fly-paused')
  await expectAtSpawn()
  await expect(viewport()).not.toBeFocused()
  expect(await page.evaluate(() => document.pointerLockElement === null)).toBe(true)
  await expect(page.getByTestId('quake-fly-overlay')).toHaveText('Click or press Enter to look around')
  // Looking north from the spawn: the floor's north-east quarter is straight ahead.
  await poll(() => countOf(FLOOR_COLOURS.topRight), 'the floor ahead').toBeGreaterThan(500)
  // The controls are there to read, and describe the viewport.
  const list = page.getByTestId('quake-controls')
  await expect(list).toBeVisible()
  await expect(list).toContainText(/Move: (WASD positions|\S{4})/)
  await expect(viewport()).toHaveAttribute('aria-describedby', (await list.getAttribute('id'))!)
  await expect(page.getByTestId('quake-ceiling-on'), 'the cut belongs to orbit').toHaveCount(0)
})

test('keys move the camera only while the viewport has focus, and the hooks say where it is', async () => {
  await openRoom()
  await expectAtSpawn()
  await page.keyboard.down('KeyW')
  await pause()
  await page.keyboard.up('KeyW')
  await expectAtSpawn()

  await viewport().focus()
  await pause()
  await expectAtSpawn()
  await page.keyboard.down('KeyW')
  await expect.poll(async () => (await at())[1], { message: 'W flies north' }).toBeGreaterThan(ROOM_EYE[1] + 40)
  await page.keyboard.up('KeyW')
  await pause()
  const rest = await hook('position')
  await pause()
  expect(await hook('position'), 'released: it stays').toBe(rest)
  const [x, , z] = await at()
  expect([x, z]).toEqual([ROOM_EYE[0], ROOM_EYE[2]])
  expect(await hook('yaw')).toBe('90.00')

  await page.keyboard.down('ArrowLeft')
  await expect.poll(async () => Number(await hook('yaw')), { message: 'the left arrow turns left' }).toBeGreaterThan(100)
  await page.keyboard.up('ArrowLeft')
  await page.keyboard.press('KeyR')
  await expectAtSpawn()

  await page.keyboard.press('Tab')
  await expect(viewport(), 'Tab leaves the viewport').not.toBeFocused()
  await page.keyboard.down('KeyW')
  await pause()
  await page.keyboard.up('KeyW')
  await expectAtSpawn()
})

test('Esc goes to orbit without moving the view, and the ceiling setting comes back with it', async () => {
  await openRoom()
  await viewport().focus()
  await page.keyboard.press('Escape')
  await mode('orbit')
  await expect(page.getByTestId('quake-camera-status')).toHaveText('Orbit view.')
  await pause()
  await expectAtSpawn()
  const cut = page.getByTestId('quake-ceiling-on')
  await expect(cut).toBeChecked()
  await cut.uncheck()
  await page.getByTestId('quake-reset-spawn').click()
  await mode('fly-paused')
  await expectAtSpawn()
  await expect(cut).toHaveCount(0)
  await viewport().focus()
  await page.keyboard.press('Escape')
  await mode('orbit')
  await expect(cut).not.toBeChecked()
})

test('switching to the History tab lets go of the keys and draws nothing', async () => {
  await openRoom()
  await viewport().focus()
  const before = await frames()
  await page.keyboard.down('KeyW')
  await expect.poll(frames, { message: 'a held key keeps drawing' }).toBeGreaterThan(before + 10)
  // By script, so that no pointer or focus moves first: the preview just becomes hidden.
  await page.getByTestId('file-tab-history').evaluate((el) => (el as HTMLElement).click())
  await expect(viewport()).toBeHidden()
  await pause()
  const hidden = { frames: await frames(), position: await hook('position') }
  await pause()
  expect({ frames: await frames(), position: await hook('position') }, 'nothing while hidden, with the key still down').toEqual(hidden)
  await page.getByTestId('file-tab-preview').click()
  await expect(viewport()).toBeVisible()
  await viewport().focus()
  await pause()
  expect(await hook('position'), 'the key was let go').toBe(hidden.position)
  await page.keyboard.up('KeyW')
})

test('the fly settings are saved when they are committed', async () => {
  await openRoom()
  const saved = () => page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/profiles/') && r.ok())
  const fov = page.getByTestId('quake-fly-fov')
  const speed = page.getByTestId('quake-fly-speed')
  await expect(fov).toHaveValue('70')
  const first = saved()
  await fov.fill('90')
  await first
  // A speed changed by a key is saved once it has rested.
  const second = saved()
  await viewport().focus()
  await page.keyboard.press('Equal')
  await expect(speed).toHaveValue('1.4')
  await second
  await openRoom()
  await expect(fov).toHaveValue('90')
  await expect(speed).toHaveValue('1.4')
  for (const [slider, value] of [
    [fov, '70'],
    [speed, '1'],
  ] as const) {
    const back = saved()
    await slider.fill(value)
    await back
  }
})

test('a map without a player start opens in orbit with the ceiling cut, and Fly starts in the middle', async () => {
  await openMap(OPEN_MAP)
  await mode('orbit')
  await expect(page.getByTestId('quake-ceiling-on')).toBeChecked()
  await poll(() => countOf(FLOOR_COLOURS.topRight), 'the floor').toBeGreaterThan(200)
  // Last: this click may really take the pointer, and the next page load gives it back.
  await page.getByTestId('quake-fly').click()
  await mode(/^fly-(paused|locked)$/)
  await expect(viewer()).toHaveAttribute('data-camera-position', '120.00,128.00,48.00')
  await expect(viewer()).toHaveAttribute('data-camera-yaw', '90.00')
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
