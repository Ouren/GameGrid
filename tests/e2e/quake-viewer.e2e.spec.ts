/**
 * The 3D preview of a .map in the PACKAGED app (docs/engines/quake.md §2.8), on files we write: a
 * closed room whose floor picture has four differently coloured quarters. Checked: the bundled browser
 * worker really loads and is gone afterwards, the loose textures show the right way up and round,
 * the ceiling cut and the layer toggle change the picture, a broken map shows its message, and
 * Compare says maps are not there yet. Pixel checks use sharp with tolerances, never baselines.
 * The fly camera (§4): where the preview opens, keys only with the viewport focused, Esc to orbit, the
 * History tab. The crosshair readout and the entity list (§2.3, §4.5): what is read out while facing
 * each side of a gallery of our own, what the list shows and hides, and where "Go to" puts the camera
 * (the expected places are worked out in tests/int/quake-entities.int.spec.ts). The views for people who
 * do not build levels (§2.7): a click and the keyboard on the overview, a texture of the contact sheet,
 * the view modes and brightness, the level facts, and the links between a FuncGodot map and its scene
 * on both file pages (the expected places are worked out in quake-views-fixture.int.spec.ts).
 * WAD textures (1b-3): the colours of a WAD2 drawn through a made-up palette file and of a WAD3
 * through its own, the banner and the other colours without a palette, and a .wad's texture sheet
 * (the same files are run through without a browser in quake-preview-source.int.spec.ts).
 * No test takes a real pointer lock on purpose, and none stands for a real keyboard's
 * Esc: those are checked by hand (docs/engines/quake.md §4).
 * Every wait is a wait-for-condition; a fixed pause only comes before checking that nothing happened.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { placeholderPalette } from '../../src/engine/quake/palette'
import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import {
  BARE_WAD2_FILE,
  BARE_WAD_MAP,
  BROKEN_MAP,
  FLOOR_COLOURS,
  GALLERY_GO_TO,
  GALLERY_MAP,
  GALLERY_SECRET,
  GODOT_MAP,
  GODOT_PLAIN_SCENE,
  GODOT_SCENE,
  HIGHLIGHT_RGB,
  OPEN_MAP,
  OVERVIEW_CLICK,
  PILLAR_COLOUR,
  PILLAR_LAYER,
  ROOM_EYE,
  ROOM_MAP,
  WAD2_FILE,
  WAD_FLOOR_COLOUR,
  WAD_FLOOR_INDEX,
  WAD_MAP,
  WAD_PILLAR_COLOUR,
  writeQuakeRoom,
} from '../helpers/fixturesQuakeRoom'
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
  await page.getByTestId('quake-tab-layers').click()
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

const readoutName = () => page.getByTestId('quake-readout-name')
const cameraStatus = () => page.getByTestId('quake-camera-status')
const listed = () => page.getByTestId('quake-entity')
const filterBy = (text: string) => page.getByTestId('quake-entity-filter').fill(text)

/** Holds a key until the crosshair reads `name`. The turn may go a little past that. */
async function turnUntil(key: string, name: string): Promise<void> {
  await page.keyboard.down(key)
  try {
    await expect(readoutName()).toHaveText(name, { timeout: 15_000 * TIMEOUT_SCALE })
  } finally {
    await page.keyboard.up(key)
  }
}

