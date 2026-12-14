/**
 * "Reset to defaults" at the end of the 3D viewer's panel, in the PACKAGED app. It puts exactly the
 * panel's controls (lighting preset, rotation, shadows, ground, environment, exposure, FOV, tone mapping)
 * back to the profile defaults and saves that; wireframe, grid and axes stay as they were. It is disabled
 * when nothing differs, works from the keyboard, and leaves focus inside the panel.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { REL, writePreviewProject } from '../helpers/fixturesPreview'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let app: ElectronApplication
let page: Page
let base: string

const preview = () => page.getByTestId('preview')
const control = (label: string) => page.getByLabel(label, { exact: true })
const resetButton = () => page.getByRole('button', { name: 'Reset to defaults' })

async function setRange(label: string, value: number) {
  await control(label).evaluate((el, v) => {
    const input = el as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

async function open(): Promise<void> {
  await page.goto(`${base}/files/${(await fileByPath(page, base, REL.cube)).id}`)
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
  const panel = page.getByTestId('viewport-controls')
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click()
  await expect(control('Lighting preset')).toBeVisible()
}

/** The saved per-profile viewport preferences, as the server holds them. */
async function savedViewport(): Promise<Record<string, unknown> & { lighting?: Record<string, unknown> }> {
  const body = (await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { preferences: { viewport?: Record<string, unknown> } } }
  return body.profile.preferences.viewport ?? {}
}

async function expectDefaults(): Promise<void> {
  await expect(control('Lighting preset')).toHaveValue('neutral')
  await expect(control('Environment source')).toHaveValue('hdri')
  await expect(control('Environment rotation')).toHaveValue('0')
  await expect(control('Sky brightness')).toHaveValue('1')
  await expect(control('Sky blur')).toHaveValue('0.15')
  await expect(control('Shadows')).toHaveValue('contact')
  await expect(control('Ground plane')).toBeChecked()
  await expect(control('Show environment as background')).not.toBeChecked()
  await expect(control('Exposure')).toHaveValue('1')
  await expect(control('Field of view')).toHaveValue('45')
  await expect(control('Tone mapping')).toHaveValue('neutral')
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-vpreset-'))
  const root = path.join(tmp, 'project')
  fs.mkdirSync(root)
  await writePreviewProject(root)
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'reset-fixture', root)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('the button is last in the panel, named, and disabled while everything is at its default', async () => {
  await open()
  await expectDefaults()
  const button = resetButton()
  await expect(button).toBeVisible()
  await expect(button).toBeDisabled()
  const lastControl = await page.getByTestId('viewport-controls').locator('select, input, button').last().getAttribute('class')
  expect(lastControl, 'the reset button ends the panel').toContain('gg-vp-reset')
  // Changing the toolbar's settings does not count: they are not in the panel.
  await control('Grid').uncheck()
  await expect(button).toBeDisabled()
  await control('Grid').check()
})

test('one change enables it; a click resets only the panel, saves, and leaves focus in the panel', async () => {
  await open()
  await control('View mode').selectOption('wireframe')
  await control('Axes').check()
  await control('Grid').uncheck()
  await control('Lighting preset').selectOption('outdoor')
  await setRange('Environment rotation', 90)
  await control('Shadows').selectOption('none')
  await control('Ground plane').uncheck()
  await control('Show environment as background').check()
  await setRange('Exposure', 2.5)
  await setRange('Field of view', 80)
  await control('Tone mapping').selectOption('aces')
  await expect(resetButton()).toBeEnabled()
  await expect.poll(async () => (await savedViewport()).exposure, { timeout: 30_000, message: 'the changes to be saved' }).toBe(2.5)

  await resetButton().click()

  await expectDefaults()
  await expect(resetButton()).toBeDisabled()
  await expect(control('Lighting preset'), 'focus moves to the first control, not lost').toBeFocused()
  await expect(page.getByTestId('viewport-controls').getByRole('status')).toHaveText(/reset to defaults/)
  // Not part of the panel: they stay as they were.
  await expect(control('Axes')).toBeChecked()
  await expect(control('Grid')).not.toBeChecked()
  await expect(control('View mode')).toHaveValue('wireframe')
  await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', 'neutral')

  // Saved like any other change: the profile now holds the defaults for the panel and the other values.
  await expect
    .poll(
      async () => {
        const v = await savedViewport()
        return JSON.stringify([v.exposure, v.fov, v.toneMapping, v.lighting, v.viewMode, v.grid, v.axes])
      },
      { timeout: 30_000, message: 'the reset to be saved' },
    )
    .toBe(
      JSON.stringify([
        1,
        45,
        'neutral',
        { preset: 'neutral', source: 'hdri', rotationDeg: 0, envIntensity: 1, backgroundBlur: 0.15, shadows: 'contact', ground: true, showEnvironment: false },
        'wireframe',
        false,
        true,
      ]),
    )

  await page.reload()
  await open()
  await expectDefaults()
  await expect(control('View mode')).toHaveValue('wireframe')
  await expect(resetButton()).toBeDisabled()
})

test('it works from the keyboard', async () => {
  await open()
  await control('View mode').selectOption('shaded')
  await control('Axes').uncheck()
  await control('Grid').check()
  await setRange('Exposure', 3)
  await expect(resetButton()).toBeEnabled()
  await resetButton().focus()
  await expect(resetButton()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(control('Exposure')).toHaveValue('1')
  await expect(resetButton()).toBeDisabled()
  await expect(control('Lighting preset')).toBeFocused()
  // Change it again, then reach the button by Tab from the last control and press Space.
  await setRange('Exposure', 0.5)
  await control('Tone mapping').focus()
  await page.keyboard.press('Tab')
  await expect(resetButton()).toBeFocused()
  await page.keyboard.press('Space')
  await expect(control('Exposure')).toHaveValue('1')
  // Escape still closes the panel and returns to its button.
  await control('Exposure').focus()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('viewport-controls')).not.toHaveAttribute('open', '')
  await expect(page.getByTestId('viewport-controls').locator('summary')).toBeFocused()
})
