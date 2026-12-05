/**
 * Step-8 gate (docs/contracts/step-8-git.md §3), written independently of the Connections/Online
 * code. Part 1 (this block) proves the fixtures are what the gate assumes, using isomorphic-git
 * directly, and searches the code for committed secrets. Later parts exercise the local git
 * reader and the GitHub adapter against these fixtures.
 */
import fs from 'fs'
import git from 'isomorphic-git'
import path from 'path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { detectRepos, linkCommitsToVersions, linkGithubRepo, parseGithubRemote, syncSource } from '@/git'
import { createGithubAdapter, createGithubPoller, DEFAULT_ACCOUNT_ID, GitHubError } from '@/github'
import { createIndexer } from '@/indexer'
import { toStorageSource } from '@/model'
import { gitFs, localAdapter } from '@/storage'
import type { FolderSource } from '@/storage'

import {
  ACCESS_TOKEN_ROUTE,
  addCommit,
  AUTHOR_NAME,
  buildGitFixture,
  COMMITS_ROUTE,
  createMockGithub,
  DEVICE_CODE_ROUTE,
  deviceScript,
  deviceStart,
  FAKE_CLIENT_ID,
  FAKE_OWNER,
  FAKE_REPO,
  FAKE_TOKEN,
  fakeCommits,
  findSecrets,
  json,
  paginatedCommits,
  rateLimited,
  unauthorized,
  type GitFixture,
} from '../helpers/fixturesGit'
import { createTestBroker } from '../helpers/githubBroker'
import { bootPayload } from '../helpers/indexMatchesDisk'

let fx: GitFixture

/** One Payload instance for the whole file (getPayload caches by config, a second boot would hang). */
let bootP: ReturnType<typeof bootPayload> | undefined
const sharedBoot = () => (bootP ??= bootPayload())
afterAll(async () => {
  if (bootP) await (await bootP).close()
})

beforeAll(async () => {
  fx = await buildGitFixture()
})
afterAll(() => fx?.cleanup())

describe('fixture repository (checked with isomorphic-git itself)', () => {
  it('has the expected branches, tags and first-parent history', async () => {
    expect((await git.listBranches({ fs, dir: fx.dir })).sort()).toEqual(fx.branches)
    expect((await git.listTags({ fs, dir: fx.dir })).sort()).toEqual([fx.tags.lightweight, fx.tags.annotated].sort())
    expect(await git.currentBranch({ fs, dir: fx.dir })).toBe('main')
    const log = await git.log({ fs, dir: fx.dir, ref: 'main', depth: 20 })
    expect(log[0]!.oid).toBe(fx.commits.merge.oid)
    expect(log.map((c) => c.oid)).toContain(fx.commits.featureTip.oid) // reachable through the merge
    expect(log).toHaveLength(5)
  })

  it('the merge commit has two parents, in order (main first)', async () => {
    const c = await git.readCommit({ fs, dir: fx.dir, oid: fx.commits.merge.oid })
    expect(c.commit.parent).toEqual([fx.commits.mainTip.oid, fx.commits.featureTip.oid])
  })

  it('changed paths are computed against the first parent', () => {
    expect(fx.commits.root.changedPaths).toEqual(['README.md', 'art/hero.png', 'models/crate.glb'])
    expect(fx.commits.second.changedPaths).toEqual(['art/hero.png', 'sprites/spr_new/spr_new.yy'])
    expect(fx.commits.featureTip.changedPaths).toEqual(['docs/notes.md'])
    expect(fx.commits.mainTip.changedPaths).toEqual(['models/crate.glb'])
    // The merge brings in the feature side relative to its first parent (main).
    expect(fx.commits.merge.changedPaths).toEqual(['docs/notes.md'])
  })

  it('annotated and lightweight tags both exist; the lightweight one resolves to the second commit', async () => {
    expect(await git.resolveRef({ fs, dir: fx.dir, ref: 'v1' })).toBe(fx.commits.second.oid)
    const annotated = await git.resolveRef({ fs, dir: fx.dir, ref: 'v1-annotated' })
    expect(annotated).not.toBe(fx.commits.second.oid) // a tag object, not the commit
    const tag = await git.readTag({ fs, dir: fx.dir, oid: annotated })
    expect(tag.tag.object).toBe(fx.commits.second.oid)
  })

  it('the linked worktree has a .git FILE pointing into the main repo, with commondir', () => {
    const dotGit = fs.statSync(`${fx.worktreeDir}/.git`)
    expect(dotGit.isFile()).toBe(true)
    const pointer = fs.readFileSync(`${fx.worktreeDir}/.git`, 'utf8').trim()
    expect(pointer).toMatch(/^gitdir: .*[\\/]\.git[\\/]worktrees[\\/]repo-feature$/)
    const meta = pointer.replace(/^gitdir:\s*/, '')
    expect(fs.readFileSync(`${meta}/HEAD`, 'utf8').trim()).toBe('ref: refs/heads/feature')
    expect(fs.readFileSync(`${meta}/commondir`, 'utf8').trim()).toBe('../..')
  })

  it('explicit refs are in the messages', async () => {
    for (const [oid, refs] of Object.entries(fx.explicitRefs)) {
      const c = await git.readCommit({ fs, dir: fx.dir, oid })
      for (const r of refs) expect(c.commit.message).toContain(r)
    }
  })

  it('a new commit moves HEAD (for the rescan-on-change test)', async () => {
    const before = await git.resolveRef({ fs, dir: fx.dir, ref: 'HEAD' })
    const oid = await addCommit(fx.dir, 'art/new.png', 'new', 'Add new art (GG-303)')
    expect(oid).not.toBe(before)
    expect(await git.resolveRef({ fs, dir: fx.dir, ref: 'HEAD' })).toBe(oid)
  })
})

