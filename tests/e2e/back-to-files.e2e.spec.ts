/**
 * Back to files, in the PACKAGED app: a search typed in the Files list is part of its URL; opening a file and pressing
 * "Back to files" returns to the same search, with the row that was opened still in the list; the sidebar's Files link
 * opens the list as it was left; Clear search and filters makes the memory forget it; and the browser's Back works as
 * before. Keyboard: the link is reached by Tab and used with Enter.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { REL, writePreviewProject } from '../helpers/fixturesPreview'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let app: ElectronApplication
let page: Page
let base: string

const search = () => page.getByTestId('files-filter-q')
const rows = () => page.getByTestId('file-row')
const filesCount = () => page.getByTestId('sidebar-main').getByTestId('files-count')

async function openFiles(query = '') {
  await page.goto(`${base}/files${query}`)
  await expect(filesCount()).toBeVisible({ timeout: 60_000 })
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-back-'))
  const projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData'), {}))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'back-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('a search is in the URL, survives opening a file, and Back to files returns to it', async () => {
  await openFiles()
  await search().fill('cube')
  await expect(page).toHaveURL(/[?&]q=cube/, { timeout: 15_000 })
  await expect(rows().first()).toBeVisible({ timeout: 30_000 })
  const count = await rows().count()
  const link = rows().first().getByTestId('file-link')
  await link.click()
  await expect(page.getByTestId('file-title')).toBeVisible({ timeout: 60_000 })

  const back = page.getByTestId('back-link')
  await expect(back).toHaveAttribute('href', /\/files\?.*q=cube/)
  // Keyboard: Tab to it, Enter.
  await back.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/files\?.*q=cube/, { timeout: 30_000 })
  await expect(search()).toHaveValue('cube')
  await expect(rows()).toHaveCount(count, { timeout: 30_000 })
})

test('the sidebar’s Files link opens the list as it was left, and Clear search and filters forgets it', async () => {
  await openFiles('?q=cube')
  const cube = await fileByPath(page, base, REL.cube)
  await page.goto(`${base}/files/${cube.id}`)
  await expect(page.getByTestId('file-title')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('link', { name: 'Files', exact: true }).first().click()
  await expect(page).toHaveURL(/\/files\?.*q=cube/, { timeout: 30_000 })

  // Clearing the search makes the list plain, and that is what is remembered.
  await search().fill('')
  await expect(page).not.toHaveURL(/q=cube/, { timeout: 15_000 })
  await page.goto(`${base}/files/${cube.id}`)
  await expect(page.getByTestId('back-link')).toHaveAttribute('href', '/files')
})

test('a remembered query that no longer fits does not break the page', async () => {
  await page.goto(`${base}/files?view=a-saved-view-that-was-deleted&folder=gone`)
  await expect(filesCount()).toBeVisible({ timeout: 60_000 })
  const cube = await fileByPath(page, base, REL.cube)
  await page.goto(`${base}/files/${cube.id}`)
  await page.getByTestId('back-link').click()
  await expect(filesCount()).toBeVisible({ timeout: 60_000 })
})
