/**
 * UX backlog checks in the PACKAGED app (.claude/plans/v1-ux-backlog.md): profiles (B2),
 * preferences (B1) and the file browser (B4). One app, one userData folder, so a restart can be
 * tested (the same folder is relaunched). Every wait is a wait-for-condition.
 *
 * Items B3/B3a (viewport and lighting), B5 (thumbnails for 3D), B6 (rescan), B7 (live events) and
 * B9 (background work) get their checks in separate specs as they land.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, colorScheme, ensureProfile, launchApp, setWindowWidth, waitSettled } from '../helpers/e2eApp'
import { REL, writePreviewProject } from '../helpers/fixturesPreview'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const rows = () => page.getByTestId('file-row')
const count = async () => Number(/(\d+)/.exec(await page.getByTestId('files-count').innerText())![1])
const currentProfile = () => page.getByTestId('profile-select').locator('option:checked').innerText().catch(() => '')

/** The Default profile's theme as the server has it stored (not as the page shows it). */
async function storedTheme(): Promise<unknown> {
  const res = await page.request.get(`${base}/api/profiles?where[name][equals]=Default&depth=0`)
  if (!res.ok()) return res.status()
  return ((await res.json()) as { docs: { preferences?: { appearance?: { theme?: unknown } } }[] }).docs[0]?.preferences?.appearance?.theme
}

/** The sidebar width the server has stored on the Default profile, if any. */
async function storedSidebarSize(): Promise<number | undefined> {
  const res = await page.request.get(`${base}/api/profiles?where[name][equals]=Default&depth=0`)
  if (!res.ok()) return undefined
  return ((await res.json()) as { docs: { preferences?: { layout?: { sidebar?: { size?: number } } } }[] }).docs[0]?.preferences?.layout?.sidebar?.size
}

