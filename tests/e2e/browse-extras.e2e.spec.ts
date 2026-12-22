/**
 * Gate for ShotGrid proposals 5-8 (docs/contracts/group-reveal-export-highlights.md), in the PACKAGED app:
 *  5. group by type, collapse and expand a group (counts checked against a plain-REST oracle);
 *  6. reveal / open through the stubbed shell (GG_TEST_SHELL=record writes <userData>/shell-calls.json):
 *     reveal records the fixture's real path; opening a .gd or a .exe is refused and records nothing;
 *  7. the review summary export: Markdown downloaded through a Blob, user notes escaped, no absolute paths;
 *  8. a highlight rule shows a badge made of icon + word.
 * Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { REL, writePreviewProject } from '../helpers/fixturesPreview'
import { createVersion, fileByPath, listFiles } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string
let versionId: number | string

const EXE = 'tools/setup.exe'
const NOTE = '# ZZHEAD <script>alert(1)</script> a|b `tick` ZZNOTE'

const main = () => page.getByTestId('sidebar-main')
const rows = () => main().getByTestId('file-row')
const headers = () => main().getByTestId('group-header')

/** What the browser should list: present, non-code files. */
async function listedFiles() {
  return (await listFiles(page, base)).filter((f) => f.status === 'present' && f.class !== 'code')
}

async function openFiles(query = '') {
  await page.goto(`${base}/files${query}`)
  await expect(page.getByTestId('sidebar-main').getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
}

async function openFilePage(relPath: string) {
  const f = await fileByPath(page, base, relPath)
  await page.goto(`${base}/files/${f.id}`)
  await expect(page.getByTestId('open-reveal')).toBeVisible({ timeout: 60_000 })
}

/** The calls the stubbed shell recorded, as normalised text (forward slashes, lower case) so the path can be searched. */
function recorded(): { text: string; count: number } {
  const file = path.join(userData, 'shell-calls.json')
  if (!fs.existsSync(file)) return { text: '', count: 0 }
  const raw = fs.readFileSync(file, 'utf8')
  let count = 0
  try {
    const parsed: unknown = JSON.parse(raw)
    count = Array.isArray(parsed) ? parsed.length : 1
  } catch {
    count = raw.trim() ? 1 : 0
  }
  return { text: raw.replace(/\\\\/g, '/').replace(/\\/g, '/').toLowerCase(), count }
}

// .native, like the app's own fs.promises.realpath: only it expands a Windows short name (a CI runner's TEMP is RUNNER~1).
const realPath = (rel: string) => fs.realpathSync.native(path.join(projectRoot, ...rel.split('/'))).replace(/\\/g, '/').toLowerCase()

/** Clicks until the header flips: a click before the page has hydrated is dropped, not queued. */
async function toggleGroup(header: Locator, collapsed: boolean) {
  await expect(async () => {
    if ((await header.getAttribute('data-collapsed')) !== String(collapsed)) await header.getByTestId('group-toggle').click()
    await expect(header).toHaveAttribute('data-collapsed', String(collapsed), { timeout: 1500 })
  }).toPass({ timeout: 30_000 })
}

/** Opens /versions with `extras-project` (made by REST in setup) as the current project; the list and the export follow it. */
async function openVersions(query = '') {
  await page.goto(`${base}/versions${query}`)
  await expect(page.getByTestId('project-selector')).toBeVisible({ timeout: 60_000 })
  const select = page.getByTestId('project-select')
  if (await select.isVisible()) {
    if ((await select.locator('option:checked').innerText()) !== 'extras-project') {
      await select.selectOption({ label: 'extras-project' })
      await page.goto(`${base}/versions${query}`)
    }
  }
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-extras-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)
  // A file that only has an executable name: it must never be opened.
  fs.mkdirSync(path.join(projectRoot, 'tools'))
  fs.writeFileSync(path.join(projectRoot, ...EXE.split('/')), 'not really an executable\n')
  ;({ app, page, base } = await launchApp(userData, { GG_TEST_SHELL: 'record' }))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'extras-fixture', projectRoot)
  await waitSettled(page, base)
  await page.goto(base)
  const photo = await fileByPath(page, base, REL.png)
  const cube = await fileByPath(page, base, REL.cube)
  ;({ versionId } = await createVersion(page, [photo.id, cube.id], 'extras'))
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// ------------------------------------------------------------------ 5. group by