describe('GitHub mock (checked directly)', () => {
  it('paginates with Link headers and answers 304 for a matching ETag', async () => {
    const gh = createMockGithub()
    gh.on(COMMITS_ROUTE, paginatedCommits(65))
    const url = (page: number) => `https://api.github.com${COMMITS_ROUTE.slice(4)}?per_page=30&page=${page}`
    const p1 = await gh.fetch(url(1))
    expect(p1.status).toBe(200)
    expect(((await p1.json()) as unknown[]).length).toBe(30)
    expect(p1.headers.get('link')).toContain('rel="next"')
    const p3 = await gh.fetch(url(3))
    expect(((await p3.json()) as unknown[]).length).toBe(5)
    expect(p3.headers.get('link')).not.toContain('rel="next"')
    const again = await gh.fetch(url(1), { headers: { 'If-None-Match': p1.headers.get('etag')! } })
    expect(again.status).toBe(304)
    expect(fakeCommits(2)[0]!.sha).toHaveLength(40)
  })
})

describe('no committed tokens, client secrets or real repository URLs', () => {
  it('src/, tests/, electron/ and scripts/ are clean', () => {
    const findings = findSecrets(['src', 'tests', 'electron', 'scripts'], (file, line) => {
      const f = file.replace(/\\/g, '/')
      // Exact narrow exception, nothing broader (a new GitHub URL anywhere else still fails): the required MIT
      // attribution credit in the Unreal binary-layout readers. The URL is assembled here so this spec does not
      // itself contain it.
      return (
        (f.endsWith('src/engine/unreal/summary.ts') || f.endsWith('src/engine/unreal/thumbnail.ts')) &&
        line.includes(['github.com', 'atenfyr', 'UAssetAPI'].join('/'))
      )
    })
    expect(findings, JSON.stringify(findings, null, 2)).toEqual([])
  })

  it('docs/ contain no tokens or private keys (repo URLs in prose are reviewed by hand)', () => {
    const findings = findSecrets(['docs']).filter((f) => f.kind !== 'real repo url')
    expect(findings, JSON.stringify(findings, null, 2)).toEqual([])
  })

  it('the detector itself catches what it should', () => {
    const tmp = fs.mkdtempSync(`${process.cwd()}/.secret-probe-`)
    try {
      fs.writeFileSync(
        `${tmp}/probe.ts`,
        ['const a = "ghp' + '_A1b2C3d4E5f6G7h8I9j0K1l2M3n4"', 'const b = "https://github' + '.com/someone/real-project"', 'const clientSecret = "abcdefgh' + 'ijklmnopqrstuv"'].join(String.fromCharCode(10)),
      )
      const kinds = findSecrets([tmp]).map((f) => f.kind)
      expect(kinds).toEqual(expect.arrayContaining(['github token', 'real repo url', 'client secret literal']))
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

// ================================================================== part 2: local git, end to end

type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
}

/** A recursive listing (names, sizes, mtimes) of a folder, to prove a scan wrote nothing. */
function listing(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      else {
        const st = fs.statSync(abs)
        out.push(`${path.relative(dir, abs).replace(/\\/g, '/')}|${st.size}|${st.mtimeMs}`)
      }
    }
  }
  walk(dir)
  return out.sort()
}

describe('local git: scan, link and rescan (against src/git)', () => {
  let payload: Payload
  let L: Loose
  let closePayload: () => Promise<void>
  let g: GitFixture
  let source: FolderSource
  let sourceId: string
  let handle: { fs: unknown; dir: string }
  let repoId: string

  const repoDocs = async () => (await L.find({ collection: 'git-repos', where: { sourceId: { equals: sourceId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs
  const commitDocs = async (id: string) => (await L.find({ collection: 'git-commits', where: { repo: { equals: id } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs
  const fileId = async (rel: string) =>
    String((await L.find({ collection: 'files', where: { sourceId: { equals: sourceId }, relPath: { equals: rel } }, depth: 0, limit: 1 })).docs[0]?.id)

  beforeAll(async () => {
    const booted = await sharedBoot()
    payload = booted.payload
    L = payload as unknown as Loose
    closePayload = booted.close
    g = await buildGitFixture()
    await git.addRemote({ fs, dir: g.dir, remote: 'origin', url: `https://github.com/${FAKE_OWNER}/${FAKE_REPO}.git` })
    // The source root is the folder holding both the repo and its linked worktree.
    const root = path.dirname(g.dir)
    const doc = await L.create({ collection: 'folder-sources', data: { name: 'git-fixture', mappings: { [process.platform]: root }, caseSensitive: 'auto' } })
    sourceId = String(doc.id)
    source = toStorageSource(doc as never)
    handle = { fs: gitFs(source).fs, dir: root }
    await createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' }).reconcile()
  })
  afterAll(async () => {
    g?.cleanup()
  })

  it('finds the repo and its linked worktree (a .git FILE), and ignores .git in the file index', async () => {
    const locs = await detectRepos(handle as never)
    expect(locs.map((l) => l.rootRelPath).sort()).toEqual(['repo', 'repo-feature'])
    expect(locs.find((l) => l.rootRelPath === 'repo-feature')!.linkedWorktree).toBe(true)
    expect(locs.find((l) => l.rootRelPath === 'repo')!.linkedWorktree).toBe(false)
    const files = await L.find({ collection: 'files', where: { sourceId: { equals: sourceId } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
    expect(files.docs.filter((f) => String(f.relPath).includes('.git/') || String(f.relPath).endsWith('/.git')).map((f) => f.relPath)).toEqual([])
  })

  it('the first scan stores every commit of every branch, branches, tags, HEAD', async () => {
    const results = await syncSource(payload, handle as never, sourceId)
    const main = results.find((r) => r.rootRelPath === 'repo')!
    expect(main.error).toBeUndefined()
    expect(main.scanned).toBe(true)
    expect(main.newCommits).toBe(5)
    repoId = main.repoId

    const repo = (await repoDocs()).find((d) => d.rootRelPath === 'repo')!
    expect(repo).toMatchObject({ defaultBranch: 'main', headOid: g.commits.merge.oid })
    expect((repo.branches as { name: string }[]).map((b) => b.name).sort()).toEqual(g.branches)
    expect((repo.tags as { name: string }[]).map((t) => t.name).sort()).toEqual([g.tags.lightweight, g.tags.annotated].sort())
    expect(repo.lastScanAt).toBeTruthy()
  })

  it('stores commits with parents, author, time, changed paths and explicit refs, and no emails', async () => {
    const docs = await commitDocs(repoId)
    expect(docs).toHaveLength(5)
    for (const c of Object.values(g.commits)) {
      const d = docs.find((x) => x.oid === c.oid)
      expect(d, c.message).toBeTruthy()
      expect(d).toMatchObject({ authorName: AUTHOR_NAME, source: 'local' })
      expect(String(d!.message)).toContain(c.message)
      expect(d!.parents).toEqual(c.parents)
      expect(new Date(String(d!.authoredAt)).getTime() / 1000).toBe(c.time)
      // Changed paths may be stored relative to the repo or to the source; compare the repo-relative tail.
      const stored = (d!.changedPaths as string[]).map((p) => p.replace(/^repo\//, '')).sort()
      expect(stored, c.message).toEqual(c.changedPaths)
      expect([...(d!.explicitRefs as string[])].sort()).toEqual(g.explicitRefs[c.oid] ?? [])
    }
    expect(JSON.stringify(docs)).not.toContain('example.invalid') // no emails stored
  })

  it('links commits to file records by changed path', async () => {
    const hero = await fileId('repo/art/hero.png')
    const crate = await fileId('repo/models/crate.glb')
    const docs = await commitDocs(repoId)
    const linked = (oid: string) => ((docs.find((d) => d.oid === oid)!.linkedFiles as unknown[]) ?? []).map(String)
    expect(linked(g.commits.root.oid)).toEqual(expect.arrayContaining([hero, crate]))
    expect(linked(g.commits.second.oid)).toContain(hero)
    expect(linked(g.commits.second.oid)).not.toContain(crate)
    expect(linked(g.commits.mainTip.oid)).toEqual([crate])
  })

  it('links commits to versions through their files, and through GG-<version id> mentions', async () => {
    const hero = await fileId('repo/art/hero.png')
    const project = await L.create({ collection: 'projects', data: { name: 'git-fixture-project' } })
    const asset = await L.create({ collection: 'assets', data: { name: 'hero', project: project.id } })
    const version = await L.create({ collection: 'versions', data: { asset: asset.id, files: [Number.isNaN(Number(hero)) ? hero : Number(hero)] } })
    const vid = String(version.id)

    let links = await linkCommitsToVersions(payload, repoId)
    expect((links[vid] ?? []).map((l) => l.oid).sort()).toEqual([g.commits.root.oid, g.commits.second.oid].sort())
    expect((links[vid] ?? []).every((l) => l.via === 'files')).toBe(true)

    const mention = await addCommit(g.dir, 'README.md', 'mentions the version\n', `Touch readme for GG-${vid}`, 11)
    await syncSource(payload, handle as never, sourceId)
    links = await linkCommitsToVersions(payload, repoId)
    const hit = (links[vid] ?? []).find((l) => l.oid === mention)
    expect(hit, 'the explicit mention').toBeTruthy()
    expect(hit!.via).toBe('explicit')
  })

  it('rescan: nothing moved means no scan; a new commit scans just that one; force rescans', async () => {
    const again = (await syncSource(payload, handle as never, sourceId)).find((r) => r.rootRelPath === 'repo')!
    expect(again.scanned).toBe(false)
    expect(again.newCommits).toBe(0)

    const oid = await addCommit(g.dir, 'art/new.png', 'new art', 'Add new art (GG-303)', 12)
    const moved = (await syncSource(payload, handle as never, sourceId)).find((r) => r.rootRelPath === 'repo')!
    expect(moved.scanned).toBe(true)
    expect(moved.newCommits).toBe(1)
    const repo = (await repoDocs()).find((d) => d.rootRelPath === 'repo')!
    expect(repo.headOid).toBe(oid)
    const total = (await commitDocs(repoId)).length
    const forced = (await syncSource(payload, handle as never, sourceId, { force: true })).find((r) => r.rootRelPath === 'repo')!
    expect(forced.scanned).toBe(true)
    expect(await commitDocs(repoId)).toHaveLength(total) // never duplicated (oid unique per repo)
  })

  it('the worktree is scanned as its own checkout of the same repo', async () => {
    const wt = (await repoDocs()).find((d) => d.rootRelPath === 'repo-feature')
    expect(wt, 'a git-repos doc for the worktree').toBeTruthy()
    expect(wt!.headOid).toBe(g.commits.featureTip.oid)
  })

  it('suggests the GitHub repo from origin but never links automatically', async () => {
    const repo = (await repoDocs()).find((d) => d.rootRelPath === 'repo')!
    expect(repo.originSuggestion).toBe(`${FAKE_OWNER}/${FAKE_REPO}`)
    expect(repo.githubRepo ?? null).toBeNull()
    await linkGithubRepo(payload, repoId, `${FAKE_OWNER}/${FAKE_REPO}`)
    expect((await repoDocs()).find((d) => d.rootRelPath === 'repo')!.githubRepo).toBe(`${FAKE_OWNER}/${FAKE_REPO}`)
  })

  it.each([
    ['https://github.com/example-owner/example-repo.git', 'example-owner/example-repo'],
    ['https://github.com/example-owner/example-repo', 'example-owner/example-repo'],
    ['git@github.com:example-owner/example-repo.git', 'example-owner/example-repo'],
    ['ssh://git@github.com/example-owner/example-repo.git', 'example-owner/example-repo'],
    ['https://gitlab.example.invalid/example-owner/example-repo.git', null],
    ['https://github.com.evil.example.invalid/example-owner/example-repo', null],
    ['not a url', null],
  ])('parseGithubRemote(%s) -> %s', (url, expected) => {
    expect(parseGithubRemote(url)).toBe(expected)
  })

  it('a corrupt repo is reported, not thrown, and does not stop the others', async () => {
    const bad = path.join(path.dirname(g.dir), 'broken-repo')
    fs.mkdirSync(path.join(bad, '.git'), { recursive: true })
    fs.writeFileSync(path.join(bad, '.git', 'HEAD'), 'garbage that is not a ref')
    const results = await syncSource(payload, handle as never, sourceId)
    expect(results.find((r) => r.rootRelPath === 'repo')!.error).toBeUndefined()
    const broken = results.find((r) => r.rootRelPath === 'broken-repo')
    if (broken) expect(broken.scanned === false || broken.error === 'corrupt').toBe(true)
  })

  it('reading git never writes inside .git', async () => {
    const a = listing(path.join(g.dir, '.git'))
    await syncSource(payload, handle as never, sourceId, { force: true })
    expect(listing(path.join(g.dir, '.git'))).toEqual(a)
  })
})

// ================================================================== part 3: GitHub adapter and poller (mocked API)

describe('GitHub adapter against a mocked API', () => {
  const REPO = `${FAKE_OWNER}/${FAKE_REPO}`
  const T = new Date('2026-06-01T00:00:00Z')

  function setup(opts: { token?: boolean; clientId?: string | undefined } = {}) {
    const gh = createMockGithub()
    const t = createTestBroker(gh.fetch, {
      start: T.getTime(),
      ...(opts.token === false ? { account: null } : {}),
      ...('clientId' in opts ? { clientId: opts.clientId } : {}),
    })
    const adapter = createGithubAdapter({ broker: t.broker, now: () => new Date(t.clock.t) })
    return { gh, tokens: t.tokens, broker: t.broker, adapter, advance: t.advance }
  }

  it('not configured: no client id means no device flow and no network', async () => {
    const { adapter, broker, gh } = setup({ clientId: undefined, token: false })
    expect(await adapter.isConfigured()).toBe(false)
    await expect(broker.startSignIn(DEFAULT_ACCOUNT_ID)).rejects.toMatchObject({ kind: 'not_configured' })
    expect(gh.requests).toEqual([])
  })

  it('pagination: follows Link next up to the page cap, newest first, with the token as a Bearer header', async () => {
    const { adapter, gh } = setup()
    gh.on(COMMITS_ROUTE, paginatedCommits(250))
    const all = await adapter.listCommits(REPO, { maxPages: 5 })
    expect(all.commits).toHaveLength(250)
    expect(all.commits[0]!.oid).toBe(fakeCommits(1)[0]!.sha)
    expect(all.more).toBe(false)
    expect(gh.count(COMMITS_ROUTE)).toBe(3)
    expect(gh.requests.every((r) => r.headers.authorization === `Bearer ${FAKE_TOKEN}`)).toBe(true)

    const capped = await adapter.listCommits(REPO, { maxPages: 2 })
    expect(capped.commits).toHaveLength(200)
    expect(capped.more).toBe(true)
  })

  it('stops at the last known commit (untilOid) without fetching further pages', async () => {
    const { adapter, gh } = setup()
    gh.on(COMMITS_ROUTE, paginatedCommits(500))
    const known = fakeCommits(1, 120)[0]!.sha
    const r = await adapter.listCommits(REPO, { untilOid: known })
    expect(r.commits).toHaveLength(120)
    expect(gh.count(COMMITS_ROUTE)).toBe(2)
  })

  it('ETag: the second poll sends If-None-Match and a 304 returns notModified with no commits', async () => {
    const { adapter, gh } = setup()
    gh.on(COMMITS_ROUTE, paginatedCommits(40))
    const first = await adapter.listCommits(REPO)
    expect(first.etag).toBeTruthy()
    const second = await adapter.listCommits(REPO, { etag: first.etag })
    expect(second.notModified).toBe(true)
    expect(second.commits).toEqual([])
    expect(gh.requests.at(-1)!.headers['if-none-match']).toBe(first.etag)
  })

  it.each([
    ['403 with the limit exhausted (reset time)', '403', 90],
    ['429 with Retry-After', '429', 120],
  ] as const)('rate limit, %s: throws rate_limited with the time to resume, never retries', async (_n, kind, seconds) => {
    const { adapter, gh } = setup()
    gh.on(COMMITS_ROUTE, () => rateLimited(kind, seconds, T.getTime()))
    const err = (await adapter.listCommits(REPO).catch((e) => e)) as GitHubError
    expect(err).toBeInstanceOf(GitHubError)
    expect(err.kind).toBe('rate_limited')
    expect(err.retryAt!.getTime()).toBeGreaterThanOrEqual(T.getTime() + seconds * 1000 - 1500)
    expect(err.retryAt!.getTime()).toBeLessThanOrEqual(T.getTime() + seconds * 1000 + 1500)
    expect(gh.count(COMMITS_ROUTE)).toBe(1) // it did not hammer
  })

  it('401: the dead token is cleared and the error says to sign in', async () => {
    const { adapter, gh, tokens } = setup()
    gh.on(COMMITS_ROUTE, () => unauthorized())
    await expect(adapter.listCommits(REPO)).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(await tokens()).toBeNull()
    await expect(adapter.listCommits(REPO)).rejects.toMatchObject({ kind: 'unauthorized' })
    expect(gh.count(COMMITS_ROUTE)).toBe(1) // no token, no second request
  })

  it('refuses odd repo names, foreign Link hosts and bad payloads', async () => {
    const { adapter, gh } = setup()
    await expect(adapter.listCommits('../../etc/passwd')).rejects.toMatchObject({ kind: 'not_found' })
    await expect(adapter.listCommits('a b/c')).rejects.toMatchObject({ kind: 'not_found' })
    expect(gh.requests).toEqual([])
    gh.on(COMMITS_ROUTE, () => json(fakeCommits(3), { headers: { link: '<https://evil.example.invalid/steal?page=2>; rel="next"' } }))
    const r = await adapter.listCommits(REPO)
    expect(r.commits).toHaveLength(3)
    expect(gh.requests.every((x) => new URL(x.url).host === 'api.github.com')).toBe(true)
    gh.on(COMMITS_ROUTE, () => json({ not: 'an array' }))
    await expect(adapter.listCommits(REPO)).rejects.toMatchObject({ kind: 'corrupt' })
    gh.on(COMMITS_ROUTE, () => json([{ sha: 'nothex', commit: { message: 'x' }, parents: [] }]))
    await expect(adapter.listCommits(REPO)).rejects.toMatchObject({ kind: 'corrupt' })
  })

  it('device flow success: pending, slow_down (longer interval), then the token is stored', async () => {
    const { adapter, broker, gh, tokens, advance } = setup({ token: false })
    gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['pending', 'slow_down', 'success']))
    const start = await broker.startSignIn(DEFAULT_ACCOUNT_ID)
    expect(start.userCode).toBe('TEST-0000')
    expect(start.intervalSec).toBe(5)
    expect(await adapter.isConfigured()).toBe(true)
    advance(5000)
    expect(await broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'pending', intervalSec: 5 })
    advance(5000)
    expect(await broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'pending', intervalSec: 10 }) // what the server said
    advance(5000)
    await broker.pollSignIn(DEFAULT_ACCOUNT_ID)
    expect(gh.count(ACCESS_TOKEN_ROUTE)).toBe(2) // too early for the new interval: nothing sent
    advance(5000)
    expect(await broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'authorized' })
    expect((await tokens())?.accessToken).toBe(FAKE_TOKEN)
    expect(gh.requests.find((r) => r.url.includes('/login/device/code'))!.body).toContain(`client_id=${FAKE_CLIENT_ID}`)
  })

  it('device flow expiry: expired_token from the server, and the clock passing expires_in, both end it', async () => {
    const a = setup({ token: false })
    a.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 900))
    a.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['expired']))
    await a.broker.startSignIn(DEFAULT_ACCOUNT_ID)
    a.advance(5000)
    expect(await a.broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'expired' })
    expect(await a.tokens()).toBeNull()

    const b = setup({ token: false })
    b.gh.on(DEVICE_CODE_ROUTE, () => deviceStart(5, 60))
    b.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['pending']))
    await b.broker.startSignIn(DEFAULT_ACCOUNT_ID)
    b.advance(61_000)
    const before = b.gh.count(ACCESS_TOKEN_ROUTE)
    expect(await b.broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'expired' })
    expect(b.gh.count(ACCESS_TOKEN_ROUTE)).toBe(before) // no request after the deadline
  })

  it('device flow denied, and signing out stops it', async () => {
    const a = setup({ token: false })
    a.gh.on(DEVICE_CODE_ROUTE, () => deviceStart())
    a.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['denied']))
    await a.broker.startSignIn(DEFAULT_ACCOUNT_ID)
    a.advance(60_000)
    expect(await a.broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'denied' })
    const b = setup({ token: false })
    b.gh.on(DEVICE_CODE_ROUTE, () => deviceStart())
    b.gh.on(ACCESS_TOKEN_ROUTE, deviceScript(['pending']))
    await b.broker.startSignIn(DEFAULT_ACCOUNT_ID)
    await b.broker.signOut(DEFAULT_ACCOUNT_ID)
    b.advance(60_000)
    expect(await b.broker.pollSignIn(DEFAULT_ACCOUNT_ID)).toEqual({ status: 'none' })
    expect(b.gh.count(ACCESS_TOKEN_ROUTE)).toBe(0)
  })

  it('network failures become GitHubError("network"), never raw errors', async () => {
    const fail = (async () => {
      throw new TypeError('socket hang up')
    }) as unknown as typeof fetch
    const broken = createGithubAdapter({ broker: createTestBroker(fail).broker })
    await expect(broken.listCommits(REPO)).rejects.toMatchObject({ kind: 'network' })
  })
})

