/**
 * The rest of GitHub issue writes end to end in the PACKAGED app, against a mock GitHub on loopback
 * (never the real one): create, description, state, labels, assignees, and the conflict prompt's two
 * cases. The title, main's window input rules and the grant are github-write.e2e.spec.ts (the Czar's).
 * Each write goes through Task Tracking's routes, the IPC, main's writer and its window; a person's
 * Send is a Playwright click there.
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

const ACCESS = 'e2e-fields-access-4c1a'
const REPO = 'e2e-org/fields'
const REPO_ID = 902
const WEB = ['https://github', 'com'].join('.')

type MockIssue = { number: number; title: string; body: string; state: 'open' | 'closed'; state_reason: string | null; labels: string[]; assignees: string[]; updated_at: string }
const issues: MockIssue[] = [{ number: 1, title: 'Jump feels floaty', body: 'Gravity is too low.', state: 'open', state_reason: null, labels: ['bug'], assignees: [], updated_at: '2026-11-20T10:00:00Z' }]
const REPO_LABELS = ['bug', 'feel']
const ASSIGNABLE = ['e2e-user']
const issueJson = (i: MockIssue) => ({
  node_id: `I_${REPO_ID}_${i.number}`,
  number: i.number,
  title: i.title,
  body: i.body,
  state: i.state,
  state_reason: i.state_reason,
  locked: false,
  labels: i.labels.map((name) => ({ name })),
  assignees: i.assignees.map((login) => ({ login })),
  milestone: null,
  html_url: `${WEB}/${REPO}/issues/${i.number}`,
  updated_at: i.updated_at,
})
const repoJson = { id: REPO_ID, full_name: REPO, visibility: 'private', private: true, permissions: { push: true }, owner: { type: 'Organization' } }

let server: http.Server
let mockBase: string
/** Every request that could change something. */
const writes: { method: string; path: string; body: string }[] = []
/** Every request to the mock, timed: printed when a test fails. */
const seen: string[] = []
/** The next write answers nothing: the connection drops after GitHub has applied it. */
let dropNext = false
/** GitHub can't be reached: every connection to the mock drops. */
let offline = false
let userData: string
let app: ElectronApplication
let page: Page
let base: string
let projectId: number
let taskId: number
let connectionId: number

const env = () => ({ GG_E2E: '1', GG_GITHUB_MOCK_BASE: mockBase, GG_GITHUB_CLIENT_ID: '' })
const post = (action: string) => page.evaluate(async (a) => (await (await fetch(`/git/github/${a}`, { method: 'POST' })).json()) as Record<string, unknown>, action)
const getJson = (url: string) => page.evaluate(async (u) => (await (await fetch(u, { cache: 'no-store' })).json()) as Record<string, unknown>, url)

async function start(method: string, url: string, body: unknown): Promise<void> {
  await page.evaluate(
    ({ method, url, body }) => {
      ;(window as unknown as { __gg: Promise<unknown> }).__gg = fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }))
    },
    { method, url, body },
  )
}
const answer = () => page.evaluate(() => (window as unknown as { __gg: Promise<{ status: number; body: Record<string, unknown> }> }).__gg)

/** A real click on the app window, then the request it asks for (a write must follow real input). */
async function clickThenStart(method: string, url: string, body: unknown): Promise<void> {
  await page.bringToFront()
  await page.mouse.click(700, 8)
  await start(method, url, body)
}

/** Starts a write and resolves with main's window once its buttons are there. */
async function openWindow(method: string, url: string, body: unknown): Promise<Page> {
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await clickThenStart(method, url, body)
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  // Windows may not give a new window the system's focus, and Send stays inactive without it: ask for it.
  await win.bringToFront()
  return win
}

/**
 * Clicks Send (or Allow) in main's window. Main takes it only while that window has the system's focus
 * and has had it for a moment, as for a person. (So this spec never runs beside another app: areas.json
 * keeps it out of twoWorkers.) A window that hasn't got the focus fails here, by name, never as a hang.
 */
async function press(win: Page, name: 'Send' | 'Allow'): Promise<void> {
  const focused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow())?.isFocused() ?? false)
  await expect.poll(focused, { message: `main's ${name} window has the system's focus`, timeout: 15_000 }).toBe(true)
  const button = win.getByRole('button', { name, exact: true })
  await expect(button).toHaveAttribute('aria-disabled', 'false', { timeout: 15_000 })
  await button.click()
}

/** Opens main's window for one edit, clicks Send, and returns the route's answer. */
async function send(url: string, body: unknown): Promise<Record<string, unknown>> {
  const win = await openWindow('POST', url, body)
  await press(win, 'Send')
  const got = (await answer()).body
  // What a failure needs to say: the reason, not only that it wasn't saved.
  if (got.kind !== 'saved') console.log(`[github-write-fields] ${url}: ${JSON.stringify(got)}`)
  return got
}

