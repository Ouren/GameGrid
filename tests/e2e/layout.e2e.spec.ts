/**
 * Layout gate (v1 completion wave), in the PACKAGED app: resizable, collapsible side panels and drawers.
 *  - drag a handle: the size changes, is saved on the profile and survives a restart;
 *  - keyboard on the separator: Arrow keys resize, End goes to the largest size, Home collapses to the rail, Enter resets;
 *  - collapse with the button and with `[` / `]`; typing those keys in an input or in the note editor collapses nothing;
 *  - in a window narrower than 1280 px a side panel is a drawer: focus moves in, Esc closes, focus returns to the opener;
 *  - "Reset layout" restores the defaults of the current profile;
 *  - sizes are kept separately for each profile.
 * Testids come from UX/UI: resize-<region>, collapse-<region>, rail-<region>, drawer-open-<region>, drawer-<region>, layout-reset.
 * Sizes are percentages of the split group (aria-valuenow). Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, currentProfileName, ensureProfile, launchApp, setWindowWidth, switchProfile, waitSettled } from '../helpers/e2eApp'
import { writePreviewProject } from '../helpers/fixturesPreview'
import { createVersion, fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string
let assetId: number | string
let fileId: number | string

/** Percent values from UX/UI's note: aria-valuemin is the collapsed 36px rail, 12% is only the smallest OPEN size. */
const SIDEBAR = { minOpen: 12, max: 30, def: 16 }
const TOL = 1.2

const main = () => page.getByTestId('sidebar-main')
const sep = (region: string) => page.getByTestId(`resize-${region}`)
const size = async (region: string) => Number(await sep(region).getAttribute('aria-valuenow'))

const setWindow = (width: number) => setWindowWidth(app, page, width)

async function openFiles() {
  await page.goto(`${base}/files`)
  await expect(main().getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
  await expect(sep('sidebar')).toBeVisible({ timeout: 30_000 })
  // The handle gets its value once the panel library has it. Read earlier, Number(null) is 0.
  await expect.poll(() => size('sidebar'), { timeout: 30_000, message: 'the handle to report a width' }).toBeGreaterThan(0)
}

/** Press the sidebar's handle and move it to the right, still holding it. */
async function holdSidebarRight(by: number) {
  const box = (await sep('sidebar').boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + by, y, { steps: 12 })
}

/** Press the sidebar's handle, move it to the right and let go. */
async function dragSidebarRight(by = 90) {
  await holdSidebarRight(by)
  await page.mouse.up()
}

const storedSidebarOff = async (from: number) => Math.abs(((await stored('Default'))?.sidebar?.size ?? 99) - from)

/** Reset the sidebar to its default width and wait until that is stored. */
async function resetSidebar() {
  await sep('sidebar').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => storedSidebarOff(SIDEBAR.def), { timeout: 15_000, message: 'the default width stored' }).toBeLessThan(TOL)
}

type Held = { ggHeld: { asked: number; ran: number; run: () => void } }

/**
 * From the next page load on, the panel's "apply the saved width" steps (zero-delay timers) wait until the test
 * runs them: on a busy machine they can run late, because input goes ahead of timers. relaunch() removes this.
 */
async function holdSavedWidthSteps() {
  await page.addInitScript(() => {
    const set = window.setTimeout.bind(window)
    const clear = window.clearTimeout.bind(window)
    const held = new Map<number, () => void>()
    let nextId = 1e9
    const w = window as unknown as { ggHeld: { asked: number; ran: number; run: () => void } }
    w.ggHeld = {
      asked: 0,
      ran: 0,
      run: () => {
        const due = [...held.values()]
        held.clear()
        due.forEach((fn) => fn())
        w.ggHeld.ran++
      },
    }
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
      // Known by what it calls on the panel; method names survive minification.
      if (!ms && typeof fn === 'function' && /isCollapsed/.test(String(fn))) {
        w.ggHeld.asked++
        held.set(++nextId, fn as () => void)
        return nextId
      }
      return set(fn, ms, ...rest)
    }) as typeof window.setTimeout
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && held.delete(id)) return
      clear(id)
    }) as typeof window.clearTimeout
  })
}

