/**
 * Render on demand, in the PACKAGED app, with the keys held: a Quake map in fly mode draws only while a key is held, and the readout and the entity list draw only when the view changes. These hold a key down and release it when the window loses focus (src/components/preview/quake/flyBindings.ts), so this file runs alone, at the end of the gate. The other idle checks are in render-idle-a and render-idle-b.
 */
import { expect, test, type Page } from '@playwright/test'

import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { GALLERY_MAP, ROOM_MAP } from '../helpers/fixturesQuakeRoom'
import { IDLE_MS, idleApp } from '../helpers/renderIdle'

const idle = idleApp()
const { open, expectIdle, expectNothingDrawn, expectRedrawThenIdle, expectDrawing } = idle
let page: Page
test.beforeAll(() => {
  page = idle.page()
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

  await expectNothingDrawn('switching bottom inspector tabs', async () => {
    for (const tab of ['quake-tab-layers', 'quake-tab-textures', 'quake-tab-facts', 'quake-tab-entities'] as const) {
      await page.getByTestId(tab).click()
      await expect(page.getByTestId(tab)).toHaveAttribute('aria-selected', 'true')
    }
  })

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
