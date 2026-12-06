/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md) end to end in the PACKAGED app, against
 * a mock GitHub on loopback (never the real one): a linked task is edited with the task's own saves,
 * its changes are pending, and one Send carries them all in ONE confirmation in main's window, a label
 * GitHub makes and a milestone included. A conflict is held for the person, and offline sends nothing.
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

const ACCESS = 'e2e-hybrid-access-7d2e'
const REPO = 'e2e-org/hybrid'
const REPO_ID = 903
const WEB = ['https://github', 'com'].join('.')

type MockIssue = { number: number; title: string; body: string; state: 'open' | 'closed'; state_reason: string | null; labels: string[]; assignees: string[]; milestone: string | null; status: string; updated_at: string }
type MockComment = { id: number; issueNumber: number; body: string; user: { id: number; login: string }; created_at: string; updated_at: string }
const issues: MockIssue[] = [{ number: 1, title: 'Jump feels floaty', body: 'Gravity is too low.', state: 'open', state_reason: null, labels: ['bug'], assignees: [], milestone: null, status: 'Todo', updated_at: '2026-11-20T10:00:00Z' }]
const mockComments: MockComment[] = []
const REPO_LABELS = ['bug', 'feel']
type MockMilestone = { number: number; title: string; description: string | null; due_on: string | null; state: 'open' | 'closed' }
const MILESTONES: MockMilestone[] = [{ number: 1, title: 'Alpha', description: null, due_on: null, state: 'open' }]
const ASSIGNABLE = ['e2e-user']
const CATEGORY: Record<string, string> = { Backlog: 'backlog', Todo: 'planned', 'In progress': 'started', 'In review': 'started', Done: 'completed', 'Not planned': 'not_planned' }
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
  // As GitHub has it: a number and a title (main's writer reads both).
  milestone: i.milestone ? { number: MILESTONES.find((m) => m.title === i.milestone)?.number ?? 1, title: i.milestone } : null,
  html_url: `${WEB}/${REPO}/issues/${i.number}`,
  status: { id: 1, name: i.status, category: CATEGORY[i.status] },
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
/** GitHub answers a status change and doesn't make it. */
let statusIgnored = false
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
  const asked = new Date().toISOString()
  await clickThenStart(method, url, body)
  // A route that answers without asking main fails here with its answer, never as a bare 60 s wait for a window.
  const early = answer().then((a) => {
    throw new Error(`${method} ${url} answered without main's window: ${JSON.stringify(a)}`)
  })
  early.catch(() => undefined)
  const win = await Promise.race([opened, early]).catch((e: unknown) => {
    throw new Error(`${e instanceof Error ? e.message : String(e)} (asked ${asked}, now ${new Date().toISOString()})`)
  })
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
  // Playwright tells a page it has focus before its window really does, so the page can show the button
  // ready a few milliseconds before main's own second is over (measured: 2 to 38 ms to spare). Main ignores a
  // click that comes too early, and the window stays: press again, as a person would. A press main takes
  // closes the window at once.
  await expect(async () => {
    if (!win.isClosed()) await button.click({ timeout: 1000 })
    await expect.poll(() => win.isClosed(), { timeout: 1000 }).toBe(true)
  }).toPass({ timeout: 10_000 })
}

