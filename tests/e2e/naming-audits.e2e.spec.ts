/**
 * Gate for naming schemas and audits (docs/contracts/naming-and-audits.md, Gate), in the PACKAGED app:
 *  - a rule made in the editor shows live preview counts; a failing file gets a badge and a copyable suggestion;
 *  - a committed .gamegrid/naming.json locks the editor and wins;
 *  - a preset is saved, exported, deleted and imported again;
 *  - the portability audit finds things, one is waived, and after a rerun it stays hidden and the counts change;
 *  - the run exports as CSV (formula cells defused) and Markdown, with relative paths;
 *  - auditing changes nothing in the fixture folder (read-only guard).
 * The repo file is the one thing the TEST writes into its own fixture, as a teammate committing it would.
 * Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { assertUnchanged, snapshotTree } from '../helpers/readOnlyGuard'
import { fileByPath } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string

const PATTERN = 'T_{asset:pascal}_{map:D|N}.{ext:png}'
const GOOD = 'Art/Textures/T_Rock_N.png'
const FIXABLE = 'Art/Textures/t rock n.png'
const HOPELESS = 'Art/Textures/screenshot (3).png'
// Portability: what Windows lets a test create. A non-ASCII name that starts like a spreadsheet formula, and a long path.
const FORMULA = '=HYPERLINK(é).png'
const LONG = `deep/${'a'.repeat(70)}/${'b'.repeat(70)}/${'c'.repeat(70)}/a-very-long-file-name-for-the-path-limit.png`

const onDisk = (rel: string) => path.join(projectRoot, ...rel.split('/'))
const put = (rel: string, bytes: Uint8Array | string) => {
  fs.mkdirSync(path.dirname(onDisk(rel)), { recursive: true })
  fs.writeFileSync(onDisk(rel), bytes)
}

let visit = 0
async function openSettings() {
  // A unique query forces a real load: going to the same URL with only a #fragment would not re-read anything.
  await page.goto(`${base}/settings?visit=${++visit}#h-naming`)
  await expect(page.getByTestId('settings-naming')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('naming-preset-name')).toBeVisible({ timeout: 30_000 })
}

/** Clicks until `shown` passes: a click made before the page has hydrated is dropped. */
async function clickUntil(button: () => Locator, shown: () => Promise<unknown>) {
  await expect(async () => {
    await button().click({ timeout: 2000 })
    await shown()
  }).toPass({ timeout: 40_000 })
}

/** Opens the "new rule" editor. The Add button goes away once it is open, so a retry only clicks while it is closed. */
const openNewRule = () =>
  expect(async () => {
    const editor = page.getByTestId('naming-editor')
    if (!(await editor.isVisible())) await page.getByTestId('naming-add').click({ timeout: 2000 })
    await expect(editor).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 40_000 })

/**
 * The app saves exports through a Blob and an anchor click; Playwright sees no download in Electron, so the page's
 * own path is observed: the Blob's text and the anchor's file name are recorded, and no native dialog opens.
 */
async function captureSave(trigger: () => Promise<unknown>): Promise<{ name: string; text: string }> {
  await page.evaluate(() => {
    const w = window as unknown as { __gg?: { blobs: Map<string, Promise<string>>; saved: { name: string; text: Promise<string> }[] } }
    if (w.__gg) {
      w.__gg.saved.length = 0
      return
    }
    const state = { blobs: new Map<string, Promise<string>>(), saved: [] as { name: string; text: Promise<string> }[] }
    w.__gg = state
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      const url = create(obj)
      if (obj instanceof Blob) state.blobs.set(url, obj.text())
      return url
    }
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && state.blobs.has(this.href)) {
        state.saved.push({ name: this.download, text: state.blobs.get(this.href)! })
        return
      }
      return click.call(this)
    }
  })
  await trigger()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __gg: { saved: unknown[] } }).__gg.saved.length), { timeout: 15_000 }).toBeGreaterThan(0)
  return page.evaluate(async () => {
    const first = (window as unknown as { __gg: { saved: { name: string; text: Promise<string> }[] } }).__gg.saved[0]!
    return { name: first.name, text: await first.text }
  })
}

