/**
 * GitHub issues on tasks (T2 S3) in the PACKAGED app, against a mock GitHub on loopback: the real
 * main-process broker, the real provider, scheduler and routes, and the screens. Connect a project
 * through the repo picker, sync, match a GitHub user, link a task with its replace preview, the
 * locks and "Edit on GitHub", a local commit naming the task's GGT- ref listed on it (S4), the old
 * description in the change log, a deleted issue shown missing after Sync now, a remote close,
 * import, unlink and disconnect. Every request the app makes
 * goes to the mock, and every one past sign-in is a GET.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'

import { decideMockBase } from '../../src/desktop/githubMockBase'
import { addFolder, launchApp, waitSettled } from '../helpers/e2eApp'
import { postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

const ACCESS = 'e2e-tasks-access-4c2e'
const REPO = 'e2e-org/game'
const REPO_ID = 901
const WEB = ['https://github', 'com'].join('.')

interface Issue {
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  labels: string[]
  assignees: string[]
  pull?: boolean
  updated_at: string
}
const issues: Issue[] = [
  { number: 1, title: 'Walk cycle stutters', body: 'The **left foot** slips on frame 12.', state: 'open', labels: ['anim'], assignees: ['e2e-dev'], updated_at: '2026-11-20T10:00:00Z' },
  { number: 2, title: 'Shader glow too strong', body: null, state: 'open', labels: ['vfx'], assignees: [], updated_at: '2026-11-20T11:00:00Z' },
  { number: 3, title: 'Old crash', body: 'fixed', state: 'closed', labels: [], assignees: [], updated_at: '2026-11-20T12:00:00Z' },
  { number: 4, title: 'Fix the walk cycle', body: 'Fixes #1', state: 'open', labels: [], assignees: [], pull: true, updated_at: '2026-11-20T13:00:00Z' },
  { number: 5, title: 'Placeholder music', body: null, state: 'open', labels: [], assignees: [], updated_at: '2026-11-20T14:00:00Z' },
]

const issueJson = (i: Issue) => ({
  node_id: `I_${REPO_ID}_${i.number}`,
  number: i.number,
  title: i.title,
  body: i.body,
  state: i.state,
  state_reason: null,
  labels: i.labels.map((name) => ({ name })),
  assignees: i.assignees.map((login) => ({ login })),
  milestone: null,
  html_url: `${WEB}/${REPO}/${i.pull ? 'pull' : 'issues'}/${i.number}`,
  updated_at: i.updated_at,
  ...(i.pull ? { pull_request: { url: `${WEB}/${REPO}/pull/${i.number}` } } : {}),
})

let server: http.Server
let mockBase: string
const seen: { method: string; path: string }[] = []
let userData: string
let gitDir: string
let taskRefToken: string
let app: ElectronApplication
let page: Page
let base: string
let projectId: number
let taskId: number
let connectionId: number

const env = () => ({ GG_E2E: '1', GG_GITHUB_MOCK_BASE: mockBase, GG_GITHUB_CLIENT_ID: '' })
const post = (action: string) => page.evaluate(async (a) => (await (await fetch(`/git/github/${a}`, { method: 'POST' })).json()) as Record<string, unknown>, action)
const getJson = (url: string) => page.evaluate(async (u) => (await (await fetch(u, { cache: 'no-store' })).json()) as Record<string, unknown>, url)

test.beforeAll(async () => {
  test.setTimeout(600_000)
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = url.pathname
    seen.push({ method: req.method ?? '', path: route })
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (route === '/login/device/code') return send(200, { device_code: 'e2e-device-77', user_code: 'TEST-0000', verification_uri: `${WEB}/login/device`, expires_in: 900, interval: 1 })
    if (route === '/login/oauth/access_token') return send(200, { access_token: ACCESS, refresh_token: 'e2e-refresh-77', expires_in: 28800 })
    if (req.headers.authorization !== `Bearer ${ACCESS}`) return send(401, {})
    if (route === '/user') return send(200, { login: 'e2e-user', id: 42 })
    if (route === '/user/installations') return send(200, { total_count: 1, installations: [{ id: 7 }] })
    if (route === '/user/installations/7/repositories') return send(200, { total_count: 1, repositories: [{ id: REPO_ID, full_name: REPO }] })
    if (route === `/repos/${REPO}`) return send(200, { id: REPO_ID, full_name: REPO })
    if (route === `/repos/${REPO}/issues`) {
      const since = url.searchParams.get('since')
      const list = issues.filter((i) => !since || i.updated_at >= since).sort((a, b) => a.updated_at.localeCompare(b.updated_at))
      return send(200, list.map(issueJson))
    }
    if (route === `/repos/${REPO}/issues/comments`) return send(200, [])
    if (new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`).test(route)) return send(200, [])
    if (new RegExp(`^/repos/${REPO}/issues/(\\d+)/events$`).test(route)) return send(200, [])
    const one = new RegExp(`^/repos/${REPO}/issues/(\\d+)$`).exec(route)
    if (one) {
      const i = issues.find((x) => x.number === Number(one[1]))
      return i ? send(200, issueJson(i)) : send(404, {})
    }
    if (route === `/repos/${REPO}/labels`) {
      return send(200, [
        { name: 'anim', color: '0e8a16' },
        { name: 'vfx', color: '5319e7' },
      ])
    }
    if (route === `/repos/${REPO}/milestones`) return send(200, [])
    if (new RegExp(`^/repos/${REPO}/milestones/(\\d+)$`).test(route)) return send(404, {})
    const pr = new RegExp(`^/repos/${REPO}/pulls/(\\d+)$`).exec(route)
    if (pr) {
      const i = issues.find((x) => x.pull && x.number === Number(pr[1]))
      return i
        ? send(200, {
            number: i.number,
            state: i.state,
            draft: false,
            merged: false,
            updated_at: i.updated_at,
            head: { sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2' },
            requested_reviewers: [],
            requested_teams: [],
          })
        : send(404, {})
    }
    if (new RegExp(`^/repos/${REPO}/pulls/(\\d+)/reviews$`).test(route)) return send(200, [])
    if (new RegExp(`^/repos/${REPO}/commits/[0-9a-fA-F]{7,40}/check-runs$`).test(route)) return send(200, { check_runs: [] })
    return send(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  mockBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-tasks-github-e2e-'))
  fs.writeFileSync(path.join(userData, 'github-config.json'), JSON.stringify({ clientId: 'e2e-client-id' }))
  ;({ app, page, base } = await launchApp(userData, env()))
  const dirs = await app.evaluate(({ app: a }) => ({ userData: a.getPath('userData'), temp: a.getPath('temp') }))
  const decision = decideMockBase({ env: { ...env(), GG_USER_DATA: userData }, userDataDir: fs.realpathSync.native(dirs.userData), tempDir: fs.realpathSync.native(dirs.temp) })
  expect(decision, 'the mock must be accepted before any GitHub call').toEqual({ base: mockBase })
  await expect.poll(async () => getJson('/git/github/status'), { timeout: 60_000 }).toMatchObject({ available: true, configured: true })
  expect(await post('sign-in')).toMatchObject({ userCode: 'TEST-0000' })
  await expect.poll(async () => (await post('sign-in-poll')).status, { timeout: 30_000, intervals: [1200] }).toBe('authorized')
  const projects = (await getJson('/api/projects?limit=1&depth=0&sort=id')) as { docs: { id: number }[] }
  projectId = projects.docs[0].id
  const description = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'My own notes about the walk.' }] }] }
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Local walk cycle', description })
  taskId = Number((made.body.doc as { id: number }).id)
  taskRefToken = `GGT-${(made.body.doc as { ref: number }).ref}`

  // A local repository with one commit that names the task's ref (contract §5): no remote, no network.
  gitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-tasks-github-git-'))
  const repoDir = path.join(gitDir, 'game')
  fs.mkdirSync(repoDir)
  await git.init({ fs, dir: repoDir, defaultBranch: 'main' })
  fs.writeFileSync(path.join(repoDir, 'notes.md'), 'walk cycle\n')
  await git.add({ fs, dir: repoDir, filepath: 'notes.md' })
  const who = { name: 'E2E Dev', email: 'dev@example.test', timestamp: 1795000000, timezoneOffset: 0 }
  await git.commit({ fs, dir: repoDir, message: `Smooth the left foot (${taskRefToken})`, author: who, committer: who })
  await addFolder(page, base, 'tasks-git', gitDir)
  await waitSettled(page, base)
  await expect
    .poll(async () => ((await getJson('/api/git-repos?limit=0&depth=0')) as { docs: unknown[] }).docs.length, { timeout: 120_000, message: 'the git scan to store the repository' })
    .toBe(1)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  server?.close()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  if (gitDir) fs.rmSync(gitDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('connects the project through the repo picker, syncs, and matches a GitHub user', async () => {
  await page.goto(`${base}/settings`)
  const section = page.getByTestId('tgh-settings')
  await section.scrollIntoViewIfNeeded()
  await section.getByTestId('tgh-connect').click()
  const repo = section.getByRole('checkbox', { name: REPO })
  await expect(repo).toBeVisible()
  await expect(repo).not.toBeChecked() // none is chosen by default
  await repo.check()

  // A failed connect is said inside the picker, which keeps the choice: Connect again is the retry.
  let failOnce = true
  await page.route('**/runtime/task-connections', async (route) => {
    if (route.request().method() === 'POST' && failOnce) {
      failOnce = false
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Could not connect.' }) })
    }
    return route.fallback()
  })
  await section.getByTestId('tgh-repos-save').click()
  await expect(section.getByTestId('tgh-repos-save-error')).toContainText('Could not connect.')
  await expect(repo).toBeChecked()
  await section.getByTestId('tgh-repos-save').click()
  await expect(section.getByTestId('tgh-connected-repo')).toHaveText(REPO)
  await expect(section.getByTestId('tgh-heading')).toBeFocused() // the Connect button is gone
  await page.unroute('**/runtime/task-connections')

  // Connecting read the repo at once: the answer says what came in, the repo's line when, and the
  // issues are offered for import, never imported by themselves.
  await expect(section.getByTestId('tgh-msg-ok')).toContainText('Connected. Synced: 5 issues read')
  await expect(section.getByTestId('tgh-repo-synced')).toContainText('Last synced')
  await expect(section.getByTestId('tgh-repo-unread')).toHaveCount(0)
  await expect(section.getByTestId('tgh-import-offer')).toContainText('issues as tasks')
  await section.getByTestId('tgh-sync-now').click()
  await expect(section.getByTestId('tgh-msg-ok')).toContainText('Synced:')

  await section.getByTestId('tgh-login-add').click()
  await section.getByTestId('tgh-login').fill('e2e-dev')
  await section.getByTestId('tgh-login-profile').selectOption({ index: 1 })
  await section.getByTestId('tgh-logins-save').click()
  await expect(section.getByTestId('tgh-logins-ok')).toBeVisible()
  const conns = (await getJson(`/runtime/task-connections?project=${projectId}`)) as { connections: { id: number; loginMap: unknown[] }[] }
  connectionId = conns.connections[0].id
  expect(conns.connections[0].loginMap).toHaveLength(1)
})