async function openFiles() {
  await page.goto(`${base}/files`)
  await expect(rows().first()).toBeVisible({ timeout: 60_000 })
}
async function setSegment(testId: string, label: RegExp) {
  await page.getByTestId(testId).getByText(label).first().click()
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-ux-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)
  ;({ app, page, base } = await launchApp(userData))
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test.describe('B2 profiles', () => {
  test('first run has a usable Default profile and no blocking gate', async () => {
    await page.goto(base)
    await expect(page.getByTestId('profile-gate')).toBeHidden()
    await expect(page.getByTestId('profile-select')).toBeVisible({ timeout: 60_000 })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
  })

  test('switching profiles changes the current profile and survives a reload', async () => {
    await page.goto(base)
    // Writes go through the page, like the UI does (the server resets connections that carry no browser origin).
    const status = await page.evaluate(async () => (await fetch('/api/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Sam' }) })).status)
    expect(status, 'creating a second profile from the page').toBe(201)
    await page.reload()
    await page.getByTestId('profile-select').selectOption({ label: 'Sam' })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Sam')
    await page.reload()
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Sam')
    await page.getByTestId('profile-select').selectOption({ label: 'Default' })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
  })

  async function relaunch() {
    await app.close()
    ;({ app, page, base } = await launchApp(userData))
    await page.goto(base)
  }
  const gate = () => page.getByTestId('profile-gate')
  const choice = (name: string) => page.getByTestId('profile-choice').filter({ hasText: name })

  test('launch picker: two or more profiles ask "Who is using GameGrid?" at launch, one button per profile', async () => {
    test.setTimeout(300_000)
    await relaunch()
    await expect(gate()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('heading', { name: /who is using gamegrid/i })).toBeVisible()
    await expect(page.getByTestId('profile-choice')).toHaveCount(2)
    await expect(choice('Default')).toBeVisible()
    await expect(choice('Sam')).toBeVisible()
  })

  test('choosing a profile enters it, and is remembered for the rest of that launch (no re-ask on switch or reload)', async () => {
    await choice('Sam').click()
    await expect(gate()).toBeHidden({ timeout: 30_000 })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Sam')
    await page.getByTestId('profile-select').selectOption({ label: 'Default' })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
    await expect(gate()).toBeHidden()
    await page.reload()
    await expect(gate(), 'no second prompt within the same launch').toBeHidden()
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
  })

  test("without 'don't ask again' the picker comes back on the next launch", async () => {
    await relaunch()
    await expect(gate()).toBeVisible({ timeout: 60_000 })
    await choice('Default').click()
    await expect(gate()).toBeHidden({ timeout: 30_000 })
  })

  test("'Don't ask again on this computer' survives a relaunch (a cookie, not a per-port origin)", async () => {
    await relaunch()
    await expect(gate()).toBeVisible({ timeout: 60_000 })
    await page.getByLabel(/don.t ask again/i).check()
    await choice('Default').click()
    await expect(gate()).toBeHidden({ timeout: 30_000 })
    await relaunch()
    await expect(gate(), 'remembered: no prompt').toBeHidden()
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
  })

  /**
   * The "ask at launch" switch once React has taken the page over. The server cannot see the saved choice
   * and always sends it checked, so before that a check() does nothing and the switch then turns itself off.
   */
  async function askSwitch() {
    await page.goto(`${base}/settings`)
    const ask = page.getByTestId('pref-ask-profile')
    await expect(ask).toBeVisible()
    await expect
      .poll(() => ask.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps'))), { timeout: 60_000, message: 'the settings page to be hydrated' })
      .toBe(true)
    return ask
  }

  test('the setting under Profiles turns the prompt back on, and off again', async () => {
    test.setTimeout(300_000)
    const ask = await askSwitch()
    await expect(ask, 'the saved choice: do not ask').not.toBeChecked()
    await ask.check()
    await expect(ask).toBeChecked()
    await relaunch()
    await expect(gate(), 'asking is back on').toBeVisible({ timeout: 60_000 })
    await choice('Default').click()
    await expect(gate()).toBeHidden({ timeout: 30_000 })
    const askAgain = await askSwitch()
    await expect(askAgain, 'the saved choice: ask').toBeChecked()
    await askAgain.uncheck()
    await expect(askAgain).not.toBeChecked()
    await relaunch()
    await expect(gate()).toBeHidden()
  })
})

