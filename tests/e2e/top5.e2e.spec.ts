/**
 * Gate for the integrations top 5 (docs/contracts/integrations-top5.md), in the PACKAGED app:
 *  - the change history tab lists a create, a modify and a move;
 *  - an export next to a newer `.blend` stub is marked as a stale export;
 *  - a generated MP4 and WebM play and step frame by frame;
 *  - compare shows two mesh panes, and a synced orbit moves both;
 *  - the logs panel shows a redacted tail, debug logging adds debug lines, and the switch survives a restart.
 * Nothing binary is committed: the videos are recorded here by the app's own Chromium (a canvas through
 * MediaRecorder), the meshes come from the test's byte builders, and every "secret" is made up.
 * Every wait is a wait-for-condition, except two short pauses that let the watcher finish before the next change.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildMeshFixtures } from '../helpers/fixturesMesh'
import { fileByPath, listFiles } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const CLIPS = [
  { file: 'video/clip.webm', mime: 'video/webm;codecs=vp8' },
  { file: 'video/clip.mp4', mime: 'video/mp4;codecs=avc1.42E01E' },
] as const

const onDisk = (rel: string) => path.join(projectRoot, ...rel.split('/'))
const put = (rel: string, bytes: Uint8Array | string) => {
  fs.mkdirSync(path.dirname(onDisk(rel)), { recursive: true })
  fs.writeFileSync(onDisk(rel), bytes)
}

/** About 1.5 s of changing colour, recorded inside the page. */
async function recordClip(mime: string): Promise<Buffer> {
  const base64 = await page.evaluate(async (type) => {
    const canvas = document.createElement('canvas')
    canvas.width = 128
    canvas.height = 96
    const g = canvas.getContext('2d')!
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type })
    const parts: Blob[] = []
    recorder.ondataavailable = (e) => parts.push(e.data)
    const stopped = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start(100)
    for (let i = 0; i < 45; i++) {
      g.fillStyle = `hsl(${i * 8}, 90%, 50%)`
      g.fillRect(0, 0, 128, 96)
      g.fillStyle = '#000'
      g.fillRect(i * 2, 40, 16, 16)
      await new Promise((r) => setTimeout(r, 33))
    }
    recorder.stop()
    await stopped
    const bytes = new Uint8Array(await new Blob(parts, { type }).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(text)
  }, mime)
  return Buffer.from(base64, 'base64')
}

/** The record for a path once it exists (the watcher indexes new files after a short write-finish delay). */
async function waitForFile(relPath: string) {
  await expect
    .poll(async () => (await listFiles(page, base)).some((f) => f.relPath === relPath && f.status === 'present'), { timeout: 60_000, message: `${relPath} to be indexed` })
    .toBe(true)
  return fileByPath(page, base, relPath)
}

