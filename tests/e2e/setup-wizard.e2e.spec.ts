/**
 * First-run 2000s Setup Wizard in the PACKAGED app:
 * - Auto-opens on `/setup` for a brand-new workspace
 * - Populates first profile, appearance theme, project, read-only local folder, and mock GitHub service + repo
 * - Persists completion across restarts
 * - Skips the wizard automatically when upgrading an existing workspace (`gamegrid.db` present)
 * - Supports "Skip setup" and re-running from Settings (`/setup?rerun=1`)
 */
import { expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'

import { decideMockBase } from '../../src/desktop/githubMockBase'
import { colorScheme, launchApp, waitSettled } from '../helpers/e2eApp'

test.describe.configure({ mode: 'serial' })

const ACCESS = 'e2e-wizard-access-3c91'
const REFRESH = 'e2e-wizard-refresh-8a12'
const DEVICE = 'e2e-wizard-device-4b70'
const CLIENT_ID = 'e2e-wizard-client-id'
const REPO = 'e2e-org/wizard-game'
const REPO_ID = 707
const WEB = ['https://github', 'com'].join('.')

let mockServer: http.Server
let mockBase: string
let tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function filesContaining(dir: string, secret: string): string[] {
  const hits: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      else {
        try {
          if (fs.readFileSync(abs).includes(secret)) hits.push(path.relative(dir, abs))
        } catch {
          // ignore Chromium-locked files while running
        }
      }
    }
  }
  walk(dir)
  return hits
}

async function acceptClientIdDialog(app: ElectronApplication) {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox
  })
}

test.beforeAll(async () => {
  test.setTimeout(300_000)
  mockServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = url.pathname
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (route === '/login/device/code') {
      return send(200, { device_code: DEVICE, user_code: 'WIZ-2000', verification_uri: `${WEB}/login/device`, expires_in: 900, interval: 1 })
    }
    if (route === '/login/oauth/access_token') {
      return send(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800 })
    }
    if (req.headers.authorization !== `Bearer ${ACCESS}`) return send(401, {})
    if (route === '/user') return send(200, { login: 'wizard-user', id: 101 })
    if (route === '/user/installations') return send(200, { total_count: 1, installations: [{ id: 11 }] })
    if (route === '/user/installations/11/repositories') return send(200, { total_count: 1, repositories: [{ id: REPO_ID, full_name: REPO }] })
    if (route === `/repos/${REPO}`) return send(200, { id: REPO_ID, full_name: REPO })
    if (route === `/repos/${REPO}/issues` || route === `/repos/${REPO}/labels` || route === `/repos/${REPO}/milestones`) return send(200, [])
    return send(404, {})
  })
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  mockBase = `http://127.0.0.1:${(mockServer.address() as { port: number }).port}`
})

test.afterAll(async () => {
  mockServer?.close()
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  tempDirs = []
})

