/**
 * GitHub sign-in in the PACKAGED app, against a mock GitHub on loopback (never the real one): the
 * real main-process broker, the IPC to the server, the OS's own encryption, a restart, the client
 * id confirmation and sign-out. Token values carry no GitHub prefix, so a leak can't hide behind
 * log redaction.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'

import { decideMockBase } from '../../src/desktop/githubMockBase'
import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildGitFixture, type GitFixture } from '../helpers/fixturesGit'

test.describe.configure({ mode: 'serial' })

const ACCESS = 'e2e-access-value-7a1f'
const REFRESH = 'e2e-refresh-value-93cd'
const DEVICE = 'e2e-device-value-51be'
const CLIENT_ID = 'e2e-client-id'

let server: http.Server
let mockBase: string
const seen: { path: string; authorization?: string }[] = []
/** The commits the mock has for each "owner/name". Any other repository is a 404. */
const repoCommits: Record<string, unknown[]> = {}
const commit = (n: number) => ({
  sha: n.toString(16).padStart(40, 'e'),
  commit: { message: `Mock commit ${n}`, author: { name: 'Test Author', date: '2026-06-01T00:00:00Z' } },
  parents: [],
})
/** While true, the mock says the code hasn't been entered yet. */
let keepWaiting = false

let userData: string
let app: ElectronApplication
let page: Page
let base: string

const env = () => ({ GG_E2E: '1', GG_GITHUB_MOCK_BASE: mockBase, GG_GITHUB_CLIENT_ID: '' })
type Status = { available: boolean; configured: boolean; signedIn: boolean; login?: string }
const status = () => page.evaluate(async () => (await (await fetch('/git/github/status', { cache: 'no-store' })).json()) as Status)
const post = (action: string) =>
  page.evaluate(async (a) => (await (await fetch(`/git/github/${a}`, { method: 'POST' })).json()) as Record<string, unknown>, action)
const setClientId = (id: string) =>
  page.evaluate((v) => (window as unknown as { gamegrid: { githubSetClientId(i: string): Promise<{ ok: boolean; reason?: string }> } }).gamegrid.githubSetClientId(v), id)
/** Stands in for the user's click in the native dialog: 0 is Cancel, 1 is "Use this App". */
const answerDialog = (response: number) =>
  app.evaluate(({ dialog }, r) => {
    const g = globalThis as unknown as { __ggAsked: string[] }
    g.__ggAsked = []
    dialog.showMessageBox = (async (...args: unknown[]) => {
      g.__ggAsked.push(JSON.stringify(args.at(-1)))
      return { response: r, checkboxChecked: false }
    }) as unknown as typeof dialog.showMessageBox
  }, response)
const asked = async () => (await app.evaluate(() => (globalThis as unknown as { __ggAsked: string[] }).__ggAsked)).join()

/** The files under userData whose bytes hold `secret`. */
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
          // locked by the running app (Chromium's own files)
        }
      }
    }
  }
  walk(dir)
  return hits
}

/** Refuses to go on unless the app will really use the mock: otherwise sign-in would go to GitHub. */
async function launch() {
  ;({ app, page, base } = await launchApp(userData, env()))
  const dirs = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), temp: a.getPath('temp') }))
  const decision = decideMockBase({
    env: { ...env(), GG_USER_DATA: userData },
    userDataDir: fs.realpathSync.native(dirs.userData),
    tempDir: fs.realpathSync.native(dirs.temp),
  })
  expect(decision, 'the mock must be accepted before any sign-in').toEqual({ base: mockBase })
}