/** Reopens the file browser until the named rows' badge counts are what is expected (the check runs in the background). */
async function expectBadges(expected: Record<string, number>, why: string) {
  await expect
    .poll(
      async () => {
        await page.goto(`${base}/files`)
        await expect(page.getByTestId('files-count')).toBeVisible({ timeout: 60_000 })
        const out: Record<string, number> = {}
        for (const name of Object.keys(expected)) {
          const row = page.getByTestId('file-row').filter({ hasText: name })
          await expect(row).toHaveCount(1, { timeout: 15_000 })
          out[name] = await row.getByTestId('file-naming-badge').count()
        }
        return out
      },
      { timeout: 90_000, intervals: [1500, 3000], message: why },
    )
    .toEqual(expected)
}

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-naming-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  let n = 0
  for (const rel of [GOOD, FIXABLE, HOPELESS, FORMULA, LONG]) put(rel, await pngBytes(2 + n++, 2)) // different bytes each
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'naming-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// ------------------------------------------------------------------ the editor

test.describe('1. a rule in the editor', () => {
  test('a bad pattern shows its column; a good one shows live preview counts and failing samples', async () => {
    await openSettings()
    await openNewRule()
    await page.getByTestId('naming-pattern').fill('{a:any}{b:any}.png')
    await expect(page.getByTestId('naming-pattern-error')).toContainText(/Column \d+/)

    await page.getByTestId('naming-pattern').fill(PATTERN)
    await expect(page.getByTestId('naming-pattern-error')).toHaveCount(0)
    await page.getByTestId('naming-folders').fill('Art/Textures/**')
    await page.getByTestId('naming-id').fill('textures')
    await expect(page.getByTestId('naming-preview-counts')).toContainText('3 files in scope: 1 pass, 2 fail.', { timeout: 30_000 })
    await expect(page.getByTestId('naming-sample')).toHaveCount(2)
    await expect(page.getByTestId('naming-sample').filter({ hasText: 't rock n.png' })).toContainText('Suggested name: T_Rock_N.png')
    await expect(page.getByTestId('naming-sample').filter({ hasText: 'screenshot' })).not.toContainText('Suggested name')
  })

  test('saving the rule badges the failing files, and only those', async () => {
    await openSettings()
    await openNewRule()
    await page.getByTestId('naming-pattern').fill(PATTERN)
    await page.getByTestId('naming-folders').fill('Art/Textures/**')
    await page.getByTestId('naming-id').fill('textures')
    await page.getByTestId('naming-save').click()
    await expect(page.getByTestId('naming-rule')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.getByTestId('naming-editor')).toHaveCount(0)

    await expectBadges({ 't rock n.png': 1, 'screenshot (3).png': 1, 'T_Rock_N.png': 0 }, 'the failing files to get their naming badges')
    await expect(page.getByTestId('file-row').filter({ hasText: 't rock n.png' }).getByTestId('file-naming-badge')).toContainText('Naming warning')
  })

  test('the file page names the problem and offers a suggestion that can be copied', async () => {
    const bad = await fileByPath(page, base, FIXABLE)
    await page.goto(`${base}/files/${bad.id}`)
    await expect(page.getByTestId('file-naming')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('file-naming-problems')).not.toBeEmpty()
    await expect(page.getByTestId('file-naming-suggestion')).toHaveText('T_Rock_N.png')
    // Record what is put on the clipboard (the real one belongs to the machine running the test).
    await page.evaluate(() => {
      const w = window as unknown as { __copied?: string }
      navigator.clipboard.writeText = async (t: string) => void (w.__copied = t)
    })
    await clickUntil(
      () => page.getByTestId('file-naming').getByTestId('copy-text'),
      () => expect(page.getByTestId('file-naming').getByRole('status').filter({ hasText: 'Copied' })).toHaveCount(1, { timeout: 2000 }),
    )
    expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe('T_Rock_N.png')
    expect(fs.existsSync(onDisk(FIXABLE)), 'nothing was renamed').toBe(true)
  })
})

// ------------------------------------------------------------------ presets

