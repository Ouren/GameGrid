/**
 * The owner's top four ShotGrid-gap proposals, in the PACKAGED app (docs/contracts/review-filters-views-publishes.md §5):
 *  1. review status per version, with a newest-first history and a badge in the file browser;
 *  2. stacked filters (all/any, "not" per chip) that live in the URL and survive a reload;
 *  3. saved views, stored per profile;
 *  4. published-output records, with a "changed since publish" badge when the bytes change on disk.
 * Projects, assets and versions are created through REST (the UI does not create them in this wave). The filter result is
 * checked against an independent evaluator (tests/helpers/reviewApi.ts). Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { STALE_SOCKET_RETRY } from '../helpers/e2eCi'
import { addFolder, currentProfileName, ensureProfile, launchApp, switchProfile, waitSettled } from '../helpers/e2eApp'
import { pngBytes } from '../helpers/fixtures2d'
import { writePreviewProject } from '../helpers/fixturesPreview'
import { createVersion, fileByPath, listFiles, matches, postJson, type Clause } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string
let versionId: number | string
let photoOriginal: Buffer

const PHOTO = 'art/photo.png'
const CUBE = 'godot/models/cube.glb'

const main = () => page.getByTestId('sidebar-main')
const rows = () => main().getByTestId('file-row')
const rowFor = (name: string) => rows().filter({ hasText: name })
const currentProfile = () => currentProfileName(page)
const filesCount = () => main().getByTestId('files-count')
/** The number in the files count; -1 while the label has no number yet (still loading), so polls simply retry. */
const count = async () => Number(/(\d+)/.exec(await filesCount().innerText())?.[1] ?? -1)

async function openFiles(query = '') {
  await page.goto(`${base}/files${query}`)
  await expect(filesCount()).toBeVisible({ timeout: 60_000 })
}

/** What the browser should list: present, non-code files. */
async function listedFiles() {
  return (await listFiles(page, base)).filter((f) => f.status === 'present' && f.class !== 'code')
}

// ------------------------------------------------------------------ filter helpers

async function chips(): Promise<{ field: string; op: string; value: string }[]> {
  return main().getByTestId('filter-chip').evaluateAll((els) =>
    els.map((e) => ({ field: e.getAttribute('data-field') ?? '', op: e.getAttribute('data-op') ?? '', value: e.getAttribute('data-value') ?? '' })),
  )
}

async function addChip(field: string, op: 'is' | 'contains', value: string, negate = false) {
  await main().getByTestId('filter-add').click()
  await main().getByTestId('filter-field').selectOption(field)
  const opSel = main().getByTestId('filter-op')
  if (await opSel.isEnabled()) await opSel.selectOption(op)
  const not = main().getByTestId('filter-not')
  if (negate) await not.check()
  else if (await not.isChecked()) await not.uncheck()
  const val = main().getByTestId('filter-value')
  if ((await val.evaluate((e) => e.tagName)) === 'SELECT') await val.selectOption(value)
  else await val.fill(value)
  await main().getByTestId('filter-apply').click()
}

/** Saved views live in a popover behind `view-menu`: open it before looking at any view-* element (a closed menu holds none). */
async function openViews() {
  const menu = main().getByTestId('view-menu')
  await expect(async () => {
    if ((await menu.getAttribute('aria-expanded')) !== 'true') await menu.click()
    await expect(page.getByTestId('saved-views')).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 30_000 })
}

async function setMode(mode: 'all' | 'any') {
  const sw = main().getByTestId('filter-mode')
  // A segmented control with the labels "Match all" and "Match any".
  if ((await sw.getAttribute('data-mode')) !== mode) await sw.getByText(new RegExp(`match ${mode}`, 'i')).first().click()
  await expect(sw).toHaveAttribute('data-mode', mode)
}

const FILTER: { mode: 'any'; clauses: Clause[] } = {
  mode: 'any',
  clauses: [
    { field: 'name', op: 'contains', value: 'spr_new' },
    { field: 'name', op: 'contains', value: 'photo' },
    { field: 'type', op: 'is-not', value: 'png' }, // the one "not" chip
  ],
}

async function buildFilter() {
  await addChip('name', 'contains', 'spr_new')
  await addChip('name', 'contains', 'photo')
  await addChip('type', 'is', 'png', true)
  await setMode('any')
}

