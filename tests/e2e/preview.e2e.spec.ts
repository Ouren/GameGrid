/**
 * Step-7 gate (docs/contracts/step-7-preview.md §5): screenshot checks in the PACKAGED app.
 *
 * Launches the app from release/latest.txt with Playwright's `_electron`, a throwaway
 * GG_USER_DATA, adds a generated fixture project through the /sources form, waits for indexing
 * and analysis on /runtime/status, then checks:
 *  - a GameMaker sprite page animates through its three solid-colour frames;
 *  - a Godot MeshInstance3D scene page renders the coloured cube (not blank, not one flat colour);
 *  - a .gd page shows "excluded (code)" and its /raw URL answers 403.
 * Pixel checks use sharp with tolerances, never baselines (SwiftShader may be rendering).
 * Screenshots are kept in test-results/ (git-ignored). Every wait is a wait-for-condition.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { ensureProfile } from '../helpers/e2eApp'
import { ACTION_TIMEOUT_MS, displayEnv, launchArgs } from '../helpers/e2eCi'

import {
  CODE_MARKER,
  CUBE_COLOR,
  dominantColor,
  distinctColors,
  FRAME_COLORS,
  hueShare,
  matchFrame,
  meanDifference,
  REL,
  writePreviewProject,
} from '../helpers/fixturesPreview'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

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
  if (!exe || !fs.existsSync(exe)) {
    throw new Error(`Packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  }
  return exe
}

// Default mode on purpose: the tests share one app (beforeAll) but a failing test must not
// skip the others, so every page's result is visible in a single run.
test.describe.configure({ mode: 'default' })

let app: ElectronApplication
let page: Page
let base: string
let tmp: string
let anyFailed = false
const pageErrors: string[] = []

/** On failure: attach the server log and the page's text/screenshot, and keep userData. */
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  anyFailed = true
  const log = path.join(tmp ?? '', 'userData', 'logs', 'server.log')
  if (tmp && fs.existsSync(log)) {
    await testInfo.attach('server.log', { body: fs.readFileSync(log, 'utf8').slice(-200_000), contentType: 'text/plain' })
  }
  try {
    await testInfo.attach('page-text', { body: (await page.locator('body').innerText({ timeout: 5000 })).slice(0, 20_000), contentType: 'text/plain' })
    await testInfo.attach('page.png', { body: await page.screenshot(), contentType: 'image/png' })
  } catch {
    /* the window may be gone */
  }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const api = async (p: string): Promise<any> => {
  const res = await page.request.get(`${base}${p}`)
  expect(res.ok(), `GET ${p}`).toBe(true)
  return res.json()
}