test.describe('2. presets', () => {
  let exported = ''
  const preset = () => page.locator('[data-testid="naming-preset"][data-name="Team textures"]')

  test('save the schema as a preset and export it as JSON', async () => {
    await openSettings()
    await expect(page.getByTestId('naming-rule')).toHaveCount(1, { timeout: 30_000 })
    await expect(async () => {
      if (!(await preset().count())) {
        await page.getByTestId('naming-preset-name').fill('Team textures')
        await page.getByTestId('naming-preset-save').click({ timeout: 2000 })
      }
      await expect(preset()).toHaveCount(1, { timeout: 3000 })
    }).toPass({ timeout: 40_000 })
    const saved = await captureSave(() => page.getByTestId('naming-preset-export').click())
    expect(saved.name).toMatch(/\.naming\.json$/)
    const json = JSON.parse(saved.text) as { schema: number; rules: { pattern: string }[] }
    expect(json.schema).toBe(1)
    expect(json.rules.map((r) => r.pattern)).toEqual([PATTERN])
    exported = saved.text
  })

  test('delete it, then import the exported file: the same preset comes back; a bad file is refused', async () => {
    await openSettings()
    await expect(preset()).toHaveCount(1, { timeout: 30_000 })
    await expect(async () => {
      const confirm = page.getByTestId('naming-preset-confirm')
      if (!(await confirm.isVisible())) await page.getByTestId('naming-preset-delete').click({ timeout: 2000 })
      await expect(confirm).toBeVisible({ timeout: 5000 })
    }).toPass({ timeout: 40_000 })
    await page.getByTestId('naming-preset-confirm').click()
    await expect(preset()).toHaveCount(0)

    await page.getByText('Import a preset').click()
    await page.getByTestId('naming-import-file').setInputFiles({ name: 'bad.naming.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":1,"rules":[{"id":"x","pattern":"{a:any}{b:any}"}]}') })
    await expect(page.getByTestId('naming-preset-message')).toContainText('not a naming schema')
    await expect(page.getByTestId('naming-preset')).toHaveCount(0)

    await page.getByTestId('naming-import-file').setInputFiles({ name: 'Team textures.naming.json', mimeType: 'application/json', buffer: Buffer.from(exported) })
    await expect(preset()).toHaveCount(1, { timeout: 15_000 })
    await expect(preset()).toContainText('(1 rules)')
    // It survives a reload (stored with the profile).
    await expect
      .poll(async () => JSON.stringify(await (await page.request.get(`${base}/profiles/current`)).json()), { timeout: 15_000, message: 'the preset to be saved on the profile' })
      .toContain('Team textures')
    await page.reload()
    await expect(preset()).toHaveCount(1, { timeout: 30_000 })
  })
})

// ------------------------------------------------------------------ the repo file

