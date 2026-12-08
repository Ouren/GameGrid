/**
 * B3/B3a in the PACKAGED app: viewport controls and lighting presets, checked on the PBR calibration
 * model (tests/helpers/fixturesPbr.ts). Per preset: the render is not black or blown out (per-sphere
 * patches, ranges from Materials' review), spheres keep their brightness order, switching presets
 * changes the render beyond a tolerance, and a repeated render is stable. Settings survive a restart.
 * Selectors are aria-labels (Rendering has no per-control test ids). Every wait is a condition:
 * the canvas exposes data-applied (settings last applied) and data-frames (a frame counter).
 * The viewer renders on demand, so "drawn" means the counter moved and then stopped.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildPbrGlb, clippedShares, meanBrightness, PBR_SPHERES, renderDifference } from '../helpers/fixturesPbr'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

test.describe.configure({ mode: 'serial' })

const PRESETS = ['neutral', 'studio-softbox', 'outdoor', 'rim', 'dark-turntable'] as const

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
/**
 * Waits until the canvas has stopped resizing and its drawing buffer matches its size on screen. Opening the controls
 * panel can bring in a page scrollbar, which narrows the canvas a moment later; a screenshot taken in between shows the
 * old drawing, shifted. (The default preset needs no setting change, so nothing else would wait for it.)
 */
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
  // The controls are drawn over the canvas: left out of the picture, so only the render is compared.
  return canvas().screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
}

/** The spheres' bounding box (set by the framing test); comparisons use it, since the spheres are a few percent of the canvas. */
let box: { left: number; top: number; width: number; height: number } | undefined
const crop = async (png: Buffer): Promise<Buffer> => (box ? sharp(png).extract(box).png().toBuffer() : png)
const diff = async (a: Buffer, b: Buffer) => renderDifference(await crop(a), await crop(b))

// ------------------------------------------------------------------ finding the spheres in a screenshot

interface Patch {
  mean: [number, number, number]
  luminance: number
  blown: number
}

interface Point {
  x: number
  y: number
  /** Patch half-size in pixels: about 20% of the sphere's radius in the image. */
  half: number
}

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

/**
 * Finds the six spheres in a screenshot (ground, grid and axes off, spheres spaced so they do not overlap): each is
 * a connected blob of pixels that differ from the row-wise background gradient. The centre is the blob's centroid,
 * the radius comes from its area. Returned left to right.
 */
async function findSpheres(png: Buffer): Promise<Point[]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  const C = info.channels
  const at = (x: number, y: number, c: number) => data[(y * W + x) * C + c]!
  const mask = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const bg = [at(2, y, 0), at(2, y, 1), at(2, y, 2)]
    for (let x = 0; x < W; x++) {
      if (Math.max(Math.abs(at(x, y, 0) - bg[0]!), Math.abs(at(x, y, 1) - bg[1]!), Math.abs(at(x, y, 2) - bg[2]!)) > 10) mask[y * W + x] = 1
    }
  }
  const seen = new Uint8Array(W * H)
  const blobs: { x: number; y: number; area: number }[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue
    const stack = [start]
    seen[start] = 1
    let sx = 0
    let sy = 0
    let area = 0
    while (stack.length) {
      const i = stack.pop()!
      const x = i % W
      const y = (i - x) / W
      sx += x
      sy += y
      area++
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (j >= 0 && j < mask.length && mask[j] && !seen[j] && Math.abs((j % W) - x) <= 1) {
          seen[j] = 1
          stack.push(j)
        }
      }
    }
    if (area >= 80) blobs.push({ x: Math.round(sx / area), y: Math.round(sy / area), area })
  }
  blobs.sort((p, q) => q.area - p.area)
  return blobs
    .slice(0, PBR_SPHERES.length)
    .sort((p, q) => p.x - q.x)
    .map(({ x, y, area }) => ({ x, y, half: Math.max(2, Math.round(0.2 * Math.sqrt(area / Math.PI))) }))
}

/** Mean colour and clipped share of a small square patch at each point. */
async function measurePatches(png: Buffer, points: Point[]): Promise<Patch[]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const C = info.channels
  return points.map((c) => {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    let blown = 0
    for (let y = c.y - c.half; y <= c.y + c.half; y++) {
      for (let x = c.x - c.half; x <= c.x + c.half; x++) {
        const i = (y * W + x) * C
        r += data[i]!
        g += data[i + 1]!
        b += data[i + 2]!
        n++
        if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) blown++
      }
    }
    const mean: [number, number, number] = [r / n, g / n, b / n]
    return { mean, luminance: 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2], blown: blown / n }
  })
}