async function expectFilterShown() {
  await expect(main().getByTestId('filter-chip')).toHaveCount(3)
  expect(await chips()).toEqual(FILTER.clauses.map((c) => ({ field: c.field, op: c.op, value: c.value })))
  await expect(main().getByTestId('filter-mode')).toHaveAttribute('data-mode', 'any')
  const all = await listedFiles()
  const expected = all.filter((f) => matches(f, 'any', FILTER.clauses)).length
  expect(expected, 'the independent evaluator finds a non-trivial subset').toBeGreaterThan(0)
  expect(expected).toBeLessThan(all.length)
  await expect.poll(count, { timeout: 30_000, message: 'the browser result to equal the independent evaluator' }).toBe(expected)
}

// ------------------------------------------------------------------ setup

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-review-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot)
  await writePreviewProject(projectRoot)
  photoOriginal = fs.readFileSync(path.join(projectRoot, PHOTO))
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'review-fixture', projectRoot)
  await waitSettled(page, base)
  await page.goto(base)
  const photo = await fileByPath(page, base, PHOTO)
  const cube = await fileByPath(page, base, CUBE)
  ;({ versionId } = await createVersion(page, [photo.id, cube.id], 'review'))
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// ------------------------------------------------------------------ 1. review status

test.describe('1. review status', () => {
  const status = () => page.getByTestId('review-status')
  const history = () => page.getByTestId('review-history-item')

  async function setStatus(s: 'pending' | 'needs-changes' | 'approved', note: string) {
    await page.getByTestId('review-note').fill(note)
    await page.getByTestId(`review-set-${s}`).click()
    const submit = page.getByTestId('review-submit')
    if (await submit.isVisible({ timeout: 1000 }).catch(() => false)) await submit.click()
  }

  test('a new version is pending and has no history', { tag: '@smoke' }, async () => {
    await page.goto(`${base}/versions/${versionId}`)
    await expect(page.getByTestId('version-title')).toBeVisible({ timeout: 60_000 })
    await expect(status()).toHaveAttribute('data-status', 'pending')
    await expect(history()).toHaveCount(0)
  })

  test('needs-changes then approved: the status changes and the history lists both, newest first', { tag: '@smoke' }, async () => {
    await setStatus('needs-changes', 'fix the pivot')
    await expect(status()).toHaveAttribute('data-status', 'needs-changes', { timeout: 30_000 })
    await expect(history()).toHaveCount(1)
    await setStatus('approved', 'looks good now')
    await expect(status()).toHaveAttribute('data-status', 'approved', { timeout: 30_000 })
    await expect(history()).toHaveCount(2)
    await expect(history().nth(0)).toHaveAttribute('data-status', 'approved')
    await expect(history().nth(0)).toContainText('looks good now')
    await expect(history().nth(1)).toHaveAttribute('data-status', 'needs-changes')
    await expect(history().nth(1)).toContainText('fix the pivot')
    // The status and the history are stored, not just shown: they survive a reload.
    await page.reload()
    await expect(status()).toHaveAttribute('data-status', 'approved')
    await expect(history()).toHaveCount(2)
  })

  test('setting the same status and note again adds no history row', async () => {
    await setStatus('approved', 'looks good now')
    await expect(history()).toHaveCount(2)
    await page.reload()
    await expect(history()).toHaveCount(2)
  })

  test('the file browser shows the badge for files in the version, and none for files in no version', async () => {
    await openFiles()
    await main().getByTestId('files-filter-q').fill('photo.png')
    await expect(rowFor('photo.png').first()).toBeVisible({ timeout: 30_000 })
    const badge = rowFor('photo.png').first().getByTestId('file-review-badge')
    await expect(badge).toHaveAttribute('data-status', 'approved')
    await expect(badge, 'status is icon + word, never colour alone').toContainText(/approved/i)
    await main().getByTestId('files-filter-q').fill('project.godot')
    await expect(rowFor('project.godot').first()).toBeVisible({ timeout: 30_000 })
    await expect(rowFor('project.godot').first().getByTestId('file-review-badge')).toHaveCount(0)
  })
})

// ------------------------------------------------------------------ 2. stacked filters