const heldSteps = () => page.evaluate(() => (window as unknown as Held).ggHeld.asked)

/** The layout stored on a profile, read through REST (the page saves it 400 ms after a drag or collapse ends). */
async function stored(profileName: string): Promise<Record<string, { size?: number; collapsed?: boolean }> | undefined> {
  const res = await page.request.get(`${base}/api/profiles?limit=0&depth=0`)
  const docs = ((await res.json()) as { docs: { name: string; preferences?: { layout?: Record<string, { size?: number; collapsed?: boolean }> } }[] }).docs
  return docs.find((d) => d.name === profileName)?.preferences?.layout
}

/**
 * Wait until the profile has stored a collapse or an expand. The page saves it 400 ms later and a reload drops a save
 * still waiting, so a test that toggles a panel back and forth waits for each state before the next step or test.
 */
async function savedCollapsed(region: string, collapsed: boolean) {
  await expect
    .poll(async () => (await stored('Default'))?.[region]?.collapsed, { timeout: 15_000, message: `${region} saved as ${collapsed ? 'collapsed' : 'open'}` })
    .toBe(collapsed)
}

async function relaunch() {
  await app.close()
  ;({ app, page, base } = await launchApp(userData))
  await setWindow(1600)
}

async function currentProfile() {
  return currentProfileName(page)
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-layout-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'layout-fixture', projectRoot)
  await waitSettled(page, base)
  await page.goto(base)
  const photo = await fileByPath(page, base, 'art/photo.png')
  fileId = photo.id
  ;({ assetId } = await createVersion(page, [photo.id], 'layout'))
  await setWindow(1600)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// ------------------------------------------------------------------ resize

test.describe('1. resize with the mouse', () => {
  test('the sidebar starts at its default and has the documented bounds', async () => {
    await openFiles()
    expect(await size('sidebar')).toBeGreaterThan(SIDEBAR.def - TOL)
    expect(await size('sidebar')).toBeLessThan(SIDEBAR.def + TOL)
    await expect(sep('sidebar')).toHaveAttribute('role', 'separator')
    const railPercent = Number(await sep('sidebar').getAttribute('aria-valuemin'))
    expect(railPercent, 'the lowest value is the 36px rail').toBeGreaterThan(0)
    expect(railPercent).toBeLessThan(5)
    const box = (await sep('sidebar').boundingBox())!
    expect(box.width, 'a handle you can see and grab').toBeGreaterThanOrEqual(4)
    expect(Number(await sep('sidebar').getAttribute('aria-valuemax'))).toBeCloseTo(SIDEBAR.max, 0)
  })

  test('dragging the handle changes the size, saves it on the profile, and it survives a restart', async () => {
    test.setTimeout(240_000)
    await openFiles()
    const before = await size('sidebar')
    await dragSidebarRight()
    await expect.poll(() => size('sidebar'), { timeout: 15_000, message: 'the sidebar to grow' }).toBeGreaterThan(before + 1)
    const after = await size('sidebar')
    expect(after).toBeLessThanOrEqual(SIDEBAR.max + 0.5)

    // The save lands 400 ms after the drag ends, and an older value may already be stored: wait for the matching one.
    await expect
      .poll(async () => Math.abs(((await stored('Default'))?.sidebar?.size ?? 99) - after), { timeout: 15_000, message: `the stored size to match the shown ${after}` })
      .toBeLessThan(TOL)

    await relaunch()
    await openFiles()
    await expect.poll(() => size('sidebar'), { timeout: 15_000, message: 'the dragged size after a restart' }).toBeGreaterThan(after - TOL)
    expect(await size('sidebar')).toBeLessThan(after + TOL)
  })

  // A late "apply the saved width" step, run just after a drag, put the saved width back and the drag was never
  // saved. Here it is held, then run inside the page as the pointer is released (after the library has seen it).
  test('a drag made before the saved width has been applied is kept', async () => {
    test.setTimeout(240_000)
    await openFiles()
    await resetSidebar()
    await holdSavedWidthSteps()
    await openFiles()
    expect(await heldSteps(), 'the late step was caught').toBeGreaterThan(0)

    const before = await size('sidebar')
    await page.evaluate(() => window.addEventListener('pointerup', () => (window as unknown as Held).ggHeld.run(), { once: true }))
    await dragSidebarRight()
    expect(await page.evaluate(() => (window as unknown as Held).ggHeld.ran), 'run at the release').toBe(1)
    const after = await size('sidebar')
    expect(after, 'the dragged width is still shown').toBeGreaterThan(before + 1)
    await expect.poll(() => storedSidebarOff(after), { timeout: 15_000, message: 'the dragged width stored' }).toBeLessThan(TOL)

    // A new window, so the held steps do not reach the tests that follow.
    await relaunch()
  })

  // The same step can come while the next drag is under way (the one before it has just been saved). Run under a
  // pointer that is holding still, it must not move the handle.
  test('a saved width that arrives while the handle is held does not pull it back', async () => {
    test.setTimeout(240_000)
    await openFiles()
    await resetSidebar()
    await holdSavedWidthSteps()
    await openFiles()
    await dragSidebarRight(45)
    const first = await size('sidebar')
    await expect.poll(() => storedSidebarOff(first), { timeout: 15_000, message: 'the first drag stored' }).toBeLessThan(0.3)

    await holdSidebarRight(45)
    await expect.poll(() => size('sidebar'), { timeout: 15_000, message: 'the second drag to move the handle' }).toBeGreaterThan(first + TOL)
    const second = await size('sidebar')
    // Run the held steps, then give the page time to show anything they changed.
    await page.evaluate(async () => {
      ;(window as unknown as Held).ggHeld.run()
      await new Promise((r) => setTimeout(r, 250))
    })
    expect(await size('sidebar'), 'still where it is held').toBeCloseTo(second, 0)
    await page.mouse.up()
    await expect.poll(() => storedSidebarOff(second), { timeout: 15_000, message: 'the second drag stored' }).toBeLessThan(TOL)
    expect(await size('sidebar')).toBeCloseTo(second, 0)

    await relaunch()
  })
})

