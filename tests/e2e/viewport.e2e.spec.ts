/**
 * B3/B3a in the PACKAGED app: viewport controls and lighting presets on the PBR calibration model
 * (tests/helpers/fixturesPbr.ts). Fast smoke coverage: controls are reachable by aria-label, initial
 * render is framed and neither black nor blown out, switching preset/source/exposure/view mode updates
 * the canvas, and preset choice persists across reload.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildPbrGlb, meanBrightness, renderDifference } from '../helpers/fixturesPbr'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

test.describe.configure({ mode: 'serial' })

const PRESETS = ['neutral', 'studio-softbox', 'outdoor', 'rim', 'dark-turntable'] as const
const SOURCES = ['hdri', 'studio'] as const

let tmp: string
let userData: string
let app: ElectronApplication
let page: Page
let base: string
let modelPath: string

const preview = () => page.getByTestId('preview')
const canvas = () => preview().locator('canvas').first()
const control = (label: string) => page.getByLabel(label, { exact: true })

async function openModel(query = '') {
  await page.goto(`${base}${modelPath}${query}`)
  await expect(preview()).toHaveAttribute('data-kind', 'mesh', { timeout: 120_000 })
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 120_000 })
  const panel = page.getByTestId('viewport-controls')
  await expect(panel).toBeVisible()
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator('summary').click()
  await expect(control('Lighting preset')).toBeVisible()
}

const frameCount = async () => Number((await canvas().getAttribute('data-frames')) ?? 0)

/** The viewer renders on demand: waits until it has drawn after frame `since` and then stopped drawing. */
async function drawnAndStill(since: number): Promise<void> {
  let last = -1
  await expect
    .poll(
      async () => {
        const now = await frameCount()
        const still = now > since && now === last
        last = now
        return still
      },
      { timeout: 30_000, intervals: [500], message: `a frame after ${since}, then no more` },
    )
    .toBe(true)
}

/**
 * Runs an action that changes a setting, then waits until it is applied, drawn, and drawing has stopped.
 * `mayBeNoOp`: the setting may already have that value, and then nothing is drawn.
 */
async function changeAndSettle(action: () => Promise<unknown>, expectChange = true, mayBeNoOp = false): Promise<void> {
  const before = await canvas().getAttribute('data-applied')
  const frames0 = await frameCount()
  await action()
  if (expectChange) await expect.poll(() => canvas().getAttribute('data-applied'), { timeout: 30_000, message: 'the new setting to be applied' }).not.toBe(before)
  await drawnAndStill(mayBeNoOp ? 0 : frames0)
}