test.describe('2. stacked filters', () => {
  test('three chips, any, one "not": the result equals an independent evaluation', { tag: '@smoke' }, async () => {
    await openFiles()
    await buildFilter()
    await expectFilterShown()
  })

  test('the filter lives in the URL and survives a reload', async () => {
    expect(decodeURIComponent(page.url()), 'the filter state is in the URL').toMatch(/spr_new/)
    await page.reload()
    await expectFilterShown()
    // A fresh navigation to the same URL shows the same filter (it is the URL, not hidden state).
    const url = page.url()
    await page.goto(base)
    await page.goto(url)
    await expectFilterShown()
  })

  test('flipping "not" in place and removing a chip change the result; "all" narrows it', async () => {
    const before = await count()
    await setMode('all')
    await expect.poll(count, { timeout: 30_000 }).toBeLessThanOrEqual(before)
    await setMode('any')
    await expectFilterShown()
    await main().getByTestId('filter-chip').nth(2).getByTestId('filter-chip-not').click() // is-not png -> is png
    await expect(main().getByTestId('filter-chip').nth(2)).toHaveAttribute('data-op', 'is')
    const flipped: Clause[] = [FILTER.clauses[0]!, FILTER.clauses[1]!, { field: 'type', op: 'is', value: 'png' }]
    const expected = (await listedFiles()).filter((f) => matches(f, 'any', flipped)).length
    await expect.poll(count, { timeout: 30_000 }).toBe(expected)
    await main().getByTestId('filter-chip').nth(2).getByTestId('filter-chip-not').click() // back
    await expect(main().getByTestId('filter-chip').nth(2)).toHaveAttribute('data-op', 'is-not')
    await main().getByTestId('filter-chip').nth(0).getByTestId('filter-chip-remove').click()
    await expect(main().getByTestId('filter-chip')).toHaveCount(2)
  })
})

// ------------------------------------------------------------------ 3. saved views

test.describe('3. saved views', () => {
  const view = (name: string) => page.locator(`[data-testid="view-item"][data-name="${name}"]`)

  async function clearChips() {
    while ((await main().getByTestId('filter-chip').count()) > 0) await main().getByTestId('filter-chip-remove').first().click({ timeout: 3000 }).catch(() => undefined)
  }

  test('save the three-chip filter as a view', async () => {
    await openFiles()
    await clearChips() // rebuild from scratch so this test stands alone
    await buildFilter()
    await expectFilterShown()
    await openViews()
    await page.getByTestId('view-save').click()
    await page.getByTestId('view-name').fill('Mixed')
    await page.getByTestId('view-save-confirm').click()
    await expect(view('Mixed')).toHaveCount(1, { timeout: 30_000 })
  })

  test('another profile does not see the view; switching back shows it, and applying it restores the filter', async () => {
    await page.goto(base)
    const created = await postJson(page, '/api/profiles', { name: 'Sam' })
    expect(created.status).toBe(201)
    await page.reload()
    await switchProfile(page, 'Sam')
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Sam')
    await openFiles()
    await openViews() // a closed menu would make the count 0 whatever Sam could see
    await expect(view('Mixed'), "Sam must not see Default's view").toHaveCount(0)
    await expect(main().getByTestId('filter-chip')).toHaveCount(0)

    await switchProfile(page, 'Default')
    await expect.poll(currentProfile, { timeout: 30_000 }).toBe('Default')
    await openFiles()
    await openViews()
    await expect(view('Mixed')).toHaveCount(1)
    await expect(main().getByTestId('filter-chip'), 'a fresh page without the filter in the URL').toHaveCount(0)
    await view('Mixed').getByTestId('view-apply').click()
    await expectFilterShown()
    await openViews() // applying closes the menu
    await expect(view('Mixed')).toHaveAttribute('data-active', 'true')
  })

  test('the saved view survives an app restart (stored in the profile, not in the browser)', async () => {
    test.setTimeout(300_000)
    await app.close()
    ;({ app, page, base } = await launchApp(userData))
    await page.goto(base)
    const gate = page.getByTestId('profile-gate')
    // isVisible() does not wait; two profiles mean the picker appears at launch, so wait for it properly.
    const gateShown = await gate.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)
    if (gateShown) {
      await gate.getByTestId('profile-choice').filter({ hasText: 'Default' }).click()
      await expect(gate).toBeHidden({ timeout: 30_000 }) // choosing reloads the page: let it finish before navigating
      await page.waitForLoadState('load')
      await expect(page.getByTestId('profile-foot')).toBeVisible({ timeout: 30_000 })
    }
    await openFiles()
    // Diagnostics for a failure: which profile is current, and do its stored preferences hold the view?
    const info = (await (await page.request.get(`${base}/profiles/current`)).json()) as { profile: { name: string; preferences: unknown } }
    console.log(`[views] after restart: current profile "${info.profile.name}"; stored preferences mention the view: ${JSON.stringify(info.profile.preferences).includes('Mixed')}; gate was shown: ${gateShown}`)
    await openViews()
    await expect(view('Mixed')).toHaveCount(1)
  })
})

