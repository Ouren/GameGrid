/**
 * One GitHub issue write end to end in the PACKAGED app, against a mock GitHub on loopback (never
 * the real one): Task Tracking's routes, the IPC, main's writer, the content check in its packaged
 * worker, and main's own two windows. It shows that Electron reports the input main relies on: the
 * click or key in the app window that a write must follow, and the click or Enter on Send.
 *
 * Input here comes from Playwright (Chromium's input protocol), not from a person's mouse,
 * keyboard or screen reader.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'

import { decideMockBase } from '../../src/desktop/githubMockBase'
import { launchApp } from '../helpers/e2eApp'
import { postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

const ACCESS = 'e2e-write-access-9b3d'
const REPO = 'e2e-org/game'
const REPO_ID = 901
const WEB = ['https://github', 'com'].join('.')
const SHOTS = process.env.GG_SHOTS

const issue = { number: 1, title: 'Walk cycle stutters', body: 'The left foot slips.', state: 'open' as 'open' | 'closed', labels: ['anim'], assignees: [] as string[], updated_at: '2026-11-20T10:00:00Z' }
const issueJson = () => ({
  node_id: `I_${REPO_ID}_1`,
  number: 1,
  title: issue.title,
  body: issue.body,
  state: issue.state,
  state_reason: null,
  locked: false,
  labels: issue.labels.map((name) => ({ name })),
  assignees: issue.assignees.map((login) => ({ login })),
  milestone: null,
  html_url: `${WEB}/${REPO}/issues/1`,
  updated_at: issue.updated_at,
})
const createdJson = () => ({
  node_id: `I_${REPO_ID}_2`,
  number: 2,
  title: created?.title ?? '',
  body: created?.body ?? '',
  state: 'open',
  state_reason: null,
  locked: false,
  labels: (created?.labels ?? []).map((name) => ({ name })),
  assignees: (created?.assignees ?? []).map((login) => ({ login })),
  milestone: null,
  html_url: `${WEB}/${REPO}/issues/2`,
  updated_at: new Date().toISOString(),
})
const repoJson = { id: REPO_ID, full_name: REPO, visibility: 'public', owner: { type: 'Organization' } }

let server: http.Server
let mockBase: string
/** Every request that could change something. */
const writes: { method: string; path: string; body: string }[] = []
let userData: string
let app: ElectronApplication
let page: Page
let base: string
let taskId: number
let connectionId: number
let projectId = 0
/** How long the mock holds back its reads of issue 1 (a slow GitHub). */
let readDelayMs = 0
/** The issue the mock made when asked to create one. */
let created: { number: number; title: string; body: string; labels: string[]; assignees: string[] } | undefined

const env = () => ({ GG_E2E: '1', GG_GITHUB_MOCK_BASE: mockBase, GG_GITHUB_CLIENT_ID: '' })
const post = (action: string) => page.evaluate(async (a) => (await (await fetch(`/git/github/${a}`, { method: 'POST' })).json()) as Record<string, unknown>, action)
const getJson = (url: string) => page.evaluate(async (u) => (await (await fetch(u, { cache: 'no-store' })).json()) as Record<string, unknown>, url)

/** Starts a request from the page without waiting for it: it waits for the person in main's window. */
async function start(method: string, url: string, body: unknown): Promise<void> {
  await page.evaluate(
    ({ method, url, body }) => {
      ;(window as unknown as { __gg: Promise<unknown> }).__gg = fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }))
    },
    { method, url, body },
  )
}
const answer = () => page.evaluate(() => (window as unknown as { __gg: Promise<{ status: number; body: Record<string, unknown> }> }).__gg)

/** A real click on the app window (an empty corner of its heading bar), then the request it asks for. */
async function clickThenStart(method: string, url: string, body: unknown): Promise<void> {
  await page.bringToFront()
  await page.mouse.click(700, 8)
  await start(method, url, body)
}

/** The same, resolving with main's window once its buttons are there. */
async function openWindow(method: string, url: string, body: unknown): Promise<Page> {
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await clickThenStart(method, url, body)
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  // Windows may not give a new window the system's focus, and Send stays inactive without it: ask for it.
  await win.bringToFront()
  return win
}