type Began = { title: string; body: string; state: { state: 'open' | 'closed'; stateReason: string | null }; labels: string[]; assignees: string[] }
const began = async (): Promise<Began> => ((await getJson(`/runtime/tasks/${taskId}/github`)) as { writes: { began: Began } }).writes.began
const save = (body: unknown) => send(`/runtime/tasks/${taskId}/github/save`, body)
const changing = () => writes.filter((w) => w.method !== 'GET')

test.beforeAll(async () => {
  test.setTimeout(600_000)
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = url.pathname
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      if (offline) {
        req.socket.destroy()
        return
      }
      const sent = Buffer.concat(chunks).toString('utf8')
      seen.push(`${new Date().toISOString()} ${req.method} ${route}${offline ? ' (offline)' : ''}${dropNext && req.method !== 'GET' ? ' (drop)' : ''}`)
      const send = (code: number, body: unknown) => {
        if (req.method !== 'GET' && dropNext) {
          // GitHub applied it, then the answer was lost.
          dropNext = false
          req.socket.destroy()
          return
        }
        res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      }
      if (route === '/login/device/code') return send(200, { device_code: 'e2e-device-f1', user_code: 'TEST-0001', verification_uri: `${WEB}/login/device`, expires_in: 900, interval: 1 })
      if (route === '/login/oauth/access_token') return send(200, { access_token: ACCESS, refresh_token: 'e2e-refresh-f1', expires_in: 28800 })
      if (req.method !== 'GET') writes.push({ method: req.method ?? '', path: route, body: sent })
      if (req.headers.authorization !== `Bearer ${ACCESS}`) return send(401, {})
      if (route === '/user') return send(200, { login: 'e2e-user', id: 42 })
      if (route === '/user/installations') return send(200, { total_count: 1, installations: [{ id: 7, account: { login: 'e2e-org' }, permissions: { issues: 'write' } }] })
      if (route === '/user/installations/7/repositories') return send(200, { total_count: 1, repositories: [{ id: REPO_ID, full_name: REPO }] })
      if (route === `/repositories/${REPO_ID}` || route === `/repos/${REPO}`) return send(200, repoJson)
      if (route === `/repos/${REPO}/labels`) return send(200, REPO_LABELS.map((name) => ({ name })))
      if (route === `/repos/${REPO}/assignees`) return send(200, ASSIGNABLE.map((login) => ({ login })))
      if (route === `/repos/${REPO}/issues`) {
        if (req.method === 'POST') {
          const a = JSON.parse(sent) as { title: string; body: string; labels?: string[]; assignees?: string[] }
          const made: MockIssue = { number: issues.length + 1, title: a.title, body: a.body, state: 'open', state_reason: null, labels: a.labels ?? [], assignees: a.assignees ?? [], updated_at: new Date().toISOString() }
          issues.push(made)
          return send(201, issueJson(made))
        }
        return send(200, issues.map(issueJson))
      }
      const m = new RegExp(`^/repos/${REPO}/issues/(\\d+)(/labels(?:/(.+))?|/assignees)?$`).exec(route)
      const i = m ? issues.find((x) => x.number === Number(m[1])) : undefined
      if (!m || !i) return send(404, {})
      const touch = () => (i.updated_at = new Date().toISOString())
      if (!m[2]) {
        if (req.method === 'PATCH') {
          Object.assign(i, JSON.parse(sent) as Partial<MockIssue>)
          touch()
        }
        return send(200, issueJson(i))
      }
      if (m[2] === '/labels' && req.method === 'POST') {
        for (const l of (JSON.parse(sent) as { labels: string[] }).labels) if (!i.labels.includes(l)) i.labels.push(l)
        touch()
        return send(200, i.labels.map((name) => ({ name })))
      }
      if (m[3] && req.method === 'DELETE') {
        i.labels = i.labels.filter((l) => l !== decodeURIComponent(m[3]!))
        touch()
        return send(200, i.labels.map((name) => ({ name })))
      }
      if (m[2] === '/assignees') {
        const logins = (JSON.parse(sent || '{}') as { assignees?: string[] }).assignees ?? []
        if (req.method === 'POST') i.assignees = [...new Set([...i.assignees, ...logins])]
        if (req.method === 'DELETE') i.assignees = i.assignees.filter((l) => !logins.includes(l))
        touch()
        return send(req.method === 'POST' ? 201 : 200, issueJson(i))
      }
      return send(404, {})
    })
  })
  // Idle connections stay open well past the client's own keep-alive, as GitHub's do: with Node's 5 s
  // default the mock could close a socket just as main reuses it, and a write then fails or hangs.
  server.keepAliveTimeout = 120_000
  server.headersTimeout = 125_000
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  mockBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-github-fields-e2e-'))
  fs.writeFileSync(path.join(userData, 'github-config.json'), JSON.stringify({ clientId: 'e2e-client-id' }))
  ;({ app, page, base } = await launchApp(userData, env()))
  const dirs = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), temp: a.getPath('temp') }))
  const decision = decideMockBase({ env: { ...env(), GG_USER_DATA: userData }, userDataDir: fs.realpathSync.native(dirs.userData), tempDir: fs.realpathSync.native(dirs.temp) })
  expect(decision, 'the mock must be accepted before any GitHub call').toEqual({ base: mockBase })

  await expect.poll(async () => getJson('/git/github/status'), { timeout: 60_000 }).toMatchObject({ available: true, configured: true })
  expect(await post('sign-in')).toMatchObject({ userCode: 'TEST-0001' })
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

  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Local jump' })
  taskId = Number((made.body.doc as { id: number }).id)
  expect((await postJson(page, `/runtime/tasks/${taskId}/link`, { connection: connectionId, ref: '#1', dryRun: false })).status).toBe(200)

  // Edits on: main's grant window, Allow.
  const grant = await openWindow('PATCH', `/runtime/task-connections/${connectionId}`, { edits: true })
  await press(grant, 'Allow')
  expect((await answer()).body).toMatchObject({ edits: { on: true, granted: true } })
  expect(changing(), 'nothing but reads so far').toEqual([])
})