async function setRange(label: string, value: number) {
  await control(label).evaluate((el, v) => {
    const input = el as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

/** Ground plane, grid and axes off, so the spheres are the only thing over the background gradient. */
async function groundOff() {
  for (const label of ['Ground plane', 'Grid', 'Axes']) {
    const box = control(label)
    if (await box.isChecked()) await box.uncheck()
  }
}

const setPreset = (id: string) => changeAndSettle(() => control('Lighting preset').selectOption(id))

/** Waits until the canvas has stopped resizing and its drawing buffer matches its size on screen. */
async function canvasSettled(): Promise<void> {
  let last = ''
  let same = 0
  await expect
    .poll(
      async () => {
        const now = await canvas().evaluate((el) => {
          const c = el as HTMLCanvasElement
          const fits = Math.abs(c.width - c.clientWidth * window.devicePixelRatio) <= 1.5
          return fits ? `${c.clientWidth}x${c.clientHeight}` : ''
        })
        same = now && now === last ? same + 1 : 0
        last = now
        return same
      },
      { timeout: 30_000, intervals: [200], message: 'the canvas size to settle' },
    )
    .toBeGreaterThanOrEqual(3)
}

const shot = async (): Promise<Buffer> => {
  await canvasSettled()
  return canvas().screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
}

/** Bounding box of the model silhouette, set by the framing test for tighter crop comparisons. */
let box: { left: number; top: number; width: number; height: number } | undefined
const crop = async (png: Buffer): Promise<Buffer> => (box ? sharp(png).extract(box).png().toBuffer() : png)
const diff = async (a: Buffer, b: Buffer) => renderDifference(await crop(a), await crop(b))

/** Bounding box of everything that differs from the (row-wise) background gradient: the spheres, with ground/grid/axes off. */
async function silhouette(png: Buffer) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  const at = (x: number, y: number, c: number) => data[(y * W + x) * C + c]!
  const bbox = { left: W, right: -1, top: H, bottom: -1 }
  for (let y = 0; y < H; y++) {
    const bg = [at(2, y, 0), at(2, y, 1), at(2, y, 2)]
    for (let x = 0; x < W; x++) {
      if (Math.max(Math.abs(at(x, y, 0) - bg[0]!), Math.abs(at(x, y, 1) - bg[1]!), Math.abs(at(x, y, 2) - bg[2]!)) > 10) {
        bbox.left = Math.min(bbox.left, x)
        bbox.right = Math.max(bbox.right, x)
        bbox.top = Math.min(bbox.top, y)
        bbox.bottom = Math.max(bbox.bottom, y)
      }
    }
  }
  return { bbox, width: W, height: H }
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-vp-'))
  const project = path.join(tmp, 'project')
  fs.mkdirSync(path.join(project, 'models'), { recursive: true })
  fs.writeFileSync(path.join(project, 'models', 'pbr.glb'), await buildPbrGlb())
  userData = path.join(os.tmpdir(), `gg-vp-userdata-${process.pid}-${Date.now()}`) // outside the watched folder
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'pbr', project)
  await waitSettled(page, base)
  const found = (await (await page.request.get(`${base}/api/files?where[relPath][equals]=${encodeURIComponent('models/pbr.glb')}&limit=1&depth=0`)).json()) as { docs: { id: number }[] }
  modelPath = `/files/${found.docs[0]!.id}`
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  if (userData) fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('the controls exist, are reachable by their labels, and the initial render is framed and visible', async () => {
  await openModel()
  for (const label of ['Lighting preset', 'Environment source', 'Exposure', 'Environment rotation', 'Sky brightness', 'Sky blur', 'Shadows', 'Ground plane', 'Show environment as background', 'Grid', 'Axes', 'Field of view', 'View mode', 'Tone mapping', 'Reset view']) {
    await expect(control(label), label).toBeVisible()
  }
  const viewModeOptions = await control('View mode').locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value))
  expect(viewModeOptions).toEqual(expect.arrayContaining(['shaded', 'wireframe', 'normals', 'uv']))
  const options = await control('Lighting preset').locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value))
  expect(options).toEqual(expect.arrayContaining([...PRESETS]))
  const sourceOptions = await control('Environment source').locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value))
  expect(sourceOptions).toEqual(expect.arrayContaining([...SOURCES]))

  // Camera framing: nothing cut off at the edges and the initial neutral render is neither black nor blown out.
  await changeAndSettle(() => groundOff())
  const initial = await shot()
  const m = await silhouette(initial)
  expect(m.bbox.left, 'left edge').toBeGreaterThan(2)
  expect(m.bbox.right, 'right edge').toBeLessThan(m.width - 3)
  expect(m.bbox.top, 'top edge').toBeGreaterThan(2)
  expect(m.bbox.bottom, 'bottom edge').toBeLessThan(m.height - 3)
  box = { left: m.bbox.left - 4, top: m.bbox.top - 4, width: m.bbox.right - m.bbox.left + 9, height: m.bbox.bottom - m.bbox.top + 9 }

  const brightness = await meanBrightness(await crop(initial))
  expect(brightness, 'initial neutral render brightness').toBeGreaterThan(15)
  expect(brightness, 'initial neutral render not blown out').toBeLessThan(240)
})

test('switching preset, environment source, exposure, and view mode updates the render', async () => {
  await openModel()
  await changeAndSettle(() => groundOff(), false, true)
  const neutralPng = await shot()

  await setPreset('outdoor')
  await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', 'outdoor')
  expect(await diff(neutralPng, await shot()), 'neutral vs outdoor preset').toBeGreaterThan(1)

  await changeAndSettle(() => control('Environment source').selectOption('studio'))
  await expect(control('Environment source')).toHaveValue('studio')
  await changeAndSettle(() => control('Environment source').selectOption('hdri'))
  await expect(control('Environment source')).toHaveValue('hdri')

  await setPreset('neutral')
  await changeAndSettle(() => setRange('Exposure', 0.5), false)
  const dim = await shot()
  await changeAndSettle(() => setRange('Exposure', 3), false)
  const bright = await shot()
  expect(await meanBrightness(await crop(bright)), 'exposure 3 is brighter than 0.5').toBeGreaterThan((await meanBrightness(await crop(dim))) + 5)
  await changeAndSettle(() => setRange('Exposure', 1), false)

  const shaded = await shot()
  await changeAndSettle(() => control('View mode').selectOption('wireframe'))
  await expect(page.locator('[data-view-mode]').first()).toHaveAttribute('data-view-mode', 'wireframe')
  expect(await diff(shaded, await shot()), 'wireframe').toBeGreaterThan(1)
  for (const mode of ['normals', 'uv']) {
    await changeAndSettle(() => control('View mode').selectOption(mode))
    await expect(page.locator('[data-view-mode]').first()).toHaveAttribute('data-view-mode', mode)
    expect(await diff(shaded, await shot()), `view mode ${mode}`).toBeGreaterThan(5)
  }
  await changeAndSettle(() => control('View mode').selectOption('shaded'))
  await changeAndSettle(() => control('Reset view').click(), false)
})

test('the chosen preset is saved to the profile and persists across reload', async () => {
  await openModel()
  await setPreset('outdoor')
  await expect
    .poll(async () => JSON.stringify(((await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { preferences: unknown } }).profile.preferences), {
      timeout: 30_000,
      message: 'the preference to be saved on the server',
    })
    .toContain('outdoor')
  await page.reload()
  await openModel()
  await expect(control('Lighting preset')).toHaveValue('outdoor')
  await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', 'outdoor')
})