test('links a task after a preview of what it replaces, then keeps every field editable', async () => {
  await page.goto(`${base}/tasks/${taskId}`)
  const panel = page.getByTestId('tgh-panel')
  await expect(panel).toBeVisible()
  // The unified TrackerCard sits directly below the task heading and above the form fields.
  const aboveForm = await page.evaluate(() => {
    const form = document.querySelector('[data-testid="task-title"]')
    const p = document.querySelector('[data-testid="tgh-panel"]')
    return Boolean(form && p && p.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING)
  })
  expect(aboveForm).toBe(true)
  await panel.getByTestId('tgh-link-ref').fill('#1')
  await panel.getByTestId('tgh-link-preview').click()
  const changes = panel.getByTestId('tgh-link-changes')
  await expect(changes.locator('[data-field="title"]')).toContainText('“Local walk cycle” becomes “Walk cycle stutters”')
  await expect(changes.locator('[data-field="description"]')).toContainText('replaced by the issue’s text')
  await expect(changes.locator('[data-field="assignees"]')).toBeVisible()
  // Nothing has changed yet: the preview writes nothing.
  await expect(page.getByTestId('task-heading')).toHaveText('Local walk cycle')

  await panel.getByTestId('tgh-link-confirm').click()
  await expect(panel.getByTestId('tgh-linked')).toBeVisible()
  await expect(page.getByTestId('task-heading')).toHaveText('Walk cycle stutters')
  // The issue's state is in the header, beside the title.
  await expect(page.getByTestId('tgh-issue-state')).toContainText('open')
  await expect(panel.getByTestId('tgh-pulls')).toContainText(`${REPO}#4`)
  await expect(panel.getByTestId('tgh-pulls')).toContainText('will close it')
  // The local commit that names the task's ref is listed with the issue's pull requests.
  await expect.poll(async () => ((await getJson(`/runtime/tasks/${taskId}/github`)) as { commits: unknown[] }).commits.length, { timeout: 60_000 }).toBe(1)
  await page.reload()
  await expect(panel.getByTestId('tgh-commits')).toContainText(`Smooth the left foot (${taskRefToken})`)
  await expect(panel.getByTestId('tgh-commits')).toContainText('E2E Dev')

  // The remote text, as formatted text and never HTML. A linked task is not locked: one set of fields, edited
  // here and sent only by the Send button.
  await expect(page.getByTestId('task-description').locator('strong')).toHaveText('left foot')
  await expect(page.getByTestId('task-title')).not.toHaveAttribute('readonly', '')
  await expect(page.getByTestId('task-description-edit')).toBeVisible()
  await expect(page.getByTestId('task-status').locator('option[value="done"]')).toHaveCount(1)
  await expect(page.getByTestId('task-assignees').getByRole('checkbox').first()).toBeEnabled()
  await expect(page.getByTestId('send-button')).toContainText(`Up to date with ${REPO}`)
})