/** Opens main's window for one edit, clicks Send, and returns the route's answer. */
async function send(url: string, body: unknown): Promise<Record<string, unknown>> {
  const win = await openWindow('POST', url, body)
  await press(win, 'Send')
  const got = (await answer()).body
  // What a failure needs to say: the reason, not only that it wasn't saved.
  if (got.kind !== 'saved' && got.kind !== 'sent') console.log(`[github-hybrid] ${url}: ${JSON.stringify(got)}`)
  return got
}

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
      if (route === `/repos/${REPO}/milestones`) {
        if (req.method === 'POST') {
          const b = JSON.parse(sent || '{}') as { title?: string; description?: string | null; due_on?: string | null; state?: 'open' | 'closed' }
          const made: MockMilestone = {
            number: Math.max(0, ...MILESTONES.map((m) => m.number)) + 1,
            title: String(b.title ?? ''),
            description: b.description === undefined ? null : b.description,
            due_on: b.due_on === undefined ? null : b.due_on,
            state: b.state === 'closed' ? 'closed' : 'open',
          }
          MILESTONES.push(made)
          return send(201, made)
        }
        return send(200, MILESTONES)
      }
      const singleMilestone = new RegExp(`^/repos/${REPO}/milestones/(\\d+)$`).exec(route)
      if (singleMilestone) {
        const mNum = Number(singleMilestone[1])
        const mIdx = MILESTONES.findIndex((m) => m.number === mNum)
        if (mIdx === -1) return send(404, {})
        const ms = MILESTONES[mIdx]!
        if (req.method === 'GET') return send(200, ms)
        if (req.method === 'PATCH') {
          const b = JSON.parse(sent || '{}') as Partial<MockMilestone>
          if (b.title !== undefined) ms.title = String(b.title)
          if (b.description !== undefined) ms.description = b.description
          if (b.due_on !== undefined) ms.due_on = b.due_on
          if (b.state === 'open' || b.state === 'closed') ms.state = b.state
          return send(200, ms)
        }
        if (req.method === 'DELETE') {
          MILESTONES.splice(mIdx, 1)
          res.writeHead(204).end()
          return
        }
        return send(404, {})
      }
      if (route === `/repos/${REPO}/issues`) {
        if (req.method === 'POST') {
          const a = JSON.parse(sent) as { title: string; body: string; labels?: string[]; assignees?: string[]; status?: string }
          const made: MockIssue = { number: issues.length + 1, title: a.title, body: a.body, state: 'open', state_reason: null, labels: a.labels ?? [], assignees: a.assignees ?? [], milestone: null, status: a.status ?? 'Backlog', updated_at: new Date().toISOString() }
          issues.push(made)
          return send(201, issueJson(made))
        }
        return send(200, issues.map(issueJson))
      }
      const commentJson = (c: MockComment) => ({
        id: c.id,
        body: c.body,
        user: c.user,
        issue_url: `https://api.github.com/repos/${REPO}/issues/${c.issueNumber}`,
        html_url: `${WEB}/${REPO}/issues/${c.issueNumber}#issuecomment-${c.id}`,
        created_at: c.created_at,
        updated_at: c.updated_at,
      })
      if (route === `/repos/${REPO}/issues/comments` && req.method === 'GET') {
        const since = url.searchParams.get('since')
        return send(200, mockComments.filter((c) => !since || c.updated_at >= since).map(commentJson))
      }
      const singleComment = new RegExp(`^/repos/${REPO}/issues/comments/(\\d+)$`).exec(route)
      if (singleComment) {
        const cid = Number(singleComment[1])
        const idx = mockComments.findIndex((c) => c.id === cid)
        if (idx === -1) return send(404, {})
        const c = mockComments[idx]!
        if (req.method === 'GET') return send(200, commentJson(c))
        if (req.method === 'PATCH') {
          c.body = String((JSON.parse(sent || '{}') as { body?: string }).body ?? '')
          c.updated_at = new Date().toISOString()
          return send(200, commentJson(c))
        }
        if (req.method === 'DELETE') {
          mockComments.splice(idx, 1)
          res.writeHead(204).end()
          return
        }
        return send(404, {})
      }
      const issueComments = new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`).exec(route)
      if (issueComments) {
        const num = Number(issueComments[1])
        if (!issues.some((x) => x.number === num)) return send(404, {})
        if (req.method === 'GET') return send(200, mockComments.filter((c) => c.issueNumber === num).map(commentJson))
        if (req.method === 'POST') {
          const now = new Date().toISOString()
          const made: MockComment = {
            id: Math.max(500, ...mockComments.map((c) => c.id)) + 1,
            issueNumber: num,
            body: String((JSON.parse(sent || '{}') as { body?: string }).body ?? ''),
            user: { id: 42, login: 'e2e-user' },
            created_at: now,
            updated_at: now,
          }
          mockComments.push(made)
          return send(201, commentJson(made))
        }
        return send(404, {})
      }
      if (new RegExp(`^/repos/${REPO}/issues/(\\d+)/events$`).test(route) && req.method === 'GET') {
        return send(200, [])
      }
      const m = new RegExp(`^/repos/${REPO}/issues/(\\d+)(/labels(?:/(.+))?|/assignees)?$`).exec(route)
      const i = m ? issues.find((x) => x.number === Number(m[1])) : undefined
      if (!m || !i) return send(404, {})
      const touch = () => (i.updated_at = new Date().toISOString())
      if (!m[2]) {
        if (req.method === 'PATCH') {
          const { milestone, status, ...rest } = JSON.parse(sent) as Partial<MockIssue> & { milestone?: number | null }
          Object.assign(i, rest)
          // As GitHub: a close has the status of its reason, a reopen starts at Backlog.
          if (rest.state) i.status = rest.state === 'open' ? 'Backlog' : rest.state_reason === 'not_planned' ? 'Not planned' : 'Done'
          if (status && !statusIgnored) i.status = status
          if (milestone !== undefined) i.milestone = milestone === null ? null : (MILESTONES.find((x) => x.number === milestone)?.title ?? null)
          touch()
        }
        return send(200, issueJson(i))
      }
      if (m[2] === '/labels' && req.method === 'POST') {
        for (const l of (JSON.parse(sent) as { labels: string[] }).labels) {
          // GitHub makes a label the repository lacks.
          if (!REPO_LABELS.some((x) => x.toLowerCase() === l.toLowerCase())) REPO_LABELS.push(l)
          if (!i.labels.includes(l)) i.labels.push(l)
        }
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
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-github-hybrid-e2e-'))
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
  console.log(['[github-hybrid] mock requests:', ...seen.slice(-40)].join(NL))
  const logs = path.join(userData, 'logs')
  for (const f of fs.existsSync(logs) ? fs.readdirSync(logs) : []) {
    console.log([`[github-hybrid] ${f}:`, ...fs.readFileSync(path.join(logs, f), 'utf8').split(NL).slice(-60)].join(NL))
  }
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  server?.close()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})


type SyncView = { pending: string[]; conflicts: string[]; fields: Record<string, { local: unknown; remote: unknown; state: string; note?: string }> }
const view = async () => ((await getJson(`/runtime/tasks/${taskId}/github`)) as { sync: SyncView }).sync
/** The task's own save, as the page makes it (online or offline). */
const patchTask = (data: Record<string, unknown>) =>
  page.evaluate(
    async ({ id, data }) => (await fetch(`/api/tasks/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })).status,
    { id: taskId, data },
  )
