/**
 * Godot links in the PACKAGED app (docs/architecture/references.md): a tiny synthetic Godot project we
 * write is added through the /sources form. A scene's page shows the Godot card and a Uses list in
 * which a texture that moved is found by its id ("moved (found by id)"); the instanced model's page
 * shows "Instanced by" and the scene. Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'default' })

const SCENE = [
  '[gd_scene load_steps=3 format=3 uid="uid://gglevel0001"]',
  '[ext_resource type="Texture2D" uid="uid://ggtex000001" path="res://old/hero.png" id="1_tex"]',
  '[ext_resource type="PackedScene" path="res://models/crate.tscn" id="2_crate"]',
  '[node name="Level" type="Node2D"]',
  '[node name="Crate" parent="." instance=ExtResource("2_crate")]',
  '[node name="Hero" type="Sprite2D" parent="."]',
  'texture = ExtResource("1_tex")',
  '',
].join('\n')

const CRATE = '[gd_scene format=3 uid="uid://ggcrate0001"]\n[node name="Crate" type="Node2D"]\n'
const IMPORT = '[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\nuid="uid://ggtex000001"\npath="res://.godot/imported/hero.ctex"\n\n[deps]\nsource_file="res://new/hero.png"\n'

let tmp: string
let app: ElectronApplication
let page: Page
let base: string

const open = async (rel: string) => page.goto(`${base}/files/${(await fileByPath(page, base, rel)).id}`)
const openLinksTab = async () => {
  await expect(async () => {
    await page.getByTestId('file-side-tab-links').click()
    await expect(page.getByTestId('file-side-tab-links')).toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
  }).toPass({ timeout: 30_000 })
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-e2e-godot-links-'))
  const project = path.join(tmp, 'project')
  const files: Record<string, Uint8Array | string> = {
    'project.godot': 'config_version=5\n',
    'scenes/level.tscn': SCENE,
    'models/crate.tscn': CRATE,
    'new/hero.png': await pngBytes(8, 8),
    'new/hero.png.import': IMPORT,
  }
  for (const [rel, bytes] of Object.entries(files)) {
    const abs = path.join(project, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, bytes)
  }
  const launched = await launchApp(path.join(tmp, 'userData'))
  app = launched.app
  page = launched.page
  base = launched.base
  await ensureProfile(page, base, 'Tester')
  await addFolder(page, base, 'e2e-godot-links-fixture', project)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('a scene shows the Godot card and a Uses list that finds a moved texture by its id', async () => {
  const card = page.getByTestId('godot-facts')
  await expect(async () => {
    await open('scenes/level.tscn')
    await expect(card).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 120_000, intervals: [1000, 2000] })
  await expect(card).toContainText('Godot scene')
  await expect(card).toContainText('Node2D')
  await openLinksTab()
  const uses = page.getByTestId('uses-panel')
  await expect(uses).toBeVisible({ timeout: 120_000 })
  await expect(uses.getByRole('heading', { name: 'Uses', level: 2 })).toBeVisible()
  const moved = uses.getByTestId('uses-item').filter({ hasText: 'moved (found by id)' })
  await expect(moved).toHaveCount(1, { timeout: 120_000 })
  await expect(moved).toContainText('hero.png')
})

test('the instanced model shows who instances it, and the texture shows Used by', async () => {
  await open('models/crate.tscn')
  await openLinksTab()
  const panel = page.getByTestId('used-by-panel')
  await expect(panel).toBeVisible({ timeout: 120_000 })
  await expect(panel).toContainText('Instanced by')
  await expect(panel.getByRole('link', { name: 'level.tscn' })).toBeVisible()
  await open('new/hero.png')
  // The import record feeds its own card (on Inspect), and "unused" is never claimed.
  await expect(page.getByTestId('godot-import-card')).toContainText('Imported by Godot')
  await openLinksTab()
  await expect(page.getByTestId('used-by-panel')).toContainText('Used by')
  await expect(page.getByTestId('used-by-panel').getByRole('link', { name: 'level.tscn' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/unused/i)
})