test.describe('5. group by type', () => {
  test('headers carry the label and the count, and match an independent grouping', async () => {
    await openFiles('?group=type')
    await expect(main().getByTestId('group-by')).toHaveValue('type')
    await expect(headers().first()).toBeVisible({ timeout: 30_000 })
    const expected = new Map<string, number>()
    for (const f of await listedFiles()) expected.set(f.assetType, (expected.get(f.assetType) ?? 0) + 1)
    expect(expected.size, 'the fixture has several types').toBeGreaterThan(1)
    const seen = await headers().evaluateAll((els) =>
      els.map((e) => ({ label: e.getAttribute('data-group') ?? '', text: e.textContent ?? '' })),
    )
    const got = new Map(seen.map((h) => [h.label, Number(/\((\d+)\)/.exec(h.text)?.[1] ?? NaN)]))
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(expected))
    expect(seen.map((h) => h.label), 'groups are ordered by label').toEqual([...seen.map((h) => h.label)].sort((a, b) => a.localeCompare(b)))
  })

  test('collapsing a group hides its rows, keeps its count and expands again; the button works', async () => {
    await openFiles('?group=type')
    const png = main().locator('[data-testid="group-header"][data-group="png"]')
    await expect(png).toBeVisible({ timeout: 30_000 })
    const pngCount = (await listedFiles()).filter((f) => f.assetType === 'png').length
    await expect(png.getByTestId('group-count')).toHaveText(`(${pngCount})`)
    await expect(png).toHaveAttribute('data-collapsed', 'false')
    await expect(rows().filter({ hasText: 'photo.png' })).toHaveCount(1)

    await toggleGroup(png, true)
    await expect(png.getByTestId('group-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(rows().filter({ hasText: 'photo.png' })).toHaveCount(0)
    await expect(png.getByTestId('group-count'), 'the count stays on a collapsed header').toHaveText(`(${pngCount})`)
    // Other groups are untouched.
    await expect(rows().filter({ hasText: 'cube.glb' })).toHaveCount(1)

    await toggleGroup(png, false)
    await expect(rows().filter({ hasText: 'photo.png' })).toHaveCount(1)
  })

  test('collapse all and expand all; the grouping stays in the URL across a reload; none ungroups', async () => {
    await openFiles('?group=type')
    await expect(async () => {
      await main().getByTestId('group-collapse-all').click()
      await expect(rows()).toHaveCount(0, { timeout: 1500 })
    }).toPass({ timeout: 30_000 })
    await expect(headers().first()).toHaveAttribute('data-collapsed', 'true')
    await main().getByTestId('group-expand-all').click()
    await expect(rows().first()).toBeVisible()
    await page.reload()
    await expect(main().getByTestId('group-by')).toHaveValue('type')
    await expect(headers().first()).toBeVisible({ timeout: 30_000 })
    await main().getByTestId('group-by').selectOption('none')
    await expect(headers()).toHaveCount(0)
    await expect(rows().first()).toBeVisible()
  })
})

// ------------------------------------------------------------------ 6. open / reveal with the shell stubbed

test.describe('6. open and reveal (shell stubbed)', () => {
  test('reveal records the real path of that very file', async () => {
    expect(recorded().count, 'nothing was recorded before any click').toBe(0)
    await openFilePage(REL.cube)
    await page.getByTestId('file-reveal').click()
    await expect.poll(() => recorded().text.includes(realPath(REL.cube)), { timeout: 30_000, message: 'the recorded call to name the cube file' }).toBe(true)
    expect(recorded().count).toBe(1)
    await expect(page.getByTestId('open-reveal-message')).toContainText('Shown in your file manager')
  })

  test('opening a .gd file is refused and nothing is recorded; revealing it is allowed', async () => {
    const before = recorded().count
    await openFilePage(REL.code)
    await expect(page.getByTestId('open-code-note')).toBeVisible()
    await page.getByTestId('file-open').click()
    await expect(page.getByTestId('open-reveal-message')).toHaveAttribute('role', 'alert', { timeout: 30_000 })
    await expect(page.getByTestId('open-reveal-message')).not.toContainText('Opened with your default app')
    // Give a wrongly accepted call time to show up, then check nothing new was written.
    await page.waitForTimeout(1500)
    expect(recorded().count, 'a refused open records nothing').toBe(before)
    expect(recorded().text).not.toContain('player.gd')

    await page.getByTestId('file-reveal').click()
    await expect.poll(() => recorded().text.includes(realPath(REL.code)), { timeout: 30_000, message: 'reveal of a code file to be recorded' }).toBe(true)
  })

  test('opening a file named like an executable (.exe) is refused and records nothing', async () => {
    const before = recorded().count
    await openFilePage(EXE)
    await page.getByTestId('file-open').click()
    await expect(page.getByTestId('open-reveal-message')).toHaveAttribute('role', 'alert', { timeout: 30_000 })
    await page.waitForTimeout(1500)
    expect(recorded().count, 'a refused open records nothing').toBe(before)
    expect(recorded().text).not.toContain('setup.exe')
  })

  test('opening an ordinary file is recorded with its real path', async () => {
    await openFilePage(REL.png)
    await page.getByTestId('file-open').click()
    await expect.poll(() => recorded().text.includes(realPath(REL.png)), { timeout: 30_000, message: 'open of photo.png to be recorded' }).toBe(true)
    await expect(page.getByTestId('open-reveal-message')).toContainText('Opened with your default app')
  })
})

// ------------------------------------------------------------------ the window stays on the app's own origin

test("a URL that only starts like the app's address does not load in the window", async () => {
  await openFiles()
  // Another server on this computer stands in for a foreign host: after the "@", it is the URL's real host.
  let hits = 0
  const foreign = http.createServer((_req, res) => {
    hits += 1
    res.end('<!doctype html><title>foreign</title>')
  })
  await new Promise<void>((resolve) => foreign.listen(0, '127.0.0.1', resolve))
  try {
    const url = `${base}@127.0.0.1:${(foreign.address() as AddressInfo).port}/`
    // Added after the app's own handler, so it sees that handler's decision.
    const decision = app.evaluate(({ BrowserWindow }, origin) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`${origin}/files`))!
      return new Promise<boolean>((resolve) => win.webContents.once('will-navigate', (e) => resolve(e.defaultPrevented)))
    }, base)
    // A round trip to the main process, so the listener is in place before the page navigates.
    await app.evaluate(() => undefined)
    await page.evaluate((to) => {
      setTimeout(() => window.location.assign(to), 0)
    }, url)
    expect(await decision, 'the app refused the navigation').toBe(true)
    expect(hits, 'the other server was never asked').toBe(0)
    expect(new URL(page.url()).origin).toBe(base)
  } finally {
    foreign.closeAllConnections()
    await new Promise((resolve) => foreign.close(resolve))
  }
})

