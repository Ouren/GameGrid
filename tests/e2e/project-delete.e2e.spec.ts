/**
 * Packaged E2E check for Wave 1B "Really Delete?" Projects:
 * - Creating a second project, linking an asset so deletion requires exact-name confirmation.
 * - Deleting that non-empty project works cleanly.
 * - Deleting the last remaining project ("My project") requires exact-name confirmation and automatically
 *   recreates a fresh empty "My project" without deleting any indexed files on disk.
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-proj-del-'))
  userData = path.join(tmp, 'user')
  folder = path.join(tmp, 'project-files')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'hero.png'), await pngBytes(16, 16))

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Producer')
  await addFolder(page, base, 'ArtFolder', folder)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('deleting non-empty project and last project recreates empty My project cleanly', async () => {
  const hero = await fileByPath(page, base, 'hero.png')

  await page.goto(`${base}/settings#h-projects`)
  await expect(page.getByTestId('project-list')).toBeVisible({ timeout: 30_000 })

  // Create a second project from Settings > Local projects
  await page.getByTestId('project-new-name').fill('Second Project')
  await page.getByTestId('project-create').click()
  const secondRow = page.getByTestId('project-row').filter({ hasText: 'Second Project' })
  await expect(secondRow).toBeVisible()
  await expect(secondRow.getByTestId('project-in-use')).toBeVisible()
  await expect(page.getByTestId('project-select')).toBeVisible()
  await expect(page.getByTestId('project-select')).toContainText('Second Project')

  // Make Second Project non-empty by attaching an asset to it
  const projRes = await page.request.get(`${base}/api/projects?limit=20&depth=0`)
  const projDocs = ((await projRes.json()) as { docs: { id: number; name: string }[] }).docs
  const secondProj = projDocs.find((p) => p.name === 'Second Project')
  expect(secondProj).toBeTruthy()

  const assetRes = await postJson(page, '/api/assets', {
    project: secondProj!.id,
    name: 'Disposable Hero',
    files: [hero.id],
  })
  expect(assetRes.status).toBe(201)

  // Reload to pick up updated project counts, then verify exact-name confirmation deletes it
  await page.goto(`${base}/settings?v=1#h-projects`)
  const secondRowReloaded = page.getByTestId('project-row').filter({ hasText: 'Second Project' })
  await secondRowReloaded.getByTestId('project-delete').click()

  const confirmBox = secondRowReloaded.getByTestId('project-confirm')
  await expect(confirmBox).toBeVisible()
  await expect(confirmBox.getByTestId('project-delete-confirm')).toBeDisabled()
  await confirmBox.getByTestId('project-delete-name-input').fill('Second Project')
  await expect(confirmBox.getByTestId('project-delete-confirm')).toBeEnabled()
  await confirmBox.getByTestId('project-delete-confirm').click()

  await expect(page.getByTestId('project-message')).toContainText('Deleted “Second Project”.')
  await expect(page.getByTestId('project-row').filter({ hasText: 'Second Project' })).toHaveCount(0)
  await expect(page.getByTestId('project-select')).toHaveCount(0)
  await expect(page.getByTestId('project-current')).toHaveText('Project: My project')
  await expect(page.getByTestId('project-selector')).not.toContainText('Second Project')

  // Now delete the last remaining project ("My project") -> recreates fresh empty "My project"
  const lastRow = page.getByTestId('project-row').filter({ hasText: 'My project' })
  await expect(lastRow).toBeVisible()
  await lastRow.getByTestId('project-delete').click()

  const lastConfirm = lastRow.getByTestId('project-confirm')
  await expect(lastConfirm).toBeVisible()
  await expect(lastConfirm.getByTestId('project-delete-confirm')).toBeDisabled()
  await lastConfirm.getByTestId('project-delete-name-input').fill('My project')
  await expect(lastConfirm.getByTestId('project-delete-confirm')).toBeEnabled()
  await lastConfirm.getByTestId('project-delete-confirm').click()

  await expect(page.getByTestId('project-message')).toContainText('created a fresh empty “My project”.')
  await expect(page.getByTestId('project-row')).toHaveCount(1)
  await expect(page.getByTestId('project-row').first().getByTestId('project-name')).toHaveText('My project')
  await expect(page.getByTestId('project-row').first().getByTestId('project-in-use')).toBeVisible()

  // Never deletes files on disk
  expect(fs.existsSync(path.join(folder, 'hero.png'))).toBe(true)
})
