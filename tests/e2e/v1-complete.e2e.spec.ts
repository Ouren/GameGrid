/**
 * v1 completion gate, in the PACKAGED app (branch v1/completion):
 *  1. OBJ, STL and PLY previews render (a non-flat screenshot), and a damaged mesh fails politely;
 *  2. a threaded note with a reply, an https link that opens outside the app, hostile pasted HTML that does not survive
 *     a save and a reload, and "note deleted" where a note with replies was removed;
 *  3. a task created, set to done and shown on the asset page;
 *  4. a custom field defined in Settings that appears on the asset form, validates and saves.
 * Fixtures come from tests/helpers/fixturesMesh.ts, built from the formats' public layouts. Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildMeshFixtures, type MeshFixtureSet } from '../helpers/fixturesMesh'
import { STALE_SOCKET_RETRY } from '../helpers/e2eCi'
import { distinctColors, hueShare } from '../helpers/fixturesPreview'
import { createVersion, fileByPath } from '../helpers/reviewApi'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string
let meshes: MeshFixtureSet

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-v1c-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  meshes = await buildMeshFixtures()
  for (const f of Object.values(meshes.files)) {
    const abs = path.join(projectRoot, ...f.file.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, f.bytes)
  }
  // The file `../escape.mtl` lives one level above the fixture root, where it must never be read.
  for (const o of meshes.outside) fs.writeFileSync(path.resolve(projectRoot, o.rel), o.bytes)
  // Keep WebGL rAF/compositor rendering active on Windows DWM via secondary display `showInactive()`.
  ;({ app, page, base } = await launchApp(userData, { GG_TEST_SHELL: 'record', GG_TEST_HEADLESS: '0' }))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'v1c-fixture', projectRoot)
  await waitSettled(page, base)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const preview = () => page.getByTestId('preview')

async function openFilePage(relPath: string) {
  const f = await fileByPath(page, base, relPath)
  await page.goto(`${base}/files/${f.id}`)
  await expect(preview()).toBeVisible({ timeout: 60_000 })
}

/** A screenshot of the preview once frames are being drawn. */
async function renderedShot(): Promise<Buffer> {
  await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
  const canvas = preview().locator('canvas')
  await expect(canvas).toBeVisible()
  let shot = await preview().screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
  await expect
    .poll(
      async () => {
        shot = await preview().screenshot({ style: HIDE_VIEWPORT_OVERLAYS })
        return distinctColors(shot)
      },
      { timeout: 60_000, intervals: [300, 600], message: 'a shaded mesh: more than a flat background' },
    )
    .toBeGreaterThanOrEqual(4)
  return shot
}

// ------------------------------------------------------------------ 1. mesh previews

