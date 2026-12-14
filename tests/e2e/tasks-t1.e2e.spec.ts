/**
 * T1 gate in the PACKAGED app (docs/contracts/tasks-t1.md, Gate): a label, a milestone and a task with every
 * field; list grouping and a saved tasks view; the board by drag and by keyboard; My tasks and the home card;
 * review-to-task (ticked makes exactly one linked task, unticked none) and the prompt on approve; comments, the
 * change log and the version page's Tasks panel. What the screen shows is checked against REST.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { createVersion, fileByPath, postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let app: ElectronApplication
let page: Page
let base: string
let assetId: number
let versionId: number
let projectId: number
let labelId: number
let milestoneId: number
let profileId: number
let taskId: number

const TITLE = 'Rig the T1 boss'
const OTHER = 'Second T1 task'

/** A local calendar day, `offset` days from today, as YYYY-MM-DD. */
function day(offset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-t1-'))
  const root = path.join(tmp, 'project')
  fs.mkdirSync(path.join(root, 'art'), { recursive: true })
  fs.writeFileSync(path.join(root, 'art', 'boss.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
  ;({ app, page, base } = await launchApp(path.join(tmp, 'userData'), { GG_TEST_SHELL: 'record' }))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 't1-fixture', root)
  await waitSettled(page, base)
  const file = await fileByPath(page, base, 'art/boss.obj')
  const made = await createVersion(page, [file.id], 't1')
  projectId = Number(made.projectId)
  assetId = Number(made.assetId)
  versionId = Number(made.versionId)
  profileId = Number((await docs<{ id: number; name: string }>('profiles')).find((p) => p.name === 'Default')!.id)
  await selectProject('t1-project')
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

interface Task {
  id: number
  ref: number
  title: string
  status: string
  priority: string
  dueDate: string | null
  milestone: number | null
  asset: number | null
  version: number | null
  assignees: number[]
  labels: number[]
  files: number[]
  descriptionText?: string
}

async function docs<T>(collection: string): Promise<T[]> {
  const res = await page.request.get(`${base}/api/${collection}?limit=0&depth=0&pagination=false`)
  expect(res.ok(), `GET /api/${collection}`).toBe(true)
  return ((await res.json()) as { docs: T[] }).docs
}
const tasks = () => docs<Task>('tasks')
const taskById = async (id: number) => (await tasks()).find((t) => t.id === id)!
const titles = async () => (await tasks()).map((t) => t.title).sort()

async function selectProject(name: string) {
  await page.goto(base)
  await expect(page.getByTestId('project-selector')).toBeVisible({ timeout: 60_000 })
  const select = page.getByTestId('project-select')
  if (await select.isVisible()) {
    await select.selectOption({ label: name })
    await expect(select.locator('option:checked')).toHaveText(name)
  } else {
    await expect(page.getByTestId('project-current')).toContainText(name)
  }
}

/** Retries an action until its effect shows: a click made before the page hydrated is dropped. */
async function until(act: () => Promise<unknown>, effect: () => Promise<unknown>, timeout = 60_000) {
  await expect(async () => {
    await act()
    await effect()
  }).toPass({ timeout })
}

async function openTask(id: number) {
  await page.goto(`${base}/tasks/${id}`)
  await expect(page.getByTestId('task-heading')).toBeVisible({ timeout: 60_000 })
}

async function writeText(scope: Locator, body: string) {
  const editor = scope.getByTestId('note-editor')
  await until(
    async () => {
      await editor.click()
      await page.keyboard.press('Control+A')
      await page.keyboard.press('Delete')
      await page.keyboard.type(body)
    },
    () => expect(editor).toContainText(body, { timeout: 2000 }),
    30_000,
  )
  await scope.getByTestId('note-submit').click()
}

const rows = () => page.getByTestId('task-row')
const rowFor = (title: string) => rows().filter({ has: page.getByTestId('task-row-title').getByText(title, { exact: true }) })

async function openSavedViews() {
  await until(
    async () => {
      if (!(await page.getByTestId('saved-views').isVisible())) await page.getByTestId('view-menu').click()
    },
    () => expect(page.getByTestId('saved-views')).toBeVisible({ timeout: 2000 }),
  )
}

// ------------------------------------------------------------------ settings

test('settings: a label and a milestone; a second label with the same name in other case is refused', { tag: '@smoke' }, async () => {
  await page.goto(`${base}/settings`)
  const section = page.getByTestId('settings-tasks')
  await expect(section.getByTestId('label-add')).toBeVisible({ timeout: 60_000 })
  await expect(section.getByTestId('setting-review-to-task')).toBeChecked()

  await section.getByTestId('label-name').fill('rigging')
  await section.getByTestId('label-add').click()
  await expect(section.locator('[data-testid="label-row"][data-name="rigging"]')).toBeVisible({ timeout: 30_000 })

  await section.getByTestId('label-name').fill('RIGGING')
  await section.getByTestId('label-add').click()
  await expect(section.getByTestId('task-settings-message')).toContainText(/already has a label/i, { timeout: 30_000 })
  await expect(section.getByTestId('label-row')).toHaveCount(1)

  await section.getByTestId('milestone-title').fill('Alpha T1')
  await section.getByTestId('milestone-due').fill(day(10))
  await section.getByTestId('milestone-add').click()
  await expect(section.locator('[data-testid="milestone-setting-row"][data-name="Alpha T1"]')).toBeVisible({ timeout: 30_000 })

  labelId = Number((await docs<{ id: number; project: number }>('task-labels')).find((l) => l.project === projectId)!.id)
  const m = (await docs<{ id: number; project: number; dueOn: string }>('milestones')).find((x) => x.project === projectId)!
  expect(m.dueOn).toBe(day(10))
  milestoneId = Number(m.id)
})

// ------------------------------------------------------------------ create with every field

test('a task with every field: created on /tasks, filled in on its page, and still there after a reload', { tag: '@smoke' }, async () => {
  await page.goto(`${base}/tasks`)
  await expect(page.getByTestId('task-form')).toBeVisible({ timeout: 30_000 })
  const form = page.getByTestId('task-form')
  await form.getByTestId('task-title').fill(TITLE)
  // The asset and version are folded away until More fields is opened.
  await expect(form.getByTestId('task-asset')).toHaveCount(0)
  await form.getByTestId('task-more').click()
  await form.getByTestId('task-asset').selectOption(String(assetId))
  await form.getByTestId('task-version').selectOption(String(versionId))
  await form.getByTestId('task-create').click()
  await expect(rowFor(TITLE)).toHaveCount(1, { timeout: 30_000 })
  taskId = (await tasks()).find((t) => t.title === TITLE)!.id

  await openTask(taskId)
  // The page saves a moment after each edit: the first one shows "Saved on this computer" once the page is ready.
  await until(
    () => page.getByTestId('task-priority').selectOption('high'),
    () => expect(page.getByTestId('task-saved')).toBeVisible({ timeout: 4000 }),
  )
  await page.getByTestId('task-due').fill(day(-1))
  await page.getByTestId('task-milestone').selectOption(String(milestoneId))
  await page.getByTestId('task-assignees').getByLabel('Default').check()
  await page.getByTestId('task-labels').getByLabel('rigging').check()
  await page.getByTestId('task-file-search').fill('boss')
  await page.getByTestId('task-file-search').press('Enter')
  await page.getByTestId('task-file-add').first().click()
  await expect(page.getByTestId('task-file')).toHaveCount(1)
  // Everything is saved by itself: wait for the last edit, the linked file, to reach the task.
  await expect.poll(async () => (await taskById(taskId)).files.length, { timeout: 30_000 }).toBe(1)

  await page.getByTestId('task-description-edit').click()
  await writeText(page.getByTestId('task-description-form'), 'Fix the elbow weights ZZD')
  await expect(page.getByTestId('task-description')).toContainText('ZZD', { timeout: 30_000 })

  const saved = await taskById(taskId)
  expect(saved).toMatchObject({ title: TITLE, priority: 'high', dueDate: day(-1), milestone: milestoneId, asset: assetId, version: versionId, assignees: [profileId], labels: [labelId] })
  expect(saved.files).toHaveLength(1)

  await page.reload()
  await expect(page.getByTestId('task-priority')).toHaveValue('high', { timeout: 60_000 })
  await expect(page.getByTestId('task-due')).toHaveValue(day(-1))
  await expect(page.getByTestId('task-milestone')).toHaveValue(String(milestoneId))
  await expect(page.getByTestId('task-assignees').getByLabel('Default')).toBeChecked()
  await expect(page.getByTestId('task-labels').getByLabel('rigging')).toBeChecked()
  await expect(page.getByTestId('task-file')).toContainText('art/boss.obj')
  await expect(page.getByTestId('task-description')).toContainText('Fix the elbow weights ZZD')
  await expect(page.getByTestId('task-ref')).toHaveText(`GGT-${saved.ref}`)
  await expect(page.getByTestId('task-copy-ref')).toBeVisible()
})

test('the change log shows the edits, without the description text', async () => {
  await openTask(taskId)
  const log = page.getByTestId('task-log')
  for (const field of ['create', 'priority', 'dueDate', 'milestone', 'assignees', 'labels', 'files', 'description']) {
    await expect(log.locator(`[data-testid="task-log-row"][data-field="${field}"]`).first(), field).toBeVisible({ timeout: 30_000 })
  }
  await expect(log.locator('[data-field="priority"]').first()).toContainText(/high/i)
  await expect(log).not.toContainText('ZZD')
})

test('a comment on the task survives a reload', async () => {
  await openTask(taskId)
  await writeText(page.getByTestId('note-new'), 'comment on the task ZZC')
  await expect(page.getByTestId('note').filter({ hasText: 'ZZC' })).toHaveCount(1, { timeout: 30_000 })
  await page.reload()
  await expect(page.getByTestId('note').filter({ hasText: 'ZZC' })).toHaveCount(1, { timeout: 60_000 })
})

// ------------------------------------------------------------------ list and saved views

test('the list groups tasks, filters them, and a saved tasks view brings both back', async () => {
  const made = await postJson(page, '/api/tasks', { project: projectId, title: OTHER, priority: 'low' })
  expect(made.status).toBe(201)
  await page.goto(`${base}/tasks`)
  await expect(rows()).toHaveCount(2, { timeout: 60_000 })

  const groupRow = page.getByTestId('task-group-row')
  await until(
    () => page.getByTestId('task-group').selectOption('priority'),
    () => expect(groupRow).toHaveCount(2, { timeout: 4000 }),
  )
  await expect(groupRow.filter({ hasText: /High \(1\)/ })).toHaveCount(1)
  await expect(groupRow.filter({ hasText: /Low \(1\)/ })).toHaveCount(1)

  await page.getByTestId('task-filter-add').click()
  await page.getByTestId('task-filter-field').selectOption('priority')
  await page.getByTestId('task-filter-value').selectOption('high')
  await page.getByTestId('task-filter-apply').click()
  await expect(page.getByTestId('task-filter-chip')).toHaveCount(1)
  await expect(rows()).toHaveCount(1, { timeout: 30_000 })
  await expect(rowFor(TITLE)).toHaveCount(1)
  await expect(page.getByTestId('tasks-count')).toHaveText('1 task')

  await openSavedViews()
  await page.getByTestId('view-save').click()
  await page.getByTestId('view-name').fill('High T1')
  await page.getByTestId('view-save-confirm').click()
  await expect(page.getByTestId('view-item').filter({ hasText: 'High T1' })).toHaveCount(1)
  await page.keyboard.press('Escape')

  // A fresh visit without the query: everything, ungrouped; applying the view restores both.
  await page.goto(`${base}/tasks`)
  await expect(rows()).toHaveCount(2, { timeout: 60_000 })
  await expect(groupRow).toHaveCount(0)
  await openSavedViews()
  await page.getByTestId('view-item').filter({ hasText: 'High T1' }).getByTestId('view-apply').click()
  await expect(rows()).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId('task-group')).toHaveValue('priority')
  await expect(page.getByTestId('task-filter-chip')).toHaveAttribute('data-value', 'high')

  // A tasks view is not offered on the file browser.
  await page.goto(`${base}/files`)
  await openSavedViews()
  await expect(page.getByTestId('view-item').filter({ hasText: 'High T1' })).toHaveCount(0)
})

// ------------------------------------------------------------------ board

const column = (key: string) => page.locator(`[data-testid="board-column"][data-column="${key}"]`)
const card = (key: string, id: number) => column(key).locator(`[data-testid="board-card"][data-card="${id}"]`)

test('the board: a card moves by dragging, and the change is saved and logged', async () => {
  await page.goto(`${base}/tasks?layout=board`)
  await expect(card('todo', taskId)).toBeVisible({ timeout: 60_000 })
  await until(
    async () => {
      if (await card('todo', taskId).isVisible()) await card('todo', taskId).dragTo(column('in-progress'))
    },
    () => expect(card('in-progress', taskId)).toBeVisible({ timeout: 5000 }),
  )
  await expect.poll(async () => (await taskById(taskId)).status, { timeout: 30_000 }).toBe('in-progress')
  await page.reload()
  await expect(card('in-progress', taskId)).toBeVisible({ timeout: 60_000 })
  await openTask(taskId)
  await expect(page.locator('[data-testid="task-log-row"][data-field="status"]')).not.toHaveCount(0)
})

test('the board: a card moves with the keyboard alone, and focus follows it', async () => {
  await page.goto(`${base}/tasks?layout=board`)
  const button = card('in-progress', taskId).getByTestId('board-move')
  await expect(button).toBeVisible({ timeout: 60_000 })
  const target = page.locator('[data-testid="board-move-to"][data-value="blocked"]')
  await until(
    async () => {
      await button.focus()
      if (!(await target.isVisible())) await page.keyboard.press('Enter')
    },
    () => expect(target).toBeVisible({ timeout: 2000 }),
  )
  // Arrow to the item, as a keyboard user would.
  await expect(async () => {
    if (!(await target.evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown')
    expect(await target.evaluate((el) => el === document.activeElement)).toBe(true)
  }).toPass({ timeout: 20_000, intervals: [100] })
  await page.keyboard.press('Enter')
  await expect(card('blocked', taskId)).toBeVisible({ timeout: 30_000 })
  await expect(card('blocked', taskId).getByTestId('board-move')).toBeFocused()
  await expect(page.getByTestId('board-message')).toContainText('Blocked')
  expect((await taskById(taskId)).status).toBe('blocked')
})

test('the board refuses to move a card that changed elsewhere', async () => {
  await page.goto(`${base}/tasks?layout=board`)
  await expect(card('blocked', taskId)).toBeVisible({ timeout: 60_000 })
  const change = await page.evaluate(
    async (id) => (await fetch(`/api/tasks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'in-progress' }) })).status,
    taskId,
  )
  expect(change).toBe(200)
  const done = page.locator('[data-testid="board-move-to"][data-value="done"]')
  await until(
    async () => {
      if (!(await done.isVisible())) await card('blocked', taskId).getByTestId('board-move').click()
    },
    () => expect(done).toBeVisible({ timeout: 2000 }),
  )
  await done.click()
  await expect(page.getByTestId('board-message')).toContainText(/changed elsewhere/i, { timeout: 30_000 })
  await expect(card('in-progress', taskId)).toBeVisible({ timeout: 30_000 })
  expect((await taskById(taskId)).status).toBe('in-progress')
})

// ------------------------------------------------------------------ my tasks and milestones

test('My tasks and the home card count the task assigned to me: open and overdue', async () => {
  await page.goto(base)
  const home = page.getByTestId('my-tasks-card')
  await expect(home).toBeVisible({ timeout: 60_000 })
  await expect(home.getByTestId('my-tasks-count-open')).toContainText(/Open: 1$/)
  await expect(home.getByTestId('my-tasks-count-overdue')).toContainText(/Overdue: 1$/)
  await expect(home.getByTestId('my-tasks-count-dueSoon')).toContainText(/: 0$/)

  await page.goto(`${base}/tasks/mine`)
  const main = page.getByTestId('sidebar-main')
  // The page groups my open tasks by when: the task is listed once, under Overdue, and the Overdue chip counts it.
  const mine = main.getByTestId('task-row').filter({ hasText: TITLE })
  await expect(mine).toHaveCount(1, { timeout: 60_000 })
  const overdue = main.locator('tbody').filter({ has: page.getByTestId('task-group-row').filter({ hasText: 'Overdue (1)' }) })
  await expect(overdue.getByTestId('task-row-title')).toHaveText(TITLE)
  await expect(main.getByTestId('quick-overdue')).toHaveText(/^1\s+Overdue$/)
  await expect(page.locator('body')).not.toContainText(OTHER)
  // The board offers the same tasks by status, or by When, where nothing moves.
  await main.getByTestId('task-layout').getByText('Board').click()
  await main.getByTestId('board-by').selectOption('when')
  const overdueColumn = main.locator('[data-testid="board-column"][data-column="overdue"]')
  await expect(overdueColumn.getByTestId('board-card')).toHaveCount(1, { timeout: 30_000 })
  await expect(overdueColumn).toContainText(TITLE)
  await expect(main.getByTestId('board-move')).toHaveCount(0)
})

test('the milestone is listed with its due date and progress, and its page names the overdue task', async () => {
  await page.goto(`${base}/milestones`)
  const row = page.getByTestId('milestone-row').filter({ hasText: 'Alpha T1' })
  await expect(row.getByTestId('milestone-progress')).toContainText(/0 of 1/, { timeout: 60_000 })
  await expect(row).toContainText(day(10))
  await page.goto(`${base}/milestones/${milestoneId}`)
  await expect(page.getByTestId('milestone-heading')).toContainText('Alpha T1', { timeout: 60_000 })
  await expect(page.locator('body')).toContainText(TITLE)
})

// ------------------------------------------------------------------ review to task

async function openVersion() {
  await page.goto(`${base}/versions/${versionId}`)
  await expect(page.getByTestId('review-panel')).toBeVisible({ timeout: 60_000 })
}

/** Chooses a status; the choice shows as pressed once the page is live. */
async function choose(status: 'pending' | 'needs-changes' | 'approved') {
  const button = page.getByTestId(`review-set-${status}`)
  await until(
    () => button.click(),
    () => expect(button).toHaveAttribute('aria-pressed', 'true', { timeout: 2000 }),
  )
}

async function saveReview() {
  await page.getByTestId('review-submit').click()
  await expect(page.getByTestId('review-message')).toContainText('Review saved.', { timeout: 30_000 })
}

test('"needs changes" with the box ticked creates exactly one linked task from the note', async () => {
  const before = await tasks()
  await openVersion()
  await choose('needs-changes')
  await expect(page.getByTestId('review-create-task')).toBeChecked()
  await page.getByTestId('review-note').fill('Knees pop on frame 12 ZZR')
  await saveReview()
  await expect(page.getByTestId('review-task-link')).toBeVisible()

  const added = (await tasks()).filter((t) => !before.some((b) => b.id === t.id))
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ version: versionId, asset: assetId, title: 'Changes: t1-asset v1', status: 'todo' })
  expect(added[0]!.descriptionText).toContain('ZZR')
  const made = added[0]!.id

  await page.getByTestId('review-task-link').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${made}$`), { timeout: 30_000 })
  await expect(page.getByTestId('task-description')).toContainText('Knees pop on frame 12 ZZR', { timeout: 30_000 })

  // A follow-up note while it already needs changes: the box is not ticked, and saving makes no second task.
  await openVersion()
  await choose('needs-changes')
  await expect(page.getByTestId('review-create-task')).not.toBeChecked()
  await page.getByTestId('review-note').fill('also the toes')
  await saveReview()
  expect((await tasks()).length).toBe(before.length + 1)
})

test('"needs changes" with the box unticked creates no task', async () => {
  await openVersion()
  await choose('pending')
  await saveReview()
  const before = await titles()
  await openVersion()
  await choose('needs-changes')
  await expect(page.getByTestId('review-create-task')).toBeChecked()
  await page.getByTestId('review-create-task').uncheck()
  await page.getByTestId('review-note').fill('no task for this one')
  await saveReview()
  await expect(page.getByTestId('review-task-link')).toHaveCount(0)
  expect(await titles()).toEqual(before)
})

test('the version page Tasks panel lists linked tasks and adds one linked to the version', async () => {
  await openVersion()
  const panel = page.getByTestId('task-list')
  await expect(panel.getByTestId('task-row').filter({ hasText: TITLE })).toHaveCount(1)
  await expect(panel.getByTestId('task-row').filter({ hasText: 'Changes: t1-asset v1' })).toHaveCount(1)
  await expect(panel.getByTestId('task-row').filter({ hasText: OTHER })).toHaveCount(0)
  await until(
    () => panel.getByTestId('task-title').fill('Quick T1 panel task'),
    () => expect(panel.getByTestId('task-create')).toBeEnabled({ timeout: 2000 }),
  )
  await panel.getByTestId('task-create').click()
  await expect(panel.getByTestId('task-row').filter({ hasText: 'Quick T1 panel task' })).toHaveCount(1, { timeout: 30_000 })
  expect((await tasks()).find((t) => t.title === 'Quick T1 panel task')!.version).toBe(versionId)
})

test('approving asks to mark the linked tasks done: "Not now" changes none, "Mark done" closes only the linked ones', async () => {
  const openLinked = async () => (await tasks()).filter((t) => t.version === versionId && t.status !== 'done')
  expect(await openLinked()).toHaveLength(3)

  await openVersion()
  await choose('approved')
  await saveReview()
  const prompt = page.getByTestId('review-done-prompt')
  await expect(prompt).toContainText('Mark 3 linked tasks done?')
  expect(await openLinked()).toHaveLength(3) // nothing closes by itself
  await page.getByTestId('review-done-no').click()
  await expect(prompt).toHaveCount(0)
  expect(await openLinked()).toHaveLength(3)

  await openVersion()
  await choose('pending')
  await saveReview()
  await openVersion()
  await choose('approved')
  await saveReview()
  await page.getByTestId('review-done-yes').click()
  await expect(page.getByTestId('review-message')).toContainText('Marked 3 tasks done.', { timeout: 30_000 })
  expect(await openLinked()).toHaveLength(0)
  expect((await tasks()).find((t) => t.title === OTHER)!.status).toBe('todo')
})