describe('GitHub poller (back-off and pause, driven by a fake clock)', () => {
  let payload: Payload
  let L: Loose
  let closePayload: () => Promise<void>
  let g: GitFixture
  let repoId: string
  const REPO = `${FAKE_OWNER}/${FAKE_REPO}`

  beforeAll(async () => {
    const booted = await sharedBoot()
    payload = booted.payload
    L = payload as unknown as Loose
    closePayload = booted.close
    g = await buildGitFixture()
    const doc = await L.create({ collection: 'folder-sources', data: { name: 'poller-src', mappings: { [process.platform]: g.dir }, caseSensitive: 'auto' } })
    const source = toStorageSource(doc as never)
    const r = (await syncSource(payload, { fs: gitFs(source).fs, dir: g.dir } as never, String(doc.id)))[0]!
    repoId = r.repoId
    await linkGithubRepo(payload, repoId, REPO)
    // The database is shared with the local-git tests above: unlink every other repo, so each tick polls just this one.
    const linked = await L.find({ collection: 'git-repos', where: { githubRepo: { exists: true } }, depth: 0, limit: 0, pagination: false, overrideAccess: true })
    for (const d of linked.docs) if (String(d.id) !== repoId) await L.update({ collection: 'git-repos', id: d.id, data: { githubRepo: null }, overrideAccess: true })
  })
  afterAll(async () => {
    g?.cleanup()
  })

  function rig(opts: { configured?: boolean } = {}) {
    const gh = createMockGithub()
    let clock = new Date('2026-06-01T00:00:00Z').getTime()
    const t = createTestBroker(gh.fetch, opts.configured === false ? { account: null, clientId: undefined } : {})
    const adapter = createGithubAdapter({ broker: t.broker, now: () => new Date(clock) })
    const scheduled: { fn: () => void; ms: number }[] = []
    const poller = createGithubPoller({
      payload,
      adapter,
      intervalMs: 60_000,
      now: () => new Date(clock),
      schedule: (fn, ms) => {
        scheduled.push({ fn, ms })
        return () => undefined
      },
    })
    return { gh, poller, advance: (ms: number) => (clock += ms), scheduled }
  }
  const remoteCommits = async () =>
    (await L.find({ collection: 'git-commits', where: { and: [{ repo: { equals: repoId } }, { source: { equals: 'github' } }] }, depth: 0, limit: 0, pagination: false, overrideAccess: true })).docs

  it('stores polled commits as source "github", with GG refs and no changed paths, and a second poll costs a 304', async () => {
    const r = rig()
    r.gh.on(COMMITS_ROUTE, paginatedCommits(7))
    await r.poller.tick()
    expect(r.poller.getStatus().state).toBe('idle')
    const stored = await remoteCommits()
    expect(stored).toHaveLength(7)
    expect(stored.every((c) => (c.changedPaths as unknown[]).length === 0)).toBe(true)
    expect(stored.some((c) => (c.explicitRefs as string[]).includes('GG-1000'))).toBe(true)
    await r.poller.tick()
    expect(r.gh.requests.at(-1)!.headers['if-none-match']).toBeTruthy()
    expect(await remoteCommits()).toHaveLength(7) // not duplicated
  })

  it('the timer: start() schedules the first poll one interval away; stop() cancels', () => {
    const r = rig()
    r.poller.start()
    expect(r.scheduled.at(-1)!.ms).toBe(60_000)
    r.poller.stop()
  })

  it('rate limit: waits until the time given and does not call the API meanwhile (a wait is not a failure)', async () => {
    const r = rig()
    r.gh.on(COMMITS_ROUTE, () => rateLimited('429', 300, Date.parse('2026-06-01T00:00:00Z')))
    await r.poller.tick()
    expect(r.poller.getStatus().waitingUntil[repoId]).toBeTruthy()
    expect(r.poller.getStatus().failures[repoId]).toBeUndefined()
    const calls = r.gh.count(COMMITS_ROUTE)
    r.advance(100_000)
    await r.poller.tick()
    expect(r.gh.count(COMMITS_ROUTE)).toBe(calls) // still inside the wait
    r.advance(250_000)
    r.gh.on(COMMITS_ROUTE, paginatedCommits(7))
    await r.poller.tick()
    expect(r.gh.count(COMMITS_ROUTE)).toBe(calls + 1)
  })

  it('401 ends in needs-signin and stops all requests', async () => {
    const r = rig()
    r.gh.on(COMMITS_ROUTE, () => unauthorized())
    await r.poller.tick()
    expect(r.poller.getStatus().state).toBe('needs-signin')
    const calls = r.gh.count(COMMITS_ROUTE)
    await r.poller.tick()
    expect(r.gh.count(COMMITS_ROUTE)).toBe(calls)
    r.poller.resume()
    expect(r.poller.getStatus().state).toBe('idle')
  })

  it('repeated failures back off 1, 2, 4 intervals and then pause; resume() restarts', async () => {
    const r = rig()
    r.gh.on(COMMITS_ROUTE, () => json({ message: 'boom' }, { status: 500 }))
    await r.poller.tick()
    expect(r.poller.getStatus().failures[repoId]).toBe(1)
    await r.poller.tick() // inside the wait: skipped
    expect(r.gh.count(COMMITS_ROUTE)).toBe(1)
    r.advance(61_000)
    await r.poller.tick()
    expect(r.poller.getStatus().failures[repoId]).toBe(2)
    r.advance(121_000)
    await r.poller.tick()
    expect(r.poller.getStatus().state).toBe('paused')
    const calls = r.gh.count(COMMITS_ROUTE)
    r.advance(10 * 60_000)
    await r.poller.tick()
    expect(r.gh.count(COMMITS_ROUTE)).toBe(calls) // paused: no more requests
    r.poller.resume()
    r.gh.on(COMMITS_ROUTE, paginatedCommits(7))
    await r.poller.tick()
    expect(r.poller.getStatus().state).toBe('idle')
  })

  it('without a client id the poller says "not-configured" and makes no request', async () => {
    const r = rig({ configured: false })
    await r.poller.tick()
    expect(r.poller.getStatus().state).toBe('not-configured')
    expect(r.gh.requests).toEqual([])
  })

  it('the token never reaches the database, the logs or the console', async () => {
    const lines: string[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' '))),
    )
    try {
      const r = rig()
      r.gh.on(COMMITS_ROUTE, paginatedCommits(5))
      await r.poller.tick()
      r.gh.on(COMMITS_ROUTE, () => unauthorized())
      r.poller.resume()
      await r.poller.tick()
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
    expect(lines.join('\n')).not.toContain(FAKE_TOKEN)
    for (const collection of ['git-repos', 'git-commits']) {
      const rows = await L.find({ collection, depth: 0, limit: 0, pagination: false, overrideAccess: true })
      expect(JSON.stringify(rows.docs)).not.toContain(FAKE_TOKEN)
    }
  })
})
