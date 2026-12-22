/**
 * The app and the helpers of the render-on-demand specs (render-idle*.e2e.spec.ts): one packaged app per spec file with a
 * generated project, the draw counters installed in the page, and the checks that nothing is drawn while idle.
 * Idle means NO frames (the canvas's data-frames counter) and NO WebGL draw calls over two seconds, counted on the
 * context itself so that any other render loop would show too.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from './e2eApp'
import { TIMEOUT_SCALE } from './e2eCi'
import { animatedCubeGlb, writePreviewProject } from './fixturesPreview'
import { writeQuakeRoom } from './fixturesQuakeRoom'
import { fileByPath } from './reviewApi'

export const ANIMATED = 'anim/spin.glb'
export const IDLE_MS = 2000

/** Call once at the top of a spec file: it registers the file's own beforeAll and afterAll. */
export function idleApp() {
  test.describe.configure({ mode: 'serial' })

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

  /** Waits for async HDRI environment setup and drawing to stop (half a second without a frame), then requires two seconds with none at all. */
  async function expectIdle(label: string): Promise<void> {
    await expect
      .poll(
        async () => {
          const envPending = await page.evaluate(
            () => Boolean(document.querySelector<HTMLElement>('[data-testid="preview"] canvas')?.dataset.envPending),
          )
          if (envPending) return -1
          return (await drawnDuring(500 * TIMEOUT_SCALE)).draws
        },
        { timeout: 20_000 * TIMEOUT_SCALE, message: `${label}: drawing stops` },
      )
      .toBe(0)
    const drawn = await drawnDuring(IDLE_MS)
    const why = drawn.frames || drawn.draws ? `
  ${await trace()}` : ''
    expect(drawn, `${label}: nothing drawn while idle${why}`).toEqual({ frames: 0, draws: 0 })
  }

  /** The action must draw nothing at all, then or in the two seconds after it. */
  async function expectNothingDrawn(label: string, action: () => Promise<unknown>): Promise<void> {
    await expectIdle(`before ${label}`)
    const before = await counts()
    await action()
    await page.waitForTimeout(IDLE_MS)
    expect(await counts(), `${label}: draws nothing`).toEqual(before)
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
    const id = (await fileByPath(page, base, rel)).id
    await expect(async () => {
      await page.goto(`${base}/files/${id}`)
      await expect(preview()).not.toHaveAttribute('data-kind', 'none', { timeout: 5_000 })
    }).toPass({ timeout: 90_000, intervals: [1000, 2000] })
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
    // Keep VSync/rAF compositor callbacks active on Windows DWM via secondary display `showInactive()`.
    ;({ app, page, base } = await launchApp(path.join(tmp, 'userData'), { GG_TEST_HEADLESS: '0' }))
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

  return {
    app: () => app,
    page: () => page,
    canvas,
    counts,
    open,
    expectIdle,
    expectNothingDrawn,
    expectRedrawThenIdle,
    expectDrawing,
  }
}