test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return
  // What GitHub was asked, and what main and the server logged, before the temporary folder goes.
  const NL = String.fromCharCode(10)
  console.log(['[github-write-fields] mock requests:', ...seen.slice(-40)].join(NL))
  const logs = path.join(userData, 'logs')
  for (const f of fs.existsSync(logs) ? fs.readdirSync(logs) : []) {
    console.log([`[github-write-fields] ${f}:`, ...fs.readFileSync(path.join(logs, f), 'utf8').split(NL).slice(-60)].join(NL))
  }
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  server?.close()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('the setup check reads the App’s Issues permission, the repo’s visibility and push access', async () => {
  expect(await getJson(`/runtime/task-connections/${connectionId}/check`)).toMatchObject({ issuesWrite: true, repos: [{ fullName: REPO, visibility: 'private', push: true }], canWrite: true })
})

test('a description is sent as GameGrid’s Markdown, and the task follows what GitHub holds', async () => {
  const b = await began()
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Gravity is too low on the moon level.' }] }] }
  expect(await save({ field: 'body', value: doc, began: b.body })).toMatchObject({ kind: 'saved' })
  expect(issues[0]!.body).toBe('Gravity is too low on the moon level.')
  expect(changing().at(-1)).toMatchObject({ method: 'PATCH', path: `/repos/${REPO}/issues/1` })
})

test('state: closed as not planned', async () => {
  const b = await began()
  expect(await save({ field: 'state', value: 'closed', reason: 'not_planned', began: b.state })).toMatchObject({ kind: 'saved' })
  expect(issues[0]).toMatchObject({ state: 'closed', state_reason: 'not_planned' })
})

test('a label is added and removed', async () => {
  expect(await save({ field: 'labels', element: 'feel', present: true, began: false })).toMatchObject({ kind: 'saved' })
  expect(issues[0]!.labels).toEqual(['bug', 'feel'])
  expect(await save({ field: 'labels', element: 'feel', present: false, began: true })).toMatchObject({ kind: 'saved' })
  expect(issues[0]!.labels).toEqual(['bug'])
})

test('the assignable list is read for the repository, and the task page shows the issue with its one Send button', async () => {
  expect(await getJson(`/runtime/task-connections/${connectionId}/assignable?repo=${REPO}`)).toMatchObject({ people: [{ login: 'e2e-user' }], capped: false })
  await page.goto(`${base}/tasks/${taskId}`)
  // One set of fields: no GitHub section with its own inputs, and one floating button to send.
  await expect(page.getByTestId('tgh-issue-link')).toContainText(`${REPO}#1`, { timeout: 30_000 })
  await expect(page.getByTestId('send-dock')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('tw-edit')).toHaveCount(0)

  // The change log reads each write in words, never as raw values.
  const log = page.getByTestId('task-log-row')
  await expect(log.and(page.locator('[data-field="remote:body"]'))).toContainText('Saved the description to GitHub')
  for (const row of await log.and(page.locator('[data-field^="remote"]')).all()) await expect(row).not.toContainText('{"')
})

