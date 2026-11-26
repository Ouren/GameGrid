/**
 * Render on demand, in the PACKAGED app: a 3D preview draws a frame only when something changes.
 * Idle means NO frames (the canvas's data-frames counter) and NO WebGL draw calls over two seconds,
 * counted on the context itself so that any other render loop would show too. Input, a resize and a
 * setting change draw again; a playing clip keeps drawing, but not while paused or offscreen.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, setWindowWidth, waitSettled } from '../helpers/e2eApp'
import { TIMEOUT_SCALE } from '../helpers/e2eCi'
import { animatedCubeGlb, REL, writePreviewProject } from '../helpers/fixturesPreview'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

const ANIMATED = 'anim/spin.glb'
const IDLE_MS = 2000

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

/** What was drawn during `ms` of doing nothing. */
async function drawnDuring(ms: number): Promise<Counts> {
  const a = await counts()
  await page.waitForTimeout(ms)
  const b = await counts()
  return { frames: b.frames - a.frames, draws: b.draws - a.draws }
}

/** For a failure message: input, size and scroll events, and the camera and canvas size at each frame, in the last seconds. */
const trace = (): Promise<string> => page.evaluate(() => (window as unknown as { ggTrace?: () => string }).ggTrace?.() ?? 'no trace')

/** Waits for drawing to stop (half a second without a frame), then requires two seconds with none at all. */
async function expectIdle(label: string): Promise<void> {
  await expect.poll(async () => (await drawnDuring(500)).draws, { timeout: 20_000 * TIMEOUT_SCALE, message: `${label}: drawing stops` }).toBe(0)
  const drawn = await drawnDuring(IDLE_MS)
  const why = drawn.frames || drawn.draws ? `
${await trace()}` : ''
  expect(drawn, `${label}: nothing drawn while idle${why}`).toEqual({ frames: 0, draws: 0 })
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
  await page.goto(`${base}/files/${(await fileByPath(page, base, rel)).id}`)
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-idle-'))
  const root = path.join(tmp, 'project')
  fs.mkdirSync(root)
  await writePreviewProject(root)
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
