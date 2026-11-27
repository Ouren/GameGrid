/**
 * Render on demand, in the PACKAGED app: a 3D preview draws a frame only when something changes.
 * Idle means NO frames (the canvas's data-frames counter) and NO WebGL draw calls over two seconds,
 * counted on the context itself so that any other render loop would show too. Input, a resize and a
 * setting change draw again; a playing clip keeps drawing, but not while paused or offscreen. In a
 * Quake map, the crosshair readout, the entity list, the overview, the texture sheet and the
 * brightness draw nothing: only a change of the view does.
 * That no readout TIMER runs while the view is still cannot be told apart here from the page's other
 * timers: tests/int/quake-entities.int.spec.ts checks that.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, setWindowWidth, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { animatedCubeGlb, REL, writePreviewProject } from '../helpers/fixturesPreview'
import { GALLERY_MAP, ROOM_MAP, WAD_MAP, writeQuakeRoom } from '../helpers/fixturesQuakeRoom'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

const ANIMATED = 'anim/spin.glb'
const IDLE_MS = 2000
const SETTLE_MS = 500

let tmp: string
let app: ElectronApplication
let page: Page
let base: string

const preview = () => page.getByTestId('preview')
const canvas = () => preview().locator('canvas').first()

interface Counts {
  frames: number
  draws: number
}

const counts = (): Promise<Counts> =>
  page.evaluate(() => ({
    frames: Number(document.querySelector<HTMLElement>('[data-testid="preview"] canvas')?.dataset.frames ?? 0),
    draws: (window as unknown as { ggDraws: number }).ggDraws,
  }))

/** For a failure message: input, size and scroll events, and the camera and canvas size at each frame, in the last seconds. */
const trace = (): Promise<string> => page.evaluate(() => (window as unknown as { ggTrace?: () => string }).ggTrace?.() ?? 'no trace')

/** The counts at the end of the last two quiet seconds that were seen; none after a new page. */
let quiet: Counts | undefined

/**
 * Waits for drawing to stop (half a second without a draw), then requires two seconds with nothing drawn, that
 * half second included.
 */
async function expectIdle(label: string): Promise<void> {
  quiet = undefined
  let from = await counts()
  await expect
    .poll(
      async () => {
        from = await counts()
        await page.waitForTimeout(SETTLE_MS)
        return (await counts()).draws - from.draws
      },
      { timeout: 20_000 * TIMEOUT_SCALE, message: `${label}: drawing stops` },
    )
    .toBe(0)
  await page.waitForTimeout(IDLE_MS - SETTLE_MS)
  const end = await counts()
  const drawn = { frames: end.frames - from.frames, draws: end.draws - from.draws }
  const why = drawn.frames || drawn.draws ? `
${await trace()}` : ''
  expect(drawn, `${label}: nothing drawn while idle${why}`).toEqual({ frames: 0, draws: 0 })
  quiet = end
}

/** The action must draw nothing at all, then or in the two seconds after it. */
async function expectNothingDrawn(label: string, action: () => Promise<unknown>): Promise<void> {
  // Already seen quiet for two seconds with nothing drawn since: there is nothing to wait for again.
  let before = await counts()
  if (!quiet || before.frames !== quiet.frames || before.draws !== quiet.draws) {
    await expectIdle(`before ${label}`)
    before = await counts()
  }
  await action()
  await page.waitForTimeout(IDLE_MS)
  const after = await counts()
  expect(after, `${label}: draws nothing`).toEqual(before)
  quiet = after
}

/** The action must draw at least one frame, and drawing must stop again. */
async function expectRedrawThenIdle(label: string, action: () => Promise<unknown>): Promise<void> {
  const before = (await counts()).frames
  await action()
  await expect.poll(async () => (await counts()).frames, { timeout: 15_000 * TIMEOUT_SCALE, message: `${label}: draws a frame` }).toBeGreaterThan(before)
  await expectIdle(label)
}

async function expectDrawing(label: string): Promise<void> {
  const before = (await counts()).frames
  await expect.poll(async () => (await counts()).frames, { timeout: 15_000 * TIMEOUT_SCALE, message: `${label}: keeps drawing` }).toBeGreaterThan(before + 10)
}