const sendUrl = () => `/runtime/tasks/${taskId}/github/send`

test('a linked task is edited with its own saves; its changes are pending, and GitHub is untouched', async () => {
  expect(await patchTask({ title: 'Jump feels heavy' })).toBe(200)
  const v = await view()
  expect(v.pending).toEqual(['title'])
  expect(v.fields.title).toMatchObject({ local: 'Jump feels heavy', remote: 'Jump feels floaty', state: 'changed' })
  expect(changing()).toEqual([])
})

/**
 * Opens the confirmation by pressing the page's Send button, and presses Send in it (a real click, as a
 * person's). `attempts` above 1 presses again when no window came, as a person does after "Offline": the
 * first request after an outage can meet a connection that died with it.
 */
async function pressSendOnPage(attempts = 1): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const opened = app.waitForEvent('window', { timeout: attempts > 1 ? 15_000 : 60_000 }).catch((e) => (attempt === attempts ? Promise.reject(e) : null))
    await page.bringToFront()
    await page.mouse.click(700, 8)
    await page.getByTestId('send-button').click()
    const win = await opened
    if (!win) continue
    await win.getByRole('button', { name: 'Cancel' }).waitFor()
    await win.bringToFront()
    await press(win, 'Send')
    return
  }
}

/** The page tests send the title; the next test needs it unsent again, as the first test left it. */
async function leaveTitleUnsent(): Promise<void> {
  expect(await patchTask({ title: 'Jump feels heavy' })).toBe(200)
}