test('while flying, the readout names what the crosshair faces, and changes on turning', async () => {
  await openMap(GALLERY_MAP)
  await mode('fly-paused')
  await expect(page.getByTestId('quake-crosshair')).toBeAttached()
  // The crosshair is in the middle of the picture.
  const picture = (await canvas().boundingBox())!
  const middle = await page.getByTestId('quake-crosshair').evaluate((el) => {
    const box = el.getBoundingClientRect()
    return { x: box.x, y: box.y }
  })
  const pictureInPage = await canvas().evaluate((el) => {
    const box = el.getBoundingClientRect()
    return { x: box.x, y: box.y }
  })
  expect(Math.abs(middle.x - pictureInPage.x - picture.width / 2)).toBeLessThanOrEqual(2)
  expect(Math.abs(middle.y - pictureInPage.y - picture.height / 2)).toBeLessThanOrEqual(2)

  await expect(readoutName()).toHaveText('monster_probe')
  await expect(page.getByTestId('quake-crosshair-name')).toHaveText('monster_probe')
  const readout = page.getByTestId('quake-readout')
  await expect(readout).toContainText('Point entity, monster marker')
  await expect(readout).toContainText('ahead')
  await expect(readout).toContainText('(hidden: holds a file path)')
  await expect(readout).not.toContainText(GALLERY_SECRET)
  // Not a live region: it would speak all the time. Nothing is announced for it by itself.
  await expect(readout.locator('[aria-live], [role="status"], [role="alert"]')).toHaveCount(0)
  await expect(cameraStatus()).toHaveText('')

  // A switch in the display panel reaches the crosshair: what is not drawn is not picked.
  const display = page.getByTestId('quake-display').locator('summary')
  await display.click()
  await page.getByTestId('quake-show-markers').uncheck()
  await expect(readoutName()).toHaveText('Nothing')
  await page.getByTestId('quake-show-markers').check()
  await expect(readoutName()).toHaveText('monster_probe')
  await display.click()

  await viewport().focus()
  await turnUntil('ArrowRight', 'func_door')
  await expect(readout).toContainText('east door')
  await page.keyboard.press('KeyR')
  await expect(readoutName()).toHaveText('monster_probe')
  await turnUntil('ArrowLeft', 'The world')
  await expect(readout.getByTestId('quake-entity-keys')).toHaveCount(0)
  await expect(cameraStatus()).not.toContainText('crosshair')
  await page.keyboard.press('KeyI')
  await expect(cameraStatus()).toHaveText('Under the crosshair: the world.')

  await page.getByTestId('quake-orbit').click()
  await mode('orbit')
  await expect(readout).toHaveCount(0)
  await expect(page.getByTestId('quake-crosshair')).toHaveCount(0)
})

test('a second reset to the same player start is a new announcement', async () => {
  await openMap(GALLERY_MAP)
  await viewport().focus()
  await page.keyboard.press('KeyR')
  await expect(cameraStatus()).toHaveText('At player start 1 of 1.')
  // A screen reader speaks what changes: the same words must arrive as a new node.
  await cameraStatus().evaluate((status) => {
    status.setAttribute('data-added', '0')
    new MutationObserver((changes) => {
      const added = changes.reduce((n, change) => n + change.addedNodes.length, 0)
      status.setAttribute('data-added', String(Number(status.getAttribute('data-added')) + added))
    }).observe(status, { childList: true, subtree: true })
  })
  await page.keyboard.press('KeyR')
  await expect(cameraStatus()).not.toHaveAttribute('data-added', '0')
  await expect(cameraStatus()).toHaveText('At player start 1 of 1.')
})

test('the entity list filters, shows keys with paths hidden, marks hidden layers and says why there is no Go to', async () => {
  await openMap(GALLERY_MAP)
  const count = page.getByTestId('quake-entity-count')
  await expect(listed()).toHaveCount(7)
  await expect(count).toHaveText('7 entities shown.')

  await filterBy('MONSTER')
  await expect(listed()).toHaveCount(1)
  await expect(count).toHaveText('1 entity shown. 6 of 7 do not match the filter.')
  await expect(listed()).toContainText('Point entity, monster marker')
  const select = page.getByTestId('quake-entity-select')
  await expect(select).toHaveAttribute('aria-expanded', 'false')
  await select.focus()
  await page.keyboard.press('Enter')
  await expect(select).toHaveAttribute('aria-expanded', 'true')
  const keys = listed().getByTestId('quake-entity-keys')
  await expect(keys).toContainText('ahead')
  await expect(keys).toContainText('(hidden: holds a file path)')
  await expect(page.getByTestId('quake-entities')).not.toContainText(GALLERY_SECRET)

  await filterBy('item_hidden')
  await expect(listed()).toContainText('Hidden: its layer or group is switched off')
  await page.getByTestId('quake-tab-layers').click()
  await page.getByTestId('quake-layers').getByLabel(/Layer: Kept back/).check()
  await page.getByTestId('quake-tab-entities').click()
  await expect(listed()).not.toContainText('Hidden:')

  await filterBy('trigger_relay')
  await expect(page.getByTestId('quake-entity-nogoto')).toHaveText('No Go to: it has no origin and no brushes.')
  await expect(page.getByTestId('quake-entity-goto')).toHaveCount(0)

  await filterBy('nothing like this')
  await expect(listed()).toHaveCount(0)
  await expect(count).toHaveText('No entity matches the filter.')
})