// ------------------------------------------------------------------ keyboard

test.describe('2. resize with the keyboard', () => {
  test('End goes to the largest size, Arrow keys resize both ways, Home collapses to the rail, Enter resets to the default', async () => {
    await openFiles()
    const toggle = page.getByTestId('collapse-sidebar')
    await sep('sidebar').focus()
    await page.keyboard.press('End')
    await expect.poll(() => size('sidebar'), { timeout: 10_000 }).toBeGreaterThan(SIDEBAR.max - TOL)

    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => size('sidebar'), { timeout: 10_000, message: 'ArrowLeft shrinks the left sidebar' }).toBeLessThan(SIDEBAR.max - 0.05)
    const shrunk = await size('sidebar')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => size('sidebar'), { timeout: 10_000, message: 'ArrowRight grows it again' }).toBeGreaterThan(shrunk)

    await page.keyboard.press('Home')
    await expect(toggle, 'Home collapses to the rail').toHaveAttribute('aria-expanded', 'false', { timeout: 10_000 })
    await expect(page.getByTestId('rail-sidebar')).toBeVisible()

    await sep('sidebar').focus()
    await page.keyboard.press('Enter')
    await expect(toggle, 'Enter leaves the panel open').toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 })
    await expect.poll(() => size('sidebar'), { timeout: 10_000, message: 'Enter resets to the default size' }).toBeLessThan(SIDEBAR.def + TOL)
    expect(await size('sidebar')).toBeGreaterThan(SIDEBAR.def - TOL)
  })
})

// ------------------------------------------------------------------ collapse