async function openFile(relPath: string) {
  const f = await waitForFile(relPath)
  await page.goto(`${base}/files/${f.id}`)
  await expect(page.getByTestId('preview').first()).toBeVisible({ timeout: 60_000 })
  return f
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-top5-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  const meshes = await buildMeshFixtures()
  put('compare/a.stl', meshes.files.stlBinary!.bytes)
  put('compare/b.stl', meshes.files.stlAscii!.bytes)
  // An export that is an hour older than the .blend beside it, and one that is newer than its .blend.
  const now = Date.now() / 1000
  const aged = (rel: string, secondsAgo: number) => fs.utimesSync(onDisk(rel), now - secondsAgo, now - secondsAgo)
  put('export/hero.obj', meshes.files.objPolygons!.bytes)
  put('export/hero.blend', 'BLENDER stub made by the test, not a real file')
  aged('export/hero.obj', 7200)
  aged('export/hero.blend', 3600)
  put('export/crate.obj', meshes.files.objPolygons!.bytes)
  put('export/crate.blend', 'BLENDER stub made by the test, not a real file')
  aged('export/crate.blend', 7200)
  aged('export/crate.obj', 3600)

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  for (const c of CLIPS) put(c.file, await recordClip(c.mime))
  await addFolder(page, base, 'top5-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// ------------------------------------------------------------------ change history

test.describe('change history', () => {
  test('a create, a modify and a move each appear in the history tab and in Recent changes', async () => {
    const typesOf = async (id: number | string) => {
      const res = await page.request.get(`${base}/files/${id}/history?limit=50`)
      return res.ok() ? JSON.stringify(await res.json()) : ''
    }
    await page.goto(base)
    put('history/story.dat', 'first')
    const created = await waitForFile('history/story.dat')
    // Let the watcher's follow-up scans finish, so the next change is a change and not part of the create.
    await waitSettled(page, base)
    await page.waitForTimeout(3500)
    put('history/story.dat', 'second, and longer than before')
    await expect.poll(() => typesOf(created.id), { timeout: 60_000, message: 'the modify to be recorded' }).toMatch(/"changed"/)
    await page.waitForTimeout(3500)
    fs.renameSync(onDisk('history/story.dat'), onDisk('history/renamed.dat'))
    await expect.poll(() => typesOf(created.id), { timeout: 60_000, message: 'the move to be recorded' }).toMatch(/"moved"/)

    await page.goto(`${base}/files/${created.id}`)
    await expect(async () => {
      await page.getByTestId('file-tab-history').click()
      await expect(page.getByTestId('history-table')).toBeVisible({ timeout: 3000 })
    }).toPass({ timeout: 60_000 })
    const types = await page.getByTestId('history-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-type')))
    expect(types, 'newest first: move, then modify, then create').toEqual(['moved', 'changed', 'added'])
    const moved = page.locator('[data-testid="history-row"][data-type="moved"]')
    await expect(moved).toContainText('story.dat')
    await expect(moved).toContainText('renamed.dat')

    await page.goto(`${base}/history`)
    await expect(page.getByTestId('history-table')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      await page.getByTestId('recent-type').selectOption('moved')
      await expect
        .poll(() => page.getByTestId('history-row').evaluateAll((rows) => [...new Set(rows.map((r) => r.getAttribute('data-type')))]), { timeout: 4000 })
        .toEqual(['moved'])
    }).toPass({ timeout: 60_000 })
    await expect(page.getByTestId('history-file').filter({ hasText: 'renamed.dat' })).toHaveCount(1)
  })
})

// ------------------------------------------------------------------ export to authoring links

