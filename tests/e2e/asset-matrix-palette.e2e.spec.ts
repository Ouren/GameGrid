/**
 * Packaged E2E check for Wave 4A Asset Matrix & Wave 4B Lazy Command Palette:
 * - Creates a character asset in the active project.
 * - Opens /assets?view=matrix, clicks "Generate steps" to instantiate pipeline tasks, and verifies
 *   grid cells appear.
 * - Opens the lazy Command Palette via sidebar trigger (Ctrl+K), searches for the asset name, and
 *   navigates to /assets/[id].
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { fileByPath, postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let folder: string
let app: ElectronApplication
let page: Page
let base: string

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-matrix-pal-'))
  userData = path.join(tmp, 'user')
  folder = path.join(tmp, 'chars')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'hero_concept.png'), await pngBytes(24, 24))

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Producer')
  await addFolder(page, base, 'CharsFolder', folder)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('generate pipeline steps in asset matrix and jump to asset via Ctrl+K command palette', async () => {
  const concept = await fileByPath(page, base, 'hero_concept.png')

  const projRes = await page.request.get(`${base}/api/projects?limit=10&depth=0`)
  const projDocs = ((await projRes.json()) as { docs: { id: number; name: string }[] }).docs
  const projectId = projDocs[0]!.id

  const assetRes = await postJson(page, '/api/assets', {
    project: projectId,
    name: 'Hero Character',
    assetType: 'character',
    files: [concept.id],
  })
  expect(assetRes.status).toBe(201)
  const assetId = (assetRes.body.doc as { id: number }).id

  await page.goto(`${base}/assets?view=matrix`)
  const matrix = page.getByTestId('asset-matrix')
  await expect(matrix).toBeVisible({ timeout: 30_000 })
  await expect(matrix).toContainText('Hero Character')

  const applyBtn = page.getByTestId('asset-apply-pipeline')
  await expect(applyBtn).toBeVisible()
  await applyBtn.click()
  await expect(applyBtn).toBeHidden({ timeout: 30_000 })
  await expect(matrix.locator('a[href^="/tasks/"]').first()).toBeVisible({ timeout: 30_000 })

  // Open lazy Command Palette via trigger button, search "Hero Character", and navigate
  await page.getByTestId('palette-trigger').click()
  const searchInput = page.getByLabel('Command palette search')
  await expect(searchInput).toBeVisible({ timeout: 30_000 })
  await searchInput.fill('Hero Character')
  const assetOption = page.getByRole('dialog').locator('button', { hasText: 'Hero Character' }).first()
  await expect(assetOption).toBeVisible({ timeout: 15_000 })
  await assetOption.click()

  await expect(page).toHaveURL(new RegExp(`/assets/${assetId}$`), { timeout: 30_000 })
})