test.describe('3. collapse', () => {
  const collapseBtn = (region: string) => (region === 'sidebar' ? page : main()).getByTestId(`collapse-${region}`)
  const expanded = (region: string) => collapseBtn(region).getAttribute('aria-expanded')

  test('the button collapses the sidebar to a rail and expands it again', async () => {
    await openFiles()
    expect(await expanded('sidebar')).toBe('true')
    await page.getByTestId('collapse-sidebar').click()
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('rail-sidebar')).toBeVisible()
    await savedCollapsed('sidebar', true)
    await page.getByTestId('collapse-sidebar').click()
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('rail-sidebar')).toHaveCount(0)
    await savedCollapsed('sidebar', false)
  })

  test("[ toggles the sidebar and ] toggles the page's right panel (the folder tree on /files)", async () => {
    await openFiles()
    await expect(collapseBtn('tree')).toBeVisible({ timeout: 30_000 })
    await page.locator('h1').first().click() // focus is on the page, not in a field
    // The key handler attaches when the page hydrates, and an earlier key press is dropped, not queued. So only
    // this first press is repeated, and never once the sidebar is collapsed; every later press must work alone.
    await expect(async () => {
      if ((await expanded('sidebar')) === 'true') await page.keyboard.press('[')
      await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 })
    }).toPass({ timeout: 60_000 })
    await savedCollapsed('sidebar', true)
    await page.keyboard.press('[')
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'true')
    await savedCollapsed('sidebar', false)
    const treeBefore = (await expanded('tree')) ?? 'true'
    await page.keyboard.press(']')
    await expect(collapseBtn('tree')).not.toHaveAttribute('aria-expanded', treeBefore)
    await savedCollapsed('tree', treeBefore === 'true')
    await page.keyboard.press(']')
    await expect(collapseBtn('tree')).toHaveAttribute('aria-expanded', treeBefore)
    await savedCollapsed('tree', treeBefore !== 'true')
  })

  test('typing [ or ] in a text field collapses nothing', async () => {
    await openFiles()
    const q = main().getByTestId('files-filter-q')
    await q.click()
    await page.keyboard.type('[a]')
    await expect(q).toHaveValue('[a]')
    expect(await expanded('sidebar')).toBe('true')
    expect(await expanded('tree')).toBe('true')
    await q.fill('')
  })

  test('typing [ and ] in the note editor collapses nothing', async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('note-editor').first()).toBeVisible({ timeout: 60_000 })
    await expect(collapseBtn('aside')).toBeVisible({ timeout: 30_000 })
    const editor = main().getByTestId('note-new').getByTestId('note-editor')
    await expect(async () => {
      await editor.click()
      await page.keyboard.type('[x] and ]')
      await expect(editor).toContainText('[x] and ]', { timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'true')
    await expect(collapseBtn('aside')).toHaveAttribute('aria-expanded', 'true')
    // And with focus outside the editor the right panel does collapse.
    await page.locator('h1').first().click()
    await page.keyboard.press(']')
    await expect(collapseBtn('aside')).toHaveAttribute('aria-expanded', 'false')
    await savedCollapsed('aside', true)
    await page.keyboard.press(']')
    await expect(collapseBtn('aside')).toHaveAttribute('aria-expanded', 'true')
    await savedCollapsed('aside', false)
  })

  test('a collapsed panel stays collapsed after a reload', async () => {
    await openFiles()
    await page.getByTestId('collapse-sidebar').click()
    await expect(page.getByTestId('rail-sidebar')).toBeVisible()
    await expect.poll(async () => (await stored('Default'))?.sidebar?.collapsed ?? false, { timeout: 15_000, message: 'the collapsed flag to be saved' }).toBe(true)
    await page.reload()
    await expect(page.getByTestId('rail-sidebar')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('collapse-sidebar').click()
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await stored('Default'))?.sidebar?.collapsed ?? true, { timeout: 15_000 }).toBe(false)
  })
})

// ------------------------------------------------------------------ reset

