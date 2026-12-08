/**
 * Render on demand, in the PACKAGED app, part a: a GLB and a Godot scene draw nothing while idle, an orbit, a resize, a setting and reset view each draw again, and a Quake map is idle after loading and after a toggle, an orbit and the ceiling cut. Idle means no frames and no WebGL draw calls over two seconds (tests/helpers/renderIdle.ts).
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'

import { setWindowWidth } from '../helpers/e2eApp'
import { REL } from '../helpers/fixturesPreview'
import { ROOM_MAP } from '../helpers/fixturesQuakeRoom'
import { idleApp } from '../helpers/renderIdle'

const idle = idleApp()
const { canvas, counts, open, expectIdle, expectRedrawThenIdle } = idle
let app: ElectronApplication
let page: Page
test.beforeAll(() => {
  app = idle.app()
  page = idle.page()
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
  await expectRedrawThenIdle('wireframe', () => page.getByLabel('View mode', { exact: true }).selectOption('wireframe'))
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