async function fileId(relPath: string): Promise<string | number> {
  const body = await api(`/api/files?where[relPath][equals]=${encodeURIComponent(relPath)}&limit=1&depth=0`)
  const doc = body.docs?.[0]
  expect(doc, `a files record for ${relPath}`).toBeTruthy()
  return doc.id
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  const exe = packagedExecutable()
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-'))
  const projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)

  app = await electron.launch({
    executablePath: exe,
    args: launchArgs(),
    env: { ...process.env, ...displayEnv(), GG_USER_DATA: path.join(tmp, 'userData') } as Record<string, string>,
    timeout: 120_000,
  })
  app.context().setDefaultTimeout(ACTION_TIMEOUT_MS)
  page = await app.firstWindow({ timeout: 120_000 })
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  await expect.poll(() => page.url(), { timeout: 120_000, message: 'the window to load the local server' }).toMatch(
    /^http:\/\/127\.0\.0\.1:\d+/,
  )
  base = new URL(page.url()).origin
  await ensureProfile(page, base, 'Tester') // the profile gate blocks every page until one is chosen

  // Add the folder through the /sources form.
  await page.goto(`${base}/sources`)
  const name = 'e2e-preview-fixture'
  await page.getByTestId('add-source-name').or(page.getByLabel(/name/i)).first().fill(name)
  await page.getByTestId('add-source-path').or(page.getByLabel(/path/i)).first().fill(projectRoot)
  await page.getByTestId('add-source-submit').or(page.getByRole('button', { name: /add folder/i })).first().click()
  await expect(page.getByTestId('source-row').filter({ hasText: name }).or(page.getByText(name)).first()).toBeVisible()

  // Wait for the runtime to index and analyze it, never a fixed sleep.
  await expect
    .poll(
      async () => {
        const status = await api('/runtime/status')
        const s = status.sources?.[0]
        return !!s && s.state === 'watching' && !!s.lastReconcile && s.pendingAnalysis === 0
      },
      { timeout: 180_000, intervals: [500, 1000], message: '/runtime/status to settle on "watching" with nothing pending' },
    )
    .toBe(true)
  for (const rel of [REL.sprite, REL.scene]) {
    const id = await fileId(rel)
    await expect
      .poll(async () => (await api(`/api/file-metadata?where[fileRecordId][equals]=${id}&limit=5&depth=0`)).docs?.length ?? 0, {
        timeout: 120_000,
        message: `analysis rows for ${rel}`,
      })
      .toBeGreaterThan(0)
  }
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (!tmp) return
  if (anyFailed) {
    // Keep userData (logs/server.log lives there) so the server error can be read afterwards.
    console.log(`e2e: a test failed; kept ${tmp} (server log: ${path.join(tmp, 'userData', 'logs', 'server.log')})`)
    return
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('GameMaker sprite page animates through its three frame colours', { tag: '@smoke' }, async ({}, testInfo) => {
  await page.goto(`${base}/files/${await fileId(REL.sprite)}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'sprite')
  await expect(preview).toHaveAttribute('data-rendered', 'true')

  const shots: Buffer[] = []
  const seen = new Set<number>()
  await expect
    .poll(
      async () => {
        const shot = await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
        shots.push(shot)
        if (shots.length <= 12) fs.writeFileSync(testInfo.outputPath(`sprite-${shots.length}.png`), shot)
        const dom = await dominantColor(shot)
        if (dom) seen.add(matchFrame(dom.rgb))
        return [...seen].filter((i) => i >= 0).length
      },
      { timeout: 60_000, intervals: [100, 150, 200], message: 'screenshots of at least two different frames' },
    )
    .toBeGreaterThanOrEqual(2)

  // Every screenshot shows one of the three frame colours, with a meaningful share of the area.
  for (const [i, shot] of shots.entries()) {
    const dom = await dominantColor(shot)
    expect(dom, `screenshot ${i} has a saturated colour`).not.toBeNull()
    expect(dom!.share, `screenshot ${i} colour share`).toBeGreaterThan(0.01)
    expect(matchFrame(dom!.rgb), `screenshot ${i} dominant ${dom!.rgb} vs ${JSON.stringify(FRAME_COLORS)}`).toBeGreaterThanOrEqual(0)
  }
  // Two shots of different frames differ as images.
  const firstFrame = matchFrame((await dominantColor(shots[0]!))!.rgb)
  let other: Buffer | undefined
  for (const s of shots) {
    if (matchFrame((await dominantColor(s))!.rgb) !== firstFrame) {
      other = s
      break
    }
  }
  expect(other, 'a screenshot of a different frame').toBeTruthy()
  expect(await meanDifference(shots[0]!, other!)).toBeGreaterThan(5)
})

test('Godot MeshInstance3D scene page renders the coloured cube', async ({}, testInfo) => {
  await page.goto(`${base}/files/${await fileId(REL.scene)}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'mesh')
  await expect(preview).toHaveAttribute('data-rendered', 'true')

  let shot = await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
  let share = 0
  // The camera auto-fits and the first frames can be partial: wait for the cube to fill the view.
  await expect
    .poll(
      async () => {
        shot = await preview.screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
        share = await hueShare(shot, CUBE_COLOR)
        return share
      },
      { timeout: 60_000, intervals: [200, 500], message: 'the cube colour to cover a meaningful share of the canvas' },
    )
    .toBeGreaterThan(0.03)
  fs.writeFileSync(testInfo.outputPath('mesh.png'), shot)
  expect(share).toBeLessThan(0.98) // not a flat fill
  expect(await distinctColors(shot), 'more than one flat colour').toBeGreaterThanOrEqual(4)
})

test('a plain PNG page shows an image preview', async () => {
  await page.goto(`${base}/files/${await fileId(REL.png)}`)
  const preview = page.getByTestId('preview')
  await expect(preview).toHaveAttribute('data-kind', 'image')
  await expect(preview).toHaveAttribute('data-rendered', 'true')
})

test('a .gd file is "excluded (code)", has no preview, and /raw answers 403', { tag: '@smoke' }, async () => {
  const id = await fileId(REL.code)
  await page.goto(`${base}/files/${id}`)
  await expect(page.getByTestId('excluded-code').or(page.getByText('excluded (code)')).first()).toContainText('excluded (code)')
  await expect(page.getByTestId('preview')).toHaveCount(0)

  const fromPage = await page.evaluate(async (fid) => (await fetch(`/files/${fid}/raw`)).status, id)
  expect(fromPage).toBe(403)
  const res = await page.request.get(`${base}/files/${id}/raw`)
  expect(res.status()).toBe(403)
  const body = await res.text()
  expect(body).not.toContain(CODE_MARKER)
  expect(body).not.toContain(os.tmpdir()) // no absolute paths in the refusal
})

test('no uncaught page errors during the run', { tag: '@smoke' }, () => {
  expect(pageErrors).toEqual([])
})
