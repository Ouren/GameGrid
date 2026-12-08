/**
 * Render on demand, in the PACKAGED app, part b: a Quake map with the overview, the facts and the texture sheet open draws only on a change of the view, a map with WAD textures is idle, and a playing clip keeps drawing but not while paused or offscreen. Idle means no frames and no WebGL draw calls over two seconds (tests/helpers/renderIdle.ts).
 */
import { expect, test, type Page } from '@playwright/test'

import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { ROOM_MAP, WAD_MAP } from '../helpers/fixturesQuakeRoom'
import { ANIMATED, idleApp } from '../helpers/renderIdle'

const idle = idleApp()
const { canvas, counts, open, expectIdle, expectNothingDrawn, expectRedrawThenIdle, expectDrawing } = idle
let page: Page
test.beforeAll(() => {
  page = idle.page()
})

test('a Quake map with the overview, the facts and the texture sheet open: only a change of the view draws', async () => {
  await open(ROOM_MAP)
  await expectRedrawThenIdle('to orbit', () => page.getByTestId('quake-orbit').click())
  await expectRedrawThenIdle('framed', () => page.getByTestId('quake-reset-view').click())
  for (const panel of ['quake-overview-panel', 'quake-display']) {
    await page.getByTestId(panel).locator('summary').first().click()
  }
  const overview = page.getByTestId('quake-overview')
  await expect(overview).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 * TIMEOUT_SCALE })
  await expectNothingDrawn('switching inspector tabs', async () => {
    for (const tab of ['quake-tab-layers', 'quake-tab-facts', 'quake-tab-entities', 'quake-tab-textures'] as const) {
      await page.getByTestId(tab).click()
      await expect(page.getByTestId(tab)).toHaveAttribute('aria-selected', 'true')
    }
  })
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
    await page.getByTestId('quake-tab-textures').click()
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