test.describe('4. reset layout', () => {
  test('Reset layout restores the default sizes and expands every panel', async () => {
    await openFiles()
    await sep('sidebar').focus()
    await page.keyboard.press('End')
    await expect.poll(() => size('sidebar')).toBeGreaterThan(SIDEBAR.max - TOL)
    await main().getByTestId('collapse-tree').click()
    await expect(main().getByTestId('collapse-tree')).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => (await stored('Default'))?.sidebar?.size ?? 0, { timeout: 15_000 }).toBeGreaterThan(SIDEBAR.max - TOL)

    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('layout-reset')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      await page.getByTestId('layout-reset').click()
      await expect.poll(async () => (await stored('Default'))?.sidebar?.size ?? 99, { timeout: 4000 }).toBeLessThan(SIDEBAR.def + TOL)
    }).toPass({ timeout: 30_000 })

    await openFiles()
    expect(await size('sidebar')).toBeLessThan(SIDEBAR.def + TOL)
    expect(await size('sidebar')).toBeGreaterThan(SIDEBAR.def - TOL)
    await expect(main().getByTestId('collapse-tree')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('collapse-sidebar')).toHaveAttribute('aria-expanded', 'true')
  })
})

// ------------------------------------------------------------------ per profile

test.describe('5. sizes are kept per profile', () => {
  async function switchTo(name: string) {
    await switchProfile(page, name)
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe(name)
  }

  test('a second profile has its own layout: Default keeps its wide sidebar, Sam keeps a narrow one', async () => {
    await openFiles()
    // Default: wide.
    await sep('sidebar').focus()
    await page.keyboard.press('End')
    await expect.poll(() => size('sidebar')).toBeGreaterThan(SIDEBAR.max - TOL)
    await expect.poll(async () => (await stored('Default'))?.sidebar?.size ?? 0, { timeout: 15_000 }).toBeGreaterThan(SIDEBAR.max - TOL)

    // A second profile starts from the defaults.
    const status = await page.evaluate(async () => (await fetch('/api/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Sam' }) })).status)
    expect(status).toBe(201)
    await page.reload()
    await switchTo('Sam')
    await openFiles()
    expect(await size('sidebar'), 'Sam has not resized anything: the default').toBeLessThan(SIDEBAR.def + TOL)

    // Sam: narrower than the default.
    await sep('sidebar').focus()
    for (let i = 0; i < 3 && (await size('sidebar')) > SIDEBAR.minOpen + TOL; i++) await page.keyboard.press('ArrowLeft')
    await expect.poll(() => size('sidebar'), { timeout: 10_000 }).toBeLessThan(SIDEBAR.def - 0.5)
    const samSize = await size('sidebar')
    await expect
      .poll(async () => Math.abs(((await stored('Sam'))?.sidebar?.size ?? 99) - samSize), { timeout: 15_000, message: "Sam's size to be saved" })
      .toBeLessThan(TOL)

    // Back to Default: still wide. Sam's change did not leak.
    await page.goto(base)
    await switchTo('Default')
    await openFiles()
    await expect.poll(() => size('sidebar'), { timeout: 15_000 }).toBeGreaterThan(SIDEBAR.max - TOL)
    expect(Math.abs(((await stored('Sam'))?.sidebar?.size ?? 99) - samSize), "Sam's stored size is untouched").toBeLessThan(TOL)

    // Put Default back to its defaults for whatever runs next.
    await sep('sidebar').focus()
    await page.keyboard.press('Enter')
  })
})

// ------------------------------------------------------------------ drawers