test('the task page: an edit is kept on the task, counted on the one Send button, and sent in one confirmation', async () => {
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText('Up to date', { timeout: 30_000 })
  const before = changing().length
  const title = `${issues[0]!.title} (edited on the page)`

  // The edit is saved on the task by itself, and nothing goes to GitHub.
  await page.getByTestId('task-title').fill(title)
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  await expect(button).toContainText('1 change')
  await expect(page.getByTestId('note-title')).toContainText('Changed here')
  expect(changing()).toHaveLength(before)

  // Send opens main's one window; its Send is what sends.
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await page.bringToFront()
  await page.mouse.click(700, 8)
  await button.click()
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  await win.bringToFront()
  await press(win, 'Send')
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  expect(issues[0]!.title).toBe(title)
  await expect(page.getByTestId('note-title')).toHaveCount(0)
})

test('a conflict at GameGrid’s own read: both values, no window, nothing sent', async () => {
  const b = await began()
  issues[0]!.title = 'Jump feels floaty on ice'
  issues[0]!.updated_at = new Date().toISOString()
  const windows = app.windows().length
  const before = changing().length
  await clickThenStart('POST', `/runtime/tasks/${taskId}/github/save`, { field: 'title', value: 'Jump feels heavy', began: b.title })
  expect((await answer()).body).toMatchObject({ kind: 'conflict', field: 'title', mine: { kind: 'text', text: 'Jump feels heavy' }, github: { kind: 'text', text: 'Jump feels floaty on ice' } })
  expect(app.windows()).toHaveLength(windows)
  expect(changing()).toHaveLength(before)
})

test('a conflict while main’s window is open: main’s last read refuses it, nothing sent', async () => {
  // Edited from GitHub's value the last prompt showed (as Send mine does), so GameGrid's own read agrees.
  const seen = issues[0]!.title
  const before = changing().length
  const win = await openWindow('POST', `/runtime/tasks/${taskId}/github/save`, { field: 'title', value: 'Jump feels heavy', began: seen })
  issues[0]!.title = 'Changed while the window was open'
  issues[0]!.updated_at = new Date().toISOString()
  await press(win, 'Send')
  expect((await answer()).body).toMatchObject({ kind: 'conflict', github: { kind: 'text', text: 'Changed while the window was open' } })
  expect(changing()).toHaveLength(before)
})

test('Use GitHub’s keeps the person’s value in the change log, and the task takes GitHub’s', async () => {
  const r = await postJson(page, `/runtime/tasks/${taskId}/github/use-github`, { field: 'title', mine: { kind: 'text', text: 'Jump feels heavy' } })
  expect(r.body).toMatchObject({ kind: 'saved' })
  const task = (await getJson(`/api/tasks/${taskId}?depth=0`)) as { title: string }
  expect(task.title).toBe('Changed while the window was open')
})

test('offline: a save is refused at once, with no window and nothing sent; online again, it saves', async () => {
  const b = await began()
  const before = changing().length
  const windows = app.windows().length
  offline = true
  try {
    await clickThenStart('POST', `/runtime/tasks/${taskId}/github/save`, { field: 'title', value: 'Jump feels heavy', began: b.title })
    expect((await answer()).body).toEqual({ kind: 'not-sent', reason: 'offline' })
  } finally {
    offline = false
  }
  expect(app.windows()).toHaveLength(windows)
  expect(changing()).toHaveLength(before)
  expect(await save({ field: 'title', value: 'Jump feels heavy', began: b.title })).toMatchObject({ kind: 'saved' })
  expect(issues[0]!.title).toBe('Jump feels heavy')
})

test('a task is created on GitHub and linked; a create whose answer is lost warns before it can be made again', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Wall jump' })
  const fresh = Number((made.body.doc as { id: number }).id)
  expect(await send(`/runtime/tasks/${fresh}/github/create`, { repo: REPO })).toMatchObject({ kind: 'saved', issue: { number: 2, url: `${WEB}/${REPO}/issues/2` } })
  expect(((await getJson(`/runtime/tasks/${fresh}/github`)) as { item: { number: number } | null }).item).toMatchObject({ number: 2 })

  const lost = Number(((await postJson(page, '/api/tasks', { project: projectId, title: 'Ledge grab' })).body.doc as { id: number }).id)
  dropNext = true
  expect(await send(`/runtime/tasks/${lost}/github/create`, { repo: REPO })).toMatchObject({ kind: 'unknown', create: { issuesUrl: `${WEB}/${REPO}/issues` } })
  expect(issues).toHaveLength(3) // it did land
  // The next Create of that task warns, and opens no window.
  const windows = app.windows().length
  await clickThenStart('POST', `/runtime/tasks/${lost}/github/create`, { repo: REPO })
  expect((await answer()).body).toMatchObject({ kind: 'unknown', create: { issuesUrl: `${WEB}/${REPO}/issues` } })
  expect(app.windows()).toHaveLength(windows)
  expect(issues).toHaveLength(3)
})
