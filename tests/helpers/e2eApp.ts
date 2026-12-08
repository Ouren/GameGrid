/**
 * Shared helpers for the packaged-app Playwright specs (UX backlog checks): find the packaged
 * executable from release/latest.txt, launch it with a given GG_USER_DATA, add a folder through
 * the /sources form, and wait for /runtime/status to settle. Every wait is a wait-for-condition.
 */
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'

import { ACTION_TIMEOUT_MS, displayEnv, launchArgs, STALE_SOCKET_RETRY } from './e2eCi'

export function packagedExecutable(): string {
  const latest = path.resolve('release', 'latest.txt')
  const release = fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : path.resolve('release')
  const exe = {
    win32: () => path.join(release, 'win-unpacked', 'GameGrid.exe'),
    darwin: () => {
      const dir = fs.readdirSync(release).find((d) => d.startsWith('mac'))
      return path.join(release, dir ?? 'mac', 'GameGrid.app', 'Contents', 'MacOS', 'GameGrid')
    },
    linux: () => path.join(release, 'linux-unpacked', 'gamegrid'),
  }[process.platform as 'win32' | 'darwin' | 'linux']?.()
  if (!exe || !fs.existsSync(exe)) throw new Error(`Packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  return exe
}

export interface Launched {
  app: ElectronApplication
  page: Page
  base: string
}

/** Sizes the app window's content area (the window that shows `page`, not a hidden helper window). */
export async function setWindowWidth(app: ElectronApplication, page: Page, width: number, height = 900): Promise<void> {
  const win = await app.browserWindow(page)
  await win.evaluate(
    (w, [x, y]) => {
      if (w.isMaximized()) w.unmaximize()
      w.setContentSize(x!, y!)
    },
    [width, height],
  )
  await expect.poll(() => page.evaluate(() => window.innerWidth), { timeout: 15_000, message: `the window to be ${width}px wide` }).toBe(width)
}

const APP_URL = /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/

function isMainAppWindow(w: Page): boolean {
  if (w.isClosed()) return false
  const url = w.url()
  if (!APP_URL.test(url)) return false
  try {
    return !new URL(url).pathname.startsWith('/posters/')
  } catch {
    return false
  }
}

/** Waits past the splash screen (and ignores hidden poster windows) for the main app window. */
export async function waitForAppWindow(app: ElectronApplication, timeout = 120_000): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(
      () => {
        found = app.windows().find(isMainAppWindow)
        if (found) return found.url()
        const urls = app.windows().map((w) => w.url()).join(', ')
        return `waiting (windows: ${urls || 'none'})`
      },
      { timeout, intervals: [200, 500], message: 'the main window to load the local server' },
    )
    .toMatch(APP_URL)
  return found!
}

/** Launches the packaged app on `userData` (reuse the same folder to test a restart). */
export async function launchApp(userData: string, extraEnv: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    executablePath: packagedExecutable(),
    args: launchArgs(),
    env: { ...process.env, ...displayEnv(), ...extraEnv, GG_USER_DATA: userData } as Record<string, string>,
    timeout: 120_000,
  })
  // The app is launched through the library, so the runner's timeouts do not reach it by themselves.
  app.context().setDefaultTimeout(ACTION_TIMEOUT_MS)
  const page = await waitForAppWindow(app)
  // Wide enough for the normal layout: below 1280 px of content the side panels become drawers.
  await setWindowWidth(app, page, 1600)
  return { app, page, base: new URL(page.url()).origin }
}

/** Adds a folder through the /sources form. */
export async function addFolder(page: Page, base: string, name: string, folder: string): Promise<void> {
  await page.goto(`${base}/sources`)
  await page.getByTestId('add-source-name').fill(name)
  await page.getByTestId('add-source-path').fill(folder)
  await page.getByTestId('add-source-submit').or(page.getByRole('button', { name: /add folder/i })).first().click()
  await expect(page.getByTestId('source-row').filter({ hasText: name }).or(page.getByText(name)).first()).toBeVisible()
}

/** Waits until every source is watching with nothing pending (two consecutive idle polls to bridge reconciled -> enqueueAnalysisPending). */
export async function waitSettled(page: Page, base: string, timeout = 180_000): Promise<void> {
  let settledStreak = 0
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`${base}/runtime/status`, STALE_SOCKET_RETRY)
        if (!res.ok()) {
          settledStreak = 0
          return false
        }
        const sources = ((await res.json()) as { sources?: { state: string; phase?: string; lastReconcile?: unknown; pendingAnalysis: number }[] }).sources ?? []
        const ready =
          sources.length > 0 &&
          sources.every((s) => s.state === 'watching' && (s.phase === undefined || s.phase === 'idle') && !!s.lastReconcile && s.pendingAnalysis === 0)
        settledStreak = ready ? settledStreak + 1 : 0
        return settledStreak >= 2
      },
      { timeout, intervals: [500, 1000], message: '/runtime/status to settle' },
    )
    .toBe(true)
}

/** Creates the first profile when the "Create your profile" gate is showing. */
export async function ensureProfile(page: Page, base: string, name: string): Promise<void> {
  await page.goto(base)
  const gate = page.getByTestId('profile-gate')
  if (await gate.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.getByTestId('profile-new-name').fill(name)
    await page.getByTestId('profile-create').click()
    await expect(gate).toBeHidden({ timeout: 30_000 })
  }
}

/** The Mantine colour scheme currently applied to <html>. */
export const colorScheme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-mantine-color-scheme'))

/** The name of the profile in use, read from the server (the sidebar only shows it as text now). */
export async function currentProfileName(page: Page): Promise<string> {
  return page
    .evaluate(async () => {
      const r = await fetch('/profiles/current', { cache: 'no-store' })
      const b = (await r.json().catch(() => null)) as { profile?: { name?: string } | null } | null
      return b?.profile?.name ?? ''
    })
    .catch(() => '')
}

/** Switches to the profile of that name, as Settings > Local Profiles does, and reloads the page. */
export async function switchProfile(page: Page, name: string): Promise<void> {
  await page.evaluate(async (n) => {
    const r = await fetch('/profiles/current', { cache: 'no-store' })
    const b = (await r.json()) as { profiles: { id: number | string; name: string }[] }
    const p = b.profiles.find((x) => x.name === n)
    if (!p) throw new Error('no profile named ' + n)
    await fetch('/profiles/current', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: p.id }) })
    sessionStorage.setItem('gg.picked', '1')
  }, name)
  await page.reload()
}