test('the change log keeps the replaced description, shown on request', async () => {
  const row = page.getByTestId('task-log-row').filter({ has: page.getByTestId('task-log-old-description') })
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('task-log-from-github')).toBeVisible()
  await expect(row.getByTestId('task-log-old-body')).toHaveCount(0)
  await row.getByTestId('task-log-old-toggle').click()
  await expect(row.getByTestId('task-log-old-body')).toContainText('My own notes about the walk.')
  await expect(row.getByTestId('task-log-old-truncated')).toHaveCount(0)
})

test('a deleted issue shows "missing on GitHub" after Sync now, and its task is kept', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: 'Music task' })
  const musicTask = Number((made.body.doc as { id: number }).id)
  const linked = await page.evaluate(
    async ({ id, connection }) => (await fetch(`/runtime/tasks/${id}/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ connection, ref: '#5', dryRun: false }) })).status,
    { id: musicTask, connection: connectionId },
  )
  expect(linked).toBe(200)
  issues.splice(issues.findIndex((i) => i.number === 5), 1) // deleted on GitHub: the mock now answers 404 for it

  // The button a producer presses: Sync now also checks every linked item (at most once per 10 minutes).
  await page.goto(`${base}/settings`)
  const section = page.getByTestId('tgh-settings')
  await section.scrollIntoViewIfNeeded()
  await section.getByTestId('tgh-sync-now').click()
  await expect(section.getByTestId('tgh-msg-ok')).toContainText('Synced:')

  await page.goto(`${base}/tasks/${musicTask}`)
  await expect(page.getByTestId('tgh-link-state')).toContainText('Missing on GitHub')
  await expect(page.getByTestId('task-heading')).toHaveText('Placeholder music') // kept as it was
})

test('a close on GitHub arrives with the next sync, and the status follows it', async () => {
  Object.assign(issues[0], { state: 'closed', updated_at: '2026-11-21T09:00:00Z' })
  const synced = await page.evaluate(async (id) => (await fetch(`/runtime/task-connections/${id}/sync`, { method: 'POST' })).status, connectionId)
  expect(synced).toBe(200)
  await page.goto(`${base}/tasks/${taskId}`)
  await expect(page.getByTestId('tgh-issue-state')).toContainText('closed')
  await expect(page.getByTestId('task-status')).toBeEnabled()
  await expect(page.getByTestId('task-status')).toHaveValue('done')
})

test('imports issues after a count and a preview, leaving linked issues and pull requests out', async () => {
  await page.goto(`${base}/settings`)
  const imp = page.getByTestId('tgh-import')
  // The offer counts what the import would bring in, open and closed, and opens the import's preview.
  const offer = page.getByTestId('tgh-import-offer')
  await offer.scrollIntoViewIfNeeded()
  await expect(offer).toHaveText('Import 2 issues as tasks')
  await offer.click()
  await expect(imp.getByTestId('tgh-import-state')).toHaveValue('all')
  await expect(imp.getByTestId('tgh-import-preview')).toBeFocused()
  const result = imp.getByTestId('tgh-import-preview-result')
  await expect(result).toContainText('2 issues would become tasks')
  await expect(result).toContainText('1 already linked, left out')
  await expect(result).not.toContainText('Fix the walk cycle')
  await imp.getByTestId('tgh-import-run').click()
  await expect(imp.getByTestId('tgh-import-ok')).toContainText('Imported 2 issues as tasks.')
  await expect(offer).toHaveCount(0)
  const tasks = (await getJson(`/api/tasks?where[project][equals]=${projectId}&limit=50&depth=0`)) as { docs: { title: string }[] }
  expect(tasks.docs.map((t) => t.title)).toEqual(expect.arrayContaining(['Shader glow too strong', 'Old crash']))
})

test('unlinks: the task stays as it is, as a local task again', async () => {
  await page.goto(`${base}/tasks/${taskId}`)
  const panel = page.getByTestId('tgh-panel')
  // Escape cancels the confirm, and the focus goes back to the button that opened it.
  await panel.getByTestId('tgh-unlink').click()
  await expect(panel.getByTestId('tgh-unlink-confirm')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel.getByTestId('tgh-unlink-confirm')).toHaveCount(0)
  await expect(panel.getByTestId('tgh-unlink')).toBeFocused()
  await panel.getByTestId('tgh-unlink').click()
  await panel.getByTestId('tgh-unlink-confirm').click()
  await expect(panel.getByTestId('tgh-link-form')).toBeVisible()
  await expect(page.getByTestId('task-heading')).toHaveText('Walk cycle stutters')
  await expect(page.getByTestId('task-title')).not.toHaveAttribute('readonly', '')
  await expect(page.getByTestId('task-description-edit')).toBeVisible()
})

test('disconnects: every task stays, and the focus goes to the section heading', async () => {
  await page.goto(`${base}/settings`)
  const section = page.getByTestId('tgh-settings')
  await section.scrollIntoViewIfNeeded()
  await section.getByTestId('tgh-disconnect').click()
  await section.getByTestId('tgh-disconnect-confirm').click()
  await expect(section.getByTestId('tgh-connect')).toBeVisible()
  await expect(section.getByTestId('tgh-heading')).toBeFocused() // the Disconnect button is gone
  const tasks = (await getJson(`/api/tasks?where[project][equals]=${projectId}&limit=50&depth=0`)) as { docs: unknown[] }
  expect(tasks.docs.length).toBeGreaterThanOrEqual(4) // the two local tasks and the two imported ones
})

test('every request went to the mock, and every one past sign-in was a read', async () => {
  const api = seen.filter((r) => !r.path.startsWith('/login/'))
  expect(api.length).toBeGreaterThan(0)
  expect(api.filter((r) => r.method !== 'GET')).toEqual([])
})
