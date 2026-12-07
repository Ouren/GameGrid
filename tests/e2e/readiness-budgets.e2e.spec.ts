/**
 * Packaged E2E check for Wave 2B Game Budgets & Level Readiness:
 * - Indexes a Godot project scene (.tscn referencing a texture PNG), waits for analysis + reference links.
 * - Verifies /readiness displays approval progress and dependencies for the scene.
 * - Verifies Settings > Game budgets renders and /audits runs the soft-warn "budgets" audit cleanly.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let folder: string
let app: ElectronApplication
let page: Page
let base: string

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-readiness-'))
  userData = path.join(tmp, 'user')
  folder = path.join(tmp, 'godot-proj')
  fs.mkdirSync(path.join(folder, 'levels'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'project.godot'), '[application]\nconfig/name="BudgetSample"\n')
  fs.writeFileSync(path.join(folder, 'hero.png'), await pngBytes(32, 32))
  fs.writeFileSync(
    path.join(folder, 'levels', 'main.tscn'),
    [
      '[gd_scene load_steps=2 format=3]',
      '[ext_resource type="Texture2D" path="res://hero.png" id="1_hero"]',
      '[node name="MainLevel" type="Node3D"]',
      '[node name="Sprite" type="Sprite3D" parent="."]',
      'texture = ExtResource("1_hero")',
      '',
    ].join('\n'),
  )

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'TechArt')
  await addFolder(page, base, 'GodotSample', folder)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('readiness dashboard and soft-warn budgets audit work end to end', async () => {
  await page.goto(`${base}/readiness`)
  await expect(page.getByTestId('readiness-level-select')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('readiness-progress')).toBeVisible()
  await expect(page.getByTestId('readiness-approval-pct')).toContainText('0% approved')
  await expect(page.getByText('hero.png').first()).toBeVisible()

  await page.goto(`${base}/settings#h-budgets`)
  await expect(page.locator('#h-budgets')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByLabel('Max triangles')).toBeVisible()

  await page.goto(`${base}/audits`)
  const budgetCard = page.locator('[data-testid="audit-card"][data-audit="budgets"]')
  await expect(budgetCard).toBeVisible({ timeout: 30_000 })
  await budgetCard.getByTestId('audit-run').click()
  await expect(budgetCard).toHaveAttribute('data-status', 'done', { timeout: 60_000 })
})