async function open(rel: string): Promise<void> {
  quiet = undefined
  await page.goto(`${base}/files/${(await fileByPath(page, base, rel)).id}`)
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-idle-'))
  const root = path.join(tmp, 'project')
  fs.mkdirSync(root)
  await writePreviewProject(root)
  await writeQuakeRoom(root)
  fs.mkdirSync(path.join(root, 'anim'))
  fs.writeFileSync(path.join(root, ...ANIMATED.split('/')), await animatedCubeGlb())
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'idle-fixture', root)
  await waitSettled(page, base)
  await page.addInitScript(() => {
    const w = window as unknown as { ggDraws: number; ggTrace: () => string }
    w.ggDraws = 0
    // Diagnostics only: nothing here changes what the page draws or what the tests require.
    const log: [number, string][] = []
    const note = (what: string) => {
      log.push([Math.round(performance.now()), what])
      if (log.length > 600) log.shift()
    }
    for (const type of ['wheel', 'pointerdown', 'pointerup', 'pointermove', 'resize', 'scroll', 'visibilitychange', 'focus', 'blur'])
      window.addEventListener(type, (e) => note(`${type}${e.isTrusted ? '' : ' (untrusted)'} window=${innerWidth}x${innerHeight} scrollY=${Math.round(scrollY)}`), { capture: true, passive: true })
    new MutationObserver((records) => {
      for (const r of records) {
        const c = r.target as HTMLCanvasElement
        if (!c.matches?.('[data-testid="preview"] canvas')) continue
        const box = c.getBoundingClientRect()
        note(`${r.attributeName} frames=${c.dataset.frames} camera=${c.dataset.camera} canvas=${c.width}x${c.height} at ${box.x.toFixed(1)},${box.y.toFixed(1)}`)
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-frames', 'data-applied', 'width', 'height', 'style'] })
    w.ggTrace = () => {
      const from = performance.now() - 6000
      return log.filter(([t]) => t >= from).slice(-120).map(([t, what]) => `${t} ${what}`).join(String.fromCharCode(10))
    }
    const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...a: unknown[]) => void>
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const real = proto[name]!
      proto[name] = function (this: unknown, ...a: unknown[]) {
        w.ggDraws++
        real.apply(this, a)
      }
    }
  })
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

for (const [name, rel] of [
  ['a GLB', REL.cube],
  ['a Godot scene', REL.scene],
] as const) {
  test(`${name}: no frames while idle`, async () => {
    await open(rel)
    expect((await counts()).draws, 'it was drawn at all').toBeGreaterThan(0)
    await expectIdle(name)
  })
}

test('orbit, resize, a setting and reset view each draw again, then it is idle again', async () => {
  await open(REL.cube)
  await expectIdle('loaded')
  await expectRedrawThenIdle('orbit', async () => {
    const box = (await canvas().boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 20, { steps: 8 })
    await page.mouse.up()
  })
  await expectRedrawThenIdle('resize', () => setWindowWidth(app, page, 1400))
  await expectRedrawThenIdle('wireframe', () => page.getByLabel('Wireframe', { exact: true }).check())
  const panel = page.getByTestId('viewport-controls')
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click()
  await expectIdle('controls open')
  await expectRedrawThenIdle('lighting preset', () => page.getByLabel('Lighting preset', { exact: true }).selectOption('outdoor'))
  await expectRedrawThenIdle('reset view', () => page.getByLabel('Reset view', { exact: true }).click())
})

test('a Quake map: idle after loading, and again after a toggle, an orbit and the ceiling cut', async () => {
  await open(ROOM_MAP)
  expect((await counts()).draws, 'it was drawn at all').toBeGreaterThan(0)
  await expectIdle('map loaded')
  // It opens flying at its player start; this test is about the orbit view.
  await expectRedrawThenIdle('to orbit', () => page.getByTestId('quake-orbit').click())
  await expectRedrawThenIdle('framed', () => page.getByTestId('quake-reset-view').click())
  await page.getByTestId('quake-display').locator('summary').click()
  await expectIdle('map settings open')
  await expectRedrawThenIdle('highlight brush entities', () => page.getByTestId('quake-highlight').check())
  // Closed before the drag: on a narrow picture (an earlier test narrows the window) the open panel
  // covers the middle of it, and the drag would be the panel's.
  await page.getByTestId('quake-display').locator('summary').click()
  await expectIdle('map settings closed')
  await expectRedrawThenIdle('orbit', async () => {
    const box = (await canvas().boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 20, { steps: 8 })
    await page.mouse.up()
  })
  await expectRedrawThenIdle('ceiling off', () => page.getByTestId('quake-ceiling-on').uncheck())
  await expectRedrawThenIdle('reset view', () => page.getByTestId('quake-reset-view').click())
})

test('a Quake map in fly mode: idle while paused and still, drawing only while a key is held', async () => {
  await open(ROOM_MAP)
  await expect(page.getByTestId('quake-viewer')).toHaveAttribute('data-camera-mode', 'fly-paused')
  await expectIdle('paused fly')
  const viewport = page.getByRole('group', { name: /3D view of the map/ })
  await viewport.focus()
  await expectIdle('focused, nothing held')
  for (const key of ['KeyW', 'ArrowLeft']) {
    await page.keyboard.down(key)
    await expectDrawing(`${key} held`)
    await page.keyboard.up(key)
    await expectIdle(`${key} released`)
  }
  await expectRedrawThenIdle('back to spawn', () => page.keyboard.press('KeyR'))
  await page.keyboard.down('KeyW')
  await expectDrawing('held again')
  await page.getByTestId('file-tab-history').click()
  await expectIdle('History tab, with the key still down')
  await page.keyboard.up('KeyW')
})

test('a Quake map: the readout and the entity list draw only when the view changes', async () => {
  await open(GALLERY_MAP)
  const name = page.getByTestId('quake-readout-name')
  const status = page.getByTestId('quake-camera-status')
  await expect(name).toHaveText('monster_probe')
  const viewport = page.getByRole('group', { name: /3D view of the map/ })
  await viewport.focus()
  await expectIdle('at the player start')
  // The readout, as the page changes it while nothing moves.
  const readout = page.getByTestId('quake-readout')
  await readout.evaluate((el) => {
    el.setAttribute('data-changes', '0')
    new MutationObserver((changes) => {
      const inside = changes.filter((change) => !(change.target === el && change.type === 'attributes')).length
      if (inside) el.setAttribute('data-changes', String(Number(el.getAttribute('data-changes')) + inside))
    }).observe(el, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  await page.waitForTimeout(IDLE_MS)
  await expect(readout, 'a still view does not touch the readout').toHaveAttribute('data-changes', '0')
  // Asking picks at once and says what is there: the page changes, the picture does not.
  await expectNothingDrawn('asking what is under the crosshair', async () => {
    await page.keyboard.press('KeyI')
    await expect(status).toContainText('Under the crosshair: monster_probe.')
  })
  await page.keyboard.down('ArrowRight')
  await expect(name).toHaveText('func_door', { timeout: 15_000 * TIMEOUT_SCALE })
  await page.keyboard.up('ArrowRight')
  await expectIdle('turned to the door')

  const filter = page.getByTestId('quake-entity-filter')
  // Moving to the list takes the focus from the viewport, which draws nothing either.
  await expectNothingDrawn('filtering the list', async () => {
    await filter.fill('func')
    await expect(page.getByTestId('quake-entity')).toHaveCount(1)
  })
  await expectNothingDrawn('showing an entity', async () => {
    await page.getByTestId('quake-entity-select').click()
    await expect(page.getByTestId('quake-entities').getByTestId('quake-entity-keys')).toBeVisible()
  })
  await filter.fill('monster')
  await expectRedrawThenIdle('Go to', () => page.getByTestId('quake-entity-goto').click())
  await expect(name).toHaveText('monster_probe')
  await expectRedrawThenIdle('to orbit', () => page.getByTestId('quake-orbit').click())
  await expectNothingDrawn('filtering in orbit', () => filter.fill(''))
})

test('a Quake map with the overview, the facts and the texture sheet open: only a change of the view draws', async () => {
  await open(ROOM_MAP)
  await expectRedrawThenIdle('to orbit', () => page.getByTestId('quake-orbit').click())
  await expectRedrawThenIdle('framed', () => page.getByTestId('quake-reset-view').click())
  for (const panel of ['quake-overview-panel', 'quake-level-facts', 'quake-textures', 'quake-display']) {
    await page.getByTestId(panel).locator('summary').first().click()
  }
  const overview = page.getByTestId('quake-overview')
  await expect(overview).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 * TIMEOUT_SCALE })
  await expect(page.getByTestId('quake-texture').first()).toBeVisible()
  await expectIdle('every panel open')

  // None of this changes the picture of the level.
  await expectNothingDrawn('another floor of the overview', async () => {
    await page.getByTestId('quake-overview-floor').focus()
    await page.keyboard.press('End')
    await expect(overview).toHaveAttribute('data-state', 'drawn')
  })
  await expectNothingDrawn('moving the pointer on the overview', async () => {
    await page.getByTestId('quake-overview-map').focus()
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByTestId('quake-overview-status')).toContainText('Pointer at')
  })
  await expectNothingDrawn('filtering the textures', async () => {
    await page.getByTestId('quake-texture-filter').fill('pil')
    await expect(page.getByTestId('quake-texture')).toHaveCount(1)
  })
  // The brightness is the canvas element's own filter: the level is not drawn again.
  await expectNothingDrawn('the brightness', () => page.getByTestId('quake-brightness').fill('1.5'))

  const tile = page.getByTestId('quake-texture')
  await expectRedrawThenIdle('a texture chosen', () => tile.click())
  await expectRedrawThenIdle('and no longer', () => tile.click())
  await expectRedrawThenIdle('flat shaded', () => page.getByTestId('quake-mode-flat').check())
  await expectRedrawThenIdle('wireframe', () => page.getByTestId('quake-mode-wireframe').check())
  await expectRedrawThenIdle('textured', () => page.getByTestId('quake-mode-textured').check())
  // From the overview into paused fly: the camera moves, and then it is still.
  await expectRedrawThenIdle('a click on the overview', () => page.getByTestId('quake-overview-map').click())
  await expect(page.getByTestId('quake-viewer')).toHaveAttribute('data-camera-mode', 'fly-paused')
})

test('a Quake map with WAD textures: idle after loading, and its texture sheet draws nothing', async () => {
  await open(WAD_MAP)
  expect((await counts()).draws, 'it was drawn at all').toBeGreaterThan(0)
  await expectIdle('WAD map loaded')
  await expectNothingDrawn('opening the textures', async () => {
    await page.getByTestId('quake-textures').locator('summary').first().click()
    await expect(page.getByTestId('quake-texture-picture').first()).toBeVisible()
  })
  // The pictures really are the WADs' own: with a checker in their place this would prove nothing.
  await expect(page.getByTestId('quake-texture-from').first()).toHaveText(/^From .+\.wad$/)
  // Idle again after the view has moved with those textures on it.
  // This map has no player start, so it is in orbit already: a key turns the view.
  await expect(page.getByTestId('quake-viewer')).toHaveAttribute('data-camera-mode', 'orbit')
  const viewport = page.getByRole('group', { name: /3D view of the map/ })
  await viewport.focus()
  await expectRedrawThenIdle('WAD map turned', () => page.keyboard.press('ArrowLeft'))
})

test('a playing clip keeps drawing; paused or offscreen it does not', async () => {
  await open(ANIMATED)
  await expectDrawing('playing')
  await page.getByLabel('Pause animation', { exact: true }).click()
  await expectIdle('paused')
  await page.getByLabel('Play animation', { exact: true }).click()
  await expectDrawing('playing again')
  const shift = (css: string) => canvas().evaluate((el, value) => void ((el as HTMLElement).style.transform = value), css)
  await shift('translateY(20000px)')
  await expectIdle('offscreen while playing')
  await shift('')
  await expectDrawing('back on screen')
})