test('one Send: title, done, a new label and a milestone in ONE confirmation; GitHub holds them, and nothing is left', async () => {
  const label = await postJson(page, '/api/task-labels', { project: projectId, name: 'needs-art' })
  const alpha = ((await getJson(`/api/milestones?where[project][equals]=${projectId}&where[title][equals]=Alpha&depth=0`)) as { docs: { id: number }[] }).docs[0]!
  const bug = ((await getJson(`/api/task-labels?where[project][equals]=${projectId}&where[name][equals]=bug&depth=0`)) as { docs: { id: number }[] }).docs[0]!
  expect(await patchTask({ status: 'done', labels: [bug.id, (label.body.doc as { id: number }).id], milestone: alpha.id })).toBe(200)
  expect((await view()).pending).toEqual(['title', 'status', 'labels', 'milestone'])
  const windows = app.windows().length
  expect(await send(sendUrl(), {})).toMatchObject({ kind: 'sent', sent: ['title', 'status', 'labels', 'milestone'], held: [] })
  expect(app.windows().length).toBeLessThanOrEqual(windows) // the one window is gone again
  expect(issues[0]).toMatchObject({ title: 'Jump feels heavy', state: 'closed', state_reason: 'completed', milestone: 'Alpha' })
  expect(issues[0]!.labels).toEqual(['bug', 'needs-art'])
  expect(REPO_LABELS).toContain('needs-art')
  expect((await view()).pending).toEqual([])
})

test('changed on both sides: the Send holds the conflict and opens no window; "theirs" takes GitHub’s value', async () => {
  expect(await patchTask({ title: 'Mine' })).toBe(200)
  Object.assign(issues[0]!, { title: 'Theirs', updated_at: new Date().toISOString() })
  const windows = app.windows().length
  const before = changing().length
  await clickThenStart('POST', sendUrl(), {})
  expect((await answer()).body).toEqual({ kind: 'conflict', held: [{ field: 'title', why: 'conflict' }] })
  expect(app.windows()).toHaveLength(windows)
  expect(changing()).toHaveLength(before)
  expect((await view()).fields.title).toMatchObject({ local: 'Mine', remote: 'Theirs', state: 'conflict' })
  expect((await postJson(page, `/runtime/tasks/${taskId}/github/resolve`, { field: 'title', choice: 'theirs' })).body).toEqual({ ok: true })
  expect(((await getJson(`/api/tasks/${taskId}?depth=0`)) as { title: string }).title).toBe('Theirs')
  expect((await view()).conflicts).toEqual([])
})

test('a title conflict beside another change: the window says what stays behind, and only the other change goes', async () => {
  expect(await patchTask({ title: 'Mine again', milestone: null })).toBe(200)
  Object.assign(issues[0]!, { title: 'Theirs again', updated_at: new Date().toISOString() })
  const win = await openWindow('POST', sendUrl(), {})
  await expect(win.getByText('Not sent this time: Title (changed on GitHub too)')).toBeVisible()
  // A field held back is named; its values are not.
  expect(await win.locator('body').innerText()).not.toContain('Mine again')
  await press(win, 'Send')
  expect((await answer()).body).toMatchObject({ kind: 'sent', sent: ['milestone'], held: [{ field: 'title', why: 'conflict' }] })
  expect(issues[0]).toMatchObject({ title: 'Theirs again', milestone: null })
  expect((await postJson(page, `/runtime/tasks/${taskId}/github/resolve`, { field: 'title', choice: 'theirs' })).body).toEqual({ ok: true })
  expect((await view()).pending).toEqual([])
})

