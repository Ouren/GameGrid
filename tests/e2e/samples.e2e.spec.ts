/**
 * Real-model check: do the owner's own samples preview in the PACKAGED app?
 *
 * Skipped unless GG_SAMPLES_DIR is set, so `npm run test:e2e` stays green without it:
 *   $env:GG_SAMPLES_DIR = "<repo>\samples\Meshes"; npm run test:e2e -- samples
 *
 * The samples are real assets with unknown licenses: this spec only READS them (the app indexes
 * the folder read-only), never copies, moves, uploads or writes inside the folder. Screenshots go
 * to test-results/samples/ (git-ignored) and a summary to test-results/samples/report.json.
 *
 * Per GLB: expects data-kind="mesh" and data-rendered="true", a screenshot that is not one flat
 * colour, and records time to first render, console errors and webglcontextlost.
 * Per FBX (fbx-support.md): up to 128 MiB expects data-kind="fbx", data-rendered="true" and a non-flat
 * screenshot; above that the page must say "too large to preview". Every FBX must carry an "fbx" tag.
 * The whole folder, including the 359 MiB FBX, must be analysed within 60 s of adding it.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { ensureProfile } from '../helpers/e2eApp'
import { ACTION_TIMEOUT_MS, displayEnv, launchArgs } from '../helpers/e2eCi'

import { distinctColors } from '../helpers/fixturesPreview'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

const SAMPLES = process.env.GG_SAMPLES_DIR
const OUT = path.resolve('test-results', 'samples')

function packagedExecutable(): string {
  const latest = path.resolve('release', 'latest.txt')
  const release = fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : path.resolve('release')
  const exe = {
    win32: () => path.join(release, 'win-unpacked', 'GameGrid.exe'),
    darwin: () => {
      const dir = fs.readdirSync(release).find((d) => d.startsWith('mac'))
      return path.join(release, dir ?? 'mac', 'GameGrid.app', 'Contents', 'MacOS', 'GameGrid')
    },
    linux: () => path.join(release, 'linux-unpacked', 'gamegrid'),
  }[process.platform as 'win32' | 'darwin' | 'linux']?.()
  if (!exe || !fs.existsSync(exe)) throw new Error(`Packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  return exe
}

interface FileDoc { id: string | number; relPath: string; ext: string; name: string; size: number }
interface Finding {
  file: string
  ext: string
  sizeBytes: number
  kind?: string | null
  rendered?: string | null
  msToFirstRender?: number | null
  distinctColors?: number
  consoleErrors: string[]
  webglContextLost: number
  note?: string
  screenshot?: string
}

let app: ElectronApplication
let page: Page
let base: string
let userData: string
let files: FileDoc[] = []
const findings: Finding[] = []
let consoleErrors: string[] = []
let msToSettled = -1

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const api = async (p: string): Promise<any> => {
  const res = await page.request.get(`${base}${p}`)
  expect(res.ok(), `GET ${p}`).toBe(true)
  return res.json()
}

test.describe('real samples in the packaged app', () => {
  test.skip(!SAMPLES, 'set GG_SAMPLES_DIR to run the real-model check')
  test.describe.configure({ mode: 'default' })

  test.beforeAll(async () => {
    if (!SAMPLES) return
    test.setTimeout(900_000)
    if (!fs.existsSync(SAMPLES)) throw new Error(`GG_SAMPLES_DIR does not exist: ${SAMPLES}`)
    fs.mkdirSync(OUT, { recursive: true })
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-samples-'))
    app = await electron.launch({
      executablePath: packagedExecutable(),
      args: launchArgs(),
      env: { ...process.env, ...displayEnv(), GG_USER_DATA: path.join(userData, 'userData') } as Record<string, string>,
      timeout: 120_000,
    })
    app.context().setDefaultTimeout(ACTION_TIMEOUT_MS)
    page = await app.firstWindow({ timeout: 120_000 })
    page.on('console', (m) => {
      if (m.type() === 'error' || /webglcontextlost|context lost/i.test(m.text())) consoleErrors.push(`${m.type()}: ${m.text().slice(0, 300)}`)
    })
    page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 300)}`))
    // Count lost WebGL contexts in every document (the event does not bubble, so capture it).
    await page.addInitScript(() => {
      ;(window as unknown as { __glLost: number }).__glLost = 0
      document.addEventListener('webglcontextlost', () => { (window as unknown as { __glLost: number }).__glLost++ }, true)
    })
    await expect.poll(() => page.url(), { timeout: 120_000 }).toMatch(/^http:\/\/127\.0\.0\.1:\d+/)
    base = new URL(page.url()).origin
    await ensureProfile(page, base, 'Tester') // the profile gate blocks every page until one is chosen

    await page.goto(`${base}/sources`)
    const name = 'samples-real-models'
    await page.getByTestId('add-source-name').or(page.getByLabel(/name/i)).first().fill(name)
    await page.getByTestId('add-source-path').or(page.getByLabel(/path/i)).first().fill(SAMPLES)
    const tSubmit = Date.now()
    await page.getByTestId('add-source-submit').or(page.getByRole('button', { name: /add folder/i })).first().click()
    await expect(page.getByTestId('source-row').filter({ hasText: name }).or(page.getByText(name)).first()).toBeVisible()

    await expect
      .poll(
        async () => {
          const s = (await api('/runtime/status')).sources?.[0]
          return !!s && s.state === 'watching' && !!s.lastReconcile && s.pendingAnalysis === 0
        },
        { timeout: 600_000, intervals: [1000, 2000], message: '/runtime/status to settle' },
      )
      .toBe(true)

    msToSettled = Date.now() - tSubmit
    const all = await api('/api/files?limit=500&depth=0')
    files = (all.docs as FileDoc[]).filter((f) => ['glb', 'gltf', 'fbx', 'obj', 'mtl'].includes(String(f.ext).toLowerCase()))
    console.log(`samples: found ${files.length} model file(s): ${files.map((f) => f.relPath).join(', ')}`)
  })

  test.afterAll(async () => {
    if (!SAMPLES) return
    fs.mkdirSync(OUT, { recursive: true })
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(findings, null, 2))
    console.log('samples report:\n' + JSON.stringify(findings, null, 2))
    await app?.close().catch(() => undefined)
    if (userData) fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('the folder has the expected models', () => {
    const exts = files.map((f) => String(f.ext).toLowerCase())
    expect(exts.filter((e) => e === 'glb').length, 'GLB files found').toBeGreaterThanOrEqual(1)
  })

  test('the whole folder, including the largest FBX, is indexed and analysed within 60 s', () => {
    expect(msToSettled, 'ms from adding the folder to /runtime/status settled').toBeGreaterThan(0)
    expect(msToSettled).toBeLessThan(60_000)
  })

  test('OBJ and MTL files: record what the page shows (no OBJ support yet; never fails)', async () => {
    test.setTimeout(300_000)
    const group = files.filter((f) => ['obj', 'mtl'].includes(String(f.ext).toLowerCase()))
    test.skip(group.length === 0, 'no .obj/.mtl files in the samples folder')
    for (const f of group) {
      consoleErrors = []
      const finding: Finding = { file: f.relPath, ext: String(f.ext), sizeBytes: f.size, consoleErrors: [], webglContextLost: 0 }
      findings.push(finding)
      await page.goto(`${base}/files/${f.id}`)
      await page.getByTestId('file-title').waitFor({ timeout: 60_000 }).catch(() => undefined)
      const preview = page.getByTestId('preview')
      finding.kind = (await preview.count()) > 0 ? await preview.getAttribute('data-kind') : null
      finding.rendered = (await preview.count()) > 0 ? await preview.getAttribute('data-rendered') : null
      finding.note = (await page.locator('main').innerText({ timeout: 5000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 400)
      finding.screenshot = path.join(OUT, f.relPath.replace(/[^A-Za-z0-9._-]+/g, '_') + '.png')
      await page.screenshot({ path: finding.screenshot }).catch(() => undefined)
      finding.consoleErrors = [...consoleErrors]
    }
  })

  for (const ext of ['glb', 'fbx'] as const) {
    test(`${ext.toUpperCase()} files: preview, render and tags`, async () => {
      test.setTimeout(900_000)
      const group = files.filter((f) => String(f.ext).toLowerCase() === ext)
      test.skip(group.length === 0, `no .${ext} files in ${SAMPLES}`)
      const failures: string[] = []

      for (const f of group) {
        consoleErrors = []
        const finding: Finding = { file: f.relPath, ext, sizeBytes: f.size, consoleErrors: [], webglContextLost: 0 }
        findings.push(finding)
        const t0 = Date.now()
        await page.goto(`${base}/files/${f.id}`)
        const preview = page.getByTestId('preview')
        const safe = f.relPath.replace(/[^A-Za-z0-9._-]+/g, '_')

        if (ext === 'fbx') {
          // Contract (fbx-support.md): up to 128 MiB renders as data-kind="fbx"; above that the page says
          // "too large to preview". Every FBX gets FBX tags from the analyzer.
          const tooLarge = f.size > 128 * 1024 * 1024
          try {
            await page.getByTestId('file-title').waitFor({ timeout: 60_000 })
            if (tooLarge) {
              await expect(page.getByText(/too large to preview/i).first()).toBeVisible({ timeout: 60_000 })
              finding.kind = 'none (too large to preview)'
              finding.rendered = 'false'
            } else {
              await expect(preview).toHaveAttribute('data-kind', 'fbx', { timeout: 120_000 })
              await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 300_000 })
              finding.msToFirstRender = Date.now() - t0
              finding.kind = 'fbx'
              finding.rendered = 'true'
              await expect
                .poll(async () => distinctColors(await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })), { timeout: 60_000, intervals: [300, 600], message: 'more than one flat colour' })
                .toBeGreaterThanOrEqual(4)
              const shot = await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
              finding.screenshot = path.join(OUT, `${safe}.png`)
              fs.writeFileSync(finding.screenshot, shot)
              finding.distinctColors = await distinctColors(shot)
            }
            await expect(page.getByTestId('tag-row').filter({ hasText: /fbx/i }).first(), 'an "fbx" tag').toBeVisible({ timeout: 30_000 })
          } catch (e) {
            finding.note = `FAILED: ${String(e).split('\n')[0]!.slice(0, 300)}`
            finding.kind = finding.kind ?? (await preview.getAttribute('data-kind', { timeout: 2000 }).catch(() => null))
            failures.push(`${f.relPath}: ${finding.note}`)
          }
          finding.note = `${finding.note ?? ''} ${(await page.locator('main').innerText({ timeout: 5000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`.trim()
          if (!finding.screenshot) {
            finding.screenshot = path.join(OUT, `${safe}.png`)
            await page.screenshot({ path: finding.screenshot }).catch(() => undefined)
          }
        } else {
          try {
            await expect(preview).toHaveAttribute('data-kind', 'mesh', { timeout: 120_000 })
            await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 300_000 })
            finding.msToFirstRender = Date.now() - t0
            finding.kind = 'mesh'
            finding.rendered = 'true'
            // Let the camera auto-fit settle, then look at the pixels.
            await expect
              .poll(async () => distinctColors(await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })), { timeout: 60_000, intervals: [300, 600], message: 'more than one flat colour' })
              .toBeGreaterThanOrEqual(4)
            const shot = await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
            finding.screenshot = path.join(OUT, `${safe}.png`)
            fs.writeFileSync(finding.screenshot, shot)
            finding.distinctColors = await distinctColors(shot)
          } catch (e) {
            finding.kind = await preview.getAttribute('data-kind', { timeout: 2000 }).catch(() => null)
            finding.rendered = await preview.getAttribute('data-rendered', { timeout: 2000 }).catch(() => null)
            finding.note = `FAILED: ${String(e).split('\n')[0]!.slice(0, 300)}`
            finding.screenshot = path.join(OUT, `${safe}.FAILED.png`)
            await page.screenshot({ path: finding.screenshot }).catch(() => undefined)
            failures.push(`${f.relPath}: ${finding.note}`)
          }
        }
        finding.webglContextLost = await page.evaluate(() => (window as unknown as { __glLost?: number }).__glLost ?? 0).catch(() => 0)
        finding.consoleErrors = [...consoleErrors]
      }
      expect(failures, `${ext.toUpperCase()} pages that failed`).toEqual([])
    })
  }
})