test('Go to moves the camera to look at the entity; from orbit it switches to paused fly', async () => {
  await openMap(GALLERY_MAP)
  await page.getByTestId('quake-orbit').click()
  await mode('orbit')
  await filterBy('func_door')
  await page.getByRole('button', { name: /^Go to func_door, entity \d+$/ }).click()
  await mode('fly-paused')
  expect(await page.evaluate(() => document.pointerLockElement === null)).toBe(true)
  await expect(viewer()).toHaveAttribute('data-camera-position', GALLERY_GO_TO.door.position)
  await expect(viewer()).toHaveAttribute('data-camera-yaw', GALLERY_GO_TO.door.yaw)
  await expect(readoutName()).toHaveText('func_door')
  await expect(cameraStatus()).toContainText('Looking at func_door.')

  // While flying already, and by keyboard.
  await filterBy('monster_probe')
  await page.getByTestId('quake-entity-goto').focus()
  await page.keyboard.press('Enter')
  await expect(viewer()).toHaveAttribute('data-camera-position', GALLERY_GO_TO.monster.position)
  await expect(viewer()).toHaveAttribute('data-camera-yaw', GALLERY_GO_TO.monster.yaw)
  await expect(readoutName()).toHaveText('monster_probe')
  await expect(cameraStatus()).toHaveText('Looking at monster_probe.')

  // A trigger is not drawn until its switch is on: the row and the announcement both say so.
  await filterBy('trigger_once')
  await expect(listed()).toContainText('Not shown: turn on Show trigger and tool brushes.')
  await page.getByTestId('quake-entity-goto').click()
  await expect(cameraStatus()).toHaveText('Looking at trigger_once. It is not shown: turn on Show trigger and tool brushes.')
})