test.describe('1. OBJ, STL and PLY previews', () => {
  const GOOD = [
    ['objCube', 'obj'],
    ['objPolygons', 'obj'],
    ['stlBinary', 'stl'],
    ['stlBinarySolid', 'stl'],
    ['stlAscii', 'stl'],
    ['plyAscii', 'ply'],
    ['plyLe', 'ply'],
    ['plyBe', 'ply'],
  ] as const

  for (const [key, kind] of GOOD) {
    test(`${key} renders as ${kind} and is not flat`, async () => {
      await openFilePage(meshes.files[key]!.file)
      await expect(preview()).toHaveAttribute('data-kind', kind)
      const shot = await renderedShot()
      expect(await distinctColors(shot)).toBeGreaterThanOrEqual(4)
    })
  }

  test('PLY vertex colours reach the screen; a plain STL stays neutral grey', async () => {
    const saturated = async (key: string) => {
      await openFilePage(meshes.files[key]!.file)
      const shot = await renderedShot()
      const r = await hueShare(shot, [255, 0, 0])
      const g = await hueShare(shot, [0, 255, 0])
      const b = await hueShare(shot, [0, 0, 255])
      return r + g + b
    }
    const ply = await saturated('plyAscii')
    const stl = await saturated('stlBinary')
    expect(ply, 'vertex colours show').toBeGreaterThan(0.005)
    expect(stl, 'an STL has no colour').toBeLessThan(ply / 2)
  })

  for (const key of ['stlLieBig', 'stlLieHuge', 'plyLieVertices', 'plyLieFaces'] as const) {
    test(`${key} (a lying count) fails politely and the app keeps working`, async () => {
      await openFilePage(meshes.files[key]!.file)
      // Either the viewer's own refusal or the page's "could not read" message from the analysis error.
      await expect(page.getByText(/Could not (preview|read) this file/).first()).toBeVisible({ timeout: 60_000 })
      await expect(page.locator('[data-testid="preview"][data-rendered="true"]')).toHaveCount(0)
      // The app is still alive and answers.
      const res = await page.request.get(`${base}/runtime/status`, STALE_SOCKET_RETRY)
      expect(res.ok()).toBe(true)
    })
  }

  test('an OBJ whose mtllib points outside the folder still renders (neutral material) and never reads the outside file', async () => {
    await openFilePage(meshes.files.objEscape!.file)
    await expect(preview()).toHaveAttribute('data-kind', 'obj')
    await expect(preview()).toHaveAttribute('data-rendered', 'true', { timeout: 90_000 })
    // Nothing was loaded from above the root: the server log shows no read of escape.mtl.
    const log = path.join(userData, 'server.log')
    if (fs.existsSync(log)) expect(fs.readFileSync(log, 'utf8')).not.toContain('SECRET_1')
  })
})

// ------------------------------------------------------------------ 2. notes

let assetId: number | string

