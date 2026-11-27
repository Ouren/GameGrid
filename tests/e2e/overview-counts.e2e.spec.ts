/**
 * Overview, in the PACKAGED app: an open page follows the index. Its numbers are counted on the server, and the owner
 * saw none arrive: the scan finished (4003 files indexed in a reproduction) while the open page kept showing 0.
 * No step here reloads the page. Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { ensureProfile, launchApp } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const put = async (name: string, width: number) => fs.writeFileSync(path.join(projectRoot, name), await pngBytes(width, 2))
/** The Assets cell of the only folder: Source, Status, then Assets. */
const assets = () => page.getByTestId('overview-table').locator('tbody tr').first().locator('td').nth(2)

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-overview-'))
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await put('one.png', 2)
  await put('two.png', 3)
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Default')
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

/** Lost by any real navigation or reload. */
const markDocument = () => page.evaluate(() => ((window as unknown as { __sameDocument?: boolean }).__sameDocument = true))
const sameDocument = () => page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)

test('the open Overview shows a folder added after it was opened, and its counts once scanned, without a reload', async () => {
  await page.goto(base)
  await expect(page.getByText('No folders yet.')).toBeVisible({ timeout: 60_000 })
  await markDocument()
  // Added without leaving the page.
  const added = await postJson(page, '/api/folder-sources', { name: 'overview-fixture', mappings: { [process.platform]: projectRoot } })
  expect(added.status).toBe(201)
  await expect(assets()).toHaveText('2', { timeout: 120_000 })
  await expect(page.getByTestId('runtime-status')).toHaveAttribute('data-state', 'watching')
  expect(await sameDocument(), 'the page was never reloaded').toBe(true)
})

test('the count columns lie inside the window, at the default and the smallest width, with the rescan note shown', async () => {
  await page.getByTestId('rescan').click()
  await expect(page.getByText('Rescan started.')).toBeVisible()
  for (const width of [1280, 1024]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows().find((x) => x.isVisible())!.setSize(w, 800), width)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(width)
    const outside = await page.getByTestId('overview-table').evaluate((table) =>
      [...table.querySelectorAll('thead th, tbody tr:first-child td')]
        .map((cell) => ({ text: cell.textContent, box: cell.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 8 || box.left < 0 || box.right > window.innerWidth + 1)
        .map(({ text, box }) => `${text} at ${Math.round(box.left)}..${Math.round(box.right)} of ${window.innerWidth}`),
    )
    expect(outside, `cells out of sight at ${width}`).toEqual([])
  }
})

test('the open Overview follows files added and removed, without a reload', async () => {
  await expect(assets()).toHaveText('2')
  await markDocument()
  await put('three.png', 4)
  await expect(assets()).toHaveText('3', { timeout: 60_000 })
  fs.rmSync(path.join(projectRoot, 'one.png'))
  await expect(assets()).toHaveText('2', { timeout: 60_000 })
  expect(await sameDocument(), 'the page was never reloaded').toBe(true)
})

test('an Overview with nothing new does not keep asking the server to count again', async () => {
  await expect(page.getByTestId('runtime-status')).toHaveAttribute('data-phase', 'idle', { timeout: 60_000 })
  let refreshes = 0
  const count = (r: { headers(): Record<string, string>; url(): string }) => {
    if (r.headers()['rsc'] === '1' && new URL(r.url()).pathname === '/') refreshes += 1
  }
  // A quiet window is the thing under test, so this one waits for time. First the follow-up scan after the removal
  // may still owe one refresh (three status checks); then three more checks must ask for none.
  await page.waitForTimeout(10_000)
  page.on('request', count)
  await page.waitForTimeout(10_000)
  page.off('request', count)
  expect(refreshes).toBe(0)
})