// ------------------------------------------------------------------ 4. published outputs

test.describe('4. published outputs', () => {
  const history = () => page.getByTestId('publish-item')
  const photoBadge = () => rowFor('photo.png').first().getByTestId('file-publish-badge')

  async function openPhotoRow() {
    await openFiles()
    await main().getByTestId('files-filter-q').fill('photo.png')
    await expect(rowFor('photo.png').first()).toBeVisible({ timeout: 30_000 })
  }
  async function refreshFiles() {
    await main().getByTestId('view-menu').click()
    await page.getByTestId('view-refresh').click()
  }
  /** Re-queries until the badge reaches the state (the watcher must index the new bytes first). */
  async function expectBadge(state: 'published' | 'changed') {
    await expect
      .poll(
        async () => {
          await refreshFiles()
          return (await photoBadge().count()) > 0 ? await photoBadge().getAttribute('data-state') : 'none'
        },
        { timeout: 60_000, intervals: [1000, 2000], message: `the photo badge to show "${state}"` },
      )
      .toBe(state)
  }
  async function publish(note: string) {
    await page.goto(`${base}/versions/${versionId}`)
    await page.getByTestId('publish-open').click()
    const pick = page.getByTestId('publish-file')
    if (await pick.count()) {
      // A select with the version's files; pick the option whose text mentions photo.png (the label format is the UI's).
      const value = await pick.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).find((o) => /photo\.png/.test(o.textContent ?? ''))?.value)
      expect(value, 'an option for photo.png in the publish file select').toBeTruthy()
      await pick.selectOption(value!)
    }
    await page.getByTestId('publish-note').fill(note)
    await page.getByTestId('publish-confirm').click()
  }

  test('a file with no publish has no badge', async () => {
    await openPhotoRow()
    await expect(photoBadge()).toHaveCount(0)
  })

  test('publish a file: the history shows it as current, and the browser badge says published', { tag: '@smoke' }, async () => {
    await publish('first release')
    await expect(history()).toHaveCount(1, { timeout: 30_000 })
    await expect(history().first()).toHaveAttribute('data-status', 'current')
    await expect(history().first()).toContainText('first release')
    // Diagnostics: what is stored, and which file the publish is for.
    const stored = (await (await page.request.get(`${base}/api/publishes?limit=0&depth=0`)).json()) as { docs: { id: number; file: number | string; version: number | string; status: string; checksumAtPublish: string }[] }
    const photo = await fileByPath(page, base, PHOTO)
    console.log(`[publish] stored publishes: ${JSON.stringify(stored.docs.map((d) => ({ id: d.id, file: d.file, version: d.version, status: d.status })))}; photo file id ${photo.id}, checksum matches: ${stored.docs.some((d) => d.checksumAtPublish === photo.checksum)}`)
    await openPhotoRow()
    await expectBadge('published') // the browser caches rows for about 2 s, so re-query until the new state shows
    await expect(photoBadge()).toContainText(/published/i)
  })

  test('changing the bytes on disk turns the badge into "changed since publish"', async () => {
    fs.writeFileSync(path.join(projectRoot, PHOTO), await pngBytes(32, 32, 3))
    await openPhotoRow()
    await expectBadge('changed')
    await expect(photoBadge()).toContainText(/changed since publish/i)
  })

  test('putting the original bytes back clears the warning (the check is the checksum)', async () => {
    fs.writeFileSync(path.join(projectRoot, PHOTO), photoOriginal)
    await expectBadge('published')
  })

  test('publishing again after a change supersedes the first record, and nothing is deleted', async () => {
    fs.writeFileSync(path.join(projectRoot, PHOTO), await pngBytes(48, 48, 3))
    await openPhotoRow()
    await expectBadge('changed')
    await publish('second release')
    await expect(history()).toHaveCount(2, { timeout: 30_000 })
    await expect(history().nth(0)).toHaveAttribute('data-status', 'current')
    await expect(history().nth(0)).toContainText('second release')
    await expect(history().nth(1)).toHaveAttribute('data-status', 'superseded')
    await expect(history().nth(1)).toContainText('first release')
    await openPhotoRow()
    await expectBadge('published') // the new publish recorded the new checksum
  })
})