test('GitHub’s status: Blocked reopens as In progress with its label; a status GitHub ignores stays one pending change', async () => {
  expect(await patchTask({ status: 'blocked' })).toBe(200)
  expect((await view()).pending).toEqual(['status'])
  expect(await send(sendUrl(), {})).toMatchObject({ kind: 'sent', sent: ['status'], held: [] })
  expect(issues[0]).toMatchObject({ state: 'open', status: 'In progress' })
  expect(issues[0]!.labels).toContain('blocked')
  expect((await view()).pending).toEqual([])

  statusIgnored = true
  try {
    expect(await patchTask({ status: 'in-review' })).toBe(200)
    expect(await send(sendUrl(), {})).toMatchObject({ kind: 'sent', held: [{ field: 'status', why: 'no-status' }] })
  } finally {
    statusIgnored = false
  }
  expect(issues[0]!.status).toBe('In progress')
  expect(issues[0]!.labels).not.toContain('blocked')
  expect((await view()).pending).toEqual(['status'])
  // Nothing sends it again by itself.
  const before = changing().length
  expect((await postJson(page, `/runtime/task-connections/${connectionId}/sync`, {})).status).toBe(200)
  expect(changing()).toHaveLength(before)
  expect(((await getJson(`/api/tasks/${taskId}?depth=0`)) as { status: string }).status).toBe('in-review')
  expect(await send(sendUrl(), {})).toMatchObject({ kind: 'sent', sent: ['status'], held: [] })
  expect(issues[0]!.status).toBe('In review')
  expect((await view()).pending).toEqual([])
  // As the tests after this one expect it.
  expect(await patchTask({ status: 'done' })).toBe(200)
  expect(await send(sendUrl(), {})).toMatchObject({ kind: 'sent' })
})

test('the page: an offline answer leaves Send usable, and the same button sends once the connection is back', async () => {
  expect(await patchTask({ title: 'Jump feels heavy' })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  offline = true
  try {
    await page.bringToFront()
    await page.mouse.click(700, 8)
    await button.click()
    await expect(page.getByTestId('send-notice')).toContainText('Offline: nothing was sent', { timeout: 60_000 })
  } finally {
    offline = false
  }
  // Nothing was sent, and the button is not stuck: it can be pressed again without reloading the page.
  await expect(button).not.toHaveAttribute('aria-disabled', 'true')
  await pressSendOnPage(3)
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  expect(issues[0]!.title).toBe('Jump feels heavy')
})

test('the page: Send first saves what was typed a moment before, so GitHub gets what the screen shows', async () => {
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText('Up to date', { timeout: 30_000 })
  await page.getByTestId('task-title').fill('Typed first')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  // Typed again and sent at once, before the page has saved it by itself.
  await page.getByTestId('task-title').fill('Typed just before Send')
  await pressSendOnPage()
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  expect(issues[0]!.title).toBe('Typed just before Send')
  await leaveTitleUnsent()
})

test('the page: a label ticked and Send pressed at once is saved once, even when the page is slow to be read again, and the window opens at once', async () => {
  await postJson(page, '/api/task-labels', { project: projectId, name: 'ticked-then-sent' })
  expect(await patchTask({ title: 'Label then Send' })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })

  const saves: number[] = []
  const sends: number[] = []
  let clicked = 0
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes('/api/tasks/')) saves.push(Date.now() - clicked)
    if (r.url().includes('/tracker/send') || r.url().includes('/github/send')) sends.push(Date.now() - clicked)
  })
  // The page is read again slowly (a slow disk or a busy computer): the saved change must not look unsaved meanwhile.
  await page.route(/_rsc=/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500))
    await route.continue().catch(() => undefined)
  })
  await page.getByTestId('task-labels').getByLabel('ticked-then-sent').check()
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await page.bringToFront()
  await page.mouse.click(700, 8)
  clicked = Date.now()
  await button.click()
  const win = await opened
  // The change was saved once, and the Send followed the click closely enough for main to count it as the person's.
  await page.waitForTimeout(3000)
  expect(saves).toHaveLength(1)
  expect(sends).toHaveLength(1)
  expect(sends[0]!).toBeLessThan(1500)
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  await win.bringToFront()
  await press(win, 'Send')
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  await page.unroute(/_rsc=/)
  expect(issues[0]!.labels).toContain('ticked-then-sent')
  await leaveTitleUnsent()
})