async function signIn() {
  expect(await post('sign-in')).toMatchObject({ userCode: 'TEST-0000' })
  await expect.poll(async () => (await post('sign-in-poll')).status, { timeout: 30_000, intervals: [1200] }).toBe('authorized')
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  server = http.createServer((req, res) => {
    const route = new URL(req.url ?? '/', 'http://x').pathname
    seen.push({ path: route, authorization: req.headers.authorization })
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (route === '/login/device/code') {
      const verification_uri = `${['https://github', 'com'].join('.')}/login/device`
      return send(200, { device_code: DEVICE, user_code: 'TEST-0000', verification_uri, expires_in: 900, interval: 1 })
    }
    if (route === '/login/oauth/access_token') {
      return send(200, keepWaiting ? { error: 'authorization_pending' } : { access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800 })
    }
    if (route === '/user' && req.headers.authorization === `Bearer ${ACCESS}`) return send(200, { login: 'e2e-user', id: 42 })
    const commits = /^\/repos\/([^/]+\/[^/]+)\/commits$/.exec(route)?.[1]
    if (commits && commits in repoCommits) return send(200, repoCommits[commits])
    return send(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  mockBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-github-e2e-'))
  fs.writeFileSync(path.join(userData, 'github-config.json'), JSON.stringify({ clientId: CLIENT_ID }))
  await launch()
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  server?.close()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('signs in with a device code, and no token reaches the page or a plain file', async () => {
  await expect.poll(status, { timeout: 60_000 }).toMatchObject({ available: true, configured: true, signedIn: false })
  const started = await post('sign-in')
  expect(started).toMatchObject({ userCode: 'TEST-0000' })
  expect(JSON.stringify(started)).not.toContain(DEVICE)
  await expect.poll(async () => (await post('sign-in-poll')).status, { timeout: 30_000, intervals: [1200] }).toBe('authorized')
  const after = await status()
  expect(after).toMatchObject({ signedIn: true, login: 'e2e-user' })
  expect(JSON.stringify(after)).not.toContain(ACCESS)
  expect(seen.some((r) => r.path === '/user' && r.authorization === `Bearer ${ACCESS}`)).toBe(true)

  expect(fs.existsSync(path.join(userData, 'github-accounts.bin'))).toBe(true)
  for (const secret of [ACCESS, REFRESH, DEVICE]) expect(filesContaining(userData, secret)).toEqual([])

  await page.goto(`${base}/settings`)
  await expect(page.getByTestId('github-connect').getByText('Signed in', { exact: true })).toBeVisible()
})

test('stays signed in after a restart', async () => {
  await app.close()
  await launch()
  await expect.poll(status, { timeout: 60_000 }).toMatchObject({ signedIn: true, login: 'e2e-user' })
})

test('a client id change needs the confirmation', async () => {
  const configured = () => (JSON.parse(fs.readFileSync(path.join(userData, 'github-config.json'), 'utf8')) as { clientId: string }).clientId
  await answerDialog(0)
  expect(await setClientId('another-client-id')).toEqual({ ok: false, reason: 'cancelled' })
  expect(await asked()).toContain('Sign-ins will go to this GitHub App')
  expect(await asked()).toContain('another-client-id')
  expect(configured()).toBe(CLIENT_ID)
  expect(await status()).toMatchObject({ signedIn: true })

  await answerDialog(1)
  expect(await setClientId('another-client-id')).toEqual({ ok: true })
  expect(configured()).toBe('another-client-id')
  expect(await status()).toMatchObject({ signedIn: false })
  expect(fs.existsSync(path.join(userData, 'github-accounts.bin'))).toBe(false)
})

test('signs in again, and sign-out removes the token file', async () => {
  await signIn()
  await post('sign-out')
  expect(await status()).toMatchObject({ signedIn: false })
  expect(fs.existsSync(path.join(userData, 'github-accounts.bin'))).toBe(false)
})

// ------------------------------------------------------------------ the screens

const configFile = () => path.join(userData, 'github-config.json')
const section = () => page.getByTestId('settings-github')
const sourcesState = () => page.getByTestId('github-sources-state')
const shot = async (name: string) => {
  const dir = process.env.GG_SHOTS
  if (dir) await (name.startsWith('sources') ? sourcesState() : section()).screenshot({ path: path.join(dir, `${name}.png`) })
}
const openSettings = async () => {
  await page.goto(`${base}/settings`)
  await section().scrollIntoViewIfNeeded()
}

test('screens: with no Client ID they say sign-in is not configured, and the field sets one through the app’s own dialog', async () => {
  fs.rmSync(configFile(), { force: true })
  await page.goto(`${base}/sources`)
  await expect(sourcesState()).toContainText('GitHub sign-in isn’t configured.')
  await shot('sources-not-configured')
  await sourcesState().getByRole('link', { name: 'Set it up in Settings' }).click()
  await expect(page.getByTestId('github-not-configured')).toContainText('GitHub sign-in isn’t configured.')
  await shot('settings-not-configured')

  const field = page.getByTestId('github-client-id-input')
  await field.fill('bad id')
  await page.getByTestId('github-client-id-save').click()
  await expect(page.getByTestId('github-client-id-message')).toContainText('doesn’t look like a Client ID')

  await answerDialog(0)
  await field.fill(CLIENT_ID)
  await page.getByTestId('github-client-id-save').click()
  await expect(page.getByTestId('github-client-id-message')).toHaveText('The Client ID wasn’t changed.')
  expect(fs.existsSync(configFile())).toBe(false)

  await answerDialog(1)
  await page.getByTestId('github-client-id-save').click()
  await expect(page.getByTestId('github-connect')).toBeVisible()
  await expect(page.getByTestId('github-sign-in')).toHaveText('Sign in to GitHub')
  expect(JSON.parse(fs.readFileSync(configFile(), 'utf8'))).toEqual({ clientId: CLIENT_ID })
})

test('screens: cancel ends a waiting sign-in for good', async () => {
  keepWaiting = true
  await openSettings()
  await page.getByTestId('github-sign-in').click()
  await expect(page.getByTestId('github-code')).toContainText('TEST-0000')
  await shot('settings-code')
  // Declining a Client ID change leaves the waiting code alone.
  await page.getByTestId('github-other-app').click()
  await answerDialog(0)
  await page.getByTestId('github-client-id-input').fill('declined-client-id')
  await page.getByTestId('github-client-id-save').click()
  await expect(page.getByTestId('github-client-id-message')).toHaveText('The Client ID wasn’t changed.')
  await expect(page.getByTestId('github-code')).toBeVisible()
  await page.getByTestId('github-cancel').click()
  await expect(page.getByTestId('github-code')).toBeHidden()
  keepWaiting = false
  await openSettings()
  await expect(page.getByTestId('github-sign-in')).toBeVisible()
  await expect(page.getByTestId('github-code')).toBeHidden()
  expect(await post('sign-in-poll')).toEqual({ status: 'none' })
})

test('screens: signing in shows the account in Settings and on Sources', async () => {
  await openSettings()
  await page.getByTestId('github-sign-in').click()
  await expect(page.getByTestId('github-login')).toHaveText('as e2e-user', { timeout: 30_000 })
  await expect(page.getByTestId('github-message')).toHaveText('Signed in to GitHub.')
  await shot('settings-signed-in')
  await page.goto(`${base}/sources`)
  await expect(sourcesState()).toContainText('GitHub: signed in as e2e-user.')
  await shot('sources-signed-in')
})

test('screens: a second Client ID change says one is already in progress', async () => {
  await openSettings()
  await page.getByTestId('github-other-app').click()
  // The first change waits on its confirmation until the test lets it go.
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __ggRelease?: () => void }
    dialog.showMessageBox = (() =>
      new Promise((resolve) => {
        g.__ggRelease = () => resolve({ response: 0, checkboxChecked: false })
      })) as unknown as typeof dialog.showMessageBox
  })
  const first = setClientId('first-client-id')
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as unknown as { __ggRelease?: () => void }).__ggRelease))).toBe(true)
  await page.getByTestId('github-client-id-input').fill('second-client-id')
  await page.getByTestId('github-client-id-save').click()
  await expect(page.getByTestId('github-client-id-message')).toHaveText('A change is already in progress.')
  await app.evaluate(() => (globalThis as unknown as { __ggRelease: () => void }).__ggRelease())
  expect(await first).toEqual({ ok: false, reason: 'cancelled' })
  expect(await status()).toMatchObject({ signedIn: true })
})