test.describe('stale exports', () => {
  const openLinksTab = async () => {
    await expect(async () => {
      await page.getByTestId('file-side-tab-links').click()
      await expect(page.getByTestId('file-side-tab-links')).toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
    }).toPass({ timeout: 30_000 })
  }

  test('an export older than the .blend beside it shows stale-export and what it was made from', async () => {
    const f = await waitForFile('export/hero.obj')
    await expect
      .poll(
        async () => {
          await page.goto(`${base}/files/${f.id}`)
          await expect(page.getByTestId('preview')).toBeVisible({ timeout: 60_000 })
          return page.getByTestId('stale-badge').count()
        },
        { timeout: 90_000, intervals: [1000, 2000], message: 'hero.obj to be marked stale' },
      )
      .toBe(1)
    await expect(page.getByTestId('stale-badge')).toContainText('Stale export')
    await openLinksTab()
    const from = page.getByTestId('made-from-item')
    await expect(from).toHaveCount(1)
    await expect(from).toContainText('hero.blend')
    await expect(from).toHaveAttribute('data-rule', 'same-folder')
  })

  test('the .blend lists its export, and an export newer than its .blend is not stale', async () => {
    const blend = await waitForFile('export/hero.blend')
    await page.goto(`${base}/files/${blend.id}`)
    await openLinksTab()
    const out = page.getByTestId('exports-list-item')
    await expect(out).toHaveCount(1, { timeout: 60_000 })
    await expect(out).toContainText('hero.obj')
    await expect(out.getByTestId('linked-stale-badge')).toHaveCount(1)

    const fresh = await waitForFile('export/crate.obj')
    await page.goto(`${base}/files/${fresh.id}`)
    await openLinksTab()
    await expect(page.getByTestId('made-from-item')).toContainText('crate.blend', { timeout: 60_000 })
    await expect(page.getByTestId('stale-badge')).toHaveCount(0)
  })

  test('the "Stale exports" filter lists the stale export only', async () => {
    await page.goto(`${base}/files`)
    await expect(page.getByTestId('sidebar-main').getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      if ((await page.getByTestId('filter-stale').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('filter-stale').click()
      await expect(page.getByTestId('file-row')).toHaveCount(1, { timeout: 5000 })
    }).toPass({ timeout: 60_000 })
    await expect(page.getByTestId('file-row')).toContainText('hero.obj')
  })
})

// ------------------------------------------------------------------ video

test.describe('video player', () => {
  const video = () => page.locator('[data-testid="preview"] video')
  const time = () => video().evaluate((v) => (v as HTMLVideoElement).currentTime)
  const readoutFrame = async () => Number(/frame (\d+)/.exec(await page.getByTestId('video-readout').innerText())?.[1] ?? -1)

  for (const clip of CLIPS) {
    test(`${clip.file} plays and steps one frame at a time`, async () => {
      await openFile(clip.file)
      const preview = page.getByTestId('preview')
      await expect(preview).toHaveAttribute('data-kind', 'video')
      await expect(preview).toHaveAttribute('data-rendered', 'true', { timeout: 60_000 })
      expect(await video().evaluate((v) => (v as HTMLVideoElement).videoWidth)).toBe(128)

      // Play: the position advances on its own.
      await expect(async () => {
        const play = page.getByRole('button', { name: 'Play video' })
        if (await play.isVisible()) await play.click({ timeout: 2000 })
        await expect.poll(time, { timeout: 5000 }).toBeGreaterThan(0.2)
      }).toPass({ timeout: 30_000 })
      const pause = page.getByRole('button', { name: 'Pause video' })
      if (await pause.isVisible()) await pause.click({ timeout: 2000 }).catch(() => undefined) // a short clip may already have ended
      await expect.poll(() => video().evaluate((v) => (v as HTMLVideoElement).paused)).toBe(true)

      // From the start, three steps forward then one back: each step moves the time and the frame readout.
      await video().evaluate((v) => ((v as HTMLVideoElement).currentTime = 0))
      await expect.poll(readoutFrame, { timeout: 10_000 }).toBe(0)
      const seen = [await time()]
      for (let i = 1; i <= 3; i++) {
        await page.getByRole('button', { name: 'Next frame' }).click()
        await expect.poll(readoutFrame, { timeout: 10_000, message: `step ${i} forward` }).toBe(i)
        seen.push(await time())
      }
      for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThan(seen[i - 1]!)
      expect(seen[3]!, 'three frames are a small fraction of a second').toBeLessThan(0.5)
      await page.getByRole('button', { name: 'Previous frame' }).click()
      await expect.poll(readoutFrame, { timeout: 10_000 }).toBe(2)
      expect(await time()).toBeLessThan(seen[3]!)
      await expect(page.getByRole('alert').filter({ hasText: "can't be played" })).toHaveCount(0)
    })
  }

  test('a file with a video name but no video inside says it cannot be played, without crashing', async () => {
    put('video/broken.mp4', 'this is not a video')
    await openFile('video/broken.mp4')
    await expect(page.getByText(/can't be played here|Could not (preview|read) this file/).first()).toBeVisible({ timeout: 60_000 })
    expect((await page.request.get(`${base}/runtime/status`)).ok()).toBe(true)
  })
})

// ------------------------------------------------------------------ compare

test.describe('compare', () => {
  const canvases = () => page.locator('[data-testid="compare-pane"] canvas')
  const camera = (c: Locator) => c.getAttribute('data-camera')
  const apart = async () => {
    const [p, q] = await Promise.all([camera(canvases().nth(0)), camera(canvases().nth(1))])
    const nums = (s: string | null) => (s ?? '').split(',').map(Number)
    return Math.max(...nums(p).map((n, i) => Math.abs(n - nums(q)[i]!)))
  }

  async function openCompare() {
    const a = await waitForFile('compare/a.stl')
    const b = await waitForFile('compare/b.stl')
    await page.goto(`${base}/compare?a=${a.id}&b=${b.id}`)
    await expect(page.getByTestId('compare-pane')).toHaveCount(2, { timeout: 60_000 })
    for (const pane of await page.getByTestId('compare-pane').all()) {
      await expect(pane.getByTestId('preview')).toHaveAttribute('data-kind', 'stl')
      await expect(pane.getByTestId('preview')).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
    }
    await expect(canvases()).toHaveCount(2)
    for (let i = 0; i < 2; i++) await expect.poll(() => camera(canvases().nth(i)), { timeout: 30_000 }).toBeTruthy()
  }

  async function orbit(pane: number, dx: number) {
    await canvases().nth(pane).scrollIntoViewIfNeeded()
    const box = (await canvases().nth(pane).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + 20, { steps: 15 })
    await page.mouse.up()
  }

  test('two mesh panes with a summary and a difference table', async () => {
    await openCompare()
    await expect(page.getByTestId('compare-summary')).toContainText('a.stl')
    await expect(page.getByTestId('compare-summary')).toContainText('b.stl')
    // a.stl is binary and b.stl is ASCII: at least the format value differs and is marked.
    await expect(page.locator('[data-testid="compare-diff-row"][data-changed="true"]').first()).toBeVisible()
  })

  test('without sync an orbit moves one camera; with synced views it moves both, in either direction', async () => {
    await openCompare()
    const a0 = await camera(canvases().nth(0))
    const b0 = await camera(canvases().nth(1))
    await orbit(0, 90)
    await expect.poll(() => camera(canvases().nth(0)), { timeout: 15_000, message: 'pane A to orbit' }).not.toBe(a0)
    expect(await camera(canvases().nth(1)), 'pane B stays put without sync').toBe(b0)

    await page.getByRole('checkbox', { name: 'Synced views' }).check()
    await expect(page.getByTestId('compare')).toHaveAttribute('data-synced', 'true')
    for (const [from, to] of [[0, 1], [1, 0]] as const) {
      const before = await camera(canvases().nth(to))
      await orbit(from, from === 0 ? 70 : -110)
      await expect.poll(() => camera(canvases().nth(to)), { timeout: 15_000, message: `pane ${to} to follow pane ${from}` }).not.toBe(before)
      // Both settle on the same relative camera (damping may still be moving for a moment).
      await expect.poll(apart, { timeout: 15_000, message: 'the two cameras to agree' }).toBeLessThan(0.02)
    }
  })

  test('selecting exactly two files offers Compare', async () => {
    await page.goto(`${base}/files`)
    await expect(page.getByTestId('sidebar-main').getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      await page.getByTestId('files-filter-q').fill('.stl')
      await expect(page.getByTestId('file-row')).toHaveCount(2, { timeout: 4000 })
    }).toPass({ timeout: 30_000 })
    await page.getByLabel('Select a.stl', { exact: true }).check()
    await expect(page.getByTestId('compare-selected')).toHaveCount(0)
    await page.getByLabel('Select b.stl', { exact: true }).check()
    await page.getByTestId('compare-selected').click()
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 60_000 })
    expect(page.url()).toMatch(/\/compare\?a=\d+&b=\d+/)
  })
})