test('after a lost graphics context the status does not say to press Enter', async () => {
  await openMap(GALLERY_MAP)
  await page.getByTestId('quake-orbit').click()
  await page.getByTestId('quake-reset-spawn').click()
  await expect(cameraStatus()).toContainText('Press Enter')
  await canvas().evaluate((el) => (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext())
  await expect(preview().getByRole('alert')).toContainText('the graphics context was lost')
  await expect(cameraStatus()).toHaveText('')
  await expect(page.getByTestId('quake-readout')).toHaveCount(0)
  await expect(page.getByTestId('quake-crosshair')).toHaveCount(0)
  await page.getByTestId('quake-reset-spawn').click()
  await expect(cameraStatus()).not.toContainText('Press Enter')
  await preview().getByRole('button', { name: 'Reload preview' }).click()
  await expect(cameraStatus()).toContainText('Press Enter')
  await expect(readoutName()).toHaveText('monster_probe')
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

/** Opens one of the panels that start closed. */
const openPanel = (testId: string) => page.getByTestId(testId).locator('summary').first().click()

/** The placeholder colour of the WAD2 floor: what it is drawn in without a palette. */
const PLACEHOLDER_FLOOR = [...placeholderPalette('wadfloor').rgb.subarray(WAD_FLOOR_INDEX * 3, WAD_FLOOR_INDEX * 3 + 3)] as Rgb

test('WAD textures show in the 3D view: a WAD2 through the palette file, a WAD3 through its own palette', async () => {
  const before = workers.length
  await openMap(WAD_MAP)
  await mode('orbit')
  await poll(() => countOf(WAD_FLOOR_COLOUR), 'the floor from the WAD2, in the palette file’s colour').toBeGreaterThan(500)
  await poll(() => countOf(WAD_PILLAR_COLOUR), 'the pillar from the WAD3').toBeGreaterThan(100)
  expect(await countOf(PLACEHOLDER_FLOOR), 'no placeholder colour').toBeLessThan(50)
  await expect(page.getByTestId('quake-palette-banner')).toHaveCount(0)
  await expect(page.getByTestId('quake-notices').locator('[data-notice="wads-missing"]')).toContainText('absent.wad')
  await expect(page.getByTestId('quake-notices')).not.toContainText('not shown yet')
  await expect(page.getByTestId('quake-missing')).toHaveCount(0)
  await page.getByTestId('quake-tab-textures').click()
  await expect(page.getByTestId('quake-texture').filter({ hasText: 'wadfloor' }).getByTestId('quake-texture-from')).toHaveText('From floors.wad')
  await expect(page.getByTestId('quake-texture').filter({ hasText: 'WadPillar' }).getByTestId('quake-texture-from')).toHaveText('From pillars.wad')
  await expect(page.getByTestId('quake-texture-picture')).toHaveCount(2)
  // The worker that read the WADs is ended, while the page stays open.
  await expect.poll(() => workers.slice(before).filter((w) => !w.closed).length, { timeout: 15_000 * TIMEOUT_SCALE, message: 'the worker was terminated' }).toBe(0)
})

test('without a palette file the banner says so, and the colours are placeholders', async () => {
  await openMap(BARE_WAD_MAP)
  await mode('orbit')
  await expect(page.getByTestId('quake-palette-banner')).toBeVisible()
  await expect(page.getByTestId('quake-palette-banner')).toContainText('No palette found, so some colours are placeholders.')
  await expect(page.getByTestId('quake-palette-banner')).toContainText('or a gfx folder in it')
  await expect(page.getByTestId('quake-palette-banner')).toContainText('usually packed inside id1/pak0.pak')
  await poll(() => countOf(PLACEHOLDER_FLOOR), 'the floor in its placeholder colour').toBeGreaterThan(500)
  expect(await countOf(WAD_FLOOR_COLOUR), 'not the palette’s colour').toBeLessThan(50)
  await poll(() => countOf(WAD_PILLAR_COLOUR), 'a WAD3 keeps its own colours').toBeGreaterThan(100)
})

test('a .wad file has a texture sheet of its own, drawn without WebGL', async () => {
  await page.goto(`${base}/files/${(await fileByPath(page, base, WAD2_FILE)).id}`)
  await expect(preview()).toHaveAttribute('data-kind', 'quake-wad')
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 * TIMEOUT_SCALE })
  const tiles = page.getByTestId('quake-texture')
  await expect(tiles).toHaveCount(2)
  await expect(tiles.filter({ hasText: 'wadfloor' })).toContainText('64 × 64 px')
  await expect(page.getByTestId('quake-texture-picture')).toHaveCount(2)
  await expect(page.getByTestId('quake-palette-banner')).toHaveCount(0)
  await expect(preview().locator('canvas[data-frames]')).toHaveCount(0)
  // The tile's own pixels: the palette file's colour, exactly.
  const pixel = () =>
    tiles
      .filter({ hasText: 'wadfloor' })
      .locator('canvas')
      .evaluate((el) => [...(el as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data])
  await expect.poll(pixel).toEqual([...WAD_FLOOR_COLOUR, 255])

  await page.goto(`${base}/files/${(await fileByPath(page, base, BARE_WAD2_FILE)).id}`)
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 * TIMEOUT_SCALE })
  await expect(page.getByTestId('quake-palette-banner')).toContainText('No palette found, so colours are placeholders.')
  await expect.poll(pixel).toEqual([...PLACEHOLDER_FLOOR, 255])
})

test('Compare says a .wad is not available there yet', async () => {
  const a = (await fileByPath(page, base, WAD2_FILE)).id
  const b = (await fileByPath(page, base, BARE_WAD2_FILE)).id
  await page.goto(`${base}/compare?a=${a}&b=${b}`)
  await expect(page.getByTestId('compare-pane').getByRole('status')).toHaveText(['No preview: WAD texture sheets are not available in Compare yet', 'No preview: WAD texture sheets are not available in Compare yet'])
})