// ------------------------------------------------------------------ 7. review summary export

test.describe('7. review summary export', () => {
  /**
   * Playwright does not surface downloads in Electron, so the page's own download path is observed instead: the Blob the
   * app builds is read as text, and the anchor click that would start the download is recorded (and swallowed, so no
   * native save dialog opens). The code under test is unchanged: Blob + object URL + anchor with a download name.
   */
  async function exportMarkdown(): Promise<{ name: string; md: string }> {
    await page.evaluate(() => {
      const w = window as unknown as { __gg?: { blobs: Map<string, Promise<string>>; saved: { name: string; text: Promise<string> }[] } }
      if (w.__gg) {
        w.__gg.saved.length = 0
        return
      }
      const state = { blobs: new Map<string, Promise<string>>(), saved: [] as { name: string; text: Promise<string> }[] }
      w.__gg = state
      const create = URL.createObjectURL.bind(URL)
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        const url = create(obj)
        if (obj instanceof Blob) state.blobs.set(url, obj.text())
        return url
      }
      const click = HTMLAnchorElement.prototype.click
      HTMLAnchorElement.prototype.click = function () {
        if (this.download && state.blobs.has(this.href)) {
          state.saved.push({ name: this.download, text: state.blobs.get(this.href)! })
          return
        }
        return click.call(this)
      }
    })
    // A click before the page has hydrated is dropped, so click again until the app saves something.
    await expect(async () => {
      await page.getByTestId('export-summary-button').click()
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __gg: { saved: unknown[] } }).__gg.saved.length), { timeout: 4000 })
        .toBe(1)
    }).toPass({ timeout: 60_000 })
    return page.evaluate(async () => {
      const first = (window as unknown as { __gg: { saved: { name: string; text: Promise<string> }[] } }).__gg.saved[0]!
      return { name: first.name, md: await first.text }
    })
  }

  test('setup: the version gets a hostile review note', async () => {
    await page.goto(`${base}/versions/${versionId}`)
    await expect(page.getByTestId('version-title')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('review-note').fill(NOTE)
    await page.getByTestId('review-set-needs-changes').click()
    const submit = page.getByTestId('review-submit')
    if (await submit.isVisible({ timeout: 1000 }).catch(() => false)) await submit.click()
    await expect(page.getByTestId('review-status')).toHaveAttribute('data-status', 'needs-changes', { timeout: 30_000 })
  })

  test('the download is review-summary-<date>.md and holds the asset, the version and its status word', async () => {
    await openVersions()
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    const { name, md } = await exportMarkdown()
    expect(name).toMatch(/^review-summary-\d{4}-\d{2}-\d{2}\.md$/)
    expect(md).toMatch(/extras-asset/)
    expect(md.toLowerCase()).toMatch(/needs.changes/)
    expect(md).toMatch(/Version 1/)
    expect(md).toMatch(/Generated \d{4}-\d{2}-\d{2}/)
  })

  test('user notes are escaped: no raw HTML, the pipe and backticks are escaped, a leading # is not a heading', async () => {
    await openVersions()
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    const { md } = await exportMarkdown()
    expect(md, 'the note text is present').toContain('ZZNOTE')
    expect(md, 'no raw script tag').not.toContain('<script>')
    expect(md, 'the script text is still visible, escaped').toMatch(/\\<script|&lt;script/)
    const line = md.split('\n').find((l) => l.includes('ZZNOTE')) ?? ''
    expect(line).not.toBe('')
    expect(line, 'every pipe in the note is escaped').not.toMatch(/(^|[^\\])\|/)
    expect(line, 'backticks are escaped').toContain('\\`')
    expect(line, 'a note starting with # is not a heading').not.toMatch(/^\s{0,3}#/)
    const headingLine = md.split('\n').find((l) => l.includes('ZZHEAD')) ?? ''
    expect(headingLine, 'ZZHEAD does not open a heading either').not.toMatch(/^\s{0,3}#+\s*ZZHEAD/)
  })

  test('no absolute paths: only root-relative ones', async () => {
    await openVersions()
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    const { md } = await exportMarkdown()
    expect(md).not.toContain(projectRoot)
    expect(md).not.toContain(projectRoot.replace(/\\/g, '/'))
    expect(md).not.toContain(tmp)
    expect(md).not.toMatch(/[A-Za-z]:\\/)
    expect(md).not.toMatch(/\/Users\/|\/home\//)
  })

  test('turning off notes removes them from the file', async () => {
    await openVersions()
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('export-include-notes').uncheck()
    const { md } = await exportMarkdown()
    expect(md).not.toContain('ZZNOTE')
    expect(md).toMatch(/extras-asset/)
  })

  test('the summary covers exactly the versions in the list: a view with no match is refused and saves nothing', async () => {
    await openVersions('?q=no-such-asset-anywhere')
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    await page.evaluate(() => undefined)
    await expect(async () => {
      await page.getByTestId('export-summary-button').click()
      await expect(page.getByTestId('export-message')).toHaveText('No versions match this view.', { timeout: 4000 })
    }).toPass({ timeout: 60_000 })
    await expect(page.getByTestId('export-message')).toHaveAttribute('role', 'alert')
    // And the unfiltered view still exports the version.
    await openVersions('?q=extras')
    await expect(page.getByTestId('export-summary')).toBeVisible({ timeout: 60_000 })
    const { md } = await exportMarkdown()
    expect(md).toContain('extras-asset')
  })
})

// ------------------------------------------------------------------ 8. conditional highlights

test.describe('8. highlights', () => {
  const WORD = 'Hero art'

  test('add a rule in Settings: name contains "photo" gets a badge', async () => {
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('highlights-section')).toBeVisible({ timeout: 60_000 })
    // The page may re-initialise while preferences load and close the editor: redo the whole sequence if so.
    await expect(async () => {
      if (!(await page.getByTestId('highlight-editor').isVisible())) await page.getByTestId('highlight-add').click()
      await page.getByTestId('highlight-name').fill('Photos')
      await page.getByTestId('highlight-word').fill(WORD)
      await page.getByTestId('highlight-icon').selectOption('star')
      await page.getByTestId('highlight-color').selectOption('blue')
      await page.getByTestId('hl-filter-add').click()
      await page.getByTestId('hl-filter-field').selectOption('name')
      const op = page.getByTestId('hl-filter-op')
      if (await op.isEnabled()) await op.selectOption('contains')
      await page.getByTestId('hl-filter-value').fill('photo')
      await page.getByTestId('hl-filter-apply').click()
      await expect(page.getByTestId('hl-filter-chip')).toHaveCount(1, { timeout: 3000 })
    }).toPass({ timeout: 60_000 })
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().includes('/api/profiles/') && (r.request().postData() ?? '').includes('"Photos"') && r.ok(),
      { timeout: 60_000 },
    )
    await page.getByTestId('highlight-save').click()
    await expect(page.getByTestId('highlight-rule').filter({ hasText: 'Photos' })).toHaveCount(1, { timeout: 30_000 })
    await saved
  })

  test('the badge shows icon + word on the matching row only, and the rule survives a reload', async () => {
    await openFiles()
    const row = rows().filter({ hasText: 'photo.png' }).first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    const badge = row.getByTestId('highlight-badge')
    await expect(badge).toHaveCount(1, { timeout: 30_000 })
    await expect(badge).toContainText(WORD)
    await expect(badge).toHaveAttribute('data-icon', 'star')
    await expect(badge).toHaveAttribute('data-color', 'blue')
    const text = ((await badge.innerText()) ?? '').trim()
    expect(text.length, 'icon glyph and word, not colour alone').toBeGreaterThan(WORD.length)
    await expect(rows().filter({ hasText: 'cube.glb' }).first().getByTestId('highlight-badge')).toHaveCount(0)

    await page.reload()
    await expect(rows().filter({ hasText: 'photo.png' }).first().getByTestId('highlight-badge')).toContainText(WORD, { timeout: 30_000 })
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('highlight-rule').filter({ hasText: 'Photos' })).toHaveCount(1, { timeout: 30_000 })
  })
})

// ------------------------------------------------------------------ keyboard (kept last: a failure here must not hide the rest)

test.describe('5b. group headers by keyboard', () => {
  test('Enter and Space on a focused group toggle collapse and expand it (they must not open a file or select a row)', async () => {
    await openFiles('?group=type')
    const png = page.locator('[data-testid="group-header"][data-group="png"]')
    await expect(png).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2000) // let the page hydrate before the first key press
    await png.getByTestId('group-toggle').focus()
    await page.keyboard.press('Enter')
    await expect(page, 'Enter on the toggle must not navigate to a file').toHaveURL(/\/files\?group=type/)
    await expect(png).toHaveAttribute('data-collapsed', 'true', { timeout: 10_000 })
    await page.keyboard.press('Space')
    await expect(png).toHaveAttribute('data-collapsed', 'false', { timeout: 10_000 })
    await expect(page.getByTestId('selection-count'), 'Space on the toggle does not select a row').toHaveCount(0)
  })
})