test('the page: a label made in the Labels box is ticked at once, saved with the task, refused when empty or a copy, and reaches GitHub with the next Send', async () => {
  expect(await patchTask({ title: 'New label on the page' })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  const labels = page.getByTestId('task-labels')
  const message = page.getByTestId('task-label-message')

  await labels.getByTestId('task-label-add').click()
  await expect(message).toHaveText('Give the label a name.')
  await labels.getByTestId('task-label-name').fill('x'.repeat(51))
  await labels.getByTestId('task-label-add').click()
  await expect(message).toContainText('at most 50')

  await labels.getByTestId('task-label-name').fill('made-on-the-page')
  await labels.getByTestId('task-label-name').press('Enter')
  await expect(labels.getByLabel('made-on-the-page')).toBeChecked()
  await expect(message).toContainText('goes to GitHub with the next Send')
  // Saved with the task like any other edit.
  await expect.poll(async () => ((await getJson(`/api/tasks/${taskId}?depth=1`)) as { labels: { name: string }[] }).labels.map((l) => l.name), { timeout: 15_000 }).toContain('made-on-the-page')

  // The same name in another case makes no second label: the existing one is ticked.
  await labels.getByLabel('made-on-the-page').uncheck()
  await labels.getByTestId('task-label-name').fill('MADE-ON-THE-PAGE')
  await labels.getByTestId('task-label-add').click()
  await expect(labels.getByLabel('made-on-the-page')).toBeChecked()
  await expect(message).toContainText('already exists')
  const all = (await getJson(`/api/task-labels?where[project][equals]=${projectId}&limit=0&depth=0`)) as { docs: { name: string }[] }
  expect(all.docs.filter((l) => l.name.toLowerCase() === 'made-on-the-page')).toHaveLength(1)

  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await page.bringToFront()
  await page.mouse.click(700, 8)
  await button.click()
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  await win.bringToFront()
  await press(win, 'Send')
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  expect(issues[0]!.labels).toContain('made-on-the-page')
  await leaveTitleUnsent()
})

test('the page: a label tick made while a new label is still being added is kept', async () => {
  await postJson(page, '/api/task-labels', { project: projectId, name: 'ticked-meanwhile' })
  expect(await patchTask({ title: 'Tick during Add', labels: [] })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  await expect(page.getByTestId('send-button')).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  const labels = page.getByTestId('task-labels')
  await page.route(/\/api\/task-labels$/, async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 2000))
    await route.continue().catch(() => undefined)
  })
  await labels.getByTestId('task-label-name').fill('slow-made')
  await labels.getByTestId('task-label-add').click()
  await labels.getByLabel('ticked-meanwhile').check() // while the POST is still running
  await expect(labels.getByLabel('slow-made')).toBeChecked({ timeout: 15_000 })
  await expect(labels.getByLabel('ticked-meanwhile')).toBeChecked()
  await page.unroute(/\/api\/task-labels$/)
  await expect.poll(async () => ((await getJson(`/api/tasks/${taskId}?depth=1`)) as { labels: { name: string }[] }).labels.map((l) => l.name).sort(), { timeout: 15_000 }).toEqual(['slow-made', 'ticked-meanwhile'])
  await leaveTitleUnsent()
})