test.describe('6. drawers in a narrow window', () => {
  /** Mantine keeps the drawer's root mounted while closed: it is open when its dialog exists. */
  const drawer = (region: string) => page.getByTestId(`drawer-${region}`).getByRole('dialog')

  test.beforeAll(async () => {
    await setWindow(1100)
  })
  test.afterAll(async () => {
    await setWindow(1600)
  })

  test('below 1280 px the sidebar is not drawn; its opener opens a drawer, focus moves in, Esc closes it and focus returns', async () => {
    await page.goto(`${base}/files`)
    await expect(main().getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
    await expect(sep('sidebar')).toHaveCount(0)
    const opener = page.getByTestId('drawer-open-sidebar')
    await expect(opener).toBeVisible({ timeout: 30_000 })
    await expect(drawer('sidebar')).toHaveCount(0)

    await expect(async () => {
      await opener.click()
      await expect(drawer('sidebar')).toBeVisible({ timeout: 3000 })
    }).toPass({ timeout: 30_000 })
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), { timeout: 10_000, message: 'focus to move into the drawer' })
      .toBe(true)
    // Focus stays trapped: several Tab presses never leave the dialog.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), `Tab ${i + 1} stays in the drawer`).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(drawer('sidebar')).toHaveCount(0, { timeout: 10_000 })
    await expect(opener, 'focus returns to the opener').toBeFocused()
  })

  test('the right panel of an asset page is a drawer too, and ] opens it from the keyboard', async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(main().getByTestId('asset-title')).toBeVisible({ timeout: 60_000 })
    await expect(sep('aside')).toHaveCount(0)
    const opener = page.getByTestId('drawer-open-aside')
    await expect(opener).toBeVisible({ timeout: 30_000 })
    await expect(async () => {
      await opener.click()
      await expect(drawer('aside')).toBeVisible({ timeout: 3000 })
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('drawer-aside').getByTestId('note-thread')).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(drawer('aside')).toHaveCount(0, { timeout: 10_000 })
    await expect(opener).toBeFocused()

    // The shortcut opens the drawer (focus is on the page, not in a field).
    await page.locator('h1').first().click()
    await page.keyboard.press(']')
    await expect(drawer('aside')).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await expect(drawer('aside')).toHaveCount(0, { timeout: 10_000 })
  })

  test('the file page right panel is a drawer as well', async () => {
    await page.goto(`${base}/files/${fileId}`)
    await expect(main().getByTestId('preview')).toBeVisible({ timeout: 60_000 })
    await expect(sep('meta')).toHaveCount(0)
    await expect(page.getByTestId('drawer-open-meta')).toBeVisible({ timeout: 30_000 })
  })

  test('widening the window back brings the resizable panels back', async () => {
    await setWindow(1600)
    await page.goto(`${base}/files`)
    await expect(sep('sidebar')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('drawer-open-sidebar')).toHaveCount(0)
  })
})

// ------------------------------------------------------------------ half-screen snapping (768px & 960px)

test.describe('6b. half-screen narrow widths (768 px and 960 px)', () => {
  const drawer = (region: string) => page.getByTestId(`drawer-${region}`).getByRole('dialog')

  test.afterAll(async () => {
    await setWindow(1600)
  })

  test('768 px and 960 px viewports have no document horizontal overflow on main screens and drawers remain usable', async () => {
    const routes: { path: string; readyTestId: string }[] = [
      { path: '/', readyTestId: 'overview-table' },
      { path: '/files', readyTestId: 'files-count' },
      { path: '/tasks', readyTestId: 'task-browser' },
      { path: '/settings', readyTestId: 'settings-jump' },
    ]

    for (const width of [768, 960]) {
      await setWindow(width)
      for (const route of routes) {
        await page.goto(`${base}${route.path}`)
        await expect(main().getByTestId(route.readyTestId)).toBeVisible({ timeout: 60_000 })
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }))
        expect(metrics.scrollWidth, `${route.path} at ${width}px must not overflow horizontally`).toBeLessThanOrEqual(metrics.innerWidth)
      }

      // Drawers stay usable at half-screen widths.
      await page.goto(`${base}/files`)
      await expect(main().getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
      await expect(sep('sidebar')).toHaveCount(0)
      const opener = page.getByTestId('drawer-open-sidebar')
      await expect(opener).toBeVisible({ timeout: 30_000 })
      await expect(async () => {
        await opener.click()
        await expect(drawer('sidebar')).toBeVisible({ timeout: 3000 })
      }).toPass({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(drawer('sidebar')).toHaveCount(0, { timeout: 10_000 })
      await expect(opener, `focus returns to sidebar opener at ${width}px`).toBeFocused()
    }
  })
})

// ------------------------------------------------------------------ double click (last: a failure here must not hide the rest)

test.describe('7. double click on the handle', () => {
  test('a double click on the handle also resets it', async () => {
    await openFiles()
    await sep('sidebar').focus()
    await page.keyboard.press('End')
    await expect.poll(() => size('sidebar')).toBeGreaterThan(SIDEBAR.max - TOL)
    await sep('sidebar').dblclick()
    await expect.poll(() => size('sidebar'), { timeout: 10_000 }).toBeLessThan(SIDEBAR.def + TOL)
  })
})