test.describe('2. notes', () => {
  const notes = () => page.getByTestId('note')
  const topNotes = () => page.locator('[data-testid="note"][data-depth="0"]')
  const replies = () => page.locator('[data-testid="note"][data-depth="1"]')

  async function openAsset() {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('asset-title')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('note-thread')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('note-editor').first()).toBeVisible({ timeout: 30_000 })
  }

  /** Types into an editor and submits it. A click before the page hydrated is dropped, so the typed text is checked first. */
  async function writeNote(scope: ReturnType<Page['locator']>, body: string) {
    const editor = scope.getByTestId('note-editor')
    await expect(async () => {
      await editor.click()
      await page.keyboard.press('Control+A')
      await page.keyboard.press('Delete')
      await page.keyboard.type(body)
      await expect(editor).toContainText(body, { timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    await scope.getByTestId('note-submit').click()
  }

  test('setup: an asset with a version', async () => {
    const mesh = await fileByPath(page, base, meshes.files.stlBinary!.file)
    ;({ assetId } = await createVersion(page, [mesh.id], 'v1c'))
    await openAsset()
    await expect(notes()).toHaveCount(0)
  })

  test('a note, then a reply: the reply sits under it and both survive a reload', async () => {
    await openAsset()
    await writeNote(page.getByTestId('note-new'), 'first note ZZ1')
    await expect(topNotes()).toHaveCount(1, { timeout: 30_000 })
    await expect(topNotes().first().getByTestId('note-body')).toContainText('first note ZZ1')
    await expect(topNotes().first().getByTestId('note-author')).not.toHaveText('')

    await topNotes().first().getByTestId('note-reply').click()
    await writeNote(page.getByTestId('note-reply-form'), 'a reply ZZ2')
    await expect(replies()).toHaveCount(1, { timeout: 30_000 })
    await expect(replies().first().getByTestId('note-body')).toContainText('a reply ZZ2')

    await page.reload()
    await expect(topNotes()).toHaveCount(1, { timeout: 30_000 })
    await expect(replies()).toHaveCount(1)
    await expect(replies().first()).toContainText('a reply ZZ2')
  })

  test('pasted HTML: <img onerror>, <script> and javascript: links do not survive a save and a reload', async () => {
    await openAsset()
    const composer = page.getByTestId('note-new')
    const editor = composer.getByTestId('note-editor')
    await editor.click()
    const html =
      '<p>PASTED ZZ3 <a href="javascript:window.__pwned=1">evil link</a></p>' +
      '<img src="x" onerror="window.__pwned=1">' +
      '<script>window.__pwned=1</script>' +
      '<p onclick="window.__pwned=1" style="position:fixed">styled</p>'
    await page.evaluate(
      ([h]) => {
        const ed = document.querySelector('[data-testid="note-new"] [data-testid="note-editor"]') as HTMLElement
        const dt = new DataTransfer()
        dt.setData('text/html', h!)
        dt.setData('text/plain', 'PASTED ZZ3 evil link styled')
        ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      },
      [html],
    )
    await expect(editor).toContainText('PASTED ZZ3')
    await composer.getByTestId('note-submit').click()
    await expect(notes().filter({ hasText: 'PASTED ZZ3' })).toHaveCount(1, { timeout: 30_000 })

    const check = async (when: string) => {
      const dirty = await page.evaluate(() => {
        const bodies = [...document.querySelectorAll('[data-testid="note-body"]')].filter((b) => b.textContent?.includes('PASTED ZZ3'))
        const joined = bodies.map((b) => b.innerHTML).join('\n')
        const hrefs = [...document.querySelectorAll('[data-testid="note-body"] a')].map((a) => a.getAttribute('href') ?? '')
        return {
          html: joined,
          hasScript: bodies.some((b) => b.querySelector('script, iframe, object, embed, style')),
          hasHandler: /\son[a-z]+\s*=/i.test(joined),
          hasImg: bodies.some((b) => b.querySelector('img')),
          badHref: hrefs.filter((h) => /^\s*(javascript|data|vbscript):/i.test(h)),
          pwned: (window as unknown as { __pwned?: number }).__pwned ?? null,
        }
      })
      expect(dirty.hasScript, `${when}: no script/iframe/style element`).toBeFalsy()
      expect(dirty.hasHandler, `${when}: no inline event handler in ${dirty.html}`).toBe(false)
      expect(dirty.badHref, `${when}: no javascript: link`).toEqual([])
      expect(dirty.hasImg, `${when}: the pasted <img> is gone`).toBe(false)
      expect(dirty.pwned, `${when}: nothing ran`).toBeNull()
    }
    await check('after the save')
    await page.reload()
    await expect(notes().filter({ hasText: 'PASTED ZZ3' })).toHaveCount(1, { timeout: 30_000 })
    await check('after the reload')
    await expect(notes().filter({ hasText: 'PASTED ZZ3' }).first()).toContainText('evil link') // the visible text stays
  })

  test('deleting a note that has replies leaves "note deleted" and keeps the reply; one without replies disappears', async () => {
    await openAsset()
    const byText = topNotes().filter({ hasText: 'first note ZZ1' })
    await expect(byText).toHaveCount(1)
    // The text goes away with the note, so find it by id from here on.
    const noteId = await byText.getAttribute('data-id')
    const first = page.locator(`[data-testid="note"][data-id="${noteId}"]`)
    await first.getByTestId('note-delete').first().click()
    await first.getByTestId('note-delete-confirm').first().click()
    await expect(first.getByTestId('note-deleted').first()).toHaveText(/note deleted/i, { timeout: 30_000 })
    await expect(first).toHaveAttribute('data-deleted', 'true')
    await expect(page.locator('body')).not.toContainText('first note ZZ1')
    await expect(replies().filter({ hasText: 'a reply ZZ2' })).toHaveCount(1)

    // A note without replies is removed outright.
    const pasted = topNotes().filter({ hasText: 'PASTED ZZ3' })
    const before = await topNotes().count()
    await pasted.getByTestId('note-delete').first().click()
    await pasted.getByTestId('note-delete-confirm').first().click()
    await expect(topNotes()).toHaveCount(before - 1, { timeout: 30_000 })

    await page.reload()
    await expect(page.getByTestId('note-deleted')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('body')).not.toContainText('first note ZZ1')
  })
})

// ------------------------------------------------------------------ 3. tasks

/** Makes `name` the current project (the sidebar selector; with one project there is nothing to choose). */
async function selectProject(name: string) {
  await expect(page.getByTestId('project-selector')).toBeVisible({ timeout: 60_000 })
  const select = page.getByTestId('project-select')
  if (await select.isVisible()) {
    await select.selectOption({ label: name })
    await expect(select.locator('option:checked')).toHaveText(name)
  } else {
    await expect(page.getByTestId('project-current')).toContainText(name)
  }
}


test.describe('3. tasks', () => {
  const taskRows = () => page.getByTestId('task-row')

  test('a task created on the asset page and set to done shows there and on /tasks', async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('task-form')).toBeVisible({ timeout: 60_000 })
    await expect(async () => {
      await page.getByTestId('task-title').fill('Fix the pivot ZZT')
      await page.getByTestId('task-create').click()
      await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' })).toHaveCount(1, { timeout: 4000 })
    }).toPass({ timeout: 60_000 })
    const row = taskRows().filter({ hasText: 'Fix the pivot ZZT' })
    await expect(row).toHaveAttribute('data-status', 'todo')

    await row.getByTestId('task-edit').click()
    await expect(page).toHaveURL(/\/tasks\/\d+/, { timeout: 30_000 })
    await page.getByTestId('task-status').selectOption('done')
    await expect(page.getByTestId('task-saved')).toBeVisible({ timeout: 30_000 })
    await page.goto(`${base}/assets/${assetId}`)
    await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' })).toHaveAttribute('data-status', 'done', { timeout: 30_000 })
    await expect(row.getByTestId('task-status-badge')).toContainText(/done/i)

    await page.reload()
    await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' })).toHaveAttribute('data-status', 'done', { timeout: 30_000 })

  })

  test('a task without a title cannot be created: the button stays disabled for an empty or blank title', async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('task-form')).toBeVisible({ timeout: 60_000 })
    const before = await taskRows().count()
    await expect(page.getByTestId('task-create')).toBeDisabled()
    await page.getByTestId('task-title').fill('   ')
    await expect(page.getByTestId('task-create')).toBeDisabled()
    await page.getByTestId('task-title').fill('x')
    await expect(page.getByTestId('task-create')).toBeEnabled()
    await page.getByTestId('task-title').fill('')
    await expect(page.getByTestId('task-create')).toBeDisabled()
    await expect(taskRows()).toHaveCount(before)
  })
})