test('the page: the notice of a Send that sent nothing goes when something is edited, a long note keeps its dot with the first line, and the floating stack leaves room to scroll', async () => {
  expect(await patchTask({ title: 'Notice then edit' })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })
  await page.waitForTimeout(3000) // no click or key just before: main refuses to ask
  await button.evaluate((el) => (el as HTMLElement).click())
  const notice = page.getByTestId('send-notice')
  await expect(notice).toBeVisible({ timeout: 15_000 })
  await page.getByLabel('Title').first().fill('Notice then edit, edited')
  await expect(notice).toHaveCount(0)

  // The dot of a long note stays beside its first line.
  const gap = await page.evaluate(() => {
    const p = document.createElement('p')
    p.className = 'gg-fnote gg-fnote-changed'
    p.style.width = '260px'
    p.innerHTML = '<span class="gg-fdot"></span><span>Changed here · was: ' + 'a long description with many words '.repeat(12) + ', not sent yet.</span><button type="button" class="gg-linkbtn">Undo</button>'
    document.body.appendChild(p)
    const dot = p.querySelector('.gg-fdot')!.getBoundingClientRect()
    const text = p.querySelectorAll('span')[1]!.getBoundingClientRect()
    p.remove()
    return { dotTop: dot.top, textTop: text.top, textHeight: text.height }
  })
  expect(gap.textHeight).toBeGreaterThan(40) // it did wrap onto several lines
  expect(Math.abs(gap.dotTop - gap.textTop)).toBeLessThan(10)

  // Focus and scrolling keep fields clear of the floating stack: the pane's scroll padding is its height.
  const padding = await page.evaluate(() => {
    let el: HTMLElement | null = document.querySelector('.gg-send-dock')
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement
    return { pad: el ? parseFloat(getComputedStyle(el).scrollPaddingBottom) : 0, dock: document.querySelector('.gg-send-dock')!.getBoundingClientRect().height }
  })
  expect(padding.pad).toBeGreaterThanOrEqual(padding.dock)
  await leaveTitleUnsent()
})

test('the page: a ticked profile with no GitHub user is named under Assignees, with a way to match it', async () => {
  const profiles = (await getJson('/api/profiles?limit=1&depth=0&sort=id')) as { docs: { id: number; name: string }[] }
  const profile = profiles.docs[0]!
  expect(await patchTask({ title: 'Unmatched assignee', assignees: [profile.id] })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  await expect(page.getByTestId('send-button')).toContainText(`Send to ${REPO}`, { timeout: 30_000 }).catch(() => undefined)
  const note = page.getByTestId('note-assignees-unmatched')
  await expect(note).toContainText(`${profile.name} isn’t matched to a GitHub user, so this stays in GameGrid.`, { timeout: 30_000 })
  await expect(note.getByRole('link', { name: 'GitHub users and profiles' })).toHaveAttribute('href', '/settings#h-gh')
  expect(await patchTask({ assignees: [] })).toBe(200)
  await leaveTitleUnsent()
})

test('the page: the save before a Send is slower than the 2 seconds main allows after a click, and the confirmation still opens (the click arms it first)', async () => {
  await postJson(page, '/api/task-labels', { project: projectId, name: 'slow-save' })
  expect(await patchTask({ title: 'Slow save then Send' })).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText(`Send to ${REPO}`, { timeout: 30_000 })

  const saves: number[] = []
  const sends: number[] = []
  let clicked = 0
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().includes('/api/tasks/')) saves.push(Date.now() - clicked)
    if (r.url().includes('/tracker/send') || r.url().includes('/github/send')) sends.push(Date.now() - clicked)
  })
  // Saving the task takes 2.5 s: past main's own 2 s rule for a click, so only the click's permit gets the Send through.
  await page.route(/\/api\/tasks\/\d+$/, async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 2500))
    await route.continue().catch(() => undefined)
  })
  await page.getByTestId('task-labels').getByLabel('slow-save').check()
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await page.bringToFront()
  await page.mouse.click(700, 8)
  clicked = Date.now()
  await button.click()
  const win = await opened
  expect(saves).toHaveLength(1)
  expect(sends).toHaveLength(1)
  expect(sends[0]!).toBeGreaterThan(2200) // the Send really did come late
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  await win.bringToFront()
  await press(win, 'Send')
  await expect(button).toContainText('Up to date', { timeout: 60_000 })
  await page.unroute(/\/api\/tasks\/\d+$/)
  expect(issues[0]!.labels).toContain('slow-save')
  await leaveTitleUnsent()
})