async function shoot(win: Page, name: string): Promise<void> {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  // Each look is asked for by name, through the unified colour-scheme attribute set from main's IPC.
  const set = await win.locator('html').getAttribute('data-mantine-color-scheme')
  for (const theme of ['light', 'dark'] as const) {
    await win.evaluate((t) => document.documentElement.setAttribute('data-mantine-color-scheme', t), theme)
    await win.waitForTimeout(300)
    await win.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) })
  }
  await win.evaluate(
    (t) =>
      t === null
        ? document.documentElement.removeAttribute('data-mantine-color-scheme')
        : document.documentElement.setAttribute('data-mantine-color-scheme', t),
    set,
  )
}

/** The task's own save, as the page makes it: the title changes here and is pending until Send. */
async function editTitle(value: string): Promise<void> {
  const status = await page.evaluate(
    async ({ id, value }) => (await fetch(`/api/tasks/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: value }) })).status,
    { id: taskId, value },
  )
  expect(status).toBe(200)
}

/** The title edited here, then Send (one task, one issue): resolves with main's window. */
async function saveTitle(value: string): Promise<Page> {
  await editTitle(value)
  return openWindow('POST', `/runtime/tasks/${taskId}/github/send`, {})
}

const patches = () => writes.filter((w) => w.method === 'PATCH')

test.beforeAll(async () => {
  test.setTimeout(600_000)
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = url.pathname
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () =>
      setTimeout(() => {
      const sent = Buffer.concat(chunks).toString('utf8')
      const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (route === '/login/device/code') return send(200, { device_code: 'e2e-device-w1', user_code: 'TEST-0000', verification_uri: `${WEB}/login/device`, expires_in: 900, interval: 1 })
      if (route === '/login/oauth/access_token') return send(200, { access_token: ACCESS, refresh_token: 'e2e-refresh-w1', expires_in: 28800 })
      if (req.method !== 'GET') writes.push({ method: req.method ?? '', path: route, body: sent })
      if (req.headers.authorization !== `Bearer ${ACCESS}`) return send(401, {})
      if (route === '/user') return send(200, { login: 'e2e-user', id: 42 })
      if (route === '/user/installations') return send(200, { total_count: 1, installations: [{ id: 7, account: { login: 'e2e-org' }, permissions: { issues: 'write' } }] })
      if (route === '/user/installations/7/repositories') return send(200, { total_count: 1, repositories: [{ id: REPO_ID, full_name: REPO }] })
      if (route === `/repositories/${REPO_ID}` || route === `/repos/${REPO}`) return send(200, repoJson)
      // The people picker on the task page reads who can be assigned.
      if (route === `/repos/${REPO}/assignees`) return send(200, [{ login: 'e2e-user' }])
      if (route === `/repos/${REPO}/labels`) return send(200, [{ name: 'anim', color: '0e8a16' }])
      if (route === `/repos/${REPO}/milestones` && req.method === 'GET') return send(200, [])
      if (new RegExp(`^/repos/${REPO}/milestones/(\\d+)$`).test(route) && req.method === 'GET') return send(404, {})
      if (route === `/repos/${REPO}/issues/comments` && req.method === 'GET') return send(200, [])
      if (new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`).test(route) && req.method === 'GET') return send(200, [])
      if (new RegExp(`^/repos/${REPO}/issues/(\\d+)/events$`).test(route) && req.method === 'GET') return send(200, [])
      if (route === `/repos/${REPO}/issues` && req.method === 'POST') {
        const b = JSON.parse(sent) as { title: string; body?: string; labels?: string[]; assignees?: string[] }
        created = { number: 2, title: b.title, body: b.body ?? '', labels: b.labels ?? [], assignees: b.assignees ?? [] }
        return send(201, createdJson())
      }
      if (route === `/repos/${REPO}/issues`) return send(200, created ? [issueJson(), createdJson()] : [issueJson()])
      if (route === `/repos/${REPO}/issues/2`) return created ? send(200, createdJson()) : send(404, {})
      if (route === `/repos/${REPO}/issues/1`) {
        if (req.method === 'PATCH') Object.assign(issue, JSON.parse(sent) as { title?: string }, { updated_at: new Date().toISOString() })
        return send(200, issueJson())
      }
      return send(404, {})
      }, req.method === 'GET' && route === `/repos/${REPO}/issues/1` ? readDelayMs : 0),
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  mockBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-github-write-e2e-'))
  fs.writeFileSync(path.join(userData, 'github-config.json'), JSON.stringify({ clientId: 'e2e-client-id' }))
  ;({ app, page, base } = await launchApp(userData, env()))
  // Refuses to go on unless the app will really use the mock.
  const dirs = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), temp: a.getPath('temp') }))
  const decision = decideMockBase({ env: { ...env(), GG_USER_DATA: userData }, userDataDir: fs.realpathSync.native(dirs.userData), tempDir: fs.realpathSync.native(dirs.temp) })
  expect(decision, 'the mock must be accepted before any GitHub call').toEqual({ base: mockBase })

  await expect.poll(async () => getJson('/git/github/status'), { timeout: 60_000 }).toMatchObject({ available: true, configured: true })
  expect(await post('sign-in')).toMatchObject({ userCode: 'TEST-0000' })
  await expect.poll(async () => (await post('sign-in-poll')).status, { timeout: 30_000, intervals: [1200] }).toBe('authorized')
  const projects = (await getJson('/api/projects?limit=1&depth=0&sort=id')) as { docs: { id: number }[] }
  projectId = projects.docs[0]!.id

  await page.goto(`${base}/settings`)
  const section = page.getByTestId('tgh-settings')
  await section.scrollIntoViewIfNeeded()
  await section.getByTestId('tgh-connect').click()
  await section.getByRole('checkbox', { name: REPO }).check()
  await section.getByTestId('tgh-repos-save').click()
  await expect(section.getByTestId('tgh-connected-repo')).toHaveText(REPO)
  await section.getByTestId('tgh-sync-now').click()
  await expect(section.getByTestId('tgh-msg-ok')).toContainText('Synced:')
  const conns = (await getJson(`/runtime/task-connections?project=${projectId}`)) as { connections: { id: number }[] }
  connectionId = conns.connections[0]!.id

  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Local walk cycle' })
  taskId = Number((made.body.doc as { id: number }).id)
  const linked = await postJson(page, `/runtime/tasks/${taskId}/link`, { connection: connectionId, ref: '#1', dryRun: false })
  expect(linked.status).toBe(200)
  expect(writes, 'nothing but reads so far').toEqual([])
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  server?.close()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('turning edits on opens main’s grant window, and a mouse click on Allow grants', async () => {
  // GameGrid set to dark: main's window takes that one word from the app page.
  await page.evaluate(() => document.documentElement.setAttribute('data-mantine-color-scheme', 'dark'))
  const win = await openWindow('PATCH', `/runtime/task-connections/${connectionId}`, { edits: true })
  await expect(win.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark')
  await expect(win.locator('body')).toContainText(REPO)
  await expect(win.locator('body')).toContainText('PUBLIC')
  await expect(win.locator('body')).toContainText('Sends as @e2e-user')
  await expect(win.getByRole('button', { name: 'Cancel' })).toBeFocused()
  // Sized to its content: no large empty area above the buttons.
  const gap = () => win.evaluate(() => document.querySelector('footer')!.getBoundingClientRect().top - document.querySelector('main')!.lastElementChild!.getBoundingClientRect().bottom)
  await expect.poll(gap, { timeout: 10_000 }).toBeLessThan(120)
  // ...and not cut short either: nothing to scroll.
  expect(await win.evaluate(() => { const m = document.querySelector('main')!; return m.scrollHeight - m.clientHeight })).toBe(0)
  await shoot(win, 'grant-window')
  await win.getByRole('button', { name: 'Allow' }).click()
  expect((await answer()).body).toMatchObject({ edits: { on: true, granted: true } })
  expect(writes).toEqual([])
})

test('Tab to Send and then Enter sends exactly what the window showed', async () => {
  // Anything but light or dark from the page leaves the system theme.
  await page.evaluate(() => document.documentElement.setAttribute('data-mantine-color-scheme', 'dark; x'))
  const win = await saveTitle('Walk cycle stutters on frame 12')
  await expect(win.locator('html')).not.toHaveAttribute('data-mantine-color-scheme', /.*/)
  await expect(win.locator('body')).toContainText('Issue #1 (open)')
  await expect(win.locator('pre').first()).toHaveText('Walk cycle stutters on frame 12')
  await expect(win.locator('body')).toContainText('This issue is new to GameGrid')
  await shoot(win, 'write-window')
  await win.bringToFront()
  // Main takes a key only while its window has the system's focus (a toast or another app can take it): fail here, by name,
  // not 5 minutes later with a window nobody answers.
  const focused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow())?.isFocused() ?? false)
  await expect.poll(focused, { message: 'main’s Send window has the system’s focus', timeout: 15_000 }).toBe(true)
  await win.waitForTimeout(1300)
  await win.keyboard.press('Tab')
  const send = win.getByRole('button', { name: 'Send' })
  await expect(send).toBeFocused()
  // Tab starts the second again: Enter counts once Send says it is ready, not after a guessed time.
  await expect(send).toHaveAttribute('aria-disabled', 'false', { timeout: 15_000 })
  await expect.poll(focused, { message: 'main’s Send window still has the system’s focus', timeout: 5000 }).toBe(true)
  await win.waitForTimeout(100)
  await win.keyboard.press('Enter')
  expect((await answer()).body).toMatchObject({ kind: 'sent' })
  expect(patches()).toEqual([{ method: 'PATCH', path: `/repos/${REPO}/issues/1`, body: '{"title":"Walk cycle stutters on frame 12"}' }])
})