const overview = () => page.getByTestId('quake-overview')
const overviewMap = () => page.getByTestId('quake-overview-map')
const drawn = () => expect(overview()).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 * TIMEOUT_SCALE })

/** Clicks the overview at fractions of its width and height. */
async function clickOverview([fx, fy]: readonly number[]): Promise<void> {
  const box = (await overviewMap().boundingBox())!
  await overviewMap().click({ position: { x: box.width * fx!, y: box.height * fy! } })
}

/** The camera within a click's accuracy of a map place: a pixel of the page is about a map unit. */
async function expectNear([x, y, z]: readonly number[]): Promise<void> {
  await expect
    .poll(
      async () => {
        const [gotX, gotY, gotZ] = await at()
        const near = Math.abs(gotX - x!) < 4 && Math.abs(gotY - y!) < 4 && Math.abs(gotZ - z!) < 0.05
        return near ? 'there' : `at ${gotX} ${gotY} ${gotZ}`
      },
      { message: `the camera near ${x} ${y} ${z}` },
    )
    .toBe('there')
}

test('a click on the overview flies there, at eye height on the floor shown, without the pointer', async () => {
  await openRoom()
  await page.getByTestId('quake-orbit').click()
  await mode('orbit')
  await openPanel('quake-overview-panel')
  await drawn()
  await expect(page.getByTestId('quake-overview-arrow'), 'no arrow without a fly camera').toBeHidden()

  // The slider keeps inside the panel: no side margins on top of its full width.
  const panel = (await overview().boundingBox())!
  const slider = (await page.getByTestId('quake-overview-floor').boundingBox())!
  expect(slider.x + slider.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5)

  await overviewMap().scrollIntoViewIfNeeded()
  const planAt = (await overviewMap().boundingBox())!.y
  await clickOverview(OVERVIEW_CLICK.at)
  await mode('fly-paused')
  // The readout that appears with flying is below the plan: the plan stays under the pointer.
  await expect(page.getByTestId('quake-readout')).toBeVisible()
  expect((await overviewMap().boundingBox())!.y).toBeCloseTo(planAt, 0)
  await expectNear(OVERVIEW_CLICK.position)
  await expect(viewer()).toHaveAttribute('data-camera-yaw', '90.00')
  expect(await page.evaluate(() => document.pointerLockElement === null)).toBe(true)
  await expect(cameraStatus()).toContainText('At the place picked on the overview.')
  // The arrow is where the click was.
  const arrow = page.getByTestId('quake-overview-arrow')
  await expect(arrow).toBeVisible()
  await expect.poll(async () => Math.abs(Number(await arrow.getAttribute('data-left')) - OVERVIEW_CLICK.at[0] * 100)).toBeLessThan(1.5)
  expect(Math.abs(Number(await arrow.getAttribute('data-top')) - OVERVIEW_CLICK.at[1] * 100)).toBeLessThan(1.5)

  // By keyboard: the pointer starts on the camera, moves west, and Enter goes there.
  const [x] = await at()
  await overviewMap().focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('quake-overview-status')).toContainText('Pointer at X')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await at())[0], { message: 'west of where it was' }).toBeLessThan(x - 3)

  // The whole level: the same place is now on top of the roof.
  await page.getByTestId('quake-overview-floor').focus()
  await page.keyboard.press('End')
  await drawn()
  await clickOverview(OVERVIEW_CLICK.at)
  await expect.poll(async () => (await at())[2]).toBeCloseTo(112 + (OVERVIEW_CLICK.position[2] - 16), 1)
})