/** Writes a copy of the screenshot with each measured patch drawn and numbered (S1..S6), for inspection. */
async function saveDebug(png: Buffer, points: Point[], patches: Patch[], name: string) {
  const { width, height } = await sharp(png).metadata()
  const rects = points
    .map(
      (b, i) =>
        `<rect x="${b.x - b.half}" y="${b.y - b.half}" width="${b.half * 2 + 1}" height="${b.half * 2 + 1}" fill="none" stroke="#00ff00" stroke-width="2"/>` +
        `<text x="${b.x - 14}" y="${b.y - b.half - 6}" fill="#00ff00" font-size="15" font-family="sans-serif">S${i + 1} ${patches[i]!.luminance.toFixed(0)}</text>`,
    )
    .join('')
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rects}</svg>`)
  fs.mkdirSync(path.resolve('test-results', 'viewport'), { recursive: true })
  await sharp(png).composite([{ input: svg }]).png().toFile(path.resolve('test-results', 'viewport', name))
}

let points: Point[] = []

/**
 * The lighting factor f of a diffuse sphere with the given albedo, from its sRGB value: decode sRGB, invert the
 * Khronos PBR Neutral tone map (x - 0.04 above 0.08 linear is its output for x >= 0.08; below that it outputs
 * 6.25 x^2), then divide by the albedo. f is the light reaching the surface: albedo x f is the linear radiance.
 */
function lightingFactor(srgb: number, albedo: number): number {
  const c = srgb / 255
  const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  const x = lin >= 0.04 ? lin + 0.04 : Math.sqrt(lin / 6.25)
  return x / albedo
}

// ------------------------------------------------------------------ setup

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

// ------------------------------------------------------------------ tests

test('the controls exist, are reachable by their labels, and the model is fully in view', async () => {
  await openModel()
  for (const label of ['Lighting preset', 'Exposure', 'Environment rotation', 'Shadows', 'Ground plane', 'Show environment as background', 'Grid', 'Axes', 'Field of view', 'View mode', 'Tone mapping', 'Reset view']) {
    await expect(control(label), label).toBeVisible()
  }
  const viewModeOptions = await control('View mode').locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value))
  expect(viewModeOptions).toEqual(expect.arrayContaining(['shaded', 'wireframe', 'normals', 'uv']))
  const options = await control('Lighting preset').locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).map((o) => o.value))
  expect(options).toEqual(expect.arrayContaining([...PRESETS]))
  // Camera framing: nothing cut off at the edges (the row spans x = +-6.5 world units). Needs the ground off first.
  await changeAndSettle(() => groundOff())
  const m = await silhouette(await shot())
  expect(m.bbox.left, 'left edge').toBeGreaterThan(2)
  expect(m.bbox.right, 'right edge').toBeLessThan(m.width - 3)
  expect(m.bbox.top, 'top edge').toBeGreaterThan(2)
  expect(m.bbox.bottom, 'bottom edge').toBeLessThan(m.height - 3)
  box = { left: m.bbox.left - 4, top: m.bbox.top - 4, width: m.bbox.right - m.bbox.left + 9, height: m.bbox.bottom - m.bbox.top + 9 }
})

test('calibration: fixed background, neutral tone mapping, exposure 1', async () => {
  await openModel()
  const env = control('Show environment as background')
  if (await env.isChecked()) await changeAndSettle(() => env.uncheck())
  const tone = control('Tone mapping')
  const neutral = await tone.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).find((o) => /neutral/i.test(o.textContent ?? '') || /neutral/i.test(o.value))?.value)
  expect(neutral, 'a Neutral tone mapping option').toBeTruthy()
  if ((await tone.inputValue()) !== neutral) await changeAndSettle(() => tone.selectOption(neutral!))
  await changeAndSettle(() => groundOff(), false, true) // already off since the first test
  // Locate the six spheres once, in the neutral preset (the camera does not move between presets).
  if ((await control('Lighting preset').inputValue()) !== 'neutral') await setPreset('neutral')
  const reference = await shot()
  points = await findSpheres(reference)
  fs.mkdirSync(path.resolve('test-results', 'viewport'), { recursive: true })
  fs.writeFileSync(path.resolve('test-results', 'viewport', 'reference.png'), reference)
  await saveDebug(reference, points, await measurePatches(reference, points), 'reference.debug.png')
  expect(points.length, 'six separate spheres found in the neutral render').toBe(PBR_SPHERES.length)
  await changeAndSettle(() => setRange('Exposure', 1), false, true) // 1 is the default
  await expect(control('Exposure')).toHaveValue('1')
})

const shots: Record<string, Buffer> = {}
const violations: string[] = []

for (const preset of PRESETS) {
  test(`preset ${preset}: not black, not blown out, spheres in brightness order`, async () => {
    await openModel()
    if ((await control('Lighting preset').inputValue()) !== preset) await setPreset(preset)
    await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', preset)
    const png = await shot()
    shots[preset] = png
    expect(points.length, 'sphere centres from the calibration test').toBe(PBR_SPHERES.length)
    const patches = await measurePatches(png, points)
    await saveDebug(png, points, patches, `${preset}.debug.png`)
    const brightness = await meanBrightness(png)
    console.log(`[presets] ${preset}: mean ${brightness.toFixed(1)}; sphere luminance ${patches.map((p) => p.luminance.toFixed(0)).join(' / ')}; blown ${patches.map((p) => (p.blown * 100).toFixed(0) + '%').join(' / ')}`)
    fs.mkdirSync(path.resolve('test-results', 'viewport'), { recursive: true })
    fs.writeFileSync(path.resolve('test-results', 'viewport', `${preset}.png`), png)

    // Range checks are recorded, not thrown, so every preset is measured; "preset ranges" below asserts them all.
    const check = (ok: boolean, what: string) => {
      if (!ok) violations.push(`${preset}: ${what}`)
    }
    const [s1, s2, s3, s4, s5, s6] = patches as [Patch, Patch, Patch, Patch, Patch, Patch]
    // The up-facing pole: where the normal points straight up. In the default camera (looking down at the row) it
    // projects about 0.7 of the sphere's radius above the centre (radius = 5 x half-size). Same patch size.
    const polePoints = points.map((p) => ({ x: p.x, y: Math.round(p.y - 3.5 * p.half), half: p.half }))
    const poles = await measurePatches(png, polePoints)
    await saveDebug(png, polePoints, poles, `${preset}.pole.debug.png`)
    const rgb = (m: Patch) => m.mean.map((v) => v.toFixed(0)).join(',')
    for (const i of [0, 1]) {
      console.log(`[presets] ${preset} S${i + 1} (albedo ${i === 0 ? '0.8' : '0.5'}): camera-facing rgb ${rgb(patches[i]!)} (lum ${patches[i]!.luminance.toFixed(0)}); up-facing pole rgb ${rgb(poles[i]!)} (lum ${poles[i]!.luminance.toFixed(0)}, max channel ${Math.max(...poles[i]!.mean).toFixed(0)})`)
    }
    for (const i of [0, 1]) check(Math.max(...poles[i]!.mean) < 250, `S${i + 1} up-facing pole max channel ${Math.max(...poles[i]!.mean).toFixed(0)} is clipped`)
    check(poles[0]!.luminance >= 0.5 * s1.luminance, `S1 up-facing pole (${poles[0]!.luminance.toFixed(0)}) is much darker than its camera-facing patch (${s1.luminance.toFixed(0)})`)
    if (preset === 'outdoor') {
      const [r, b] = [s2.mean[0], s2.mean[2]]
      check(Math.abs(r - b) / Math.max(r, b) <= 0.15, `outdoor S2 R ${r.toFixed(0)} and B ${b.toFixed(0)} differ by more than 15%`)
    }
    const whole = await clippedShares(png)
    // Smoke test over the whole canvas (the background dominates it, so this is deliberately loose).
    check(brightness > 25 && brightness < 225, `mean brightness ${brightness.toFixed(0)} not in 25..225`)
    check(whole.blown < 0.2, `blown-out share ${(whole.blown * 100).toFixed(0)}% over the canvas`)
    // Diffuse-only dielectrics (Materials' scheme). The albedo-0.04 sphere sits inside the Khronos PBR Neutral toe
    // (below 0.08 linear it outputs 6.25 x^2), so no absolute bound applies to it: only S3 <= S2 and S3 >= 0.
    // S1 and S2 are judged by the lighting factor f recovered by inverting the tone map; both must give the same f.
    const lowKey = preset === 'rim' || preset === 'dark-turntable'
    const f1 = lightingFactor(s1.luminance, 0.8)
    const f2 = lightingFactor(s2.luminance, 0.5)
    const [fMin, fMax] = preset === 'dark-turntable' ? [0.2, 0.9] : preset === 'rim' ? [0.25, 0.9] : [0.35, 0.9]
    console.log(`[presets] ${preset}: lighting factor f from S1 ${f1.toFixed(3)} (bounds ${fMin}..${fMax}), from S2 ${f2.toFixed(3)}`)
    check(f1 >= fMin && f1 <= fMax, `lighting factor from the albedo 0.8 sphere ${f1.toFixed(3)} not in ${fMin}..${fMax} (S1 luminance ${s1.luminance.toFixed(0)})`)
    check(Math.abs(f2 / f1 - 1) <= 0.2, `albedo 0.5 sphere gives f ${f2.toFixed(3)}, not within 20% of the albedo 0.8 sphere's ${f1.toFixed(3)}`)
    check(s1.blown < 0.02 && s2.blown < 0.02, `albedo 0.8 / 0.5 clipped ${(s1.blown * 100).toFixed(0)}% / ${(s2.blown * 100).toFixed(0)}%`)
    check(s3.luminance >= 0 && s3.luminance <= s2.luminance, `albedo 0.04 sphere ${s3.luminance.toFixed(0)} must be between 0 and the albedo 0.5 sphere's ${s2.luminance.toFixed(0)}`)
    check(s1.luminance > s2.luminance && s2.luminance >= s3.luminance, `order 0.8 > 0.5 >= 0.04 broken (${s1.luminance.toFixed(0)}, ${s2.luminance.toFixed(0)}, ${s3.luminance.toFixed(0)})`)
    // Metals depend on the environment: never clipped; "not black" only where a mirror cannot be facing an empty side.
    for (const [name, m] of [['metal rough 0.2', s4], ['metal rough 0.8', s5]] as const) {
      check(m.luminance < 250, `${name} ${m.luminance.toFixed(0)} clipped`)
      if (!lowKey) check(m.luminance >= 10, `${name} ${m.luminance.toFixed(0)} black`)
    }
    // Emissive 1.0 is scaled by the preset's calibration exposure, so the old "R >= 200" only held at exposure >= 1:
    // Materials relaxed it to R >= 150 (still orange: R > G > B).
    check(s6.mean[0] >= 150 && s6.mean[0] > s6.mean[1] && s6.mean[1] > s6.mean[2], `emissive not orange (R >= 150, R > G > B): rgb ${s6.mean.map((v) => v.toFixed(0)).join(',')}`)
  })
}