test('screens: when the saved sign-in stops working they ask for a new one', async () => {
  // The id edited outside the app: the tokens belong to the other App and are dropped.
  fs.writeFileSync(configFile(), JSON.stringify({ clientId: 'edited-client-id' }))
  await page.goto(`${base}/sources`)
  await expect(sourcesState()).toContainText('GitHub needs you to sign in again.')
  await shot('sources-needs-sign-in')
  await sourcesState().getByRole('link', { name: 'Sign in again' }).click()
  await expect(page.getByTestId('github-needs-sign-in')).toBeVisible()
  await expect(page.getByTestId('github-login')).toHaveText('last signed in as e2e-user')
  await expect(page.getByTestId('github-sign-in')).toHaveText('Sign in again')
  await shot('settings-needs-sign-in')
  // Cancelling "Sign in again" ends the code only: who signed in before is still known.
  keepWaiting = true
  await page.getByTestId('github-sign-in').click()
  await expect(page.getByTestId('github-code')).toBeVisible()
  await page.getByTestId('github-cancel').click()
  await expect(page.getByTestId('github-code')).toBeHidden()
  await expect(page.getByTestId('github-login')).toHaveText('last signed in as e2e-user')
  keepWaiting = false
  await page.getByTestId('github-sign-out').click()
  await expect(page.getByTestId('github-sign-in')).toHaveText('Sign in to GitHub')
})