// ------------------------------------------------------------------ logs and debug logging (last: it restarts the app)

test.describe('logs and debug logging', () => {
  // Made-up secrets, assembled here so the repository's own secret scan never sees a token.
  const FAKE = {
    bearer: 'ZZbearerSecret1234567890',
    github: 'gh' + 'p_ZZfakeFAKE0123456789abcdefghijkl',
    query: 'ZZquerySecret987',
    access: 'ZZaccessSecret654',
  }

  async function openDiagnostics() {
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('settings-diagnostics')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('log-view')).toBeVisible({ timeout: 30_000 })
  }

  /** The tail as the server sends it. The panel is virtualised, so this is what "the whole tail" means. */
  async function tail(): Promise<string[]> {
    const res = await page.request.get(`${base}/runtime/logs?part=server&lines=2000`)
    expect(res.headers()['cache-control']).toContain('no-store')
    return ((await res.json()) as { lines: string[] }).lines
  }

  const debugSwitch = () => page.getByRole('switch', { name: 'Debug logging' })
  const debugLines = async () => (await tail()).filter((l) => l.includes('[debug]')).length
  const debugOnDisk = () => fs.readFileSync(path.join(userData, 'logs', 'server.log'), 'utf8').split('[debug]').length - 1

  test('the panel shows the tail with secrets and the home folder removed', async () => {
    const home = os.homedir()
    fs.appendFileSync(
      path.join(userData, 'logs', 'server.log'),
      [
        '',
        `ZZMARK1 Authorization: Bearer ${FAKE.bearer}`,
        `ZZMARK2 pushing with ${FAKE.github}`,
        `ZZMARK3 GET /hook?token=${FAKE.query}&x=1&access_token=${FAKE.access}`,
        `ZZMARK4 opened ${path.join(home, 'Documents', 'private.blend')} and ${home.replace(/\\/g, '/')}/notes`,
        '',
      ].join('\n'),
    )
    await openDiagnostics()
    await expect(async () => {
      await page.getByTestId('log-refresh').click()
      await expect(page.getByTestId('log-line').filter({ hasText: 'ZZMARK4' })).toHaveCount(1, { timeout: 3000 })
    }).toPass({ timeout: 60_000 })
    await expect(page.getByTestId('log-summary')).toContainText(/removed/i)
    const shown = await page.getByTestId('log-view').innerText()
    const all = (await tail()).join('\n')
    for (const text of [shown, all]) {
      for (const secret of Object.values(FAKE)) expect(text).not.toContain(secret)
      expect(text.toLowerCase()).not.toContain(home.toLowerCase())
      expect(text.toLowerCase()).not.toContain(home.replace(/\\/g, '/').toLowerCase())
    }
    expect(all).toContain('ZZMARK1 Authorization: Bearer [redacted]')
    expect(all).toContain('ZZMARK3 GET /hook?token=[redacted]&x=1&access_token=[redacted]')
    expect(all).toMatch(/ZZMARK4 opened ~/)
    await expect(page.getByTestId('log-open-folder')).toBeVisible()
  })

  test('turning debug logging on shows the indicator and the logs panel gains debug lines', async () => {
    await openDiagnostics()
    await expect(page.getByTestId('debug-indicator')).toHaveCount(0)
    await expect(debugSwitch()).not.toBeChecked()
    expect(await debugLines(), 'no debug lines while the switch is off').toBe(0)

    await expect(async () => {
      // Mantine lays the transparent input over the visible control, so the input itself is what a person clicks.
      if (!(await debugSwitch().isChecked())) await debugSwitch().click({ timeout: 3000 })
      await expect(debugSwitch()).toBeChecked({ timeout: 3000 })
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('debug-indicator')).toBeVisible({ timeout: 30_000 })

    // Something for the indexer to log about.
    put('debug/while-on.dat', 'hello')
    await waitForFile('debug/while-on.dat')
    await expect.poll(debugLines, { timeout: 60_000, message: 'debug lines in the tail' }).toBeGreaterThan(0)
    await openDiagnostics()
    await expect(async () => {
      await page.getByTestId('log-refresh').click()
      await expect(page.getByTestId('log-line').filter({ hasText: '[debug]' }).first()).toBeVisible({ timeout: 4000 })
    }).toPass({ timeout: 60_000 })
  })

  test('the switch survives a restart, and the restarted app logs debug lines again', async () => {
    test.setTimeout(300_000)
    await expect
      .poll(async () => JSON.stringify(((await (await page.request.get(`${base}/api/profiles?limit=0&depth=0`)).json()) as { docs: unknown[] }).docs), { timeout: 15_000 })
      .toContain('"debugLogging":true')
    await app.close()
    const before = debugOnDisk()
    ;({ app, page, base } = await launchApp(userData))
    await page.goto(base)
    await expect(page.getByTestId('debug-indicator')).toBeVisible({ timeout: 60_000 })
    await openDiagnostics()
    await expect(debugSwitch()).toBeChecked()
    await waitSettled(page, base)
    put('debug/after-restart.dat', 'again')
    await waitForFile('debug/after-restart.dat')
    await expect.poll(debugOnDisk, { timeout: 60_000, message: 'new debug lines after the restart' }).toBeGreaterThan(before)
  })
})