// ------------------------------------------------------------------ 4. custom fields

test.describe('4. custom fields', () => {
  const fieldRow = (key: string) => page.locator(`[data-testid="fd-row"][data-key="${key}"]`)

  /** The entity switch is a segmented control: click "Assets" until it is the checked one (a click before hydration is dropped). */
  async function chooseAssets() {
    await expect(async () => {
      await page.getByTestId('fd-entity').getByText('Assets', { exact: true }).click()
      await expect(page.getByTestId('fd-entity').getByRole('radio', { name: 'Assets' })).toBeChecked({ timeout: 2000 })
    }).toPass({ timeout: 30_000 })
  }

  async function defineField(key: string, label: string, type: string, required: boolean) {
    await expect(async () => {
      if (!(await page.getByTestId('fd-editor').isVisible())) await page.getByTestId('fd-add').click()
      await page.getByTestId('fd-key').fill(key)
      await page.getByTestId('fd-label').fill(label)
      await page.getByTestId('fd-type').selectOption(type)
      if (required) await page.getByTestId('fd-required').check()
      await expect(page.getByTestId('fd-key')).toHaveValue(key, { timeout: 2000 })
      if (required) await expect(page.getByTestId('fd-required')).toBeChecked({ timeout: 2000 })
    }).toPass({ timeout: 30_000 })
    await page.getByTestId('fd-save').click()
    await expect(fieldRow(key)).toHaveCount(1, { timeout: 30_000 })
    // What the server stored: a lost "required" fails here, not one test later on the asset form.
    if (required) await expect(fieldRow(key)).toContainText('required')
  }

  test('define two fields on Assets in Settings; a bad key is refused', async () => {
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('custom-fields-section')).toBeVisible({ timeout: 60_000 })
    await chooseAssets()

    // A key must be lower-case letters, digits and underscores, starting with a letter.
    await page.getByTestId('fd-add').click()
    await page.getByTestId('fd-key').fill('Bad Key!')
    await page.getByTestId('fd-label').fill('Bad')
    await page.getByTestId('fd-save').click()
    await expect(page.getByTestId('fd-error-key')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('fd-cancel').click()

    await defineField('poly_budget', 'Poly budget', 'number', true)
    await defineField('ref_url', 'Reference URL', 'url', false)
  })

  test('the asset form shows both fields, refuses a missing required value and a bad URL, then saves and keeps the values', async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('asset-form')).toBeVisible({ timeout: 60_000 })
    const budget = page.getByTestId('asset-cf-poly_budget')
    const url = page.getByTestId('asset-cf-ref_url')
    await expect(budget).toBeVisible()
    await expect(url).toBeVisible()
    await expect(page.getByText('Poly budget').first()).toBeVisible()
    await expect(budget).toHaveAttribute('required', '')

    // Required value missing: refused, nothing saved.
    await expect(async () => {
      await budget.fill('')
      await url.fill('https://example.com/ref')
      await page.getByTestId('asset-save').click()
      // Refused either by the browser (a required input left empty) or by the server's inline error.
      await expect
        .poll(
          async () =>
            (await budget.evaluate((el) => (el as HTMLInputElement).validity.valueMissing)) ||
            (await page.getByTestId('asset-cf-error-poly_budget').or(page.getByTestId('asset-error')).isVisible()),
          { timeout: 4000 },
        )
        .toBe(true)
    }).toPass({ timeout: 30_000 })
    await expect(page.getByTestId('asset-saved')).toHaveCount(0)

    // A number, but a URL that is not http(s): the URL is refused.
    await budget.fill('5000')
    await url.fill('ftp://example.com/x')
    await page.getByTestId('asset-save').click()
    await expect(page.getByTestId('asset-cf-error-ref_url')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('asset-cf-error-ref_url')).toContainText(/http/)
    await expect(page.getByTestId('asset-saved')).toHaveCount(0)

    // Valid: saved, and still there after a reload.
    await url.fill('https://example.com/ref')
    await page.getByTestId('asset-save').click()
    await expect(page.getByTestId('asset-saved')).toBeVisible({ timeout: 30_000 })
    await page.reload()
    await expect(page.getByTestId('asset-cf-poly_budget')).toHaveValue('5000', { timeout: 30_000 })
    await expect(page.getByTestId('asset-cf-ref_url')).toHaveValue('https://example.com/ref')
  })

  test('deleting a field definition removes it from the form', async () => {
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('custom-fields-section')).toBeVisible({ timeout: 60_000 })
    await chooseAssets()
    const row = fieldRow('ref_url')
    await expect(row).toHaveCount(1, { timeout: 30_000 })
    await row.getByTestId('fd-delete').click()
    await row.getByTestId('fd-delete-confirm').click()
    await expect(row).toHaveCount(0, { timeout: 30_000 })
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('asset-form')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('asset-cf-ref_url')).toHaveCount(0)
    await expect(page.getByTestId('asset-cf-poly_budget')).toHaveCount(1)
  })
})