// ------------------------------------------------------------------ 5. the review and published filter fields

test.describe('5. filtering by review and published state', () => {
  async function removeAllChips() {
    while ((await page.getByTestId('filter-chip').count()) > 0) await page.getByTestId('filter-chip-remove').first().click({ timeout: 3000 }).catch(() => undefined)
  }
  /** The names the browser lists, read after a re-query (the browser caches rows for about 2 s). */
  async function refreshFiles() {
    await page.getByTestId('view-menu').click()
    await page.getByTestId('view-refresh').click()
  }
  async function listedNames(): Promise<string[]> {
    await refreshFiles()
    await expect.poll(async () => rows().count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
    return rows().evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
  }
  async function expectCount(n: number, why: string) {
    await expect
      .poll(
        async () => {
          await refreshFiles()
          return count()
        },
        { timeout: 60_000, intervals: [500, 1000], message: why },
      )
      .toBe(n)
  }

  test('review is approved lists exactly the files of the approved version; is-not and none include everything else', async () => {
    await openFiles()
    await removeAllChips()
    const total = (await listedFiles()).length
    await addChip('review', 'is', 'approved')
    await expectCount(2, 'two files (photo.png and cube.glb) in the approved version')
    // The refresh empties the list for a moment, so poll until both rows are drawn.
    await expect
      .poll(async () => {
        const names = await listedNames()
        return ['photo.png', 'cube.glb'].every((n) => names.some((t) => t.includes(n)))
      }, { timeout: 30_000, message: 'photo.png and cube.glb to be listed' })
      .toBe(true)
    await removeAllChips()
    await addChip('review', 'is', 'none')
    await expectCount(total - 2, 'files in no version have review "none"')
    await removeAllChips()
    await addChip('review', 'is', 'approved', true) // is-not approved
    await expectCount(total - 2, 'is-not approved includes the unreviewed files')
    await removeAllChips()
  })

  test('published is yes / changed / is-not changed follow the bytes on disk', async () => {
    await openFiles()
    await removeAllChips()
    const total = (await listedFiles()).length
    await addChip('published', 'is', 'yes')
    await expectCount(1, 'only photo.png is published')
    await removeAllChips()
    await addChip('published', 'is', 'changed')
    await expectCount(0, 'nothing has changed since publish yet')
    await removeAllChips()

    fs.writeFileSync(path.join(projectRoot, PHOTO), await pngBytes(24, 24, 3)) // change the published file
    await addChip('published', 'is', 'changed')
    await expectCount(1, 'photo.png changed since publish')
    await removeAllChips()
    await addChip('published', 'is', 'yes')
    await expectCount(1, '"is yes" means published at all, including changed')
    await removeAllChips()
    await addChip('published', 'is', 'changed', true) // is-not changed
    await expectCount(total - 1, '"is-not changed" is everything else, including never published')
    await removeAllChips()
    fs.writeFileSync(path.join(projectRoot, PHOTO), photoOriginal) // leave the folder as published
  })
})

// ------------------------------------------------------------------ 6. assets and versions from the file browser

test.describe('6. creating assets and versions from the file browser', () => {
  let uiVersionPath = ''
  const selectFile = (name: string) => page.getByLabel(`Select ${name}`, { exact: true })

  test('select two files and create an asset: it gets version 1, and the selection clears', async () => {
    await openFiles()
    await selectFile('cube.tscn').check()
    await selectFile('project.godot').check()
    await expect(page.getByTestId('selection-bar')).toBeVisible()
    await expect(page.getByTestId('selection-count')).toContainText('2 selected')
    await page.getByTestId('create-asset-open').click()
    // The name comes from the files; changing it is a deliberate step.
    await expect(page.getByTestId('asset-name-shown')).not.toHaveText('Reading the files…', { timeout: 30_000 })
    await page.getByTestId('asset-name-change').click()
    await page.getByTestId('asset-name').fill('UI asset')
    await page.getByTestId('asset-type').selectOption({ index: 0 })
    await page.getByTestId('create-asset-confirm').click()
    await expect(page.getByTestId('selection-message')).toBeVisible({ timeout: 30_000 })
    const link = page.getByTestId('created-link').first()
    uiVersionPath = (await link.getAttribute('href')) ?? ''
    expect(uiVersionPath).toMatch(/^\/versions\/\d+$/)
    await expect(page.getByTestId('selection-count'), 'the selection clears after success').toHaveCount(0)
    await expect(selectFile('cube.tscn')).not.toBeChecked()
    await expect(selectFile('project.godot')).not.toBeChecked()
  })

  test('the new version lists both files; a file can be removed and added back by name search', async () => {
    await page.goto(`${base}${uiVersionPath}`)
    const fileRows = page.getByTestId('version-file')
    await expect(fileRows).toHaveCount(2, { timeout: 30_000 })
    await fileRows.filter({ hasText: 'cube.tscn' }).getByTestId('version-file-remove').click()
    await expect(fileRows).toHaveCount(1, { timeout: 30_000 })
    await page.getByTestId('version-add-search').fill('cube')
    await page.getByTestId('version-add-submit').click()
    const result = page.getByTestId('version-add-result').filter({ hasText: 'cube.tscn' })
    await expect(result.first()).toBeVisible({ timeout: 30_000 })
    await result.first().getByTestId('version-add-file').click()
    await expect(fileRows).toHaveCount(2, { timeout: 30_000 })
  })

  test('a file with a current publish from the version cannot be removed from it', async () => {
    await page.goto(`${base}/versions/${versionId}`)
    const photoRow = page.getByTestId('version-file').filter({ hasText: 'photo.png' })
    await expect(photoRow).toHaveCount(1)
    await photoRow.getByTestId('version-file-remove').click()
    await expect(page.getByTestId('version-file-error')).toBeVisible({ timeout: 30_000 })
    await expect(photoRow, 'the published file stays in the version').toHaveCount(1)
  })

  test('add a second version to the existing asset from the selection; the versions list shows all three', async () => {
    await openFiles()
    await selectFile('photo.png').check()
    await page.getByTestId('add-version-open').click()
    const asset = page.getByTestId('version-asset')
    // The assets are loaded after the form opens: wait for the option.
    let value: string | undefined
    await expect
      .poll(async () => (value = await asset.locator('option').evaluateAll((os) => (os as HTMLOptionElement[]).find((o) => /UI asset/.test(o.textContent ?? ''))?.value)), { timeout: 30_000, message: 'an option for "UI asset"' })
      .toBeTruthy()
    await asset.selectOption(value!)
    await page.getByTestId('version-description').fill('second version')
    await page.getByTestId('add-version-confirm').click()
    await expect(page.getByTestId('selection-message')).toBeVisible({ timeout: 30_000 })
    const href = (await page.getByTestId('created-link').first().getAttribute('href')) ?? ''
    expect(href).toMatch(/^\/versions\/\d+$/)
    expect(href).not.toBe(uiVersionPath)
    // The list follows the current project: the UI-made "UI asset" lives there (v1 and v2); the REST-made version belongs
    // to its own project ("review-project") and shows only once that project is selected.
    await page.goto(`${base}/versions`)
    await expect(page.getByTestId('version-row')).toHaveCount(2, { timeout: 30_000 })
    await expect(page.getByTestId('version-row').filter({ hasText: 'UI asset' })).toHaveCount(2)
    const select = page.getByTestId('project-select')
    await expect(select).toBeVisible()
    await select.selectOption({ label: 'review-project' })
    // The switch refreshes the list in place once it is saved. Wait for that before loading the page
    // again: the save runs beside other requests, so a load sent during it may still show the old project.
    await expect(page.getByTestId('version-row').filter({ hasText: 'review-asset' })).toHaveCount(1, { timeout: 30_000 })
    await expect(page.getByTestId('version-row')).toHaveCount(1)
    await page.goto(`${base}/versions`)
    await expect(page.getByTestId('version-row')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.getByTestId('version-row').filter({ hasText: 'review-asset' })).toHaveCount(1)
  })
})

// ------------------------------------------------------------------ 7. limits, bad links and wording

test.describe('7. limits, invalid links and chip wording', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `c=name:contains:v${i}`)

  test('20 chips is the limit: adding is disabled and the hint says so', async () => {
    await openFiles(`?${twenty.join('&')}&mode=any`)
    await expect(page.getByTestId('filter-chip')).toHaveCount(20)
    await expect(page.getByTestId('filter-add')).toBeDisabled()
    await expect(page.getByTestId('filter-limit-hint')).toHaveText('Up to 20 filters')
    await expect(page.getByTestId('filter-ignored-note')).toHaveCount(0)
  })

  test('a link with surplus or invalid filters shows a note and keeps the valid ones up to the limit', async () => {
    await openFiles(`?${twenty.join('&')}&c=name:contains:surplus&c=bogus:nonsense:x&mode=any`)
    await expect(page.getByTestId('filter-chip')).toHaveCount(20)
    await expect(page.getByTestId('filter-ignored-note')).toContainText(/2 filters in this link were not valid or over the limit of 20, so they were left out/)
    await expect(filesCount()).toBeVisible() // the page still works
  })

  test('chips for files in no version say so (wording from the UI)', async () => {
    const chipText = async (c: string) => {
      await openFiles(`?c=${c}`)
      return (await page.getByTestId('filter-chip').first().innerText()).trim()
    }
    expect(await chipText('review:is:none')).toMatch(/Review: not in any version/)
    expect(await chipText('review:is-not:approved')).toMatch(/Review is not approved \(includes files in no version\)/)
    expect(await chipText('published:is:yes')).toMatch(/^Published/)
    expect(await chipText('published:is-not:yes')).toMatch(/Not published \(includes files in no version\)/)
    expect(await chipText('published:is:changed')).toMatch(/Changed since publish/)
    // The data attributes stay the stable way to find a chip.
    await expect(page.getByTestId('filter-chip').first()).toHaveAttribute('data-field', 'published')
    await expect(page.getByTestId('filter-chip').first()).toHaveAttribute('data-op', 'is')
    await expect(page.getByTestId('filter-chip').first()).toHaveAttribute('data-value', 'changed')
  })

  test('saved views: a duplicate name is refused, and the 51st view is refused with the exact limit message', async () => {
    test.setTimeout(300_000)
    await openFiles()
    const views = page.getByTestId('view-item')
    const save = async (name: string) => {
      await openViews()
      const open = page.getByTestId('view-save')
      if ((await open.getAttribute('aria-expanded')) !== 'true') await open.click()
      await page.getByTestId('view-name').fill(name)
      await page.getByTestId('view-save-confirm').click()
    }
    // "Mixed" already exists from the saved-views tests.
    await save('Mixed')
    await expect(page.getByTestId('view-error')).toBeVisible({ timeout: 15_000 })
    await openViews()
    await expect(page.getByTestId('view-item').first()).toBeVisible()
    const have = await views.count()
    expect(have).toBeGreaterThanOrEqual(1)
    for (let i = have + 1; i <= 50; i++) {
      await save(`limit-${i}`)
      await expect(views).toHaveCount(i, { timeout: 15_000 })
    }
    await save('one too many')
    await expect(page.getByTestId('view-limit-message')).toHaveText('You can keep up to 50 saved views. Delete one first.', { timeout: 15_000 })
    await expect(views).toHaveCount(50)
    // A view is on screen before it is stored, and saves go one at a time: a reload now would drop a queued one.
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`${base}/api/profiles?limit=0&depth=0`, STALE_SOCKET_RETRY)
          const { docs } = (await res.json()) as { docs: { preferences?: { fileBrowser?: { savedViews?: unknown[] } } }[] }
          return Math.max(0, ...docs.map((d) => d.preferences?.fileBrowser?.savedViews?.length ?? 0))
        },
        { timeout: 30_000, message: 'the server to hold all 50 views' },
      )
      .toBe(50)
    await page.reload()
    await openViews()
    await expect(views, 'the refused view was not stored').toHaveCount(50)
  })
})