test('choosing a texture on the sheet paints its faces, and choosing it again takes that away', async () => {
  await openOrbitRoom()
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the floor').toBeGreaterThan(500)
  const floorPixels = await countOf(FLOOR_COLOURS.topLeft)
  const before = await countOf(HIGHLIGHT_RGB)
  await page.getByTestId('quake-tab-textures').click()
  const tile = page.getByTestId('quake-texture').filter({ hasText: 'floor' })
  await expect(tile).toContainText('64 × 64 px')
  await expect(tile).toContainText('1 face')
  await expect(page.getByTestId('quake-texture').filter({ hasText: 'nothere' })).toHaveAttribute('data-state', 'failed')

  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'true')
  await poll(() => countOf(HIGHLIGHT_RGB), 'the floor is painted').toBeGreaterThan(before + 1000)
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'in place of its picture').toBeLessThan(floorPixels / 20)
  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'false')
  await poll(() => countOf(HIGHLIGHT_RGB), 'no paint').toBeLessThan(before + 20)
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the picture again').toBeGreaterThan(floorPixels * 0.95)
})

test('the view modes and the brightness change the picture, and it all comes back', async () => {
  await openOrbitRoom()
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'the floor').toBeGreaterThan(500)
  const textured = await countOf(FLOOR_COLOURS.topLeft)
  const back = async (what: string) => {
    await poll(() => countOf(FLOOR_COLOURS.topLeft), what).toBeGreaterThan(textured * 0.95)
    expect(await countOf(FLOOR_COLOURS.topLeft), what).toBeLessThan(textured * 1.05)
  }
  await openPanel('quake-display')
  for (const name of ['flat', 'wireframe'] as const) {
    await page.getByTestId(`quake-mode-${name}`).check()
    await poll(() => countOf(FLOOR_COLOURS.topLeft), `no picture when ${name}`).toBeLessThan(textured / 20)
    await page.getByTestId('quake-mode-textured').check()
    await back(`textured after ${name}`)
  }
  await page.getByTestId('quake-brightness').fill('0.5')
  await poll(() => countOf(FLOOR_COLOURS.topLeft), 'darker').toBeLessThan(textured / 20)
  await page.getByTestId('quake-brightness').fill('1')
  await back('at full brightness again')
})

test('the level facts name the level and count what it holds', async () => {
  await openRoom()
  await page.getByTestId('quake-tab-facts').click()
  await expect(page.getByTestId('quake-fact-name')).toHaveText('room.map')
  await expect(page.getByTestId('quake-fact-size')).toContainText('288 west to east × 288 south to north × 112 high')
  await expect(page.getByTestId('quake-fact-layers')).toContainText('1 layer besides the default one, 0 groups')
  await expect(page.getByTestId('quake-fact-textures')).toContainText('2 shown, 1 missing')
  await expect(page.getByTestId('quake-fact-classes')).toContainText('info_player_start')
})

test('the bottom inspector tabs keep legend, notices and texture status accessible with zero redraws on switch', async () => {
  await openOrbitRoom()
  const tabs = page.getByTestId('quake-inspector-tabs')
  await expect(tabs.getByRole('tablist')).toBeVisible()
  await expect(page.getByTestId('quake-tab-entities')).toHaveAttribute('aria-selected', 'true')
  // Textures grid is unmounted and facts are lazy until their tabs are opened.
  await expect(page.getByTestId('quake-texture')).toHaveCount(0)
  await expect(page.getByTestId('quake-fact-name')).toHaveCount(0)
  await expect(page.getByTestId('quake-texture-chosen')).toBeAttached()

  await pause()
  const before = await frames()
  for (const tab of ['quake-tab-layers', 'quake-tab-textures', 'quake-tab-facts', 'quake-tab-entities'] as const) {
    await page.getByTestId(tab).click()
    await expect(page.getByTestId(tab)).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('quake-legend')).toBeVisible()
    await expect(page.getByTestId('quake-notices')).toBeVisible()
    await expect(page.getByTestId('quake-missing')).toBeVisible()
    await expect(page.getByTestId('quake-texture-chosen')).toBeAttached()
  }
  await pause()
  expect(await frames(), 'switching inspector tabs draws no WebGL frames').toBe(before)

  // Textures unmounts again when leaving the Textures tab, while chosen status stays visible.
  await page.getByTestId('quake-tab-textures').click()
  await expect(page.getByTestId('quake-texture').first()).toBeVisible()
  await page.getByTestId('quake-texture').filter({ hasText: 'floor' }).click()
  await expect(page.getByTestId('quake-texture-chosen')).toContainText('Chosen: floor.')
  await page.getByTestId('quake-tab-facts').click()
  await expect(page.getByTestId('quake-texture')).toHaveCount(0)
  await expect(page.getByTestId('quake-texture-chosen')).toBeVisible()
  await expect(page.getByTestId('quake-texture-chosen')).toContainText('Chosen: floor.')
  await expect(page.getByTestId('quake-fact-name')).toHaveText('room.map')
})