// ------------------------------------------------------------------ "Check now" says what it found

let fixture: GitFixture | undefined
test.afterAll(() => fixture?.cleanup())

const result = () => page.getByTestId('github-message')
const checkNow = () => page.getByTestId('github-refresh').click()
const CHECKED = /^Checked at .+: /
type RepoDoc = { id: number; rootRelPath: string }
const localRepos = async () => ((await (await page.request.get(`${base}/api/git-repos?limit=0&depth=0&sort=rootRelPath`)).json()) as { docs: RepoDoc[] }).docs
const link = (id: number, githubRepo: string) =>
  page.evaluate(
    async ([repoId, name]) => (await fetch(`/git/repos/${repoId}/github`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ githubRepo: name }) })).status,
    [String(id), githubRepo],
  )

test('check now: with no linked folder it says there is nothing to check', async () => {
  await ensureProfile(page, base, 'Default')
  await openSettings()
  await signIn()
  await openSettings()
  await expect(result()).toHaveAttribute('aria-live', 'polite')
  await checkNow()
  await expect(result()).toHaveText(CHECKED)
  await expect(result()).toContainText('no folders are linked to a GitHub repository yet. Link one on the Sources page.')
  await shot('settings-check-none')
})

test('check now: with linked repositories it counts them and the new commits', async () => {
  test.setTimeout(600_000)
  fixture = await buildGitFixture()
  await addFolder(page, base, 'git-fixture', path.dirname(fixture.dir))
  await waitSettled(page, base)
  await expect.poll(async () => (await localRepos()).length, { timeout: 120_000, message: 'the git scan to store both checkouts' }).toBe(2)
  const [first, second] = await localRepos()
  repoCommits['mock-owner/first'] = [commit(1), commit(2)]
  repoCommits['mock-owner/second'] = []
  expect(await link(first!.id, 'mock-owner/first')).toBe(200)
  expect(await link(second!.id, 'mock-owner/second')).toBe(200)

  await openSettings()
  await checkNow()
  await expect(result()).toContainText('2 repositories, 2 new commits.')
  await expect(result()).toHaveText(CHECKED)
  await shot('settings-check-some')
  await checkNow()
  await expect(result()).toContainText('2 repositories, no new commits.')
})

test('check now: a repository GitHub cannot show is named, in plain words', async () => {
  delete repoCommits['mock-owner/second']
  await openSettings()
  await checkNow()
  await expect(result()).toContainText('1 repository, no new commits.')
  await expect(result()).toContainText('Couldn’t check mock-owner/second: GitHub can’t find it, or your GitHub App isn’t installed on it.')
  await expect(result()).not.toContainText('not_found')
  await shot('settings-check-error')
})

