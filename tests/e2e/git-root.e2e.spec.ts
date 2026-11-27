/**
 * Owner bug (packaged build, fresh install): a folder source whose ROOT is a git repository must
 * be listed under "Git repositories" on /sources. The page is opened by adding the folder and is
 * never reloaded, as a user does it: the list has to fill in by itself, and until then it must not
 * claim that there are no repositories. The repository is generated here; no real one is used.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp } from '../helpers/e2eApp'

test.describe.configure({ mode: 'serial' })

let app: ElectronApplication
let page: Page
let base: string
let userData: string
let repo: string

test.beforeAll(async () => {
  test.setTimeout(600_000)
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-git-root-'))
  await git.init({ fs, dir: repo, defaultBranch: 'main' })
  // Enough folders and files that the first scan takes a moment, as it does for a real project.
  for (let i = 0; i < 600; i++) {
    const rel = `assets/group${i % 30}/item${i}.txt`
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    fs.writeFileSync(path.join(repo, rel), `item ${i}`)
    await git.add({ fs, dir: repo, filepath: rel })
  }
  const author = { name: 'Test Author', email: 'author@example.invalid' }
  await git.commit({ fs, dir: repo, message: 'Import assets', author })
  userData = path.join(os.tmpdir(), `gg-git-root-userdata-${process.pid}-${Date.now()}`)
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  for (const dir of [repo, userData]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('a source whose root is a git repo is listed', { tag: '@smoke' }, async () => {
  await addFolder(page, base, 'root-repo', repo)
  const none = page.getByText('No git repositories found in your folders.')
  const card = page.getByTestId('git-repo')
  // Until the repo shows up, the section may say it is still scanning, but never "none found" while a scan runs.
  let claimedNone = false
  await expect
    .poll(
      async () => {
        const listed = await card.count()
        if (!listed && (await none.isVisible())) {
          const status = (await (await page.request.get(`${base}/runtime/status`)).json()) as { sources: { state: string }[] }
          // Seen twice a moment apart: right after adding, the page may not have heard of the new source yet.
          if (status.sources.some((s) => s.state === 'starting')) {
            await page.waitForTimeout(3000)
            if ((await card.count()) === 0 && (await none.isVisible())) claimedNone = true
          }
        }
        return card.count()
      },
      { timeout: 120_000, message: 'the repository at the source root to be listed without a reload' },
    )
    .toBe(1)
  await expect(card).toContainText('(source root)')
  await expect(card).toContainText('main')
  await expect(card.getByTestId('git-history-state')).toHaveCount(0, { timeout: 60_000 })
  await card.getByRole('button', { name: /show commits/i }).click()
  await expect(page.getByTestId('git-commits')).toContainText('Import assets', { timeout: 30_000 })
  expect(claimedNone, '"No git repositories found" was shown while the folder was still being scanned').toBe(false)
})
