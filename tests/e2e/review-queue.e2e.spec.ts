/**
 * Packaged E2E check for Wave 3 Review Queues:
 * - Creates an asset + pending version in the active project.
 * - Creates a dynamic review queue on /review, opens /review/[id], and approves the version
 *   in the screening-room player.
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-review-q-'))
  userData = path.join(tmp, 'user')
  folder = path.join(tmp, 'art')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'shield.png'), await pngBytes(32, 32))

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'LeadArtist')
  await addFolder(page, base, 'ShieldArt', folder)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('create a review queue on /review and approve a version inside /review/[id]', async () => {
  const shield = await fileByPath(page, base, 'shield.png')

  const projRes = await page.request.get(`${base}/api/projects?limit=10&depth=0`)
  const projDocs = ((await projRes.json()) as { docs: { id: number; name: string }[] }).docs
  const projectId = projDocs[0]!.id

  const assetRes = await postJson(page, '/api/assets', {
    project: projectId,
    name: 'Royal Shield',
    assetType: 'prop',
    files: [shield.id],
  })
  expect(assetRes.status).toBe(201)
  const assetId = (assetRes.body.doc as { id: number }).id

  const verRes = await postJson(page, '/api/versions', {
    asset: assetId,
    files: [shield.id],
  })
  expect(verRes.status).toBe(201)

  await page.goto(`${base}/review`)
  await expect(page.getByTestId('review-queue-new-toggle')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('review-queue-new-toggle').click()
  await expect(page.getByTestId('review-queue-create-form')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('review-queue-name').fill('Prop Dailies')
  await page.getByTestId('review-queue-create-submit').click()

  await expect(page).toHaveURL(/\/review\/\d+$/, { timeout: 30_000 })
  await expect(page.getByTestId('review-queue-player')).toBeVisible()
  await expect(page.getByTestId('review-queue-counter')).toContainText('1 / 1')
  await expect(page.getByTestId('review-item-title')).toContainText('Royal Shield v1')

  await page.getByTestId('review-action-approve').click()
  await expect(page.getByTestId('review-triage-msg')).toContainText('Approved.', { timeout: 30_000 })
  await expect(page.getByTestId('review-item-badge')).toContainText('Approved')
})