test('switching presets changes the render beyond a tolerance, and a repeat render is stable', async () => {
  await openModel()
  const names = Object.keys(shots)
  expect(names.length, 'preset screenshots from the previous tests').toBe(PRESETS.length)
  const differences: string[] = []
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const d = await diff(shots[names[i]!]!, shots[names[j]!]!)
      differences.push(`${names[i]} vs ${names[j]}: ${d.toFixed(2)}`)
      expect(d, `${names[i]} vs ${names[j]}`).toBeGreaterThan(1) // a repeated render differs by exactly 0.00, so 1 is far above noise
    }
  }
  console.log(`[presets] pairwise mean differences: ${differences.join('; ')}`)
  // Stable: the same preset twice (and the turntable preset, where nothing animates) differ by almost nothing.
  await setPreset('neutral')
  const a = await shot()
  const b = await shot()
  expect(await diff(a, b), 'neutral twice').toBeLessThan(1)
  await setPreset('dark-turntable')
  const t1 = await shot()
  // Time passes and nothing is drawn: there is nothing to animate.
  const f = await frameCount()
  await page.waitForTimeout(1000)
  expect(await frameCount(), 'no frames while idle').toBe(f)
  expect(await diff(t1, await shot()), 'dark-turntable is lighting only: nothing animates').toBeLessThan(1)
})