test('a mouse click on Send sends', async () => {
  const win = await saveTitle('Walk cycle fixed')
  await win.getByRole('button', { name: 'Send' }).click()
  expect((await answer()).body).toMatchObject({ kind: 'sent' })
  expect(patches()).toHaveLength(2)
  expect(issue.title).toBe('Walk cycle fixed')
})

test('Tab and Space typed straight away send nothing, and Escape cancels', async () => {
  const win = await saveTitle('Typed past the window')
  await win.waitForTimeout(1300)
  await win.keyboard.press('Tab')
  await win.keyboard.press('Space')
  await win.waitForTimeout(500)
  expect(patches()).toHaveLength(2)
  expect(win.isClosed()).toBe(false)
  await win.keyboard.press('Escape').catch(() => undefined)
  expect((await answer()).body).toMatchObject({ kind: 'not-sent', reason: 'cancelled' })
  expect(patches()).toHaveLength(2)
})

test('without a click or key in the app just before, no window opens', async () => {
  await editTitle('From a timer')
  await page.waitForTimeout(2500)
  const windows = app.windows().length
  await start('POST', `/runtime/tasks/${taskId}/github/send`, {})
  expect((await answer()).body).toMatchObject({ kind: 'not-sent', reason: 'no-input' })
  expect(app.windows()).toHaveLength(windows)
  expect(patches()).toHaveLength(2)
})

