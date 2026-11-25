/**
 * Step-8 UI check in the PACKAGED app: the "Git repositories" section on /sources. A fixture
 * repository (built with isomorphic-git, with an invented origin) sits inside a folder source next
 * to a linked worktree. The app must list both, suggest the GitHub repo from origin, link nothing
 * until the user confirms, link and unlink on confirmation, and list the commits.
 * Mocking GitHub itself is not possible in the packaged app: the polling path is covered by
 * tests/int/step8-gate.int.spec.ts. Every wait is a wait-for-condition.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import git from 'isomorphic-git'
import os from 'os'
import path from 'path'

import { addFolder, ensureProfile, launchApp, waitSettled } from '../helpers/e2eApp'
import { buildGitFixture, FAKE_OWNER, FAKE_REPO, type GitFixture } from '../helpers/fixturesGit'

test.describe.configure({ mode: 'serial' })

let fx: GitFixture
let app: ElectronApplication
let page: Page
let base: string
let userData: string

const repoRow = (name: string) => page.getByTestId('git-repo').filter({ hasText: name })
// The main repo's row (not the worktree 'repo-feature', which shares the same origin and has its own suggestion).
const mainRow = () => page.getByTestId('git-repo').filter({ hasNotText: 'repo-feature' })
type RepoDoc = { rootRelPath: string; githubRepo?: string | null; originSuggestion?: string | null }
const repos = async () => ((await (await page.request.get(`${base}/api/git-repos?limit=0&depth=0`)).json()) as { docs: RepoDoc[] }).docs
const mainRepo = async () => (await repos()).find((r) => r.rootRelPath === 'repo')!

test.beforeAll(async () => {
  test.setTimeout(600_000)
  fx = await buildGitFixture()
  await git.addRemote({ fs, dir: fx.dir, remote: 'origin', url: `https://github.com/${FAKE_OWNER}/${FAKE_REPO}.git` })
  // userData must live OUTSIDE the watched folder (the app would index its own database and logs).
  userData = path.join(os.tmpdir(), `gg-git-userdata-${process.pid}-${Date.now()}`)
  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'git-fixture', path.dirname(fx.dir))
  await waitSettled(page, base)
  // The git scan is a low-priority job that runs after the files settle, and the Sources page reads the repository list
  // only once, when it opens. So wait until both repositories are stored before any test opens it.
  await expect
    .poll(async () => (await repos()).map((r) => r.rootRelPath).sort(), { timeout: 120_000, message: 'the git scan to store the repository and its worktree' })
    .toEqual(['repo', 'repo-feature'])
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  fx?.cleanup()
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('lists the repository and its linked worktree', { tag: '@smoke' }, async () => {
  await page.goto(`${base}/sources`)
  await expect(page.getByTestId('git-repos')).toBeVisible({ timeout: 90_000 })
  try {
    await expect(page.getByTestId('git-repo')).toHaveCount(2, { timeout: 90_000 })
  } catch (e) {
    // Say what the app knows about the worktree, so a miss can be told apart: not indexed, or indexed but not discovered.
    const get = async (url: string) => (await page.request.get(`${base}${url}`)).json()
    const files = ((await get('/api/files?limit=0&depth=0&pagination=false')) as { docs: { relPath: string; status: string }[] }).docs
    console.log('GIT-DIAG repos', JSON.stringify((await repos()).map((r) => r.rootRelPath)))
    console.log('GIT-DIAG worktree files', JSON.stringify(files.filter((f) => f.relPath.startsWith('repo-feature')).map((f) => `${f.relPath}:${f.status}`)))
    console.log('GIT-DIAG status', JSON.stringify(await get('/runtime/status')))
    const log = path.join(userData, 'server.log')
    const NL = String.fromCharCode(10)
    if (fs.existsSync(log)) {
      const lines = fs.readFileSync(log, 'utf8').split(NL).filter((l) => /git|error|warn/i.test(l)).slice(-25)
      for (const l of lines) console.log('GIT-DIAG log', l.trim())
    }
    throw e
  }
  await expect(repoRow('repo-feature')).toBeVisible()
})

test('suggests the GitHub repo from origin, and links nothing until confirmed', async () => {
  await page.goto(`${base}/sources`)
  const suggest = mainRow().getByTestId('git-suggest')
  await expect(suggest).toBeVisible({ timeout: 60_000 })
  await expect(suggest).toContainText(`${FAKE_OWNER}/${FAKE_REPO}`)
  expect((await mainRepo()).originSuggestion).toBe(`${FAKE_OWNER}/${FAKE_REPO}`)
  expect((await mainRepo()).githubRepo ?? null, 'a suggestion is not a link').toBeNull()

  await suggest.click()
  const confirm = page.getByTestId('git-confirm')
  await expect(confirm).toBeVisible()
  await expect(confirm).toHaveAttribute('role', 'alertdialog')
  expect((await mainRepo()).githubRepo ?? null, 'opening the confirmation links nothing').toBeNull()
  await confirm.getByRole('button', { name: /cancel|no|keep/i }).first().click()
  await expect(confirm).toBeHidden()
  expect((await mainRepo()).githubRepo ?? null, 'cancelling links nothing').toBeNull()
})

test('confirming links the repo, and unlinking (also confirmed) removes the link', async () => {
  await page.goto(`${base}/sources`)
  await mainRow().getByTestId('git-suggest').click()
  await page.getByTestId('git-confirm-yes').click()
  await expect.poll(async () => (await mainRepo()).githubRepo ?? null, { timeout: 30_000 }).toBe(`${FAKE_OWNER}/${FAKE_REPO}`)
  await page.reload()
  const unlink = mainRow().getByTestId('git-unlink')
  await expect(unlink).toBeVisible({ timeout: 30_000 })
  await expect(mainRow().getByTestId('git-suggest')).toHaveCount(0) // already linked: no suggestion for this repo
  await expect(page.getByTestId('git-repo').filter({ hasText: 'repo-feature' }).getByTestId('git-suggest'), 'the worktree is its own, still unlinked, repo').toHaveCount(1)

  await unlink.click()
  await expect(page.getByTestId('git-confirm')).toBeVisible()
  expect((await mainRepo()).githubRepo, 'unlinking also waits for confirmation').toBe(`${FAKE_OWNER}/${FAKE_REPO}`)
  await page.getByTestId('git-confirm-yes').click()
  await expect.poll(async () => (await mainRepo()).githubRepo ?? null, { timeout: 30_000 }).toBeNull()
})

test('shows the commits of a repository', { tag: '@smoke' }, async () => {
  await page.goto(`${base}/sources`)
  await repoRow('repo').first().getByRole('button', { name: /show commits/i }).click()
  const list = page.getByTestId('git-commits').first()
  await expect(list).toBeVisible({ timeout: 30_000 })
  await expect(list).toContainText('Add hero and crate')
  await expect(list).toContainText('Merge feature into main')
  await expect(list).not.toContainText('example.invalid') // no emails shown
})