test('exposure, view mode and wireframe change the render', async () => {
  await openModel()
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
  expect(await diff(shaded, await shot()), 'wireframe (a repeated render differs by exactly 0.00, so 1 is far above noise)').toBeGreaterThan(1)
  await changeAndSettle(() => control('View mode').selectOption('shaded'))
  for (const mode of ['normals', 'uv']) {
    await changeAndSettle(() => control('View mode').selectOption(mode))
    await expect(page.locator('[data-view-mode]').first()).toHaveAttribute('data-view-mode', mode)
    expect(await diff(shaded, await shot()), `view mode ${mode}`).toBeGreaterThan(5)
  }
  await changeAndSettle(() => control('View mode').selectOption('shaded'))
  await changeAndSettle(() => control('Reset view').click(), false)
})

test('the chosen preset is saved to the profile and survives an app restart', async () => {
  test.setTimeout(300_000)
  await openModel()
  await setPreset('outdoor')
  await expect
    .poll(async () => JSON.stringify(((await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { preferences: unknown } }).profile.preferences), {
      timeout: 30_000,
      message: 'the preference to be saved on the server',
    })
    .toContain('outdoor')
  await app.close()
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await openModel()
  await expect(control('Lighting preset')).toHaveValue('outdoor')
  await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', 'outdoor')
})