test('a map links to the scene built from it, and the scene links back', async () => {
  const id = async (rel: string) => (await fileByPath(page, base, rel)).id
  const asked: string[] = []
  const note = (request: { url(): string }) => void (request.url().endsWith('/quake-links') && asked.push(new URL(request.url()).pathname))
  page.on('request', note)
  await openMap(GODOT_MAP)
  const links = page.getByTestId('quake-links')
  await expect(links).toContainText('Built into scene')
  // The preview searched the project for its textures: the page has the links, and asks for nothing.
  await pause()
  expect(asked).toEqual([])
  await links.getByRole('link', { name: GODOT_SCENE }).click()
  await expect(page).toHaveURL(new RegExp(`/files/${await id(GODOT_SCENE)}$`))
  await expect(links).toContainText('Built from map')
  await links.getByRole('link', { name: GODOT_MAP }).click()
  await expect(page).toHaveURL(new RegExp(`/files/${await id(GODOT_MAP)}$`))
  await expect(links).toContainText('Built into scene')
  // A scene that names no map, and a map outside Godot, say nothing about it.
  for (const rel of [GODOT_PLAIN_SCENE, ROOM_MAP]) {
    await page.goto(`${base}/files/${await id(rel)}`)
    await expect(page.getByTestId('file-title')).toBeVisible()
    await expect(links).toHaveCount(0)
    await expect(page.getByTestId('quake-links-finding')).toHaveCount(0)
  }
  // Only the linked scene's page had anything to ask for.
  expect([...new Set(asked)]).toEqual([`/files/${await id(GODOT_SCENE)}/quake-links`])
  page.off('request', note)
})

/**
 * The link lookup is held in the browser's request for it. A page that waited for the links itself
 * would send no such request: there would be no placeholder and nothing to hold, so this test would
 * fail, however fast the lookup. The heading and the tag are checked while the request is still held.
 */
test('a slow search for linked maps holds up neither the page nor adding a tag', async () => {
  const scene = (await fileByPath(page, base, GODOT_SCENE)).id
  const url = `**/files/${scene}/quake-links`
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  let held = 0
  let answered = false
  await page.route(url, async (route) => {
    held++
    await gate
    answered = true
    await route.continue()
  })
  try {
    await page.goto(`${base}/files/${scene}`)
    const finding = page.getByTestId('quake-links-finding')
    await expect(finding).toHaveText('Finding linked maps…')
    await expect.poll(() => held, { message: 'the links are being fetched' }).toBe(1)
    await expect(page.getByTestId('file-title')).toBeVisible()
    await page.getByTestId('tag-add-input').fill('e2e-links-wait')
    await page.getByTestId('tag-add-submit').click()
    await expect(page.getByTestId('tag-row').filter({ hasText: 'e2e-links-wait' })).toBeVisible({ timeout: 20_000 * TIMEOUT_SCALE })
    // Both happened with the answer still held.
    expect(answered).toBe(false)
    await expect(finding).toBeVisible()
    await expect(page.getByTestId('quake-links')).toHaveCount(0)

    release()
    await expect(page.getByTestId('quake-links').getByRole('link', { name: GODOT_MAP })).toBeVisible({ timeout: 20_000 * TIMEOUT_SCALE })
    await expect(finding).toHaveCount(0)
    // Adding the tag rendered the page again without asking a second time.
    expect(held).toBe(1)
  } finally {
    release()
    await page.unroute(url)
  }
})

test('no console or page errors', () => {
  expect(errors).toEqual([])
})