test.describe('3. a committed .gamegrid/naming.json', () => {
  const repoSchema = JSON.stringify({ schema: 1, rules: [{ id: 'from-repo', description: 'Textures, from the repo', scope: { folders: ['Art/Textures/**'] }, pattern: 'screenshot ({n:#}).{ext:png}', chars: 'any', severity: 'error' }] }, null, 2)

  async function expectSettings(testId: string, why: string) {
    await expect
      .poll(
        async () => {
          await openSettings()
          return page.getByTestId(testId).count()
        },
        { timeout: 90_000, intervals: [1500, 3000], message: why },
      )
      .toBe(1)
  }

  test('it wins: the editor is read-only, shows its rule, and the app refuses to overwrite it', async () => {
    put('.gamegrid/naming.json', repoSchema)
    await expectSettings('naming-from-repo', 'the repo file to take over')
    await expect(page.getByTestId('naming-rule')).toHaveCount(1)
    await expect(page.getByTestId('naming-rule')).toHaveAttribute('data-rule', 'from-repo')
    await expect(page.getByTestId('naming-add')).toHaveCount(0)
    await expect(page.getByTestId('naming-rule-edit')).toHaveCount(0)
    await expect(page.getByTestId('naming-rule-delete')).toHaveCount(0)
    await expect(page.getByTestId('naming-preset-apply')).toBeDisabled()

    // A write from the app is refused with 409, and the file is untouched.
    const status = await page.evaluate(async () => {
      const projects = (await (await fetch('/api/projects?limit=1&depth=0&sort=id')).json()) as { docs: { id: number }[] }
      return (await fetch(`/naming/schema?project=${projects.docs[0]!.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schema: 1, rules: [] }) })).status
    })
    expect(status).toBe(409)
    expect(fs.readFileSync(onDisk('.gamegrid/naming.json'), 'utf8')).toBe(repoSchema)
  })

  test('files are checked against the repo rules: the badges move', async () => {
    await expectBadges({ 'T_Rock_N.png': 1, 'screenshot (3).png': 0 }, 'files to be re-checked against the repo rules')
    await expect(page.getByTestId('file-row').filter({ hasText: 'T_Rock_N.png' }).getByTestId('file-naming-badge')).toContainText('Naming error')
  })

  test('an invalid repo file is reported, and the rules saved in GameGrid apply again', async () => {
    put('.gamegrid/naming.json', '{ this is not json')
    await expectSettings('naming-repo-error', 'the invalid file to be reported')
    await expect(page.getByTestId('naming-repo-error')).toContainText('not valid JSON')
    await expect(page.getByTestId('naming-from-repo')).toHaveCount(0)
    await expect(page.getByTestId('naming-rule')).toHaveAttribute('data-rule', 'textures')
    fs.rmSync(path.join(projectRoot, '.gamegrid'), { recursive: true, force: true })
    await expectBadges({ 'T_Rock_N.png': 0, 'screenshot (3).png': 1 }, 'the app rules to apply again')
  })
})

// ------------------------------------------------------------------ audits

test.describe('4. audits', () => {
  let before: ReturnType<typeof snapshotTree> | undefined

  const card = (id = 'portability') => page.locator(`[data-testid="audit-card"][data-audit="${id}"]`)
  const finding = (code: string, text: string) => page.locator(`[data-testid="audit-finding"][data-code="${code}"]`).filter({ hasText: text })
  /** The id of the run on screen, or 0 when none is. getAttribute on a missing link would wait the whole action timeout. */
  const runId = async () => {
    const link = page.getByTestId('audit-export-md')
    if (!(await link.count())) return 0
    return Number(/runs\/(\d+)\//.exec((await link.getAttribute('href')) ?? '')?.[1] ?? 0)
  }

  /** Runs an audit and waits for the results of the NEW run. */
  async function runAudit(id = 'portability') {
    await page.goto(`${base}/audits?audit=${id}`)
    await expect(card(id)).toBeVisible({ timeout: 60_000 })
    const had = await card(id).getByTestId('audit-open').count()
    if (had) await expect(page.getByTestId('audit-export-md')).toBeVisible({ timeout: 30_000 })
    const previous = had ? await runId() : 0
    // One click, and never a second: the card still says "done" for the old run until the page hears of the new one,
    // and a repeated click starts another run. That run replaces the results later, closing an open waive form.
    // No retry is needed: the cards are drawn only after the page has hydrated and fetched them.
    const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `/runtime/audits/${id}/run`)
    await card(id).getByTestId('audit-run').click()
    // Only the status is read: the page never reads this body, and asking Playwright for it did not return.
    expect((await started).status(), 'the run was accepted').toBe(202)
    // Only the new run can have a greater id, and its export link is drawn only with its finished results.
    await expect.poll(runId, { timeout: 120_000, message: `the results of a run after ${previous}` }).toBeGreaterThan(previous)
    await expect(card(id)).toHaveAttribute('data-status', 'done')
    await expect(page.getByTestId('audit-summary')).toContainText('shown', { timeout: 30_000 })
  }

  test('the portability audit finds the non-ASCII name and the too-long path', async () => {
    await waitSettled(page, base)
    before = snapshotTree(projectRoot)
    await runAudit()
    await expect(finding('non-ascii', 'HYPERLINK')).toHaveCount(1)
    await expect(finding('path-too-long', 'a-very-long-file-name')).toHaveCount(1)
    await expect(finding('path-too-long', 'a-very-long-file-name')).toHaveAttribute('data-state', 'new')
  })

  test('waiving a finding hides it; after a rerun it stays hidden and the counts change', async () => {
    await runAudit()
    const countsBefore = (await card().getByTestId('audit-last-run').innerText()).split('·')[0]!.trim()
    const target = finding('path-too-long', 'a-very-long-file-name')
    // count() does not wait, and the rows are fetched separately from the run: wait for them first (CI counted 0).
    await expect(target).toHaveCount(1, { timeout: 30_000 })
    await expect(finding('non-ascii', 'HYPERLINK')).toHaveCount(1)
    const totalBefore = await page.getByTestId('audit-finding').count()
    await target.getByTestId('waive-open').click()
    await expect(page.getByTestId('waive-confirm')).toBeDisabled()
    await page.getByTestId('waive-reason').fill('legacy folder, builds do not use it')
    await page.getByTestId('waive-confirm').click()
    await expect(target).toHaveCount(0, { timeout: 30_000 })
    await expect(page.getByTestId('audit-summary')).toContainText('1 waived and hidden')

    await runAudit()
    await expect(finding('path-too-long', 'a-very-long-file-name')).toHaveCount(0)
    await expect(finding('non-ascii', 'HYPERLINK')).toHaveAttribute('data-state', 'still')
    await expect(page.getByTestId('audit-finding')).toHaveCount(totalBefore - 1)
    await expect(page.getByTestId('audit-summary')).toContainText('1 waived and hidden')
    await expect
      .poll(async () => (await card().getByTestId('audit-last-run').innerText()).split('·')[0]!.trim(), { timeout: 30_000, message: `the card counts to differ from "${countsBefore}"` })
      .not.toBe(countsBefore)
  })

  test('CSV and Markdown exports use relative paths; a cell that looks like a formula is defused', async () => {
    await page.goto(`${base}/audits?audit=portability`)
    await expect(page.getByTestId('audit-export-csv')).toBeVisible({ timeout: 60_000 })
    const get = async (format: 'csv' | 'md') => {
      const href = (await page.getByTestId(`audit-export-${format}`).getAttribute('href'))!
      const res = await page.request.get(new URL(href, base).toString())
      expect(res.status(), format).toBe(200)
      expect(res.headers()['content-disposition'] ?? '', `${format} is offered as a file`).toMatch(new RegExp(`attachment.*\\.${format}`))
      return res.text()
    }
    const csv = await get('csv')
    const md = await get('md')
    for (const text of [csv, md]) {
      expect(text).toContain('HYPERLINK')
      expect(text).not.toContain(projectRoot)
      expect(text).not.toContain(projectRoot.replace(/\\/g, '/'))
      expect(text).not.toContain(path.basename(tmp))
    }
    // The dangerous cell is led by an apostrophe, and no cell starts with = + - @ (inside or outside quotes).
    expect(csv).toMatch(/(^|,)"?'=HYPERLINK/m)
    expect(csv).not.toMatch(/(^|,)"?[=+@-]/m)
    expect(md).toMatch(/^#/m)

    // Full paths only when asked for.
    await expect(async () => {
      await page.getByTestId('audit-export-absolute').check()
      await expect(page.getByTestId('audit-export-csv')).toHaveAttribute('href', /absolute=1/, { timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    const full = await get('csv')
    expect(full.replace(/\\/g, '/').toLowerCase()).toContain(path.basename(tmp).toLowerCase())
  })

  test('the naming audit lists the failing files with their suggestion', async () => {
    await runAudit('naming')
    await expect(page.getByTestId('audit-finding').filter({ hasText: 't rock n.png' })).toContainText('T_Rock_N.png', { timeout: 30_000 })
  })

  test('auditing and exporting changed nothing in the fixture folder', () => {
    expect(before?.size ?? 0, 'the snapshot saw the fixture').toBeGreaterThan(5)
    assertUnchanged(projectRoot, before!)
  })
})

// ------------------------------------------------------------------ the normal flow (last: it adds folders and a project)

test.describe('5. folders added the ordinary way', () => {
  interface Project {
    id: number
    name: string
  }
  const list = async <T>(url: string) => ((await (await page.request.get(`${base}${url}`)).json()) as { docs: T[] }).docs
  const projects = () => list<Project>('/api/projects?limit=0&depth=0&sort=id')
  const projectOf = async (name: string) => (await list<{ name: string; project?: number | null }>('/api/folder-sources?limit=0&depth=0')).find((s) => s.name === name)?.project ?? null

  async function addPlainFolder(name: string, file: string) {
    const root = path.join(tmp, name)
    fs.mkdirSync(path.join(root, name), { recursive: true })
    fs.writeFileSync(path.join(root, name, file), await pngBytes(9 + name.length, 9))
    await addFolder(page, base, name, root)
    await waitSettled(page, base)
  }

  /** The live preview, in the current project, of a rule over one folder name. */
  async function previewCounts(folder: string): Promise<Locator> {
    await openSettings()
    await openNewRule()
    await page.getByTestId('naming-pattern').fill(PATTERN)
    await page.getByTestId('naming-folders').fill(`${folder}/**`)
    await page.getByTestId('naming-id').fill(`rule-${folder}`)
    return page.getByTestId('naming-preview-counts')
  }

  test('with one project: the folder joins it and the naming preview covers it, with no extra step', async () => {
    await addPlainFolder('PlainOne', 'wrong name.png')
    const [only] = await projects()
    expect(await projectOf('PlainOne')).toBe(only!.id)
    await expect(await previewCounts('PlainOne')).toContainText('1 files in scope: 0 pass, 1 fail.', { timeout: 30_000 })
  })

  test('with two projects: a folder added while the second is current belongs to it, and only it', async () => {
    await page.goto(`${base}/sources`)
    await expect(page.getByTestId('project-selector')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      const name = page.getByTestId('project-new-name')
      if (!(await name.isVisible())) await page.getByTestId('project-new').click({ timeout: 2000 })
      await expect(name).toBeVisible({ timeout: 5000 })
    }).toPass({ timeout: 40_000 })
    await page.getByTestId('project-new-name').fill('Project B')
    await page.getByTestId('project-create').click()
    await expect(page.getByTestId('project-select').locator('option:checked')).toHaveText('Project B', { timeout: 30_000 })
    const all = await projects()
    const a = all[0]!
    const b = all.find((p) => p.name === 'Project B')!
    await expect
      .poll(async () => JSON.stringify(await (await page.request.get(`${base}/profiles/current`)).json()), { timeout: 15_000, message: 'the current project to be saved' })
      .toContain(`"currentProject":${b.id}`)

    await addPlainFolder('PlainTwo', 'also wrong.png')
    expect(await projectOf('PlainTwo'), 'the current project, not the first one and not none').toBe(b.id)
    expect(await projectOf('PlainOne'), 'earlier folders keep their project').toBe(a.id)
    await page.goto(`${base}/sources`)
    await expect(page.getByTestId('source-project').first()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('source-unassigned')).toHaveCount(0)

    // In B the new folder is covered; project A's folder is not.
    await expect(await previewCounts('PlainTwo')).toContainText('1 files in scope: 0 pass, 1 fail.', { timeout: 30_000 })
    await page.getByTestId('naming-folders').fill('PlainOne/**')
    await expect(page.getByTestId('naming-preview-counts')).toContainText('0 files in scope', { timeout: 30_000 })

    // Back in A, it is the other way round.
    await page.goto(`${base}/sources`)
    await expect(async () => {
      await page.getByTestId('project-select').selectOption(String(a.id))
      await expect(page.getByTestId('project-select')).toHaveValue(String(a.id), { timeout: 3000 })
    }).toPass({ timeout: 30_000 })
    await expect
      .poll(async () => JSON.stringify(await (await page.request.get(`${base}/profiles/current`)).json()), { timeout: 15_000 })
      .toContain(`"currentProject":${a.id}`)
    await expect(await previewCounts('PlainTwo')).toContainText('0 files in scope', { timeout: 30_000 })
  })
})
