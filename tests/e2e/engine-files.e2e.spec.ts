/**
 * Engine files (Godot .import and .uid, Unity .meta) in the PACKAGED app: hidden by default from Files and the Overview
 * numbers, counted in "N engine files hidden", shown again by one switch that is kept on the profile.
 * Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'

test.describe.configure({ mode: 'serial' })

let tmp: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const put = (rel: string, content: string | Buffer) => {
  const file = path.join(projectRoot, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const main = () => page.getByTestId('sidebar-main')
const rows = () => page.getByTestId('file-row')
const rowFor = (name: string) => rows().filter({ hasText: name })

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-engine-files-'))
  projectRoot = path.join(tmp, 'game')
  put('project.godot', 'config_version=5\n')
  put('hero.tscn', '[gd_scene format=3]\n')
  put('icon.png', Buffer.from(await pngBytes(4, 4)))
  put('icon.png.import', '[remap]\nimporter="texture"\n')
  put('hero.gd.uid', 'uid://b1\n')
  put('.editorconfig', 'root = true\n')
  put('addons/demo/.gdignore', '')
  put('.gitattributes', '* text=auto\n')
  put('.gitignore', '.godot/\n')
  put('.cdb/nwjs/.PLACEHOLDER_REMOVE', '')
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData')))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'engine-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('Files leaves the engine files out and says how many, then shows them with one switch', async () => {
  await page.goto(`${base}/files`)
  await expect(main().getByTestId('files-engine-hidden')).toHaveAttribute('data-count', '7', { timeout: 60_000 })
  await expect(main().getByTestId('files-engine-hidden')).toContainText('7 engine files hidden')
  await expect(rowFor('hero.tscn')).toHaveCount(1)
  await expect(rowFor('icon.png.import')).toHaveCount(0)
  await expect(rowFor('hero.gd.uid')).toHaveCount(0)
  await expect(rowFor('.editorconfig')).toHaveCount(0)
  await expect(rowFor('.gdignore')).toHaveCount(0)
  await expect(rowFor('.gitattributes')).toHaveCount(0)
  await expect(rowFor('.gitignore')).toHaveCount(0)
  await expect(rowFor('.PLACEHOLDER_REMOVE')).toHaveCount(0)

  // Saved to the profile in the background; the next test reloads, and a reloaded page renders the saved value once.
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/profiles/') && (r.request().postData() ?? '').includes('"showEngineFiles":true') && r.ok(), { timeout: 60_000 })
  await main().getByTestId('files-engine-show').click()
  await expect(main().getByTestId('files-show-engine')).toBeChecked()
  await saved
  await expect(rowFor('icon.png.import')).toHaveCount(1)
  await expect(rowFor('hero.gd.uid')).toHaveCount(1)
  await expect(rowFor('.editorconfig')).toHaveCount(1)
  await expect(rowFor('.gdignore')).toHaveCount(1)
  await expect(rowFor('.gitattributes')).toHaveCount(1)
  await expect(rowFor('.gitignore')).toHaveCount(1)
  await expect(rowFor('.PLACEHOLDER_REMOVE')).toHaveCount(1)
  await expect(main().getByTestId('files-engine-hidden')).toHaveCount(0)
})

test('the switch is kept on the profile across a reload, and the Overview counts follow it', async () => {
  await page.reload()
  await expect(main().getByTestId('files-show-engine')).toBeChecked({ timeout: 60_000 })
  await page.goto(base)
  await expect(page.getByTestId('overview-table')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('overview-engine-hidden')).toHaveCount(0)

  await page.goto(`${base}/files`)
  // The switch is saved to the profile in the background; the Overview is rendered on the server from the saved
  // value, so wait for that save before opening it (otherwise a busy server can render the old value).
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/profiles/') && (r.request().postData() ?? '').includes('"showEngineFiles":false') && r.ok(), { timeout: 60_000 })
  await main().getByTestId('files-show-engine').uncheck()
  await expect(rowFor('icon.png.import')).toHaveCount(0, { timeout: 30_000 })
  await saved
  await page.goto(base)
  await expect(page.getByTestId('overview-engine-hidden')).toHaveAttribute('data-count', '7', { timeout: 60_000 })
})

test('Recent changes leaves them out until the switch is on', async () => {
  await page.goto(`${base}/history`)
  await expect(page.getByTestId('history-status')).toContainText(/changes? shown/, { timeout: 60_000 })
  await expect(page.getByText('icon.png.import')).toHaveCount(0)
  await expect(page.getByText('hero.tscn').first()).toBeVisible()
})