test('offline: Send is refused at once, nothing is sent, and the change stays pending', async () => {
  expect(await patchTask({ title: 'Offline edit' })).toBe(200)
  const before = changing().length
  const windows = app.windows().length
  offline = true
  try {
    await clickThenStart('POST', sendUrl(), {})
    expect((await answer()).body).toMatchObject({ kind: 'not-sent', reason: 'offline' })
  } finally {
    offline = false
  }
  expect(app.windows()).toHaveLength(windows)
  expect(changing()).toHaveLength(before)
  expect((await view()).pending).toEqual(['title'])
})

test('the setup check reads the App’s Issues permission, the repo’s visibility and push access', async () => {
  expect(await getJson(`/runtime/task-connections/${connectionId}/check`)).toMatchObject({ issuesWrite: true, repos: [{ fullName: REPO, visibility: 'private', push: true }], canWrite: true })
})

test('an unlinked task: Send creates its issue and links it; a create whose answer is lost warns before it can be sent again', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Wall jump' })
  const fresh = Number((made.body.doc as { id: number }).id)
  const number = issues.length + 1
  expect(await send(`/runtime/tasks/${fresh}/github/send`, { repo: REPO })).toMatchObject({ kind: 'sent', issue: { number, url: `${WEB}/${REPO}/issues/${number}` } })
  expect(((await getJson(`/runtime/tasks/${fresh}/github`)) as { item: { number: number } | null }).item).toMatchObject({ number })

  const lost = Number(((await postJson(page, '/api/tasks', { project: projectId, title: 'Ledge grab' })).body.doc as { id: number }).id)
  dropNext = true
  expect(await send(`/runtime/tasks/${lost}/github/send`, { repo: REPO })).toMatchObject({ kind: 'unknown', create: { issuesUrl: `${WEB}/${REPO}/issues` } })
  const count = issues.length // it did land
  // The next Send of that task warns, and opens no window.
  const windows = app.windows().length
  await clickThenStart('POST', `/runtime/tasks/${lost}/github/send`, { repo: REPO })
  expect((await answer()).body).toMatchObject({ kind: 'unknown', create: { issuesUrl: `${WEB}/${REPO}/issues` } })
  expect(app.windows()).toHaveLength(windows)
  expect(issues).toHaveLength(count)
})

test('the page: while its own Create waits for the confirmation it does not say the issue may already exist', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Roll dodge' })
  const id = Number((made.body.doc as { id: number }).id)
  await page.goto(`${base}/tasks/${id}`)
  const button = page.getByTestId('send-button')
  await expect(button).toContainText('Create on GitHub', { timeout: 30_000 })
  const opened = app.waitForEvent('window', { timeout: 60_000 })
  await page.bringToFront()
  await page.mouse.click(700, 8)
  await button.click()
  const win = await opened
  await win.getByRole('button', { name: 'Cancel' }).waitFor()
  // The server noted the create as unanswered when it started. The page reads it again while it waits (a poll, a
  // focus): it is not lost, only waiting for the person, and must not be called lost.
  await page.evaluate(() => window.dispatchEvent(new Event('gg:tasks-changed')))
  await page.waitForTimeout(2000)
  await expect(page.getByTestId('tw-may-exist')).toHaveCount(0)
  await expect(button).toContainText('Creating the issue')
  await win.bringToFront()
  await press(win, 'Send')
  await expect(page.getByTestId('tgh-issue-link')).toContainText(`${REPO}#`, { timeout: 60_000 })
  await expect(page.getByTestId('tw-may-exist')).toHaveCount(0)
})