test('walks through full 2000s setup on fresh launch, persists on restart, and leaks zero tokens', async () => {
  const userData = makeTempDir('gg-wizard-fresh-')
  const gameFolder = makeTempDir('gg-wizard-assets-')
  fs.writeFileSync(path.join(gameFolder, 'hero.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

  const wizardEnv = {
    GG_SKIP_SETUP_WIZARD: '0',
    GG_E2E: '1',
    GG_GITHUB_MOCK_BASE: mockBase,
    GG_GITHUB_CLIENT_ID: '',
  }

  const launched = await launchApp(userData, wizardEnv)
  const { app, page, base } = launched
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  try {
    const dirs = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), temp: a.getPath('temp') }))
    const decision = decideMockBase({
      env: { ...wizardEnv, GG_USER_DATA: userData },
      userDataDir: fs.realpathSync.native(dirs.userData),
      tempDir: fs.realpathSync.native(dirs.temp),
    })
    expect(decision).toEqual({ base: mockBase })

    // Step 1 — Welcome
    await expect(page).toHaveURL(/\/setup$/)
    await expect(page.getByTestId('setup-wizard')).toHaveAttribute('data-hydrated', 'true')
    await expect(page.getByTestId('setup-step-welcome')).toBeVisible()
    await page.getByTestId('setup-next').click()

    // Step 2 — Profile + live Dark theme preview
    await expect(page.getByTestId('setup-step-profile')).toBeVisible()
    await page.getByTestId('setup-profile-name').fill('Alex')
    await page.getByTestId('setup-theme-dark').click()
    await expect.poll(() => colorScheme(page)).toBe('dark')
    await page.getByTestId('setup-next').click()

    // Step 3 — Project + read-only local folder
    await expect(page.getByTestId('setup-step-project')).toBeVisible()
    await page.getByTestId('setup-project-name').fill('Starforge')
    await page.getByTestId('setup-project-desc').fill('Space combat prototype')
    await page.getByTestId('setup-folder-path').fill(gameFolder)
    await page.getByTestId('setup-folder-name').fill('ArtAssets')
    await page.getByTestId('setup-folder-add').click()
    await expect(page.getByTestId('setup-folder-list')).toContainText('ArtAssets')
    await page.getByTestId('setup-next').click()

    // Step 4 — Services (GitHub opt-in + Client ID + Device flow + Repo link)
    await expect(page.getByTestId('setup-step-services')).toBeVisible()
    await page.getByTestId('setup-service-github').check()
    await expect(page.getByTestId('setup-github-panel')).toBeVisible()
    await expect(page.getByTestId('github-not-configured')).toBeVisible()

    await acceptClientIdDialog(app)
    await page.getByTestId('github-client-id-input').fill(CLIENT_ID)
    await page.getByTestId('github-client-id-save').click()
    await expect(page.getByTestId('github-sign-in')).toBeVisible()

    await page.getByTestId('github-sign-in').click()
    await expect(page.getByTestId('github-code')).toContainText('WIZ-2000')
    await expect(page.getByTestId('github-login')).toContainText('as wizard-user', { timeout: 30_000 })

    const repoCheckbox = page.getByTestId('tgh-repo-picker').getByTestId('tgh-repo').first()
    await expect(repoCheckbox).toBeVisible()
    await repoCheckbox.check()
    await page.getByTestId('tgh-repos-save').click()
    await expect(page.getByTestId('setup-github-connected')).toContainText(REPO)
    await page.getByTestId('setup-next').click()

    // Step 5 — Finish summary -> Overview
    await expect(page.getByTestId('setup-step-finish')).toBeVisible()
    const summary = page.getByTestId('setup-summary')
    await expect(summary).toContainText('Alex')
    await expect(summary).toContainText('Starforge')
    await expect(summary).toContainText('ArtAssets')
    await expect(summary).toContainText(REPO)

    await page.getByTestId('setup-finish').click()
    await page.waitForURL(`${base}/`, { timeout: 60_000 })

    await expect(page.getByTestId('profile-foot-name')).toHaveText('Alex')
    await expect(page.getByTestId('project-selector')).toContainText('Starforge')
    await expect(page.getByTestId('overview-table')).toContainText('ArtAssets')
    await waitSettled(page, base)

    const savedState = JSON.parse(fs.readFileSync(path.join(userData, 'setup-state.json'), 'utf8')) as { completed?: boolean }
    expect(savedState.completed).toBe(true)
    for (const secret of [ACCESS, REFRESH, DEVICE]) {
      expect(filesContaining(userData, secret)).toEqual([])
    }
    expect(pageErrors).toEqual([])
  } finally {
    await app.close().catch(() => undefined)
  }

  // Restart with GG_SKIP_SETUP_WIZARD=0 must land on Overview (/), NOT /setup
  const restarted = await launchApp(userData, wizardEnv)
  try {
    expect(new URL(restarted.page.url()).pathname).toBe('/')
    await expect(restarted.page.getByTestId('profile-foot-name')).toHaveText('Alex')
    await expect(restarted.page.getByTestId('setup-wizard')).toHaveCount(0)
  } finally {
    await restarted.app.close().catch(() => undefined)
  }

  // Simulated upgrade from v1.3.1: real existing gamegrid.db without setup-state.json must skip wizard
  fs.rmSync(path.join(userData, 'setup-state.json'), { force: true })
  const upgraded = await launchApp(userData, wizardEnv)
  try {
    expect(new URL(upgraded.page.url()).pathname).toBe('/')
    const state = JSON.parse(fs.readFileSync(path.join(userData, 'setup-state.json'), 'utf8')) as { completed?: boolean; reason?: string }
    expect(state).toMatchObject({ completed: true, reason: 'existing-workspace' })
  } finally {
    await upgraded.app.close().catch(() => undefined)
  }
})

test('supports Skip setup and re-running from Settings (?rerun=1)', async () => {
  const skipData = makeTempDir('gg-wizard-skip-')
  const launched = await launchApp(skipData, { GG_SKIP_SETUP_WIZARD: '0' })
  const { app, page, base } = launched
  try {
    await expect(page).toHaveURL(/\/setup$/)
    await expect(page.getByTestId('setup-wizard')).toHaveAttribute('data-hydrated', 'true')
    await page.getByTestId('setup-skip').click()
    await page.waitForURL(`${base}/`, { timeout: 60_000 })

    await page.goto(`${base}/settings`, { waitUntil: 'networkidle' })
    const rerun = page.getByTestId('settings-rerun-setup')
    await expect(rerun).toBeVisible()
    await rerun.scrollIntoViewIfNeeded()
    await rerun.click()
    await page.waitForURL(`${base}/setup?rerun=1`, { timeout: 60_000 })
    await expect(page.getByTestId('setup-wizard')).toHaveAttribute('data-hydrated', 'true')
  } finally {
    await app.close().catch(() => undefined)
  }
})