test('every preset also renders correctly when loaded fresh (saved, then the page reloaded)', async () => {
  test.setTimeout(300_000)
  await openModel()
  const saved = async () => JSON.stringify(((await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { preferences: unknown } }).profile.preferences)
  for (const preset of PRESETS) {
    await setPreset(preset)
    await expect.poll(saved, { timeout: 30_000, message: `${preset} to be saved` }).toContain(preset)
    await page.reload()
    await openModel() // does not touch the preset: it comes from the saved preferences
    await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', preset)
    // Wait until the environment has been drawn and the render is complete.
    await drawnAndStill(0)
    const fresh = await shot()
    fs.writeFileSync(path.resolve('test-results', 'viewport', `${preset}.fresh.png`), fresh)
    const d = await diff(shots[preset]!, fresh)
    console.log(`[presets] ${preset}: loaded fresh differs from the switched-to render by ${d.toFixed(2)}`)
    if (d >= 3) violations.push(`${preset}: loaded fresh differs from the same preset after switching (mean abs diff ${d.toFixed(1)})`)
    const patches = await measurePatches(fresh, points)
    await saveDebug(fresh, points, patches, `${preset}.fresh.debug.png`)
    console.log(`[presets] ${preset} (fresh): sphere luminance ${patches.map((p) => p.luminance.toFixed(0)).join(' / ')}`)
  }
})

// Materials' expectation for the directional key alone (lightdebug=key), as the lighting factor f at S1/S2.
const KEY_ONLY_F: Record<string, number> = { neutral: 0.23, studio: 0.21, 'studio-softbox': 0.21, outdoor: 0.48, 'dark-turntable': 0.39 }
const keyOnlyViolations: string[] = []

test('diagnostics: the key light alone, per preset (?lightdebug=key; with GG_VIEWPORT_DIAG, the environment alone too)', async () => {
  test.setTimeout(300_000)
  const saved = async () => JSON.stringify(((await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { preferences: unknown } }).profile.preferences)
  await openModel()
  for (const preset of PRESETS) {
    await setPreset(preset)
    await expect.poll(saved, { timeout: 30_000, message: `${preset} to be saved` }).toContain(preset)
    // The environment-only render asserts no lighting value: it is a picture for calibrating, made when asked for.
    for (const mode of process.env.GG_VIEWPORT_DIAG ? (['key', 'env'] as const) : (['key'] as const)) {
      await openModel(`?lightdebug=${mode}`)
      await expect(page.locator('[data-viewport-preset]').first()).toHaveAttribute('data-viewport-preset', preset)
      await drawnAndStill(0)
      const png = await shot()
      fs.writeFileSync(path.resolve('test-results', 'viewport', `${preset}.${mode}-only.png`), png)
      const [s1, s2] = await measurePatches(png, points.slice(0, 2))
      const f1 = lightingFactor(s1!.luminance, 0.8)
      const f2 = lightingFactor(s2!.luminance, 0.5)
      console.log(`[presets] ${preset} ${mode.toUpperCase()} ONLY: f from S1 ${f1.toFixed(3)} (lum ${s1!.luminance.toFixed(0)}), from S2 ${f2.toFixed(3)} (lum ${s2!.luminance.toFixed(0)})`)
      if (mode === 'key') {
        const expected = KEY_ONLY_F[preset]
        // The measured f includes each preset's calibration exposure (Rendering tunes it), while the expected values are
        // the raw key contribution. So this asks only that the key is ALIVE: at least 30% of the raw expectation
        // (a dead or mirrored key reads 0). Whether the totals are right is the range check's job.
        if (expected !== undefined && f1 < 0.3 * expected) keyOnlyViolations.push(`${preset}: key-only f ${f1.toFixed(3)} is below 30% of the raw expectation ${expected}: the key barely lights the sphere`)
        if (preset === 'rim' && f1 > 0.08) keyOnlyViolations.push(`rim: key-only f ${f1.toFixed(3)}, expected about 0 (the key is behind)`)
      }
    }
  }
})

// Last on purpose: a range failure must not hide whether presets, exposure and persistence work.
test("preset ranges (Materials' review): no preset renders black or blown out", () => {
  // Soft assertions: both are reported together. The key-only check is permanent: a dead or mirrored directional
  // key (the failure that once looked like a lighting defect) shows up as f = 0 here.
  expect.soft(violations, 'measured values outside the agreed ranges').toEqual([])
  expect.soft(keyOnlyViolations, 'key-only lighting factors (the key must reach the spheres)').toEqual([])
})