// ------------------------------------------------------------------ 5. viewer and analyzer agree (last: a failure here must not hide the rest)

test.describe('5. viewer and analyzer agree on files whose declared count is wrong', () => {
  for (const [key, kind] of [['stlLieSmall', 'stl'], ['plyLieHuge', 'ply']] as const) {
    test(`${key}: the ${kind} analyzer refuses it, so the viewer must not draw it either`, async () => {
      const f = meshes.files[key]!
      const id = (await fileByPath(page, base, f.file)).id
      await expect
        .poll(async () => (await (await page.request.get(`${base}/api/file-metadata?where[fileRecordId][equals]=${id}&where[analyzer][equals]=${kind}&depth=0`)).json()).docs?.[0]?.error ?? '', {
          timeout: 60_000,
          message: `the ${kind} analyzer to record an error for the lying file`,
        })
        .not.toBe('')
      await openFilePage(f.file)
      await expect(page.getByText(/Could not (preview|read) this file/).first()).toBeVisible({ timeout: 60_000 })
      await expect(page.locator('[data-testid="preview"][data-rendered="true"]')).toHaveCount(0)
    })
  }
})

// ------------------------------------------------------------------ 6. links (last: a failure here must not hide the rest)

test.describe('6. links in notes', () => {
  const openAsset = async () => {
    await page.goto(`${base}/assets/${assetId}`)
    await expect(page.getByTestId('asset-title')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('note-editor').first()).toBeVisible({ timeout: 30_000 })
  }

  test('an https link in a note opens outside the app, and the app does not navigate', async () => {
    await openAsset()
    const composer = page.getByTestId('note-new')
    const editor = composer.getByTestId('note-editor')
    await editor.click()
    await page.keyboard.type('docs link')
    await page.keyboard.press('Control+A')
    await composer.getByTestId('note-link').click()
    await composer.getByTestId('note-link-url').fill('https://example.com/docs')
    await composer.getByTestId('note-link-apply').click()
    await composer.getByTestId('note-submit').click()
    const link = page.locator('[data-testid="note-body"] a[href="https://example.com/docs"]')
    await expect(link).toHaveCount(1, { timeout: 30_000 })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)
    await expect(link).toHaveAttribute('rel', /noreferrer/)

    // Record confirmation prompts and external URLs instead of opening a browser.
    await app.evaluate(({ dialog, shell }) => {
      const g = globalThis as unknown as { __dialogs?: string[]; __ext?: string[] }
      g.__dialogs = []
      g.__ext = []
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = (args.length === 2 ? args[1] : args[0]) as { message?: string } | undefined
        if (opts?.message) g.__dialogs!.push(opts.message)
        return { response: 1, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
      shell.openExternal = async (url: string) => {
        g.__ext!.push(url)
      }
    })
    const here = page.url()
    await link.click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { __ext?: string[] }).__ext ?? []), { timeout: 15_000, message: 'the link to be handed to the OS' })
      .toEqual(['https://example.com/docs'])
    const dialogs = await app.evaluate(() => (globalThis as unknown as { __dialogs?: string[] }).__dialogs ?? [])
    expect(dialogs).toContain('Open example.com in your browser?')
    expect(page.url(), 'the app window stays where it was').toBe(here)
  })
})