/** What the Send or Create click does first in the page: arm main, before its own save and the server's reads. */
const arm = () => page.evaluate(() => (window as unknown as { gamegrid: { armGithubSend(): Promise<unknown> } }).gamegrid.armGithubSend())

test('a linked Send whose reads of GitHub take 3 s: unarmed, it is "no-input" and no window opens', async () => {
  await editTitle('Slow reads, not armed')
  readDelayMs = 3000
  try {
    await page.bringToFront()
    await page.mouse.click(700, 8)
    const windows = app.windows().length
    await start('POST', `/runtime/tasks/${taskId}/github/send`, {})
    expect((await answer()).body).toMatchObject({ kind: 'not-sent', reason: 'no-input' })
    expect(app.windows()).toHaveLength(windows)
  } finally {
    readDelayMs = 0
  }
})

test('a linked Send whose reads of GitHub take 3 s: the click armed main, so the window opens and Send sends', async () => {
  // The title edited above is still unsent: this Send carries it.
  const before = patches().length
  readDelayMs = 3000
  try {
    await page.bringToFront()
    await page.mouse.click(700, 8)
    expect(await arm()).toEqual({ ok: true })
    const opened = app.waitForEvent('window', { timeout: 60_000 })
    await start('POST', `/runtime/tasks/${taskId}/github/send`, {})
    const win = await opened
    await win.getByRole('button', { name: 'Cancel' }).waitFor()
    await win.bringToFront()
    await win.getByRole('button', { name: 'Send' }).click()
    expect((await answer()).body).toMatchObject({ kind: 'sent' })
  } finally {
    readDelayMs = 0
  }
  expect(patches()).toHaveLength(before + 1)
  expect(issue.title).toBe('Slow reads, not armed')
})

test('Create on GitHub: the page’s 3 s of work after the click still opens the window when the click armed main', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Create me on GitHub' })
  const id = Number((made.body.doc as { id: number }).id)
  await page.bringToFront()
  await page.mouse.click(700, 8)
  expect(await arm()).toEqual({ ok: true })
  await page.waitForTimeout(3000) // the page's own save, the server's work
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await start('POST', `/runtime/tasks/${id}/github/send`, { repo: REPO })
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  await win.bringToFront()
  await expect(win.locator('body')).toContainText('New issue')
  await win.getByRole('button', { name: 'Send' }).click()
  expect((await answer()).body).not.toMatchObject({ kind: 'not-sent' })
  expect(writes.some((w) => w.method === 'POST' && w.path === `/repos/${REPO}/issues`)).toBe(true)
  expect(created?.title).toBe('Create me on GitHub')
})