test.describe('B4 file browser', () => {
  test.beforeAll(async () => {
    test.setTimeout(300_000)
    await ensureProfile(page, base, 'Default')
    await addFolder(page, base, 'ux-fixture', projectRoot)
    await waitSettled(page, base)
  })

  test('lists indexed files, with a count, and never lists code files', async () => {
    await openFiles()
    await expect(page.getByTestId('files-count')).toHaveText(/\d+ files?/)
    await expect(page.getByTestId('files-table')).toHaveAttribute('role', 'grid')
    await page.getByTestId('files-filter-q').fill('player')
    await expect.poll(async () => page.getByTestId('files-count').innerText(), { timeout: 15_000 }).toMatch(/^0 files?/)
    await page.getByTestId('files-filter-q').fill('')
    await expect(rows().first()).toBeVisible()
  })

  test('search narrows the list (debounced) and clearing it restores the list', async () => {
    await openFiles()
    const all = await count()
    expect(all).toBeGreaterThan(3)
    await page.getByTestId('files-filter-q').fill('spr_new.yy')
    await expect.poll(count, { timeout: 15_000 }).toBe(1)
    await expect(rows().first()).toContainText('spr_new')
    await page.getByTestId('files-filter-q').fill('')
    await expect.poll(count, { timeout: 15_000 }).toBe(all)
  })

  test('tag, type and status filters (as filter chips) change the result set', async () => {
    await openFiles()
    const all = await count()
    const addChip = async (field: string, op: 'is' | 'contains', value: string) => {
      await page.getByTestId('filter-add').click()
      await page.getByTestId('filter-field').selectOption(field)
      const opSel = page.getByTestId('filter-op')
      if (await opSel.isEnabled()) await opSel.selectOption(op)
      const val = page.getByTestId('filter-value')
      if ((await val.evaluate((e) => e.tagName)) === 'SELECT') await val.selectOption(value)
      else await val.fill(value)
      await page.getByTestId('filter-apply').click()
    }
    const removeAll = async () => {
      while ((await page.getByTestId('filter-chip').count()) > 0) await page.getByTestId('filter-chip-remove').first().click({ timeout: 3000 }).catch(() => undefined)
    }
    await addChip('tag', 'is', 'no-such-tag-anywhere')
    await expect.poll(count, { timeout: 15_000 }).toBe(0)
    await removeAll()
    await expect.poll(count, { timeout: 15_000 }).toBe(all)

    await addChip('tag', 'is', 'animated') // the GameMaker sprite is animated
    await expect.poll(async () => { const n = await count(); return n >= 1 && n < all }, { timeout: 15_000, message: 'the filter narrows the list' }).toBe(true)
    await removeAll()
    await expect.poll(count, { timeout: 15_000 }).toBe(all)

    await addChip('type', 'is', 'png')
    await expect.poll(async () => { const n = await count(); return n >= 1 && n < all }, { timeout: 15_000, message: 'the filter narrows the list' }).toBe(true)
    await removeAll()
    await expect.poll(count, { timeout: 15_000 }).toBe(all)

    await addChip('status', 'is', 'missing') // nothing is missing in a fresh fixture
    await expect.poll(count, { timeout: 15_000 }).toBe(0)
    await removeAll()
    await expect.poll(count, { timeout: 15_000 }).toBe(all)
  })

  test('grid and list views both work, and the grid lays rows out as cards', async () => {
    await openFiles()
    await setSegment('files-layout', /list/i)
    const listBox = (await rows().first().boundingBox())!
    await setSegment('files-layout', /grid/i)
    await expect(rows().first()).toBeVisible()
    await expect.poll(async () => (await rows().first().boundingBox())?.width ?? 0, { timeout: 15_000 }).toBeLessThan(listBox.width - 20)
    // In a grid at least two cards share a row (same y, different x).
    const boxes = await rows().evaluateAll((els) =>
      els.slice(0, 6).map((e) => {
        const r = e.getBoundingClientRect()
        return { x: r.x, y: r.y }
      }),
    )
    expect(boxes.some((b, i) => boxes.some((c, j) => i !== j && Math.abs(b.y - c.y) < 4 && Math.abs(b.x - c.x) > 20))).toBe(true)
    await setSegment('files-layout', /list/i)
    await expect.poll(async () => (await rows().first().boundingBox())?.width ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(listBox.width - 20)
  })

  test('keyboard: arrows move the active row, Enter opens it', async () => {
    await openFiles()
    await setSegment('files-layout', /list/i)
    await page.getByTestId('files-table').focus()
    await page.keyboard.press('Home')
    const active = () => page.locator('[data-testid="file-row"][data-active]').first()
    await expect(active()).toBeVisible()
    const first = await active().getAttribute('data-file-id')
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => active().getAttribute('data-file-id'), { timeout: 10_000 }).not.toBe(first)
    const second = await active().getAttribute('data-file-id')
    await page.keyboard.press('ArrowUp')
    await expect.poll(async () => active().getAttribute('data-file-id'), { timeout: 10_000 }).toBe(first)
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => active().getAttribute('data-file-id'), { timeout: 10_000 }).toBe(second)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/files/${second}$`), { timeout: 30_000 })
    await expect(page.getByTestId('file-title')).toBeVisible()
  })

  test('a thumbnail shows for an image', async () => {
    await openFiles()
    await setSegment('files-layout', /grid/i)
    await page.getByTestId('files-filter-q').fill('photo.png')
    await expect(rows().first()).toContainText('photo.png', { timeout: 15_000 })
    const id = await rows().first().getAttribute('data-file-id')
    const img = rows().first().locator(`img[src*="/files/${id}/thumbnail"]`)
    await expect
      .poll(async () => (await img.count()) > 0 && (await img.first().evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0)), {
        timeout: 60_000,
        message: 'a loaded <img> from /files/<id>/thumbnail (not the text placeholder)',
      })
      .toBe(true)
    const res = await page.request.get(`${base}/files/${id}/thumbnail`)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toMatch(/image\/(webp|png)/)
    await page.getByTestId('files-filter-q').fill('')
  })

  test('refresh picks up a file written into the watched folder', async () => {
    await openFiles()
    await page.getByTestId('files-filter-q').fill('fresh_drop')
    await expect.poll(async () => page.getByTestId('files-count').innerText(), { timeout: 15_000 }).toMatch(/^0 files?/)
    fs.writeFileSync(path.join(projectRoot, 'art', 'fresh_drop.png'), fs.readFileSync(path.join(projectRoot, REL.png)))
    await expect
      .poll(
        async () => {
          await page.getByTestId('files-refresh').click()
          return /^1 file/.test(await page.getByTestId('files-count').innerText())
        },
        { timeout: 60_000, intervals: [1000, 2000], message: 'the new file to appear after the watcher indexes it and Refresh re-queries' },
      )
      .toBe(true)
    await expect(rows().first()).toContainText('fresh_drop')
  })
})

test.describe('B1 preferences', () => {
  test('theme: dark applies at once, survives a restart, and the profile gate does not return', async () => {
    test.setTimeout(300_000)
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('pref-theme')).toBeVisible()
    await setSegment('pref-theme', /^light$/i)
    await expect.poll(() => colorScheme(page), { timeout: 15_000 }).toBe('light')
    await setSegment('pref-theme', /^dark$/i)
    await expect.poll(() => colorScheme(page), { timeout: 15_000 }).toBe('dark')
    // The page changes at once; the profile is saved just after. Restart only once it is stored.
    await expect.poll(storedTheme, { timeout: 15_000, message: 'the dark theme to be stored' }).toBe('dark')

    // Restart the whole app on the same userData folder.
    await app.close()
    ;({ app, page, base } = await launchApp(userData))
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('profile-gate'), 'the current profile is remembered on this machine').toBeHidden()
    await expect(page.getByTestId('pref-theme')).toBeVisible()
    await expect.poll(() => colorScheme(page), { timeout: 15_000, message: 'dark theme to survive the restart' }).toBe('dark')
  })

  test('a theme changed just before quitting is not lost, even while an earlier save is still going', async () => {
    test.setTimeout(300_000)
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('pref-theme')).toBeVisible()
    // Every save is slow, so the second change is still waiting its turn when the app is told to quit.
    // Delayed inside the page: Playwright stalls routed requests for good once close() is called.
    await page.evaluate(() => {
      const send = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        if (init?.method === 'PATCH' && String(input).includes('/api/profiles/')) await new Promise((r) => setTimeout(r, 800))
        return send(input, init)
      }
    })
    // It starts as dark and ends as light, so losing the saves cannot look like success.
    expect(await storedTheme(), 'the stored theme before this test').toBe('dark')
    await setSegment('pref-theme', /^system$/i)
    await setSegment('pref-theme', /^light$/i)
    await expect.poll(() => colorScheme(page), { timeout: 15_000 }).toBe('light')

    await app.close() // at once: no wait for either save
    ;({ app, page, base } = await launchApp(userData))
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('pref-theme')).toBeVisible()
    await expect.poll(storedTheme, { timeout: 15_000, message: 'the last change to have been saved before the app quit' }).toBe('light')
    await expect.poll(() => colorScheme(page), { timeout: 15_000 }).toBe('light')

    // The tests after this one expect dark.
    await setSegment('pref-theme', /^dark$/i)
    await expect.poll(storedTheme, { timeout: 15_000, message: 'dark to be stored again' }).toBe('dark')
  })

  test('a panel resized just before the window is closed keeps its size, though its save was still waiting', async () => {
    test.setTimeout(300_000)
    // Wide enough that the side panels are panels, not drawers.
    await setWindowWidth(app, page, 1600)
    await page.goto(`${base}/settings`)
    const handle = page.getByTestId('resize-sidebar')
    // The handle has a value only once the page is live; a key pressed earlier would do nothing.
    const width = async () => Number(await page.getByTestId('resize-sidebar').getAttribute('aria-valuenow'))
    await expect.poll(width, { timeout: 30_000, message: 'the resize handle to be ready' }).toBeGreaterThan(0)
    const before = await width()
    // The panel saves 400 ms after a resize. That timer never fires here, so only the flush on close
    // can save the new size: without it this test fails however slow or fast the machine is.
    await page.evaluate(() => {
      const real = window.setTimeout.bind(window)
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => (ms === 400 ? 0 : real(fn, ms, ...rest))) as typeof window.setTimeout
    })
    await handle.focus()
    await page.keyboard.press('End')
    await expect.poll(width, { timeout: 15_000 }).toBeGreaterThan(before + 1)
    const resized = await width()
    expect((await storedSidebarSize()) ?? 0, 'nothing has saved the new width yet').toBeLessThan(resized - 1)

    // The window's own close, as its X does, not an app quit. It has to be asked of the main process:
    // a page's window.close() destroys the window without the "close" event, which the X always sends
    // and which holds the window for the save. No page of the app calls it.
    const exited = app.waitForEvent('close', { timeout: 30_000 })
    const mainWindow = await app.browserWindow(page)
    await mainWindow.evaluate((w) => void setTimeout(() => w.close(), 100))
    await exited
    ;({ app, page, base } = await launchApp(userData))
    await setWindowWidth(app, page, 1600)
    await page.goto(`${base}/settings`)
    await expect.poll(storedSidebarSize, { timeout: 15_000, message: 'the new width to have been saved before the app quit' }).toBeGreaterThan(resized - 1)

    // The tests after this one expect the default layout.
    await expect.poll(width, { timeout: 30_000, message: 'the restarted page to show the saved width' }).toBeGreaterThan(resized - 1)
    await page.getByTestId('resize-sidebar').focus()
    await page.keyboard.press('Enter')
    await expect.poll(storedSidebarSize, { timeout: 15_000, message: 'the default width to be stored again' }).toBeLessThan(resized - 1)
  })

  test('density and motion controls exist and a density change applies without a reload', async () => {
    await page.goto(`${base}/settings`)
    for (const id of ['pref-density', 'pref-motion', 'settings-appearance']) {
      await expect(page.getByTestId(id).first(), id).toBeVisible()
    }
    const before = await page.evaluate(() => document.documentElement.outerHTML.length)
    const options = page.getByTestId('pref-density').locator('label')
    expect(await options.count()).toBeGreaterThanOrEqual(2)
    await options.last().click()
    await expect.poll(async () => page.evaluate(() => document.documentElement.outerHTML.length), { timeout: 10_000 }).not.toBe(before)
  })

  test('preferences are per profile: another profile still has the default theme', async () => {
    await page.goto(base)
    await page.getByTestId('profile-select').selectOption({ label: 'Sam' })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Sam')
    await page.goto(`${base}/settings`)
    await expect.poll(() => colorScheme(page), { timeout: 15_000, message: "Sam never chose dark: the Default profile's preference must not follow the machine" }).not.toBe('dark')
    await page.goto(base)
    await page.getByTestId('profile-select').selectOption({ label: 'Default' })
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
    await page.goto(`${base}/settings`)
    await expect.poll(() => colorScheme(page), { timeout: 15_000 }).toBe('dark')
  })
})