// ------------------------------------------------------------------ 7. /tasks follows the current project (last: a failure here must not hide the rest)

test.describe('7. the tasks page', () => {
  const taskRows = () => page.getByTestId('task-row')
  test('a done task of the current project is listed on /tasks, under its status filter only', async () => {
    // The record itself: stored as done, linked to the asset (checked through REST so a list-page problem is told apart).
    const stored = ((await (await page.request.get(`${base}/api/tasks?limit=0&depth=0`)).json()) as { docs: { title: string; status: string; asset?: unknown }[] }).docs.find((t) => t.title === 'Fix the pivot ZZT')
    expect(stored, 'the task is stored').toBeTruthy()
    expect(stored!.status).toBe('done')
    expect(String(stored!.asset), 'linked to the asset').toBe(String(assetId))
    await page.goto(`${base}/tasks`)
    await selectProject('v1c-project')
    await page.goto(`${base}/tasks`)
    await expect(page.getByTestId('tasks-count')).toBeVisible({ timeout: 60_000 })
    await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' }), 'on /tasks with no status filter').toHaveCount(1)
    await page.goto(`${base}/tasks?status=done`)
    await expect(page.getByTestId('tasks-count')).toBeVisible({ timeout: 60_000 })
    await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' })).toHaveCount(1)
    await page.goto(`${base}/tasks?status=todo`)
    await expect(page.getByTestId('tasks-count')).toBeVisible()
    await expect(taskRows().filter({ hasText: 'Fix the pivot ZZT' })).toHaveCount(0)
  })
})
